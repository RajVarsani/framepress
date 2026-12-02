#!/usr/bin/env node
// Measures every preset as auto sees it and writes bin/backdrops/stats.json: brightness,
// chroma, dominant hues and texture busyness of the backdrop around a 16:9 window, sampled
// at the same 192 px width the capture analysis uses. Run after adding or changing presets.
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { ffmpegPath } from '../bin/ffmpeg.mjs';
import { BACKDROPS } from '../bin/backdrops/presets.mjs';
import { measure } from '../bin/backdrops/auto.mjs';
import { renderStill } from '../bin/backdrops/sheet.mjs';

const ffmpeg = ffmpegPath();
const pipe = async (args, input) => {
  const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['pipe', 'pipe', 'inherit'] });
  p.stdin.end(input ?? Buffer.alloc(0)); const c = []; for await (const x of p.stdout) c.push(x); return Buffer.concat(c);
};
const black = await pipe(['-f', 'lavfi', '-i', 'color=black:s=160x90', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1']);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const stats = {};
try {
  for (const name of Object.keys(BACKDROPS)) {
    const jpeg = await renderStill(browser, { output: [1920, 1080], width: 160, height: 90, backdrop: name, pad: 0.14, fit: null }, black);
    const rgb = await pipe(['-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0', '-vf', 'scale=192:108:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], jpeg);
    // Skip the window: 14% padding of the short side leaves an inner rect from 7.9% x, 14% y.
    const m = measure([rgb], 192, 108, { skip: [0.075, 0.135] });
    stats[name] = { lum: m.lum, chroma: m.chroma, hues: m.hues, busy: m.busy };
    console.log(name.padEnd(20), JSON.stringify(stats[name]));
  }
} finally { await browser.close(); }
await writeFile(fileURLToPath(new URL('../bin/backdrops/stats.json', import.meta.url)), JSON.stringify(stats, null, 1) + '\n');
