// Takes: a short script of steps whose camera cues can wait on what the page shows.
// Runs inside the frame-stepped clock, so a cue that waits on state starts on the
// exact frame the state first appears.
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const seconds = s => { const m = /^([\d.]+)(ms|s)$/.exec(s); if (!m) throw Error(`Expected a duration like 0.6s, got "${s}"`); return m[2] === 'ms' ? m[1] / 1000 : Number(m[1]); };

export async function parseTake(file) {
  const text = await readFile(file, 'utf8');
  const base = dirname(resolve(file));
  const take = { url: undefined, width: 1280, height: 720, scale: 1, fps: 60, cursor: undefined, output: undefined, backdrop: 'steel', steps: [] };
  text.split('\n').forEach((raw, index) => {
    const line = raw.trim(), n = index + 1;
    if (!line || line.startsWith('# ') || line === '#') return;
    const fail = why => { throw Error(`Line ${n}: ${why}\n  ${line}`); };
    let m;
    if ((m = /^open (\S+)$/.exec(line))) take.url = /^[a-z]+:/.test(m[1]) ? m[1] : pathToFileURL(resolve(base, m[1])).href;
    else if ((m = /^viewport (\d+)x(\d+)(?: scale ([\d.]+))?$/.exec(line))) Object.assign(take, { width: +m[1], height: +m[2], scale: m[3] ? +m[3] : 1 });
    else if ((m = /^fps (\d+)$/.exec(line))) take.fps = +m[1];
    else if ((m = /^cursor (\S+)$/.exec(line))) take.cursor = resolve(base, m[1]);
    else if ((m = /^output (\d+)x(\d+)$/.exec(line))) take.output = [+m[1], +m[2]];
    else if ((m = /^backdrop (steel|none)$/.exec(line))) take.backdrop = m[1];
    else if ((m = /^caption "(.*)"(?: for (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'caption', text: m[1], over: m[2] ? seconds(m[2]) : 1.6 });
    else if ((m = /^camera (?:on (.+?)(?: pad (\d+))?|(wide))(?: over (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'camera', selector: m[1], pad: m[2] ? +m[2] : 24, over: m[4] ? seconds(m[4]) : 0 });
    else if ((m = /^type (\S+) on (.+)$/.exec(line))) take.steps.push({ n, line, kind: 'type', text: m[1], selector: m[2] });
    else if ((m = /^click (.+)$/.exec(line))) take.steps.push({ n, line, kind: 'type', text: null, selector: m[1] });
    else if ((m = /^hold (.+?)(?: for (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'hold', selector: m[1], for: m[2] ? seconds(m[2]) : 0 });
    else if (line === 'release') take.steps.push({ n, line, kind: 'release' });
    else if ((m = /^pause (\S+)$/.exec(line))) take.steps.push({ n, line, kind: 'pause', over: seconds(m[1]) });
    else if ((m = /^wait until (?:js (.+?)|(.+?) reads "(.*)")(?: timeout (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'wait', js: m[1], selector: m[2], reads: m[3], timeout: m[4] ? seconds(m[4]) : 15 });
    else fail('Unknown step. Steps: open, viewport, output, backdrop, fps, cursor, caption, camera on/wide, type ... on, click, hold [for], release, wait until, pause.');
  });
  if (!take.url) throw Error('A take needs an "open <url or path>" line.');
  take.output ??= [take.width, take.height];
  if (take.output.some(v => v % 2 || v < 2 || v > 7680)) throw Error('Output needs even dimensions up to 7680.');
  return take;
}

const smoother = t => t * t * t * (10 + t * (-15 + 6 * t));
const REST_ANGLE = -135 - Math.atan2(120 - 178, (360 - 300) - (360 - 149)) * 180 / Math.PI;
// Camera spring, fitted to public Screen Studio exports: k 55, c 16.4 per second, so
// zeta 1.1 (no overshoot) and settled within 2% after 0.94 s. "over" rescales omega so
// the 2% settle time equals it; omega times that settle time is 6.97 for zeta 1.1.
export const SPRING = { zeta: 1.1, settle: 6.97 };
// Shutter as a fraction of the frame: camera 0.75 (best fit to blurred zoom frames),
// cursor smear 0.4 of its per-frame travel (measured on the same exports).
const MAX_ZOOM = 2, SUB = 16, SHUTTER = 0.75, CURSOR_SHUTTER = 0.4, CURSOR_ZOOM = 1;

export async function createTakeRunner(page, take, studio) {
  const { fps, width, height, steps } = take;
  const L = studio.layout;
  const log = [];
  let index = 0, state = null, done = false;
  const wide = { lz: 0, x: L.W / 2, y: L.H / 2 };
  const cam = { ...wide, vlz: 0, vx: 0, vy: 0 };
  let goal = { ...wide }, omega = SPRING.settle / 0.94;
  let mouse = { x: width * .82, y: height * .9, down: false }, angle = REST_ANGLE, prevX = mouse.x, press = 1;
  let prev = null; const captions = [];
  await page.mouse.move(mouse.x, mouse.y);
  const box = async selector => {
    const b = await page.locator(selector).first().boundingBox({ timeout: 2000 }).catch(() => null);
    if (!b) throw Error(`No visible element for "${selector}"`);
    return b;
  };
  // Fit the padded element to the output, then keep the view inside the window when it fits.
  const shot = async (selector, pad) => {
    if (!selector) return { ...wide };
    const b = await box(selector), p = studio.toComposite(b.x - pad, b.y - pad), w = (b.width + pad * 2) * L.s0, h = (b.height + pad * 2) * L.s0;
    // Screen Studio exports top out at 2x (measured 1.75 to 2.0); deeper zooms read as a crop.
    const z = Math.max(1, Math.min(MAX_ZOOM, L.W / w, L.H / h));
    const clamp = (c, half, lo, hi) => half * 2 <= hi - lo ? Math.min(hi - half, Math.max(lo + half, c)) : Math.min(L.W, Math.max(0, c));
    const x = clamp(p.x + w / 2, L.W / z / 2, L.win.x, L.win.x + L.win.w);
    const y = clamp(p.y + h / 2, L.H / z / 2, L.win.y, L.win.y + L.win.h);
    return { lz: Math.log(z), x: z === 1 ? L.W / 2 : x, y: z === 1 ? L.H / 2 : y };
  };
  const stepCamera = dt => {
    const k = omega * omega, c = 2 * SPRING.zeta * omega;
    for (const a of ['lz', 'x', 'y']) { const v = 'v' + a; cam[v] += (-k * (cam[a] - goal[a]) - c * cam[v]) * dt; cam[a] += cam[v] * dt; }
  };
  // Cursor travel time follows the real distance between targets, like a hand would.
  const travel = (from, to) => Math.max(5, Math.round(fps * (0.14 + Math.hypot(to.x - from.x, to.y - from.y) / 1100)));
  const target = async (selector, text) => {
    const b = text === null ? await box(selector) : await page.locator(selector).filter({ hasText: new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).first().boundingBox();
    if (!b) throw Error(`No "${text}" in ${selector}`);
    return { x: b.x + b.width * .5, y: b.y + b.height * (text === null ? .5 : .55) };
  };
  const moveTo = (to, frames) => ({ from: { ...mouse }, to, frames, bend: (to.x - mouse.x) * .12 });
  const record = (step, frame, extra = {}) => log.push({ line: step.n, step: step.line, frame, ...extra });

  async function begin(step, frame) {
    if (step.kind === 'camera') {
      const to = await shot(step.selector, step.pad);
      const frames = Math.round(step.over * fps);
      record(step, frame, { cameraStart: frame, frames });
      goal = to;
      if (!frames) { Object.assign(cam, to, { vlz: 0, vx: 0, vy: 0 }); return null; }
      omega = SPRING.settle / step.over;
      return { until: frame + frames };
    }
    if (step.kind === 'caption') { record(step, frame); captions.push({ text: step.text, from: frame, to: frame + Math.round(step.over * fps) }); return null; }
    if (step.kind === 'pause') return { until: frame + Math.round(step.over * fps) };
    if (step.kind === 'type') {
      const keys = step.text === null ? [null] : [...step.text];
      record(step, frame);
      return { keys, key: 0, phase: 'aim' };
    }
    if (step.kind === 'hold') { record(step, frame); return { keys: [null], key: 0, phase: 'aim', hold: true, for: Math.round(step.for * fps) }; }
    if (step.kind === 'release') { await page.mouse.up(); mouse.down = false; record(step, frame); return null; }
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


  // Returns true when the step has finished on this frame.
  async function advance(step, s, frame) {
    if (!s) return true;
    // The camera step holds the script for its duration; the spring keeps settling after.
    if (step.kind === 'pause' || step.kind === 'camera') return frame >= s.until;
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
    // type, click and hold: aim, travel, press, release.
    if (s.phase === 'aim') {
      const to = await target(step.selector, s.keys[s.key]);
      Object.assign(s, { phase: 'move', move: moveTo(to, travel(mouse, to)), t: 0 });
    }
    if (s.phase === 'move') {
      const { from, to, frames, bend } = s.move, u = smoother(Math.min(1, ++s.t / frames));
      mouse.x = from.x + (to.x - from.x) * u; mouse.y = from.y + (to.y - from.y) * u - Math.sin(Math.PI * u) * Math.abs(bend);
      await page.mouse.move(mouse.x, mouse.y);
      if (s.t >= frames) Object.assign(s, { phase: 'settle', t: 0 });
      return false;
    }
    if (s.phase === 'settle') { if (++s.t < 2) return false; await page.mouse.down(); mouse.down = true; if (s.hold && !s.for) return true; Object.assign(s, { phase: 'press', t: 0 }); return false; }
    if (s.phase === 'press') {
      if (++s.t < (s.for || 4)) return false;
      await page.mouse.up(); mouse.down = false;
      if (++s.key >= s.keys.length) return true;
      s.phase = 'aim';
      return false;
    }
  }

  return {
    log,
    get done() { return done; },
    // Run the script for one frame, then return the camera and cursor pose to draw.
    async frame(frame) {
      while (!done) {
        const step = steps[index];
        if (!step) { done = true; break; }
        if (!state) state = { s: await begin(step, frame) };
        if (!(await advance(step, state.s, frame))) break;
        // A finished wait hands this same frame to the next step.
        state = null; index++;
      }
      const velocity = (mouse.x - prevX) * fps; prevX = mouse.x;
      angle += (REST_ANGLE + 40 * Math.tanh(velocity / 400) - angle) * .35;
      press += ((mouse.down ? .93 : 1) - press) * .45;
      return pose(frame);
    },
  };

  // Subframes across the shutter interval of this frame; one when nothing moves.
  function pose(frame) {
    const tip = studio.toComposite(mouse.x, mouse.y);
    const now = { tip, angle, press }, before = prev ?? now;
    const cams = [];
    for (let j = 1; j <= SUB; j++) { if (prev) stepCamera(1 / (fps * SUB)); cams.push({ x: cam.x, y: cam.y, z: Math.exp(cam.lz), t: frame - 1 + j / SUB }); }
    prev = now;
    const open = cams.slice(Math.round(SUB * (1 - SHUTTER)));
    const toOut = (c, q) => ({ x: (q.x - c.x) * c.z + L.W / 2, y: (q.y - c.y) * c.z + L.H / 2 });
    const subs = open.map(c => {
      // The cursor smears over less of the frame than the camera does.
      const u = 1 - (frame - c.t) * CURSOR_SHUTTER / SHUTTER, lerp = (a, b) => a + (b - a) * u;
      const q = { x: lerp(before.tip.x, tip.x), y: lerp(before.tip.y, tip.y) }, o = toOut(c, q);
      return { cam: c, cursor: take.cursor && { x: o.x, y: o.y, size: 32 * L.s0 * c.z ** CURSOR_ZOOM, angle: lerp(before.angle, angle), press: lerp(before.press, press) } };
    });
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
