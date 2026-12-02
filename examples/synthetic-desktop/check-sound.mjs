#!/usr/bin/env node
// Checks a render's soundtrack against its events: decodes the audio back from the MP4,
// finds onsets blind (high-passed so the whoosh and music bed do not count), matches each
// sound cue from the --log run to the nearest onset, measures loudness and true peak with
// ffmpeg's EBU R128 scanner, and draws a waveform PNG with the cue times on top.
//   node check-sound.mjs render.mp4 run.json [waveform.png]
// PNG: waveform in grey; cue lines red (press), orange (release), blue (key), light blue
// (key return), green (scroll);
// black ticks under the waveform are detected onsets; the bottom lane is camera speed.
import ffmpeg from 'ffmpeg-static';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

const [video, runLog, png] = process.argv.slice(2);
if (!video || !runLog) { console.log('node check-sound.mjs render.mp4 run.json [waveform.png]'); process.exit(1); }
const RATE = 48000;
const run = (args, out = 'pipe') => new Promise((res, rej) => {
  const p = spawn(ffmpeg, args, { stdio: ['ignore', out, 'pipe'] }), chunks = []; let err = '';
  p.stdout?.on('data', c => chunks.push(c)); p.stderr.on('data', c => err += c);
  p.once('close', c => c === 0 ? res({ out: Buffer.concat(chunks), err }) : rej(Error(err)));
});

const log = JSON.parse(await readFile(runLog, 'utf8'));
const cues = log.audio?.cues; if (!cues) throw Error('run.json has no audio cues; render with sound on and --log');
const { out, err: info } = await run(['-hide_banner', '-i', video, '-vn', '-ac', '2', '-ar', String(RATE), '-f', 'f32le', 'pipe:1']);
const stream = info.match(/Audio: ([^\n]+)/)?.[1];
const st = new Float32Array(out.buffer, out.byteOffset, out.length >> 2), x = new Float32Array(st.length >> 1);
for (let i = 0; i < x.length; i++) x[i] = (st[2 * i] + st[2 * i + 1]) / 2;

// High-pass at 1.5 kHz (two RBJ stages) so onsets are clicks, keys and ticks only.
const hp = new Float32Array(x);
for (let pass = 0; pass < 2; pass++) {
  const w = 2 * Math.PI * 1500 / RATE, c = Math.cos(w), al = Math.sin(w) / (2 * 0.7071), a0 = 1 + al;
  const b = [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0], a = [-2 * c / a0, (1 - al) / a0];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < hp.length; i++) { const v = hp[i], y = b[0] * v + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; hp[i] = y; }
}
// Blind onsets: 0.5 ms frames whose peak jumps above 3x the peak of the previous 5 ms and
// above an absolute floor (-50 dBFS), at least 10 ms apart. The onset sample is the first
// one in the 2 ms before the jump frame that reaches 10% of the burst's peak.
const F = RATE / 2000, frames = Math.floor(hp.length / F), fp = new Float32Array(frames);
for (let f = 0; f < frames; f++) { let m = 0; for (let i = f * F; i < (f + 1) * F; i++) m = Math.max(m, Math.abs(hp[i])); fp[f] = m; }
const onsets = []; let last = -Infinity;
for (let f = 30; f < frames; f++) {
  let prev = 0; for (let j = f - 10; j < f; j++) prev = Math.max(prev, fp[j]);
  if (fp[f] > 10 ** (-50 / 20) && fp[f] > 3 * prev && f - last > 20) {
    let pk = 0; for (let j = f; j < Math.min(frames, f + 10); j++) pk = Math.max(pk, fp[j]);
    let s = Math.max(0, (f - 4) * F); while (s < (f + 10) * F && Math.abs(hp[s]) < 0.1 * pk) s++;
    onsets.push({ t: s / RATE, peak: pk }); last = f;
  }
}
const ms = v => (v * 1000).toFixed(2);
const rows = cues.map(c => {
  const o = onsets.reduce((b, o) => Math.abs(o.t - c.t) < Math.abs(b.t - c.t) ? o : b, { t: Infinity });
  return { ...c, onset: o.t, err: o.t - c.t };
});
const frame = 1 / log.fps;
console.log(`audio stream: ${stream}`);
console.log(`cues ${cues.length}, detected onsets ${onsets.length}`);
for (const r of rows) console.log(`  ${r.kind.padEnd(8)} event ${r.t.toFixed(4)} s  onset ${Number.isFinite(r.onset) ? r.onset.toFixed(4) : 'none'} s  error ${ms(r.err)} ms ${Math.abs(r.err) <= frame ? 'ok' : 'FAIL'}`);
const clicks = rows.filter(r => r.kind === 'click' || r.kind === 'release');
const worst = k => Math.max(0, ...rows.filter(r => k.includes(r.kind)).map(r => Math.abs(r.err)));
console.log(`worst click/release error ${ms(worst(['click', 'release']))} ms, keys ${ms(worst(['key', 'key-return']))} ms, scroll ${ms(worst(['scroll']))} ms (1 frame = ${ms(frame)} ms)`);
const matched = new Set(rows.map(r => r.onset));
const extra = onsets.filter(o => !matched.has(o.t));
console.log(`onsets with no cue: ${extra.length ? extra.map(o => o.t.toFixed(3)).join(', ') : 'none'}`);
console.log(`clicks within 1 frame: ${clicks.filter(r => Math.abs(r.err) <= frame).length}/${clicks.length}`);

const { err: r128 } = await run(['-hide_banner', '-nostats', '-i', video, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], 'ignore');
const sum = r128.slice(r128.lastIndexOf('Summary:'));
console.log(`integrated ${sum.match(/I:\s+(-?[\d.]+) LUFS/)?.[1]} LUFS, LRA ${sum.match(/LRA:\s+(-?[\d.]+) LU/)?.[1]} LU, true peak ${sum.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1]} dBTP`);
let sp = 0; for (const v of st) sp = Math.max(sp, Math.abs(v));
console.log(`decoded sample peak ${(20 * Math.log10(sp)).toFixed(2)} dBFS (per channel), clipped samples ${st.filter(v => Math.abs(v) >= 1).length}`);

if (png) {
  const W = 2400, H = 720, img = Buffer.alloc(W * H * 3, 255), wave = [20, 470], speedLane = [560, 700];
  const px = (X, Y, [r, g, b]) => { if (X < 0 || Y < 0 || X >= W || Y >= H) return; const i = (Y * W + X) * 3; img[i] = r; img[i + 1] = g; img[i + 2] = b; };
  const vline = (X, y0, y1, c) => { for (let Y = y0; Y <= y1; Y++) px(X, Y, c); };
  const dur = x.length / RATE, tx = t => Math.round(t / dur * (W - 1));
  // Second grid.
  for (let s = 0; s <= dur; s++) vline(tx(s), 0, H - 1, [232, 232, 232]);
  const mid = (wave[0] + wave[1]) / 2, half = (wave[1] - wave[0]) / 2;
  for (let X = 0; X < W; X++) {
    const a = Math.floor(X / W * x.length), b = Math.floor((X + 1) / W * x.length);
    let lo = 0, hi = 0; for (let i = a; i < b; i++) { lo = Math.min(lo, x[i]); hi = Math.max(hi, x[i]); }
    vline(X, Math.round(mid - hi * half), Math.round(mid - lo * half), [90, 90, 90]);
  }
  for (let X = 0; X < W; X++) px(X, Math.round(mid), [170, 170, 170]);
  const colours = { click: [220, 30, 30], release: [240, 140, 0], key: [30, 90, 230], scroll: [20, 160, 60], 'key-return': [140, 180, 245] };
  for (const c of cues) for (let d = 0; d < 2; d++) vline(tx(c.t) + d, 0, wave[1] + 20, colours[c.kind]);
  for (const o of onsets) for (let d = -1; d <= 1; d++) vline(tx(o.t) + d, wave[1] + 30, wave[1] + 60, [0, 0, 0]);
  // Camera speed: zoom rate (octaves/s) plus pan speed (widths/s), per frame.
  const tr = log.track, speed = tr.map((b, i) => i ? Math.abs(Math.log2(b.cz / tr[i - 1].cz)) * log.fps + Math.hypot(b.cx - tr[i - 1].cx, b.cy - tr[i - 1].cy) * b.cz / log.layout.W * log.fps : 0);
  const top = Math.max(...speed, 1e-6);
  for (let X = 0; X < W; X++) { const v = speed[Math.min(speed.length - 1, Math.floor(X / W * speed.length))] / top; vline(X, Math.round(speedLane[1] - v * (speedLane[1] - speedLane[0])), speedLane[1], [120, 80, 200]); }
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let Y = 0; Y < H; Y++) { raw[Y * (W * 3 + 1)] = 0; img.copy(raw, Y * (W * 3 + 1) + 1, Y * W * 3, (Y + 1) * W * 3); }
  const crc = buf => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  await writeFile(png, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  console.log(`waveform ${png}`);
}
