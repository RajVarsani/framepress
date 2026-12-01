#!/usr/bin/env node
// Synthetic screen recording in the native recorder's format, for testing studio-video
// without a Mac capture: screen.mov (no cursor), meta.json and events.jsonl.
// node examples/synthetic-desktop/make.mjs <out dir> [--window]
// --window: a window capture of the Finder-like window only, as `framepress-capture --window`
// writes it: no wallpaper, menu bar or dock, transparent corners (black once encoded), event
// coordinates from the window's top left, meta.source "window" and a window.jsonl frame log.
// Scenario: select a file, drag it onto a sidebar folder, click the search field and type,
// scroll the file grid, rest on a toolbar button, then idle.
import { chromium } from 'playwright-core';
import ffmpeg from 'ffmpeg-static';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const WINDOW = process.argv.includes('--window');
const out = resolve(process.argv.slice(2).find(a => !a.startsWith('--')) ?? (WINDOW ? 'synthetic-window-capture' : 'synthetic-capture'));
const RADIUS = 10;
const FPS = 60, SCALE = 2, W = 1440, H = 900, TYPED = 'report';
let seed = 7;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const minJerk = u => u <= 0 ? 0 : u >= 1 ? 1 : u * u * u * (10 + u * (-15 + 6 * u));

await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let encoder;
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: SCALE });
  await page.goto(pathToFileURL(fileURLToPath(new URL('desktop.html', import.meta.url))).href);
  await page.evaluate(() => document.fonts.ready);
  if (WINDOW) await page.addStyleTag({ content: `body{background:#000}#menubar,#dock,.deskicon{display:none}#win{box-shadow:none;border-radius:${RADIUS}px}` });
  const win = await page.locator('#win').evaluate(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const off = WINDOW ? win : { x: 0, y: 0, w: W, h: H };
  const rect = sel => page.locator(sel).first().evaluate(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const [invoice, archive, search, share, content] = await Promise.all(['[data-name="Invoice-Oct.pdf"] .doc', '#archive', '#search', '#share', '#content'].map(rect));
  const shape = (x, y, down) => {
    const hit = r => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    return down ? 'arrow' : hit(search) ? 'ibeam' : hit(share) ? 'pointer' : 'arrow';
  };

  const events = [];
  let pos = { x: 1236, y: 806 }, down = false;
  const push = (t, type, extra = {}) => events.push({ t: +t.toFixed(4), type, x: +pos.x.toFixed(2), y: +pos.y.toFixed(2), button: ['down', 'up', 'drag'].includes(type) ? 'left' : null, dx: 0, dy: 0, cursor: shape(pos.x, pos.y, type === 'drag'), ...extra });
  // A human move: minimum jerk with a slight bow, a small overshoot corrected at the end and
  // hand tremor, sampled near 120 Hz with uneven timing.
  const move = (t0, to, dur) => {
    const from = { ...pos }, dx = to.x - from.x, dy = to.y - from.y, d = Math.hypot(dx, dy);
    const bow = d * (0.03 + rand() * 0.03) * (dx >= 0 ? -1 : 1), over = 0.02 + rand() * 0.02;
    let t = t0, n1 = 0, n2 = 0;
    while (t < t0 + dur) {
      t += 1 / 120 * (0.85 + rand() * 0.3);
      const u = Math.min(1, (t - t0) / dur), e = minJerk(u) * (1 + over * Math.sin(Math.PI * Math.min(1, u * 1.15)));
      n1 = n1 * .8 + (rand() - .5) * .5; n2 = n2 * .8 + (rand() - .5) * .5;
      const tremor = Math.sin(Math.PI * u);
      pos = { x: from.x + dx * e - dy / d * bow * Math.sin(Math.PI * u) + n1 * tremor, y: from.y + dy * e + dx / d * bow * Math.sin(Math.PI * u) + n2 * tremor };
      push(Math.min(t, t0 + dur), down ? 'drag' : 'move');
    }
    pos = { ...to }; push(t0 + dur, down ? 'drag' : 'move');
    return t0 + dur;
  };
  const click = (t, hold = 0.1) => { down = true; push(t, 'down'); down = false; push(t + hold, 'up'); return t + hold; };
  const at = (r, fx = .5, fy = .5) => ({ x: r.x + r.w * fx, y: r.y + r.h * fy });

  push(0, 'move');
  let t = move(0.6, at(invoice, .46, .55), 0.78);
  t = click(t + 0.13, 0.11);
  // Press again and drag the file onto the Archive folder.
  down = true; push(t + 0.45, 'down');
  t = move(t + 0.55, at(archive, .45, .5), 1.0);
  down = false; push(t + 0.18, 'up'); t += 0.18;
  t = move(t + 0.35, at(search, .55, .5), 0.85);
  t = click(t + 0.12, 0.1);
  for (const gap of [0.24, 0.13, 0.09, 0.16, 0.11, 0.1]) { t += gap; push(t, 'key'); }
  t = move(t + 0.45, at(content, .5, .45), 0.62);
  // Two-finger scroll with momentum: deltas in points, positive scrolls the content down.
  for (let i = 0, s = t + 0.15; i < 48; i++) { const dy = 14 * Math.exp(-i / 12) * (i < 4 ? (i + 1) / 4 : 1); push(s + i / 60, 'scroll', { dy: +dy.toFixed(2) }); t = s + i / 60; }
  t = move(t + 0.4, at(share, .5, .5), 0.7);
  const duration = Math.ceil((t + 1.8) * FPS) / FPS;
  events.sort((a, b) => a.t - b.t);

  await page.evaluate(([e, typed]) => { window.EVENTS = e; window.TYPED = typed; }, [events, TYPED]);
  const frames = Math.round(duration * FPS);
  encoder = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', 'pipe:0', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', resolve(out, 'screen.mov')], { stdio: ['pipe', 'ignore', 'inherit'] });
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i < frames; i++) {
    await page.evaluate(s => window.renderAt(s), i / FPS);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 93, ...(WINDOW && { clip: { x: win.x, y: win.y, width: win.w, height: win.h, scale: 1 } }) });
    if (!encoder.stdin.write(Buffer.from(data, 'base64'))) await once(encoder.stdin, 'drain');
    if (i % 60 === 0) process.stdout.write(`\r  frame ${i}/${frames}`);
  }
  encoder.stdin.end(); await once(encoder, 'close');
  // Page coordinates drive the UI; the capture's events are relative to its source.
  const shifted = events.map(e => ({ ...e, x: +(e.x - off.x).toFixed(2), y: +(e.y - off.y).toFixed(2) }));
  await writeFile(resolve(out, 'events.jsonl'), shifted.map(e => JSON.stringify(e)).join('\n') + '\n');
  const meta = { version: 1, fps: FPS, width_px: off.w * SCALE, height_px: off.h * SCALE, scale: SCALE, display_points: { w: off.w, h: off.h }, origin_points: { x: off.x, y: off.y }, started_at: new Date().toISOString(), cursor_hidden: true, duration_s: frames / FPS,
    ...(WINDOW ? { source: 'window', window: { id: 0, title: 'Projects', bundle_id: 'com.apple.finder', app: 'Finder' }, corner_radius_points: RADIUS, corner_radius_source: 'synthetic' } : { source: 'display' }) };
  await writeFile(resolve(out, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  if (WINDOW) await writeFile(resolve(out, 'window.jsonl'), JSON.stringify({ t: 0, x: win.x, y: win.y, w: win.w, h: win.h }) + '\n');
  console.log(`\n  ${out}: ${frames} frames, ${events.length} events`);
} finally { encoder?.kill(); await browser.close(); }
