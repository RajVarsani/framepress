#!/usr/bin/env node
// Studio look for real screen recordings. Reads a capture folder (screen.mov, meta.json,
// events.jsonl from the native recorder) and renders it through the same compositor and
// camera rig as web takes: clicks drive auto zoom and pans, the cursor is drawn from the
// event path, every frame is 32 blurred subframes, and the backdrop moves with parallax.
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { ffmpegPath } from './ffmpeg.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKDROPS, CORNERS, LOOK, PARALLAX, createStudio } from './studio.mjs';
import { ENERGIES, analyzeCapture, backdropStats, candidates, hueName, rankBackdrops } from './backdrops/auto.mjs';
import { captureFrame, contactSheet, renderStill } from './backdrops/sheet.mjs';
import { seedOf } from './backdrops/grain.mjs';
import { MAX_ZOOM, createRig } from './camera.mjs';
import { RATE, soundtrack, writeWav } from './sound.mjs';

const ASPECTS = { '16:9': [1920, 1080], '16:10': [1920, 1200], '4:5': [1080, 1350], '1:1': [1080, 1080] };
// Wide frames: Screen Studio's 1080p export keeps 8.0 to 8.3% of the height above and below
// the recording (its 720p exports 10 to 10.8%), so a 16:10 desktop fills 84% of the height.
// Tall and square frames keep the studio pad.
export const VIDEO_PAD = { '16:9': 0.08, '16:10': 0.08 };
export const VIDEO_LOOK = 'acid-forest';
// Window captures (meta.source "window"): Screen Studio window recordings keep 7.4 to 11%
// of the short side on every side (three 720p exports: 53, 67 and 78 to 79 px), so 9%.
// The window gets its own corner radius and a deeper shadow, like a macOS window on a desktop:
// a tight contact shadow and a wide soft one. Layers are [dx, dy, sigma, alpha] of frame height.
export const WINDOW_PAD = 0.09;
export const WINDOW_SHADOW = [[0, 0.002, 0.003, 0.3], [0, 0.026, 0.045, 0.62]];
const help = `framepress-video --in <capture dir> --out <file.mp4> [options]
  --look ${VIDEO_LOOK.padEnd(15)}Backdrop: auto, none, #rrggbb or a preset (--list-looks)
  --energy calm|medium|loud
                         With --look auto: how loud a backdrop to pick (default from content)
  --seed 1               Backdrop seed: varies the pattern, and auto's pick among near ties
  --preview 8|all|a,b    Write a contact sheet PNG (--out sheet.png) of the capture on the top
                         8 auto candidates, every preset, or the named ones, instead of a video
  --list-looks           Print the presets with their metadata as JSON
  --corner measured      Window corner: ${Object.keys(CORNERS).join(', ')}
  --zoom 1.75            Auto zoom on clicks (up to ${MAX_ZOOM})
  --idle 0.45            Seconds without activity before zooming out
  --parallax 0.5         Backdrop follows the camera at this ratio; 'off' pins it
  --aspect 16:9          ${Object.keys(ASPECTS).join(' | ')}
  --pad 0.08             Padding around the recording, as a fraction of the short side
                         (default 0.08 for 16:9 and 16:10, ${LOOK.pad} otherwise;
                         window captures ${WINDOW_PAD})
  --trim a:b             Seconds of the recording to keep, e.g. 1.5:9 or 2:
  --cursor arrow.png     Arrow image (360 px box, tip at 60,120 mirrored, like the chrome arrow);
                         default FRAMEPRESS_CURSOR, else a built-in arrow
  --debug                Draw a crosshair on every click point
  --probe                Draw the cursor as a dot on its hotspot (alignment check)
  --log run.json         Write the camera log and per-frame track
  --browser /path        Chrome executable (or CHROME_PATH)
  --sound on             Synthesized sound: clicks, key taps, scroll ticks, camera whoosh; off for silent
  --sound-clicks 1       Level of press and release clicks (1 default, 0 mutes, up to 4)
  --sound-keys 1         Level of key taps
  --sound-scroll 1       Level of scroll ticks
  --sound-whoosh 1       Level of the air whoosh on zooms and pans
  --music <file|soft-keys|pad>
                         Background bed: an audio file you own, or a generated one ('soft-keys':
                         warm electric piano, 'pad': plain chords); off by default
  --music-level 1        Level of the bed (1 sits 14 LU under the effects)
  --force                Replace an existing output`;

// Drawn cursor: zero-phase smoothing of the event path (no lag), pinned to the exact
// event position while a button is down and eased back to the smooth path around it,
// so the tip lands on every click and stays on a dragged handle.
export const SMOOTH = { sigma: 0.035, pin: 0.15, rate: 1000 };
// Click targets: the move that leads to a click starts after a still gap of `gap` seconds,
// looked for at most `look` seconds back; a drag whose end is `drag` points away also aims.
// merge: the camera stays zoomed through a pause when the next press is this close (we
// know the future offline, so a click then a drag is one zoom, not out and in again).
export const TARGETS = { gap: 0.12, still: 1.5, look: 1.5, drag: 12, noMoveLead: 0.2, merge: 1.2 };

export function loadEvents(text, trimA = 0, trimB = Infinity) {
  const all = text.split('\n').filter(l => l.trim()).map(l => JSON.parse(l)).filter(e => Number.isFinite(e.t) && Number.isFinite(e.x) && Number.isFinite(e.y));
  all.sort((a, b) => a.t - b.t);
  return all.filter(e => e.t <= trimB + 1).map(e => ({ ...e, t: e.t - trimA }));
}

// Everything the rig needs from the event log, as functions of time in seconds.
// bounds: {w, h} for window captures; presses outside the window still move the cursor but
// never aim the camera (the backdrop has nothing to show).
export function eventTrack(events, duration, bounds = null) {
  const pts = events.map(e => ({ t: e.t, x: e.x, y: e.y }));
  if (!pts.length) pts.push({ t: 0, x: 0, y: 0 });
  const idx = t => { let lo = 0, hi = pts.length - 1; if (t <= pts[0].t) return -1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (pts[m].t <= t) lo = m; else hi = m - 1; } return lo; };
  const rawAt = t => {
    const i = idx(t); if (i < 0) return { x: pts[0].x, y: pts[0].y };
    const a = pts[i], b = pts[i + 1]; if (!b || b.t === a.t) return { x: a.x, y: a.y };
    const w = (t - a.t) / (b.t - a.t); return { x: a.x + (b.x - a.x) * w, y: a.y + (b.y - a.y) * w };
  };
  // Button intervals; a press with no release lasts to the end.
  const presses = [];
  for (const e of events) {
    if (e.type === 'down') presses.push({ a: e.t, b: Infinity, down: e, up: null });
    else if (e.type === 'up') { const p = presses.findLast(p => p.b === Infinity); if (p) { p.b = e.t; p.up = e; } }
  }
  const downAt = t => presses.some(p => t >= p.a && t < p.b);
  // Smoothed tip on a fixed grid.
  const { sigma, pin, rate } = SMOOTH, n = Math.ceil((duration + 1) * rate) + 1, t0 = -0.5;
  const rx = new Float64Array(n), ry = new Float64Array(n);
  for (let i = 0; i < n; i++) { const p = rawAt(t0 + i / rate); rx[i] = p.x; ry[i] = p.y; }
  const R = Math.ceil(sigma * 3 * rate), k = Array.from({ length: 2 * R + 1 }, (_, j) => Math.exp(-0.5 * ((j - R) / (sigma * rate)) ** 2));
  const tx = new Float64Array(n), ty = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sx = 0, sy = 0, sw = 0;
    for (let j = -R; j <= R; j++) { const q = Math.min(n - 1, Math.max(0, i + j)), w = k[j + R]; sx += rx[q] * w; sy += ry[q] * w; sw += w; }
    const t = t0 + i / rate;
    let d = Infinity; for (const p of presses) d = Math.min(d, t < p.a ? p.a - t : t > p.b ? t - p.b : 0);
    const u = Math.min(1, d / pin), w = 1 - u * u * (3 - 2 * u);
    tx[i] = sx / sw + (rx[i] - sx / sw) * w; ty[i] = sy / sw + (ry[i] - sy / sw) * w;
  }
  const tipAt = t => {
    const f = Math.min(n - 1, Math.max(0, (t - t0) * rate)), i = Math.min(n - 2, Math.floor(f)), w = f - i;
    return { x: tx[i] + (tx[i + 1] - tx[i]) * w, y: ty[i] + (ty[i + 1] - ty[i]) * w };
  };
  const shapes = events.filter(e => 'cursor' in e);
  const shapeAt = t => { let s = 'arrow'; for (const e of shapes) { if (e.t > t) break; s = e.cursor ?? 'arrow'; } return s; };
  // Camera targets: each click aims at its press point from the moment its move set off.
  const moving = (i, j) => Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y) > 0.25;
  const onsetBefore = t => {
    const { gap, look, still, noMoveLead } = TARGETS;
    // The last movement before the press, then back to where that move set off.
    let i = idx(t);
    while (i > 0 && !moving(i - 1, i) && pts[i].t > t - look) i--;
    if (i <= 0 || pts[i].t <= t - look || t - pts[i].t > 0.6) return t - noMoveLead;
    const end = rawAt(pts[i].t);
    let start = pts[i].t - pts[i - 1].t > gap ? pts[i].t - 1 / 120 : pts[i - 1].t, edge = start;
    for (i--; i > 0 && start > t - look; i--) {
      const a = pts[i - 1], b = pts[i];
      if (b.t - a.t > gap) break;
      if (moving(i - 1, i)) start = edge = a.t;
      else if (edge - a.t > gap) break;
    }
    const s0 = rawAt(start);
    // A click with (almost) no travel before it zooms as it lands.
    return Math.hypot(end.x - s0.x, end.y - s0.y) > still ? Math.max(start, t - look) : t - noMoveLead;
  };
  const targets = [];
  const inside = q => !bounds || (q.x >= 0 && q.y >= 0 && q.x <= bounds.w && q.y <= bounds.h);
  for (const p of presses) {
    if (!inside(p.down)) continue;
    targets.push({ at: onsetBefore(p.a), to: { x: p.down.x, y: p.down.y }, kind: 'click', t: p.a });
    if (p.up && inside(p.up) && Math.hypot(p.up.x - p.down.x, p.up.y - p.down.y) > TARGETS.drag) {
      const first = events.find(e => e.t > p.a && e.t <= p.b && Math.hypot(e.x - p.down.x, e.y - p.down.y) > 2);
      targets.push({ at: first?.t ?? p.a, to: { x: p.up.x, y: p.up.y }, kind: 'drag', t: p.b });
    }
  }
  targets.sort((a, b) => a.at - b.at);
  // Typing and scrolling keep a zoom alive but never start one.
  const activity = events.filter(e => e.type === 'key' || e.type === 'scroll').map(e => e.t);
  const activeIn = (a, b) => activity.some(t => t > a && t <= b);
  return { rawAt, downAt, tipAt, shapeAt, targets, presses, activeIn };
}

// Every preset with its metadata and measured stats, for agents choosing by hand.
export async function listBackdrops() {
  const stats = await backdropStats();
  return Object.entries(BACKDROPS).map(([name, p]) => ({ name, family: p.family, energy: p.energy, auto: p.auto !== false, suits: p.suits,
    brightness: stats[name]?.lum, chroma: stats[name]?.chroma, hues: (stats[name]?.hues ?? []).map(hueName) }));
}

// JPEG frames from an ffmpeg pipe, one at a time.
async function* jpegFrames(stream) {
  let buf = Buffer.alloc(0);
  for await (const chunk of stream) {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const s = buf.indexOf(Buffer.from([0xff, 0xd8])); if (s < 0) break;
      const e = buf.indexOf(Buffer.from([0xff, 0xd9]), s + 2); if (e < 0) break;
      yield buf.subarray(s, e + 2); buf = buf.subarray(e + 2);
    }
  }
}

async function main() {
  const { values: v } = parseArgs({ options: {
    in: { type: 'string' }, out: { type: 'string' }, look: { type: 'string', default: VIDEO_LOOK }, corner: { type: 'string', default: 'measured' },
    zoom: { type: 'string', default: '1.75' }, idle: { type: 'string', default: '0.45' }, parallax: { type: 'string', default: String(PARALLAX.zoom) },
    aspect: { type: 'string', default: '16:9' }, pad: { type: 'string' }, trim: { type: 'string' }, cursor: { type: 'string' }, debug: { type: 'boolean' }, probe: { type: 'boolean' },
    sound: { type: 'string', default: 'on' }, 'sound-clicks': { type: 'string', default: '1' }, 'sound-keys': { type: 'string', default: '1' },
    'sound-scroll': { type: 'string', default: '1' }, 'sound-whoosh': { type: 'string', default: '1' }, music: { type: 'string' }, 'music-level': { type: 'string', default: '1' },
    log: { type: 'string' }, browser: { type: 'string' }, force: { type: 'boolean' }, help: { type: 'boolean' },
    seed: { type: 'string' }, energy: { type: 'string' }, preview: { type: 'string' }, 'list-looks': { type: 'boolean' },
  } });
  if (v['list-looks']) { console.log(JSON.stringify(await listBackdrops(), null, 1)); return; }
  if (v.help || !v.in || !v.out) { console.log(help); process.exit(v.help ? 0 : 1); }
  const dir = resolve(v.in), out = resolve(v.out);
  if (!out.endsWith(v.preview ? '.png' : '.mp4')) throw Error(v.preview ? 'Preview output must end in .png' : 'Output must end in .mp4');
  const output = ASPECTS[v.aspect]; if (!output) throw Error(`Aspect must be one of ${Object.keys(ASPECTS).join(', ')}`);
  if (!(v.look === 'none' || v.look === 'auto' || v.look in BACKDROPS || /^#[0-9a-fA-F]{6}$/.test(v.look))) throw Error(`Unknown look. Use auto, none, #rrggbb or ${Object.keys(BACKDROPS).join(', ')}`);
  if (v.energy !== undefined && !ENERGIES.includes(v.energy)) throw Error(`Energy is ${ENERGIES.join(', ')}.`);
  const seed = v.seed === undefined ? undefined : Number(v.seed);
  if (seed !== undefined && !(Number.isInteger(seed) && seed >= 0)) throw Error('Seed is a whole number.');
  if (v.preview !== undefined && !(v.preview === 'all' || Number(v.preview) >= 1 || v.preview.split(',').every(n => n in BACKDROPS))) throw Error('Preview is a count, all, or a comma list of presets.');
  if (!(v.corner in CORNERS)) throw Error(`Unknown corner. Use ${Object.keys(CORNERS).join(', ')}`);

  if (!['on', 'off'].includes(v.sound)) throw Error('Sound is on or off.');
  const level = k => { const x = Number(v[k]); if (!(x >= 0 && x <= 4)) throw Error(`--${k} is a level from 0 to 4.`); return x; };
  const sound = v.sound === 'on' && { clicks: level('sound-clicks'), keys: level('sound-keys'), scroll: level('sound-scroll'), whoosh: level('sound-whoosh'),
    music: v.music && (['pad', 'soft-keys'].includes(v.music) ? v.music : resolve(v.music)), musicLevel: level('music-level') };
  if (sound?.music && !['pad', 'soft-keys'].includes(sound.music)) await access(sound.music).catch(() => { throw Error(`Music file not found: ${sound.music}`); });
  const zoom = Math.min(MAX_ZOOM, Number(v.zoom)), idle = Number(v.idle);
  if (!(zoom >= 1) || !(idle > 0)) throw Error('Zoom must be 1 or more and idle above 0.');
  const parallax = v.parallax === 'off' ? null : { ...PARALLAX, zoom: Number(v.parallax) };
  if (parallax && !(parallax.zoom >= 0 && parallax.zoom <= 1)) throw Error('Parallax is a ratio from 0 to 1, or off.');
  const meta = JSON.parse(await readFile(resolve(dir, 'meta.json'), 'utf8'));
  if (meta.version !== 1) throw Error(`Unsupported meta.json version ${meta.version}`);
  const fps = meta.fps, dp = meta.display_points, isWindow = meta.source === 'window';
  const pad = v.pad === undefined ? (isWindow ? WINDOW_PAD : VIDEO_PAD[v.aspect] ?? LOOK.pad) : Number(v.pad);
  if (!(pad >= 0 && pad < 0.4)) throw Error('Pad is a fraction of the short side from 0 to 0.4.');
  const [ta, tb] = (v.trim ?? '0:').split(':').map((x, i) => x === '' || x === undefined ? (i ? meta.duration_s : 0) : Number(x));
  if (!(ta >= 0 && tb > ta)) throw Error('Trim is a:b seconds with b after a.');
  const duration = Math.min(tb, meta.duration_s) - ta;
  const events = loadEvents(await readFile(resolve(dir, 'events.jsonl'), 'utf8'), ta, tb);
  const track = eventTrack(events, duration, isWindow ? dp : null);
  let exists = false; try { await access(out); exists = true; } catch {}
  if (exists && !v.force) throw Error(`${out} exists. Use --force to replace it.`);
  await mkdir(dirname(out), { recursive: true });
  const cursor = v.cursor ?? process.env.FRAMEPRESS_CURSOR;
  const ffmpeg = ffmpegPath();
  // Auto look: analyse the capture, rank the presets, log why.
  let look = v.look, ranking = null;
  if (look === 'auto' || v.preview) {
    const content = await analyzeCapture(dir, ffmpeg, { trim: [ta, ta + duration] });
    ranking = rankBackdrops(content, await backdropStats(), { energy: v.energy, seed: seed ?? 1 });
    ranking.content = content;
    if (look === 'auto') { look = ranking.name; console.log(`\n  ${ranking.reason}`); }
  }
  const takeFor = (backdrop, s = seed) => ({ output, width: dp.w, height: dp.h, backdrop, pad, corner: v.corner, parallax, cursor: cursor && resolve(cursor), cursorShapes: true, probe: v.probe, fit: null,
    backdropSeed: s ?? seedOf(backdrop), ...(isWindow && { windowRadius: meta.corner_radius_points ?? 10, shadow: WINDOW_SHADOW }) });
  if (v.preview) {
    const names = v.preview === 'all' ? Object.keys(BACKDROPS) : /[a-z]/.test(v.preview) ? v.preview.split(',') : candidates(ranking.ranked, Number(v.preview)).map(r => r.name);
    const score = Object.fromEntries(ranking.ranked.map((r, i) => [r.name, `#${i + 1} ${r.score}`]));
    let browser;
    try {
      browser = await chromium.launch({ headless: true, ...(v.browser || process.env.CHROME_PATH ? { executablePath: v.browser || process.env.CHROME_PATH } : { channel: 'chrome' }), args: ['--mute-audio'] });
      const frame = await captureFrame(dir, ffmpeg, ta + duration * 0.6);
      const tiles = [];
      for (const name of names) {
        const p = BACKDROPS[name];
        tiles.push({ image: await renderStill(browser, takeFor(name), frame), title: name, note: `${p.family} · ${p.energy} · ${score[name] ?? 'not in auto'}` });
        process.stdout.write(`\r  ${tiles.length}/${names.length} ${name.padEnd(24)}`);
      }
      await contactSheet(browser, tiles, out, { cols: names.length > 16 ? 6 : names.length > 4 ? 4 : 2, tile: names.length > 16 ? 480 : names.length > 4 ? 640 : 960, title: `${dir.split('/').slice(-2).join('/')} · auto picks ${ranking.name}` });
    } finally { await browser?.close().catch(() => {}); }
    console.log(`\n  ✓ ${out}\n  ${ranking.reason}\n`);
    return;
  }

  const partial = `${out}.${process.pid}.partial.mp4`, wav = `${out}.${process.pid}.partial.wav`, muxed = `${out}.${process.pid}.muxed.mp4`;
  let browser, decoder, encoder;
  const started = performance.now();
  try {
    browser = await chromium.launch({ headless: true, ...(v.browser || process.env.CHROME_PATH ? { executablePath: v.browser || process.env.CHROME_PATH } : { channel: 'chrome' }), args: ['--mute-audio'] });
    const take = takeFor(look);
    const studio = await createStudio(browser, take);
    const L = studio.layout;
    const log = [], probes = [];
    const rig = createRig({ layout: L, fps, toComposite: studio.toComposite, start: track.rawAt(0), cursorSize: 32 * L.s0, tipAt: track.tipAt, downAt: track.downAt, shapeAt: track.shapeAt, log });
    rig.startAuto(zoom, idle, 0);
    // Decode at the most the camera can show: the window width at full zoom.
    const srcW = Math.min(meta.width_px, 2 * Math.ceil(L.win.w * MAX_ZOOM / 2));
    decoder = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...(ta ? ['-ss', String(ta)] : []), '-i', resolve(dir, 'screen.mov'), '-t', String(duration), '-an',
      '-vf', `scale=${srcW}:-2:flags=lanczos`, '-r', String(fps), '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '2', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
    encoder = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', String(fps), '-i', 'pipe:0', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', partial], { stdio: ['pipe', 'ignore', 'inherit'] });
    const encoded = new Promise((res, rej) => encoder.once('close', c => c === 0 ? res() : rej(Error(`Encoder exited ${c}`)))); encoded.catch(() => {});
    console.log(`\n  ◈  FRAMEPRESS VIDEO\n  ${dir}\n  ${output.join(' × ')} / ${fps} fps / ${duration.toFixed(2)} s / ${isWindow ? `window ${dp.w}×${dp.h} pt, corner ${meta.corner_radius_points ?? 10} pt / ` : ''}source ${meta.width_px}×${meta.height_px} decoded at ${srcW} wide\n`);
    let frame = 0, ti = 0;
    const frames = Math.round(duration * fps);
    for await (const jpeg of jpegFrames(decoder.stdout)) {
      if (frame >= frames) break;
      const t = frame / fps;
      Object.assign(rig.rawPrev, { x: rig.raw.x, y: rig.raw.y });
      Object.assign(rig.raw, track.rawAt(t), { down: track.downAt(t) });
      // Aim at every click whose move set off since the last frame.
      while (ti < track.targets.length && track.targets[ti].at <= t + 1e-9) {
        const g = track.targets[ti++];
        rig.aim(g.to, frame);
        log.push({ line: 0, step: `target ${g.kind} at ${g.t.toFixed(3)}s (${g.to.x.toFixed(1)}, ${g.to.y.toFixed(1)})`, frame });
      }
      rig.autoCamera(frame, track.activeIn(t - 1 / fps, t) || track.presses.some(p => p.a > t && p.a - t <= TARGETS.merge));
      const pose = rig.pose(frame);
      // Screen content between two source frames: blend by subframe time.
      for (const s of pose.subs) { s.mix = frame === 0 ? 1 : s.t; delete s.t; }
      const toOut = (c, q) => ({ x: (q.x - c.x) * c.z + L.W / 2, y: (q.y - c.y) * c.z + L.H / 2 });
      if (v.debug) pose.marks = track.presses.filter(p => Math.abs(p.a - t) < 0.25 || (t >= p.a && t <= p.b)).map(p => toOut(pose.subs.at(-1).cam, studio.toComposite(p.down.x, p.down.y)));
      // Where each press point lands in this frame, averaged over the same subframe cameras.
      if (v.probe) for (const [kind, p] of track.presses.flatMap(p => [['down', p.down], ['up', p.up]])) {
        if (!p || Math.abs(p.t - t) > 0.5 / fps) continue;
        const o = pose.subs.map(s => toOut(s.cam, studio.toComposite(p.x, p.y)));
        probes.push({ frame, kind, t: p.t, x: o.reduce((a, q) => a + q.x, 0) / o.length, y: o.reduce((a, q) => a + q.y, 0) / o.length });
      }
      const data = await studio.render(jpeg.toString('base64'), pose, frame > 0);
      if (!encoder.stdin.write(Buffer.from(data, 'base64'))) await Promise.race([once(encoder.stdin, 'drain'), encoded]);
      if (frame % 30 === 0) process.stdout.write(`\r  frame ${frame}/${frames}`);
      frame++;
    }
    decoder.kill();
    encoder.stdin.end(); await encoded;
    if (!frame) throw Error('No frames decoded from screen.mov');
    for (const e of log.filter(e => e.cameraStart !== undefined)) console.log(`\n  f${String(e.frame).padStart(4)}  ${e.step}`);
    // Sound: synthesized against the output timeline (event times are already trim-shifted),
    // then muxed with the video as AAC 48 kHz.
    let audio = null;
    if (sound) {
      const st = await soundtrack({ events, duration, frames: frame, fps, track: rig.track, W: L.W, width: dp.w, opts: sound, ffmpeg });
      await writeWav(wav, st.L, st.R);
      const mux = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', partial, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', String(RATE), '-movflags', '+faststart', muxed], { stdio: ['ignore', 'ignore', 'inherit'] });
      const [code] = await once(mux, 'close'); if (code !== 0) throw Error(`Audio mux exited ${code}`);
      await rename(muxed, partial);
      audio = { cues: st.cues, ...st.stats };
      const count = k => st.cues.filter(c => c.kind === k).length;
      console.log(`\n  sound: ${count('click')} clicks, ${count('release')} releases, ${count('key')} keys, ${count('scroll')} scroll ticks${sound.whoosh ? ', whoosh' : ''}${sound.music ? `, music ${['pad', 'soft-keys'].includes(sound.music) ? sound.music : 'file'} ${st.stats.music_vs_fx_lu} LU vs effects` : ''} / ${st.stats.lufs} LUFS, peak ${st.stats.peak_dbfs} dBFS, limiter ${st.stats.limiter_db} dB`);
    }
    if (v.log) await writeFile(resolve(v.log), JSON.stringify({ input: dir, fps, look, ...(ranking && { auto: { reason: ranking.reason, content: ranking.content, ranked: ranking.ranked.slice(0, 8) } }), frames: frame, trim: [ta, ta + duration], layout: L, steps: log, track: rig.track, targets: track.targets, probes, audio }) + '\n');
    await rename(partial, out);
    const el = (performance.now() - started) / 1000;
    console.log(`\n\n  ✓ ${out}\n  ${frame} frames · ${(frame / el).toFixed(1)} render fps · ${el.toFixed(1)}s elapsed\n`);
  } finally {
    decoder?.kill(); encoder?.kill(); await browser?.close().catch(() => {});
    await Promise.all([partial, wav, muxed].map(f => rm(f, { force: true })));
  }
}

// realpath: npm links bins, so argv[1] is the symlink, not this file.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main().catch(e => { console.error(`\n  ${e.message}`); process.exitCode = 1; });
