// Takes: a short script of steps whose camera cues can wait on what the page shows.
// Runs inside the frame-stepped clock, so a cue that waits on state starts on the
// exact frame the state first appears.
//
// Motion is modelled on per-frame tracks of public Screen Studio exports (see the
// Framepress motion notes): the real mouse follows a human raw path, the drawn cursor
// is that path through a spring, and the camera only retargets on script cues or when
// the cursor heads out of a dead zone.
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKDROPS, CORNERS, DEFAULT_BACKDROP, PARALLAX } from './studio.mjs';

const seconds = s => { const m = /^([\d.]+)(ms|s)$/.exec(s); if (!m) throw Error(`Expected a duration like 0.6s, got "${s}"`); return m[2] === 'ms' ? m[1] / 1000 : Number(m[1]); };

export async function parseTake(file) {
  const text = await readFile(file, 'utf8');
  const base = dirname(resolve(file));
  const take = { url: undefined, width: 1280, height: 720, scale: 1, fps: 60, cursor: undefined, output: undefined, backdrop: DEFAULT_BACKDROP, fit: null, style: null, seed: 1, steps: [] };
  text.split('\n').forEach((raw, index) => {
    const line = raw.trim(), n = index + 1;
    if (!line || line.startsWith('# ') || line === '#') return;
    const fail = why => { throw Error(`Line ${n}: ${why}\n  ${line}`); };
    let m;
    if ((m = /^open (\S+)$/.exec(line))) take.url = /^[a-z]+:/.test(m[1]) ? m[1] : pathToFileURL(resolve(base, m[1])).href;
    else if ((m = /^viewport (\d+)x(\d+)(?: scale ([\d.]+))?$/.exec(line))) Object.assign(take, { width: +m[1], height: +m[2], scale: m[3] ? +m[3] : 1 });
    else if ((m = /^fps (\d+)$/.exec(line))) take.fps = +m[1];
    else if ((m = /^seed (\d+)$/.exec(line))) take.seed = +m[1];
    else if ((m = /^cursor (\S+)$/.exec(line))) take.cursor = resolve(base, m[1]);
    else if ((m = /^output (\d+)x(\d+)$/.exec(line))) take.output = [+m[1], +m[2]];
    else if ((m = /^backdrop (\S+)$/.exec(line)) && (m[1] === 'none' || m[1] in BACKDROPS || /^#[0-9a-fA-F]{6}$/.test(m[1]))) take.backdrop = m[1];
    else if (line.startsWith('backdrop ')) fail(`Unknown backdrop. Use none, #rrggbb or one of: ${Object.keys(BACKDROPS).join(', ')}.`);
    // The window shows only this element plus padding, so the app fills the window.
    else if ((m = /^style "(.*)"$/.exec(line))) take.style = (take.style ?? '') + m[1];
    else if (line === 'parallax off') take.parallax = null;
    else if ((m = /^parallax (?:zoom )?([\d.]+)(?: pan ([\d.]+))?$/.exec(line))) take.parallax = { ...PARALLAX, zoom: +m[1], pan: m[2] === undefined ? PARALLAX.pan : +m[2] };
    else if (line.startsWith('parallax')) fail(`Use parallax off, or parallax <zoom ratio> [pan <factor>], e.g. parallax ${PARALLAX.zoom}.`);
    else if ((m = /^corner (\S+)$/.exec(line))) { if (!(m[1] in CORNERS)) fail(`Unknown corner. Use one of: ${Object.keys(CORNERS).join(', ')}.`); take.corner = m[1]; }
    else if ((m = /^fit (.+?)(?: pad (\d+))?$/.exec(line))) take.fit = { selector: m[1], pad: m[2] ? +m[2] : 12 };
    else if ((m = /^caption "(.*)"(?: for (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'caption', text: m[1], over: m[2] ? seconds(m[2]) : 1.6 });
    // Auto camera: clicks zoom in toward the cursor, the camera follows the cursor while
    // zoomed and pulls back after an idle pause. Scripted camera cues still work alongside.
    else if ((m = /^camera auto(?: zoom ([\d.]+))?(?: idle (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'auto', zoom: m[1] ? +m[1] : AUTO.zoom, idle: m[2] ? seconds(m[2]) : AUTO.idle });
    else if ((m = /^camera (?:on (.+?)(?: pad (\d+))?|(wide))(?: over (\S+))?(?: after (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'camera', selector: m[1], pad: m[2] ? +m[2] : 24, over: m[4] ? seconds(m[4]) : null, after: m[5] ? seconds(m[5]) : 0 });
    else if ((m = /^type (\S+) on (.+)$/.exec(line))) take.steps.push({ n, line, kind: 'type', text: m[1], selector: m[2] });
    else if ((m = /^click (.+)$/.exec(line))) take.steps.push({ n, line, kind: 'type', text: null, selector: m[1] });
    else if ((m = /^hold (.+?)(?: at ([\d.]+))?(?: for (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'hold', selector: m[1], at: m[2] ? +m[2] : null, for: m[3] ? seconds(m[3]) : 0 });
    else if (line === 'release') take.steps.push({ n, line, kind: 'release' });
    else if ((m = /^pause (\S+)$/.exec(line))) take.steps.push({ n, line, kind: 'pause', over: seconds(m[1]) });
    else if ((m = /^wait until (?:js (.+?)|(.+?) reads "(.*)")(?: timeout (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'wait', js: m[1], selector: m[2], reads: m[3], timeout: m[4] ? seconds(m[4]) : 15 });
    else fail('Unknown step. Steps: open, viewport, fit, output, backdrop, parallax, corner, fps, seed, cursor, style, caption, camera on A [+ B] [pad] [over] [after], camera auto [zoom Z] [idle S], type ... on, click, hold [at] [for], release, wait until, pause.');
  });
  if (!take.url) throw Error('A take needs an "open <url or path>" line.');
  take.output ??= [take.width, take.height];
  if (take.output.some(v => v % 2 || v < 2 || v > 7680)) throw Error('Output needs even dimensions up to 7680.');
  return take;
}

// Measured on Screen Studio exports (motion notes, Nov 29):
// Camera: one spring for zoom in, zoom out and pans; k 53.5 to 55.9, zeta 1.09 to 1.11,
// 10 to 90% in 533 ms, within 2% at 0.94 s. omega times the 2% settle time is 6.97.
export const SPRING = { zeta: 1.1, settle: 0.94, omegaSettle: 6.97 };
// Cursor: raw minimum-jerk move, then a spring. hrje omega 9.7 zeta 0.84; hero-rec 13.7, 0.93.
export const CURSOR = { omega: 13, zeta: 0.9, arc: 0.025, fittsA: 0, fittsB: 0.24, jitter: 0.1, tipTolerance: 2 };
// Press: Screen Studio shrinks over about 200 ms and recovers over 170 ms. Depth stays at
// Raj's approved 0.93. omega 16 (critically damped) gives 10 to 90% in about 210 ms.
export const PRESS = { depth: 0.93, omega: 16, hold: 0.16 };
// Follow: no continuous follow; pan only when the cursor heads past 0.65 of the half-view,
// landing it at 0.3 (measured trigger 0.6 to 0.7, landing 0.2 to 0.4).
export const FOLLOW = { trigger: 0.65, land: 0.3 };
// Auto camera (Screen Studio style, camera-follow notes Nov 30): zoom starts 0.2 s after the
// cursor sets off for a click (measured 0.12 to 0.25 s), held zoom 1.75 to 2x, zoom out 0.45 s
// after the last action (measured 0.44 s). While zoomed the camera does not chase the cursor:
// it holds still while the click target sits inside a per-axis box of `zone` of the half-view
// (cursor seen up to 0.63 to 0.68 per axis with the camera still). A target outside the box
// gets one straight pan, `lead` after the cursor sets off (measured 0.24 s), moving only the
// axes that need it and landing the target `land` of the half-view from centre (measured
// 0.26 to 0.42). Pans are one critically damped spring on all axes (fits zeta 0.87 to 1.0,
// 2% settle 0.82 to 0.88 s; paths straight within 0.3% of the chord), so they never curve.
export const AUTO = { zoom: 1.9, idle: 0.45, lead: 0.2, zone: 0.65, land: 0.3, panZeta: 1.0, panSettle: 0.85 };
// Motion blur: 32 subframes across a full-frame shutter so pans smear visibly at feed size.
const MAX_ZOOM = 2, SUB = 32, SHUTTER = 1.0, CURSOR_SHUTTER = 0.85;
const REST_ANGLE = -135 - Math.atan2(120 - 178, (360 - 300) - (360 - 149)) * 180 / Math.PI;
const minJerk = u => u <= 0 ? 0 : u >= 1 ? 1 : u * u * u * (10 + u * (-15 + 6 * u));
const mulberry32 = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

export async function createTakeRunner(page, take, studio) {
  const { fps, steps } = take;
  const L = studio.layout;
  const rand = mulberry32(take.seed * 9973 + 7);
  const jit = (v, f = CURSOR.jitter) => v * (1 + (rand() * 2 - 1) * f);
  const log = [], track = [];
  let index = 0, state = null, done = false;
  const wide = { z: 1, x: L.W / 2, y: L.H / 2 };
  // The spring acts on linear scale: one zeta (1.1) fits both zoom in and zoom out there,
  // while log scale would need 1.24 in and 1.01 out (motion notes, svar.py).
  const cam = { ...wide, panX: 0, panY: 0, vz: 0, vx: 0, vy: 0, vpanX: 0, vpanY: 0 };
  let goal = { ...wide, panX: 0, panY: 0 }, omega = SPRING.omegaSettle / SPRING.settle, zeta = SPRING.zeta;
  const pendingCams = [];
  // Auto camera state. mode: off | wide | in.
  const auto = { mode: 'off', zoom: AUTO.zoom, idle: AUTO.idle, zoomAt: null, panAt: null, lastActive: 0, aim: null };
  // raw: where the real mouse is. drawn: what the viewer sees, the raw path through a spring.
  const C = take.clip ?? { x: 0, y: 0, width: take.width, height: take.height };
  const start = { x: C.x + C.width * .86, y: C.y + C.height * .93 };
  const raw = { ...start, down: false }, rawPrev = { ...start };
  const drawn = { x: start.x, y: start.y, vx: 0, vy: 0 };
  let angle = REST_ANGLE, press = 1, pressV = 0, prevDrawnX = start.x;
  let subs = [], captions = [];
  await page.mouse.move(raw.x, raw.y);
  const box1 = async selector => {
    const b = await page.locator(selector).first().boundingBox({ timeout: 2000 }).catch(() => null);
    if (!b) throw Error(`No visible element for "${selector}"`);
    return b;
  };
  // "A + B" frames the union of both elements.
  const box = async selector => {
    const bs = await Promise.all(selector.split(' + ').map(s => box1(s.trim())));
    const x = Math.min(...bs.map(b => b.x)), y = Math.min(...bs.map(b => b.y));
    return { x, y, width: Math.max(...bs.map(b => b.x + b.width)) - x, height: Math.max(...bs.map(b => b.y + b.height)) - y };
  };
  let framed = null;
  const clampView = (cx, cy, z) => {
    const clamp = (c, half, lo, hi) => half * 2 <= hi - lo ? Math.min(hi - half, Math.max(lo + half, c)) : (lo + hi) / 2;
    return { x: z <= 1.0001 ? L.W / 2 : clamp(cx, L.W / z / 2, L.win.x, L.win.x + L.win.w), y: z <= 1.0001 ? L.H / 2 : clamp(cy, L.H / z / 2, L.win.y, L.win.y + L.win.h) };
  };
  // Fit the padded element to the output, then keep the view inside the window.
  // Then nudge the zoom in (up to 12%) until no button is sliced by a view edge: edges
  // land in the gaps between rows. Tall pills (height over twice width) cannot be avoided.
  const shot = async (selector, pad) => {
    if (!selector) return { ...wide, rect: null };
    const b = await box(selector), p = studio.toComposite(b.x - pad, b.y - pad), w = (b.width + pad * 2) * L.s0, h = (b.height + pad * 2) * L.s0;
    const z0 = Math.max(1, Math.min(MAX_ZOOM, L.W / w, L.H / h));
    const buttons = (await page.$$eval('button', els => els.map(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })))
      .filter(r => r.h <= r.w * 2).map(r => { const a = studio.toComposite(r.x, r.y); return { x: a.x, y: a.y, w: r.w * L.s0, h: r.h * L.s0 }; });
    const core = { x: studio.toComposite(b.x, b.y).x, y: studio.toComposite(b.x, b.y).y, w: b.width * L.s0, h: b.height * L.s0 };
    const sliced = (z, c) => {
      const vx = c.x - L.W / z / 2, vy = c.y - L.H / z / 2, vw = L.W / z, vh = L.H / z;
      if (core.x < vx - .5 || core.y < vy - .5 || core.x + core.w > vx + vw + .5 || core.y + core.h > vy + vh + .5) return Infinity;
      let worst = 0;
      for (const r of buttons) {
        const ix = Math.max(0, Math.min(r.x + r.w, vx + vw) - Math.max(r.x, vx)), iy = Math.max(0, Math.min(r.y + r.h, vy + vh) - Math.max(r.y, vy));
        const f = ix * iy / (r.w * r.h);
        if (f > .02 && f < .98) worst = Math.max(worst, Math.min(f, 1 - f));
      }
      return worst;
    };
    let best = null;
    for (let z = z0; z <= Math.min(MAX_ZOOM, z0 * 1.12) + 1e-9; z += .0025) {
      const c = clampView(p.x + w / 2, p.y + h / 2, z), cut = sliced(z, c);
      if (!best || cut < best.cut - 1e-6) best = { z, c, cut };
      if (cut === 0) break;
    }
    if (!best || best.cut === Infinity) best = { z: z0, c: clampView(p.x + w / 2, p.y + h / 2, z0), cut: null };
    return { z: best.z, ...best.c, rect: b, cut: best.cut };
  };
  // One spring for every axis of a move, so the view travels in a straight line.
  const setGoal = (to, over, z = SPRING.zeta, omegaSettle = SPRING.omegaSettle) => {
    // Same-zoom retargets contribute only pan. A new zoom retargets the anchor.
    const panning = to.z === goal.z;
    goal = { z: to.z, x: to.x, y: to.y,
      panX: panning ? goal.panX + to.x - goal.x : 0,
      panY: panning ? goal.panY + to.y - goal.y : 0 };
    if (to.rect !== undefined) framed = to.rect;
    omega = omegaSettle / (over ?? SPRING.settle);
    zeta = z;
  };
  // Subframe physics: camera spring, cursor spring on the raw path, press spring.
  // Auto zoom-in aims at the click the cursor is heading for.
  const aimPoint = () => { const r = auto.aim ?? raw; return studio.toComposite(r.x, r.y); };
  // Auto pan: keep the view still unless the target sits outside the box; then shift only
  // the axes that need it so the target lands AUTO.land from centre.
  const autoPan = () => {
    const p = aimPoint(), z = goal.z, hw = L.W / z / 2, hh = L.H / z / 2;
    const ox = (p.x - goal.x) / hw, oy = (p.y - goal.y) / hh;
    if (Math.abs(ox) <= AUTO.zone && Math.abs(oy) <= AUTO.zone) return false;
    const nx = Math.abs(ox) > AUTO.zone ? p.x - Math.sign(ox) * AUTO.land * hw : goal.x;
    const ny = Math.abs(oy) > AUTO.zone ? p.y - Math.sign(oy) * AUTO.land * hh : goal.y;
    const c = clampView(nx, ny, z);
    if (Math.hypot(c.x - goal.x, c.y - goal.y) < 0.5) return false;
    // Critical damping needs omega * settle = 5.83 for the 2% band.
    setGoal({ z, ...c, rect: null }, AUTO.panSettle, AUTO.panZeta, 5.83);
    return true;
  };
  const stepPhysics = (dt, rx, ry) => {
    for (const a of ['z', 'x', 'y', 'panX', 'panY']) {
      const k = omega * omega, c = 2 * zeta * omega, v = 'v' + a;
      cam[v] += (-k * (cam[a] - goal[a]) - c * cam[v]) * dt; cam[a] += cam[v] * dt;
    }
    const kc = CURSOR.omega ** 2, cc = 2 * CURSOR.zeta * CURSOR.omega;
    drawn.vx += (-kc * (drawn.x - rx) - cc * drawn.vx) * dt; drawn.x += drawn.vx * dt;
    drawn.vy += (-kc * (drawn.y - ry) - cc * drawn.vy) * dt; drawn.y += drawn.vy * dt;
    const kp = PRESS.omega ** 2, cp = 2 * PRESS.omega;
    pressV += (-kp * (press - (raw.down ? PRESS.depth : 1)) - cp * pressV) * dt; press += pressV * dt;
  };
  // Fitts-style raw duration: a + b log2(1 + D / W), with a little human variation.
  const rawFrames = (from, to, width) => {
    const d = Math.hypot(to.x - from.x, to.y - from.y);
    if (d < 1) return 0;
    return Math.max(6, Math.round(fps * jit(CURSOR.fittsA + CURSOR.fittsB * Math.log2(1 + d / Math.max(12, width)))));
  };
  const target = async (selector, text, at = null) => {
    const b = text === null ? await box(selector) : await page.locator(selector).filter({ hasText: new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).first().boundingBox();
    if (!b) throw Error(`No "${text}" in ${selector}`);
    // Humans do not hit dead centre: aim within the middle fifth of the target.
    return { x: b.x + b.width * (.5 + (rand() - .5) * .2), y: b.y + b.height * ((at ?? .5) + (rand() - .5) * .2 * Math.min(1, b.width / b.height)), w: Math.min(b.width, b.height) };
  };
    // Pan only when the cursor heads out of the dead zone; land it at FOLLOW.land.
  const follow = to => {
    const z = goal.z;
    if (z < 1.05) return false;
    // A scripted shot frames its element on purpose; targets inside it never pan.
    if (framed && to.x >= framed.x && to.x <= framed.x + framed.width && to.y >= framed.y && to.y <= framed.y + framed.height) return false;
    const p = studio.toComposite(to.x, to.y), hw = L.W / z / 2, hh = L.H / z / 2;
    const ox = (p.x - goal.x) / hw, oy = (p.y - goal.y) / hh;
    if (Math.abs(ox) <= FOLLOW.trigger && Math.abs(oy) <= FOLLOW.trigger) return false;
    const nx = Math.abs(ox) > FOLLOW.trigger ? p.x - Math.sign(ox) * FOLLOW.land * hw : goal.x;
    const ny = Math.abs(oy) > FOLLOW.trigger ? p.y - Math.sign(oy) * FOLLOW.land * hh : goal.y;
    setGoal({ z: goal.z, ...clampView(nx, ny, z), rect: null });
    return true;
  };
  const record = (step, frame, extra = {}) => log.push({ line: step.n, step: step.line, frame, ...extra });
  const planMove = (to, s) => {
    const from = { x: raw.x, y: raw.y }, frames = rawFrames(from, to, to.w);
    // A gentle arc: a hand pivots, so long moves bow slightly; sign follows direction.
    const dx = to.x - from.x, dy = to.y - from.y, d = Math.hypot(dx, dy) || 1;
    const bow = jit(CURSOR.arc, .4) * d * (dx >= 0 ? -1 : 1);
    return { from, to, frames, nx: -dy / d * bow, ny: dx / d * bow, t: 0 };
  };

  async function begin(step, frame) {
    if (step.kind === 'camera') {
      const to = await shot(step.selector, step.pad);
      const at = frame + Math.round(step.after * fps);
      pendingCams.push({ at, to, over: step.over, step });
      if (!step.after) { fireCams(frame); }
      return null;
    }
    if (step.kind === 'auto') { Object.assign(auto, { mode: goal.z > 1.05 ? 'in' : 'wide', zoom: Math.min(MAX_ZOOM, step.zoom), idle: step.idle, lastActive: frame }); record(step, frame); return null; }
    if (step.kind === 'caption') { record(step, frame); captions.push({ text: step.text, from: frame, to: frame + Math.round(step.over * fps) }); return null; }
    if (step.kind === 'pause') return { until: frame + Math.round(step.over * fps) };
    if (step.kind === 'type') { record(step, frame); return { keys: step.text === null ? [null] : [...step.text], key: 0, phase: 'aim' }; }
    if (step.kind === 'hold') { record(step, frame); return { keys: [null], key: 0, phase: 'aim', hold: true, for: Math.round(step.for * fps) }; }
    if (step.kind === 'release') { await page.mouse.up(); raw.down = false; record(step, frame); return null; }
    if (step.kind === 'wait') {
      // An observer stamps the clock independently of the per-frame check, as evidence.
      await page.evaluate(({ selector, reads, js }) => {
        const test = () => js ? !!(0, eval)(js) : document.querySelector(selector)?.textContent.trim() === reads;
        window.__framepressSeen = test() ? performance.now() : null;
        const ob = new MutationObserver(() => { if (window.__framepressSeen === null && test()) { window.__framepressSeen = performance.now(); ob.disconnect(); } });
        ob.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
      }, step);
      return { start: frame };
    }
  }
  function fireCams(frame) {
    for (let i = pendingCams.length - 1; i >= 0; i--) {
      const c = pendingCams[i];
      if (c.at > frame) continue;
      pendingCams.splice(i, 1);
      setGoal(c.to, c.over);
      record(c.step, frame, { cameraStart: frame, zoom: +c.to.z.toFixed(3), sliced: c.to.cut ?? null });
    }
  }

  // Returns true when the step has finished on this frame.
  async function advance(step, s, frame) {
    if (!s) return true;
    if (step.kind === 'pause') return frame >= s.until;
    if (step.kind === 'wait') {
      const met = await page.evaluate(({ selector, reads, js }) => js ? !!(0, eval)(js) : document.querySelector(selector)?.textContent.trim() === reads, step);
      if (met) {
        const seen = await page.evaluate(() => window.__framepressSeen);
        record(step, frame, { waitedFrom: s.start, observedFrame: seen === null ? null : Math.round(seen * fps / 1000) });
        return true;
      }
      if (frame - s.start > step.timeout * fps) throw Error(`Line ${step.n}: condition never became true within ${step.timeout}s\n  ${step.line}`);
      return false;
    }
    // type, click and hold: aim, travel, settle until the drawn tip is on target, press, release.
    if (s.phase === 'aim') {
      const to = await target(step.selector, s.keys[s.key], step.at ?? null);
      s.move = planMove(to, s); s.phase = 'move';
      if (auto.mode !== 'off') {
        auto.aim = to;
        if (auto.mode === 'wide' && auto.zoomAt === null) auto.zoomAt = frame + Math.round(AUTO.lead * fps);
        else if (auto.mode === 'in') auto.panAt = frame + Math.round(AUTO.lead * fps);
      } else if (follow(to)) log.push({ line: step.n, step: `follow pan to ${s.keys[s.key] ?? step.selector}`, frame, cameraStart: frame });
    }
    if (s.phase === 'move') {
      const m = s.move;
      if (m.frames && m.t < m.frames) {
        const u = ++m.t / m.frames, e = minJerk(u), b = Math.sin(Math.PI * e);
        raw.x = m.from.x + (m.to.x - m.from.x) * e + m.nx * b; raw.y = m.from.y + (m.to.y - m.from.y) * e + m.ny * b;
        await page.mouse.move(raw.x, raw.y);
        if (m.t < m.frames) return false;
      }
      raw.x = m.to.x; raw.y = m.to.y; await page.mouse.move(raw.x, raw.y);
      Object.assign(s, { phase: 'settle', t: 0 });
      return false;
    }
    if (s.phase === 'settle') {
      // Raj's rule: the visible tip must be within 2 px of the target before a press.
      s.t++;
      if (Math.hypot(drawn.x - raw.x, drawn.y - raw.y) > CURSOR.tipTolerance && s.t < fps) return false;
      await page.mouse.down(); raw.down = true;
      s.pressedAt = frame;
      if (s.hold && !s.for) return true;
      Object.assign(s, { phase: 'press', t: 0, holdFrames: s.for || Math.max(5, Math.round(fps * jit(PRESS.hold, .2))) });
      return false;
    }
    if (s.phase === 'press') {
      if (++s.t < s.holdFrames) return false;
      await page.mouse.up(); raw.down = false;
      if (++s.key >= s.keys.length) return true;
      s.phase = 'aim';
      return false;
    }
  }

  return {
    log, track,
    get done() { return done; },
    // Run the script for one frame, then return the camera and cursor pose to draw.
    async frame(frame) {
      Object.assign(rawPrev, { x: raw.x, y: raw.y });
      fireCams(frame);
      while (!done) {
        const step = steps[index];
        if (!step) { done = pendingCams.length === 0; break; }
        if (!state) state = { s: await begin(step, frame) };
        if (!(await advance(step, state.s, frame))) break;
        state = null; index++;
      }
      autoCamera(frame);
      return pose(frame);
    },
  };

  // Zoom in when a click's travel has run for the lead time; zoom out after an idle pause.
  function autoCamera(frame) {
    if (auto.mode === 'off') return;
    if (raw.down || raw.x !== rawPrev.x || raw.y !== rawPrev.y || Math.hypot(drawn.vx, drawn.vy) > 30) auto.lastActive = frame;
    if (auto.zoomAt !== null && frame >= auto.zoomAt) {
      auto.zoomAt = null; auto.mode = 'in';
      const f = aimPoint();
      setGoal({ z: auto.zoom, ...clampView(f.x, f.y, auto.zoom), rect: null });
      log.push({ line: 0, step: `auto zoom in ${auto.zoom}x`, frame, cameraStart: frame });
    } else if (auto.mode === 'in' && auto.panAt !== null && frame >= auto.panAt) {
      auto.panAt = null;
      if (autoPan()) log.push({ line: 0, step: 'auto pan', frame, cameraStart: frame, to: { x: +goal.x.toFixed(1), y: +goal.y.toFixed(1) } });
    } else if (auto.mode === 'in' && frame - auto.lastActive >= Math.round(auto.idle * fps)) {
      auto.mode = 'wide'; auto.aim = null; auto.panAt = null;
      setGoal({ ...wide, rect: null });
      log.push({ line: 0, step: 'auto zoom out', frame, cameraStart: frame });
    }
  }

  // Integrate SUB subframes across this frame; draw the ones inside the shutter.
  function pose(frame) {
    const states = [];
    for (let j = 1; j <= SUB; j++) {
      const u = j / SUB;
      if (frame > 0) stepPhysics(1 / (fps * SUB), rawPrev.x + (raw.x - rawPrev.x) * u, rawPrev.y + (raw.y - rawPrev.y) * u);
      else Object.assign(drawn, { x: raw.x, y: raw.y });
      states.push({ cam: { x: cam.x, y: cam.y, z: cam.z, panX: cam.panX, panY: cam.panY }, tip: { x: drawn.x, y: drawn.y }, press, t: u });
    }
    const vx = (drawn.x - prevDrawnX) * fps; prevDrawnX = drawn.x;
    angle += (REST_ANGLE + 40 * Math.tanh(vx / 400) - angle) * .35;
    const at = t => { const f = Math.min(SUB - 1, Math.max(0, t * SUB - 1)), i = Math.floor(f), w = f - i, a = states[i], b = states[Math.min(SUB - 1, i + 1)];
      return { x: a.tip.x + (b.tip.x - a.tip.x) * w, y: a.tip.y + (b.tip.y - a.tip.y) * w, press: a.press + (b.press - a.press) * w }; };
    const open = states.slice(Math.round(SUB * (1 - SHUTTER)));
    const toOut = (c, q) => ({ x: (q.x - c.x) * c.z + L.W / 2, y: (q.y - c.y) * c.z + L.H / 2 });
    subs = open.map(st => {
      // The cursor smears over less of the frame than the camera does (0.4 vs 0.75).
      const ct = 1 - (1 - st.t) * CURSOR_SHUTTER / SHUTTER, q = at(ct), tip = studio.toComposite(q.x, q.y), o = toOut(st.cam, tip);
      return { cam: st.cam, cursor: take.cursor && { x: o.x, y: o.y, size: 32 * L.s0 * st.cam.z, angle, press: q.press } };
    });
    const last = states.at(-1);
    track.push({ f: frame, rx: +raw.x.toFixed(2), ry: +raw.y.toFixed(2), dx: +last.tip.x.toFixed(3), dy: +last.tip.y.toFixed(3), down: raw.down ? 1 : 0, press: +last.press.toFixed(4),
      cz: +last.cam.z.toFixed(5), cx: +last.cam.x.toFixed(3), cy: +last.cam.y.toFixed(3) });
    const a = subs[0], z = subs.at(-1);
    const moved = Math.hypot(a.cam.x - z.cam.x, a.cam.y - z.cam.y) * z.cam.z + Math.abs(a.cam.z - z.cam.z) * L.W / 2 + (a.cursor && z.cursor ? Math.hypot(a.cursor.x - z.cursor.x, a.cursor.y - z.cursor.y) : 0);
    const cap = captions.find(c => frame >= c.from && frame < c.to);
    const caption = cap && { html: captionHtml(cap.text), alpha: Math.min(1, (frame - cap.from) / (0.25 * fps), (cap.to - frame) / (0.35 * fps)) };
    return { subs: moved > 0.35 ? subs : [z], caption };
  }
}

const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
// "Label | text" sets a small label before the line.
const captionHtml = t => { const [l, r] = t.includes(' | ') ? t.split(' | ') : [null, t]; return (l ? `<b>${esc(l)}</b>` : '') + `<span>${esc(r)}</span>`; };
