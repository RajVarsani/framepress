// Stills and contact sheets: one frame of a capture rendered on several backdrops, tiled with
// labels, so a person or an agent can compare looks before a full render.
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createStudio } from '../studio.mjs';

// One JPEG frame of screen.mov at t seconds, at most w pixels wide.
export async function captureFrame(dir, ffmpeg, t, w = 2880) {
  const proc = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', resolve(dir, 'screen.mov'), '-frames:v', '1', '-an',
    '-vf', `scale='min(${w},iw)':-2:flags=lanczos`, '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '2', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const chunks = []; for await (const c of proc.stdout) chunks.push(c);
  if (!chunks.length) throw Error(`No frame at ${t}s in screen.mov`);
  return Buffer.concat(chunks);
}

// The frame composited on one backdrop with the camera at rest. Returns a JPEG buffer.
export async function renderStill(browser, take, jpeg) {
  const studio = await createStudio(browser, take);
  try {
    const { W, H } = studio.layout;
    return Buffer.from(await studio.render(jpeg.toString('base64'), { subs: [{ cam: { x: W / 2, y: H / 2, z: 1 } }] }), 'base64');
  } finally { await studio.close(); }
}

// tiles: [{ image: jpeg Buffer, title, note }]. Writes a PNG grid `cols` wide, each tile `tile` px.
export async function contactSheet(browser, tiles, out, { cols = 4, tile = 640, title = '' } = {}) {
  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#141414;color:#eee;font:500 15px/1.3 ui-monospace,"SF Mono",Menlo,monospace;padding:20px}
h1{font-size:16px;font-weight:600;margin:0 0 14px;color:#bbb}
.g{display:grid;grid-template-columns:repeat(${cols},${tile}px);gap:16px 14px}
img{width:${tile}px;display:block;border-radius:4px}
b{display:block;margin-top:7px;font-size:16px;color:#fff}i{font-style:normal;color:#8d8d8d;font-size:13px}
</style>${title ? `<h1>${esc(title)}</h1>` : ''}<div class="g">${tiles.map(t => `<div><img src="data:image/jpeg;base64,${t.image.toString('base64')}"><b>${esc(t.title)}</b><i>${esc(t.note ?? '')}</i></div>`).join('')}</div>`;
  const page = await browser.newPage({ viewport: { width: cols * tile + (cols - 1) * 14 + 40, height: 800 }, deviceScaleFactor: 1 });
  try {
    await page.setContent(html);
    await page.evaluate(() => Promise.all([...document.images].map(i => i.decode())));
    await writeFile(out, await page.screenshot({ type: 'png', fullPage: true }));
  } finally { await page.close(); }
}

export const readJson = async p => JSON.parse(await readFile(p, 'utf8'));
