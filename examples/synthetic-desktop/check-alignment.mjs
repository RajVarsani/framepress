#!/usr/bin/env node
// Cursor alignment check for a `studio-video --probe --log` render: the cursor is drawn as a
// red dot on its hotspot, so the dot's centroid in each press frame should sit on the
// press point projected through that frame's cameras (the log's probes).
// node check-alignment.mjs <probe.mp4> <probe.json> [tolerance px]
import ffmpeg from 'ffmpeg-static';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [video, logFile, tol = '2'] = process.argv.slice(2);
const log = JSON.parse(readFileSync(logFile, 'utf8'));
const { W, H } = log.layout;
let worst = 0;
for (const p of log.probes) {
  const rgb = execFileSync(ffmpeg, ['-v', 'error', '-i', video, '-vf', `select=eq(n\\,${p.frame})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: W * H * 4 });
  // Redness-weighted centroid within 40 px of the expected point. The threshold keeps pure probe
  // red and drops UI reds such as the PDF badge (#e5534b, margin 146).
  let sx = 0, sy = 0, sw = 0;
  for (let y = Math.max(0, Math.floor(p.y - 40)); y < Math.min(H, p.y + 40); y++) for (let x = Math.max(0, Math.floor(p.x - 40)); x < Math.min(W, p.x + 40); x++) {
    const i = (y * W + x) * 3, w = Math.max(0, rgb[i] - Math.max(rgb[i + 1], rgb[i + 2]) - 170);
    sx += (x + .5) * w; sy += (y + .5) * w; sw += w;
  }
  const d = sw ? Math.hypot(sx / sw - p.x, sy / sw - p.y) : Infinity;
  worst = Math.max(worst, d);
  console.log(`f${String(p.frame).padStart(4)} ${p.kind.padEnd(4)} t=${p.t.toFixed(3)}s expected (${p.x.toFixed(2)}, ${p.y.toFixed(2)}) dot (${(sx / sw).toFixed(2)}, ${(sy / sw).toFixed(2)}) error ${d.toFixed(2)} px`);
}
console.log(`worst ${worst.toFixed(2)} px, tolerance ${tol} px: ${worst <= Number(tol) ? 'PASS' : 'FAIL'}`);
process.exitCode = worst <= Number(tol) ? 0 : 1;
