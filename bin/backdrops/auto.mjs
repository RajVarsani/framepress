// Automatic backdrop choice. Samples frames from a capture, measures what the window looks
// like (brightness at its edge, dominant hues, saturation, how busy it is, dark mode), then
// scores every preset against measured backdrop stats (stats.json) and picks the best.
// Deterministic: the same capture, energy and seed always give the same pick.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { BACKDROPS } from './presets.mjs';
import { seedOf } from './grain.mjs';

export const ENERGIES = ['calm', 'medium', 'loud'];

// sRGB bytes to OKLab.
const lin = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
export function oklab(r, g, b) {
  r = lin(r); g = lin(g); b = lin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
const hueOf = (a, b) => (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
const hueDist = (x, y) => { const d = Math.abs(x - y) % 360; return d > 180 ? 360 - d : d; };
export const hueName = h => h == null ? 'neutral' : ['pink', 'red', 'orange', 'yellow', 'lime', 'green', 'teal', 'cyan', 'blue', 'violet', 'purple', 'magenta'][Math.floor(((h + 15) % 360) / 30)];

// Stats of one or more RGB images (Uint8 rgb24, w x h). ring: the outer fraction counted as
// the window edge; skip: a centred rect (fractions) to ignore, for backdrop measurements.
export function measure(images, w, h, { ring = 0.06, skip = null } = {}) {
  let n = 0, L = 0, C = 0, edgeL = 0, edgeN = 0, colorful = 0, grad = 0, gradN = 0;
  const Ls = [], hist = new Float64Array(36);
  const rw = Math.max(1, Math.round(w * ring)), rh = Math.max(1, Math.round(h * ring));
  for (const px of images) {
    const Lrow = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3, [l, a, b] = oklab(px[i], px[i + 1], px[i + 2]);
      Lrow[y * w + x] = l;
      if (skip && x > w * skip[0] && x < w * (1 - skip[0]) && y > h * skip[1] && y < h * (1 - skip[1])) continue;
      const c = Math.hypot(a, b);
      n++; L += l; C += c; Ls.push(l);
      if (c > 0.05) { colorful++; hist[Math.floor(hueOf(a, b) / 10)] += c; }
      if (!skip && (x < rw || y < rh || x >= w - rw || y >= h - rh)) { edgeL += l; edgeN++; }
    }
    for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) {
      if (skip && x > w * skip[0] && x < w * (1 - skip[0]) && y > h * skip[1] && y < h * (1 - skip[1])) continue;
      const i = y * w + x; grad += Math.abs(Lrow[i] - Lrow[i - 1]) + Math.abs(Lrow[i] - Lrow[i - w]); gradN++;
    }
  }
  Ls.sort((a, b) => a - b);
  // Dominant hues: the two strongest 30 degree windows of the chroma-weighted histogram.
  const win = i => [-1, 0, 1].reduce((s, d) => s + hist[(i + d + 36) % 36], 0);
  const peaks = [...hist.keys()].map(i => [i, win(i)]).sort((a, b) => b[1] - a[1]);
  const total = hist.reduce((s, v) => s + v, 0), hues = [];
  for (const [i, v] of peaks) { if (!total || v < total * 0.2 || hues.some(h => hueDist(h, i * 10 + 5) < 40)) continue; hues.push(i * 10 + 5); if (hues.length === 2) break; }
  return {
    lum: +(L / n).toFixed(3), median: +Ls[Ls.length >> 1].toFixed(3), edge: edgeN ? +(edgeL / edgeN).toFixed(3) : undefined,
    chroma: +(C / n).toFixed(3), colorful: +(colorful / n).toFixed(3), hues, busy: +(grad / gradN).toFixed(4),
  };
}

// Pull `count` evenly spaced frames from a capture's screen.mov at width w.
export async function sampleCapture(dir, ffmpeg, { count = 12, w = 192, trim = [0, Infinity] } = {}) {
  const meta = JSON.parse(await readFile(resolve(dir, 'meta.json'), 'utf8'));
  const a = trim[0], dur = Math.max(0.1, Math.min(trim[1], meta.duration_s) - a);
  const h = 2 * Math.round(w * meta.height_px / meta.width_px / 2);
  const proc = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...(a ? ['-ss', String(a)] : []), '-i', resolve(dir, 'screen.mov'), '-t', String(dur), '-an',
    '-vf', `fps=${(count / dur).toFixed(4)},scale=${w}:${h}:flags=area`, '-frames:v', String(count), '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const chunks = []; for await (const c of proc.stdout) chunks.push(c);
  const buf = Buffer.concat(chunks), size = w * h * 3, images = [];
  for (let o = 0; o + size <= buf.length; o += size) images.push(buf.subarray(o, o + size));
  if (!images.length) throw Error('Could not sample frames from screen.mov');
  return { images, w, h };
}

// Content analysis: brightness, edge brightness, colour, busyness, dark mode.
export async function analyzeCapture(dir, ffmpeg, opts = {}) {
  const { images, w, h } = await sampleCapture(dir, ffmpeg, opts);
  const m = measure(images, w, h);
  // Busy on a 0..1 scale: a sparse UI sits near 0.02 mean gradient, a dense page near 0.08.
  const busy = Math.min(1, Math.max(0, (m.busy - 0.015) / 0.065));
  return { ...m, frames: images.length, busyness: +busy.toFixed(2), dark: m.median < 0.5 };
}

let statsCache;
export async function backdropStats() {
  statsCache ??= JSON.parse(await readFile(fileURLToPath(new URL('./stats.json', import.meta.url)), 'utf8').catch(() => '{}'));
  return statsCache;
}
// Fallback for a preset without measured stats: its declared colours, background weighted.
function declaredStats(p) {
  const cols = ['bg', 'a', 'b', 'c'].filter(k => p[k]).map(k => p[k]);
  const lab = cols.map(hex => oklab(...[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))));
  const w = lab.map((_, i) => i ? 0.5 / lab.length : 1), sw = w.reduce((a, b) => a + b, 0);
  const [L, A, B] = [0, 1, 2].map(j => lab.reduce((s, c, i) => s + c[j] * w[i], 0) / sw);
  const C = Math.hypot(A, B);
  return { lum: L, chroma: C, hues: C > 0.04 ? [hueOf(A, B)] : [], busy: 0.02 };
}

// Score every eligible preset; highest wins. Returns the pick, its reasons and the ranking.
export function rankBackdrops(content, stats, { energy, seed = 1 } = {}) {
  const target = energy ?? (content.busyness > 0.6 ? 'calm' : content.busyness > 0.3 ? 'medium' : 'loud');
  const edge = content.edge ?? content.lum;
  const contentHue = content.colorful > 0.03 ? content.hues[0] : null;
  const rows = [];
  for (const [name, p] of Object.entries(BACKDROPS)) {
    if (p.auto === false) continue;
    const s = stats[name] ?? declaredStats(p);
    // Luminance contrast against the window edge carries the most weight.
    const dL = Math.abs(s.lum - edge), sL = 3 * Math.min(1, Math.max(0, (dL - 0.1) / 0.35));
    // Hue: opposed to the content's main hue is good, the same hue is bad. Against a neutral
    // UI a colourful backdrop gives the window something to sit on.
    let sH = 0, dh = null;
    if (contentHue != null && s.chroma > 0.04 && s.hues.length) {
      dh = Math.min(...s.hues.map(h => hueDist(h, contentHue)));
      sH = dh < 35 ? -1.2 : 1.2 * Math.min(1, (dh - 35) / 110);
    } else if (contentHue == null) sH = Math.min(0.8, s.chroma * 6);
    const e = ENERGIES.indexOf(p.energy), t = ENERGIES.indexOf(target);
    const sE = e === t ? 1.2 : Math.abs(e - t) === 1 ? 0.3 : -0.9;
    // Busy content wants a quiet backdrop texture.
    const sB = -Math.min(1, s.busy / 0.08) * content.busyness * 0.8;
    const dark = content.dark && s.lum < 0.3 ? -0.6 : 0;
    const jitter = (seedOf(`${seed}:${name}`) / 997) * 0.3;
    const score = sL + sH + sE + sB + dark + (p.weight ?? 0) + jitter;
    rows.push({ name, score: +score.toFixed(3), family: p.family, energy: p.energy, lum: s.lum, dL: +dL.toFixed(2), dh, hues: s.hues });
  }
  rows.sort((a, b) => b.score - a.score);
  const best = rows[0];
  const reason = `auto look: ${best.name} (${best.family}, ${best.energy}). Window edge L ${edge.toFixed(2)}, backdrop L ${best.lum.toFixed(2)} (contrast ${best.dL}); `
    + `content ${contentHue == null ? 'neutral' : `${hueName(contentHue)} ${Math.round(contentHue)}°`}${best.dh == null ? '' : `, backdrop ${hueName(best.hues[0])} (${Math.round(best.dh)}° apart)`}; `
    + `${content.dark ? 'dark' : 'light'} UI, busyness ${content.busyness} so ${energy ? `energy ${target} (asked)` : `energy ${target}`}; seed ${seed}. `
    + `Next: ${rows.slice(1, 4).map(r => r.name).join(', ')}.`;
  return { name: best.name, target, reason, ranked: rows };
}

// Up to n candidates for a preview sheet: the ranking, at most two per family.
export function candidates(ranked, n) {
  const out = [], per = {};
  for (const r of ranked) { if ((per[r.family] ?? 0) >= 2) continue; per[r.family] = (per[r.family] ?? 0) + 1; out.push(r); if (out.length === n) break; }
  return out;
}
