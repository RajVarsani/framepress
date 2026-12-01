// Sound for recordings: every sound is synthesized here from the event log and the camera
// track, sample by sample, so its onset sits exactly on the event time. No samples are
// bundled. 48 kHz stereo float, normalized to an integrated loudness (ITU-R BS.1770 gating)
// with a lookahead limiter under a sample peak ceiling.
//
// clicks: a press is a short bright transient (a few damped modes of a plastic shell plus a
//   band of noise) on a small low thump; a release is the same, quieter, higher and shorter.
//   Drag start and drop are a press and a release, so they get the same.
// keys: a softer, lower tap (body mode plus a duller noise band) with a quiet key return
//   60 to 90 ms later. Each key gets its own level, pitch and decay.
// scroll: a tiny detent tick every SCROLL.step points of scroll travel, very quiet.
// whoosh: band-passed noise whose level and centre follow camera speed (zoom rate and pan
//   speed), low enough to feel rather than hear.
// music: optional. 'pad' synthesizes a soft chord bed; any other value is a file decoded
//   with ffmpeg, looped to length, faded and kept under the effects.
import ffmpegPath from 'ffmpeg-static';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

export const RATE = 48000;
// Levels in dB before normalization, relative to each other. Clicks lead; keys sit under
// them; scroll and whoosh are texture. The mix then goes to LOUDNESS.target.
export const LEVELS = { click: 0, release: -7, key: -7, keyReturn: -19, scroll: -27, whoosh: -24, music: -8 };
export const LOUDNESS = { target: -18, ceiling: -1.5, maxReduction: 6, lookahead: 0.002, release: 0.02 };
export const SCROLL = { step: 28 };

// Seeded random numbers so a render is repeatable.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
const db = x => 10 ** (x / 20);

// One RBJ biquad, run in place over a mono buffer.
function biquad(buf, type, f, q) {
  const w = 2 * Math.PI * f / RATE, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; }
  else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i], y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y; buf[i] = y;
  }
  return buf;
}

// A short percussive voice: damped sine modes plus an enveloped noise band, then a gentle
// high-pass. Starts at full level within 0.25 ms, so the onset is the event time.
function voice(r, { modes, noise, thump, len }) {
  const n = Math.round(len * RATE), out = new Float32Array(n);
  for (const [f, decay, amp] of modes) {
    const ph = r() * 2 * Math.PI;
    for (let i = 0; i < n; i++) out[i] += amp * Math.sin(2 * Math.PI * f * i / RATE + ph) * Math.exp(-i / RATE / decay);
  }
  if (noise) {
    const nb = new Float32Array(n);
    for (let i = 0; i < n; i++) nb[i] = (r() * 2 - 1) * Math.exp(-i / RATE / noise.decay);
    biquad(nb, 'bp', noise.f, noise.q);
    for (let i = 0; i < n; i++) out[i] += noise.amp * nb[i];
  }
  if (thump) for (let i = 0; i < n; i++) out[i] += thump.amp * Math.sin(2 * Math.PI * thump.f * i / RATE) * Math.exp(-i / RATE / thump.decay);
  const att = Math.round(0.00025 * RATE);
  for (let i = 0; i < att; i++) out[i] *= i / att;
  // Fade the last third to zero so the voice never ends on a step (an audible tick).
  const fade = Math.round(n / 3);
  for (let i = 0; i < fade; i++) out[n - 1 - i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / fade);
  biquad(out, 'hp', 90, 0.7);
  let peak = 0; for (const x of out) peak = Math.max(peak, Math.abs(x));
  for (let i = 0; i < n; i++) out[i] /= peak || 1;
  return out;
}

const vary = (r, x, spread) => x * (1 + (r() * 2 - 1) * spread);

export function clickVoice(r, release = false) {
  const p = vary(r, release ? 1.12 : 1, 0.05), d = vary(r, release ? 0.7 : 1, 0.15);
  return voice(r, {
    len: 0.1,
    modes: [[1180 * p, 0.016 * d, 0.32], [2150 * p, 0.009 * d, 0.6], [3420 * p, 0.0055 * d, 0.45], [5600 * p, 0.0028 * d, 0.3], [7900 * p, 0.0012 * d, 0.15]],
    noise: { f: 4200 * p, q: 1.2, decay: 0.0022 * d, amp: 2.2 },
    thump: { f: vary(r, release ? 260 : 190, 0.08), decay: 0.02 * d, amp: release ? 0.25 : 0.5 },
  });
}

export function keyVoice(r, ret = false) {
  const p = vary(r, ret ? 1.3 : 1, 0.09), d = vary(r, 1, 0.2);
  return voice(r, {
    len: 0.1,
    modes: [[620 * p, 0.012 * d, 0.5], [1450 * p, 0.007 * d, 0.45], [2700 * p, 0.0035 * d, 0.25]],
    noise: { f: 1900 * p, q: 0.9, decay: 0.004 * d, amp: 1.6 },
    thump: { f: vary(r, 140, 0.1), decay: 0.014 * d, amp: 0.25 },
  });
}

export function tickVoice(r) {
  return voice(r, { len: 0.02, modes: [[vary(r, 4800, 0.06), 0.0009, 0.6]], noise: { f: 6500, q: 1.5, decay: 0.0006, amp: 1.2 } });
}

// Mix a mono voice into stereo at sample s with gain g and pan -1..1 (equal power).
function place(L, R, v, s, g, pan) {
  const a = (pan + 1) * Math.PI / 4, gl = g * Math.cos(a) * Math.SQRT2, gr = g * Math.sin(a) * Math.SQRT2;
  for (let i = 0; i < v.length && s + i < L.length; i++) if (s + i >= 0) { L[s + i] += v[i] * gl; R[s + i] += v[i] * gr; }
}

// The sound events a render plays, from loaded (trim-shifted) events. Times in seconds.
export function soundCues(events, duration, width = null) {
  const cues = [], pan = x => width ? Math.max(-1, Math.min(1, (x / width) * 2 - 1)) * 0.25 : 0;
  let travel = 0;
  for (const e of events) {
    if (!(e.t >= 0 && e.t < duration)) continue;
    if (e.type === 'down') cues.push({ t: e.t, kind: 'click', pan: pan(e.x) });
    else if (e.type === 'up') cues.push({ t: e.t, kind: 'release', pan: pan(e.x) });
    else if (e.type === 'key') cues.push({ t: e.t, kind: 'key', pan: pan(e.x) * 0.5 });
    else if (e.type === 'scroll') {
      travel += Math.hypot(e.dx ?? 0, e.dy ?? 0);
      if (travel >= SCROLL.step) { travel %= SCROLL.step; cues.push({ t: e.t, kind: 'scroll', pan: pan(e.x) }); }
    }
  }
  return cues;
}

// Camera speed per frame from the rig track: zoom rate in octaves per second plus pan speed
// in output widths per second, smoothed. Returns a per-sample envelope 0..1.
export function cameraSpeed(track, fps, W, n) {
  const sp = new Float32Array(track.length);
  for (let i = 1; i < track.length; i++) {
    const a = track[i - 1], b = track[i];
    const zr = Math.abs(Math.log2(b.cz / a.cz)) * fps;
    const pr = Math.hypot(b.cx - a.cx, b.cy - a.cy) * b.cz / W * fps;
    sp[i] = zr + pr;
  }
  const env = new Float32Array(n);
  for (let s = 0; s < n; s++) {
    const f = s / RATE * fps, i = Math.min(sp.length - 1, Math.floor(f)), w = f - i;
    env[s] = sp[i] + ((sp[Math.min(sp.length - 1, i + 1)] ?? 0) - sp[i]) * w;
  }
  // One-pole smoothing (about 40 ms) so the noise swells rather than steps.
  const k = 1 - Math.exp(-1 / (0.04 * RATE));
  for (let s = 1; s < n; s++) env[s] = env[s - 1] + (env[s] - env[s - 1]) * k;
  // A full zoom in moves about 1.5 octaves/s at peak; saturate softly.
  for (let s = 0; s < n; s++) env[s] = Math.tanh(env[s] / 1.6);
  return env;
}

function whoosh(L, R, env, r, g) {
  const n = env.length, nb = new Float32Array(n);
  // Brown-ish noise (leaky integral of white) is softer than white.
  let b = 0; for (let i = 0; i < n; i++) { b = 0.985 * b + (r() * 2 - 1) * 0.15; nb[i] = b; }
  // Band-pass whose centre follows speed: 260 Hz when slow up to about 1.1 kHz at full speed.
  const out = new Float32Array(n);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) {
    const f = 260 + 850 * env[i], w = 2 * Math.PI * f / RATE, c = Math.cos(w), al = Math.sin(w) / (2 * 0.8), a0 = 1 + al;
    const y = (al * nb[i] - al * x2 + 2 * c * y1 - (1 - al) * y2) / a0;
    x2 = x1; x1 = nb[i]; y2 = y1; y1 = y; out[i] = y;
  }
  let rms = 0; for (let i = 0; i < n; i++) rms += out[i] * out[i]; rms = Math.sqrt(rms / n) || 1;
  for (let i = 0; i < n; i++) {
    const e = env[i] ** 1.4, v = out[i] / rms * 0.25 * e * g;
    L[i] += v; R[i] += v * 0.92;
  }
}

// A soft procedural bed: slow chord changes of detuned sines through a gentle low-pass.
function pad(n, r) {
  const L = new Float32Array(n), R = new Float32Array(n);
  const chords = [[220, 277.18, 329.63, 415.3], [196, 246.94, 293.66, 369.99], [174.61, 220, 261.63, 329.63], [196, 246.94, 293.66, 392]];
  const bar = 4 * RATE;
  for (let c = 0; c * bar < n; c++) {
    const notes = chords[c % chords.length];
    for (const f0 of notes) for (const det of [-0.0025, 0.0025]) {
      const f = f0 * (1 + det), ph = r() * 2 * Math.PI, start = c * bar - RATE, end = Math.min(n, (c + 1) * bar + RATE);
      for (let s = Math.max(0, start); s < end; s++) {
        const u = (s - start) / (end - start), env = Math.sin(Math.PI * u) ** 2;
        const v = Math.sin(2 * Math.PI * f * s / RATE + ph) * env * 0.08;
        if (det < 0) L[s] += v; else R[s] += v;
      }
    }
  }
  return [biquad(L, 'lp', 1800, 0.7), biquad(R, 'lp', 1800, 0.7)];
}

async function decodeMusic(file, n, ffmpeg) {
  const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '2', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const chunks = []; for await (const c of p.stdout) chunks.push(c);
  const code = await new Promise(res => p.once('close', res));
  if (code !== 0) throw Error(`Could not decode music file ${file}`);
  const buf = Buffer.concat(chunks), f = new Float32Array(buf.buffer, buf.byteOffset, buf.length >> 2), m = f.length >> 1;
  if (!m) throw Error(`Music file ${file} has no audio`);
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let s = 0; s < n; s++) { L[s] = f[2 * (s % m)]; R[s] = f[2 * (s % m) + 1]; }
  return [L, R];
}

// Integrated loudness, ITU-R BS.1770-4: K-weighting, 400 ms blocks with 75% overlap,
// absolute gate -70 LUFS and relative gate -10 LU. 48 kHz coefficients.
export function loudness(L, R) {
  const k = ch => {
    const y = new Float32Array(ch.length);
    const run = (src, dst, b, a) => { let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < src.length; i++) { const x = src[i], o = b[0] * x + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2; x2 = x1; x1 = x; y2 = y1; y1 = o; dst[i] = o; } };
    run(ch, y, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]);
    run(y, y, [1, -2, 1], [1, -1.99004745483398, 0.99007225036621]);
    return y;
  };
  const a = k(L), b = k(R), blk = 0.4 * RATE, hop = 0.1 * RATE, ms = [];
  for (let s = 0; s + blk <= a.length; s += hop) { let e = 0; for (let i = s; i < s + blk; i++) e += a[i] * a[i] + b[i] * b[i]; ms.push(e / blk); }
  const lufs = e => -0.691 + 10 * Math.log10(e);
  const abs = ms.filter(e => lufs(e) > -70); if (!abs.length) return -Infinity;
  const rel = lufs(abs.reduce((x, y) => x + y, 0) / abs.length) - 10;
  const g = abs.filter(e => lufs(e) > rel);
  return lufs(g.reduce((x, y) => x + y, 0) / g.length);
}

// Lookahead peak limiter: gain follows the minimum needed over the lookahead window and
// releases exponentially. Output never exceeds the ceiling.
function limit(L, R, ceiling) {
  const n = L.length, la = Math.round(LOUDNESS.lookahead * RATE), rel = Math.exp(-1 / (LOUDNESS.release * RATE)), c = db(ceiling);
  const need = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = Math.max(Math.abs(L[i]), Math.abs(R[i])); need[i] = p > c ? c / p : 1; }
  // Running minimum over the next `la` samples (simple, la is small).
  const gmin = new Float32Array(n);
  for (let i = 0; i < n; i++) { let m = 1; for (let j = i; j < Math.min(n, i + la + 1); j++) m = Math.min(m, need[j]); gmin[i] = m; }
  let g = 1, most = 1;
  for (let i = 0; i < n; i++) {
    g = gmin[i] < g ? gmin[i] : Math.min(gmin[i], 1 - (1 - g) * rel);
    most = Math.min(most, g); L[i] *= g; R[i] *= g;
  }
  return -20 * Math.log10(most);
}

// Build the soundtrack. events: loaded (trim-shifted) events. track: rig.track (per frame
// camera). opts: { clicks, keys, scroll, whoosh } gains (1 default, 0 mutes) and music.
export async function soundtrack({ events, duration, frames, fps, track, W, width, opts, ffmpeg = ffmpegPath, seed = 1 }) {
  const n = Math.round(frames / fps * RATE), L = new Float32Array(n), R = new Float32Array(n), r = rng(seed);
  const cues = soundCues(events, duration, width), returns = [];
  for (const c of cues) {
    const s = Math.round(c.t * RATE), hum = db((r() * 2 - 1) * (c.kind === 'key' ? 2.5 : 1.2));
    if (c.kind === 'click' && opts.clicks) place(L, R, clickVoice(r), s, db(LEVELS.click) * opts.clicks * hum, c.pan);
    if (c.kind === 'release' && opts.clicks) place(L, R, clickVoice(r, true), s, db(LEVELS.release) * opts.clicks * hum, c.pan);
    if (c.kind === 'key' && opts.keys) {
      place(L, R, keyVoice(r), s, db(LEVELS.key) * opts.keys * hum, c.pan);
      const back = s + Math.round((0.06 + r() * 0.03) * RATE);
      place(L, R, keyVoice(r, true), back, db(LEVELS.keyReturn) * opts.keys * hum, c.pan);
      returns.push({ t: back / RATE, kind: 'key-return', pan: c.pan });
    }
    if (c.kind === 'scroll' && opts.scroll) place(L, R, tickVoice(r), s, db(LEVELS.scroll) * opts.scroll * hum, c.pan);
  }
  if (opts.whoosh && track?.length) whoosh(L, R, cameraSpeed(track, fps, W, n), r, db(LEVELS.whoosh) * opts.whoosh);
  if (opts.music) {
    const [mL, mR] = opts.music === 'pad' ? pad(n, r) : await decodeMusic(opts.music, n, ffmpeg);
    let rms = 0; for (let i = 0; i < n; i++) rms += mL[i] * mL[i] + mR[i] * mR[i]; rms = Math.sqrt(rms / (2 * n)) || 1;
    const fin = 0.5 * RATE, fout = 1.0 * RATE, g = db(LEVELS.music) * (opts.musicLevel ?? 1) / rms * 0.25;
    for (let i = 0; i < n; i++) { const f = Math.min(1, i / fin, (n - i) / fout); L[i] += mL[i] * g * f; R[i] += mR[i] * g * f; }
  }
  // Normalize: gain to the target, but never ask the limiter for more than maxReduction.
  const before = loudness(L, R);
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  let gain = 0, reduction = 0, measured = -Infinity;
  if (Number.isFinite(before)) {
    gain = LOUDNESS.target - before;
    const headroom = LOUDNESS.ceiling + LOUDNESS.maxReduction - 20 * Math.log10(peak);
    gain = Math.min(gain, headroom);
    const g = db(gain); for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
    reduction = limit(L, R, LOUDNESS.ceiling);
    measured = loudness(L, R);
  }
  let out = 0; for (let i = 0; i < n; i++) out = Math.max(out, Math.abs(L[i]), Math.abs(R[i]));
  return { L, R, cues: [...cues, ...returns].sort((a, b) => a.t - b.t), stats: { lufs: +measured.toFixed(2), peak_dbfs: +(20 * Math.log10(out || 1e-9)).toFixed(2), gain_db: +gain.toFixed(2), limiter_db: +reduction.toFixed(2) } };
}

// 32-bit float stereo WAV.
export async function writeWav(path, L, R) {
  const n = L.length, data = Buffer.alloc(n * 8), h = Buffer.alloc(44);
  for (let i = 0; i < n; i++) { data.writeFloatLE(L[i], i * 8); data.writeFloatLE(R[i], i * 8 + 4); }
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 8, 28); h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  await writeFile(path, Buffer.concat([h, data]));
}
