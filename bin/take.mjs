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
  const take = { url: undefined, width: 1280, height: 720, scale: 1, fps: 60, cursor: undefined, steps: [] };
  text.split('\n').forEach((raw, index) => {
    const line = raw.trim(), n = index + 1;
    if (!line || line.startsWith('# ') || line === '#') return;
    const fail = why => { throw Error(`Line ${n}: ${why}\n  ${line}`); };
    let m;
    if ((m = /^open (\S+)$/.exec(line))) take.url = /^[a-z]+:/.test(m[1]) ? m[1] : pathToFileURL(resolve(base, m[1])).href;
    else if ((m = /^viewport (\d+)x(\d+)(?: scale ([\d.]+))?$/.exec(line))) Object.assign(take, { width: +m[1], height: +m[2], scale: m[3] ? +m[3] : 1 });
    else if ((m = /^fps (\d+)$/.exec(line))) take.fps = +m[1];
    else if ((m = /^cursor (\S+)$/.exec(line))) take.cursor = resolve(base, m[1]);
    else if ((m = /^camera (?:on (.+?)(?: pad (\d+))?|(wide))(?: over (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'camera', selector: m[1], pad: m[2] ? +m[2] : 24, over: m[4] ? seconds(m[4]) : 0 });
    else if ((m = /^type (\S+) on (.+)$/.exec(line))) take.steps.push({ n, line, kind: 'type', text: m[1], selector: m[2] });
    else if ((m = /^click (.+)$/.exec(line))) take.steps.push({ n, line, kind: 'type', text: null, selector: m[1] });
    else if ((m = /^hold (.+?)(?: for (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'hold', selector: m[1], for: m[2] ? seconds(m[2]) : 0 });
    else if (line === 'release') take.steps.push({ n, line, kind: 'release' });
    else if ((m = /^pause (\S+)$/.exec(line))) take.steps.push({ n, line, kind: 'pause', over: seconds(m[1]) });
    else if ((m = /^wait until (?:js (.+?)|(.+?) reads "(.*)")(?: timeout (\S+))?$/.exec(line))) take.steps.push({ n, line, kind: 'wait', js: m[1], selector: m[2], reads: m[3], timeout: m[4] ? seconds(m[4]) : 15 });
    else fail('Unknown step. Steps: open, viewport, fps, cursor, camera on/wide, type ... on, click, hold [for], release, wait until, pause.');
  });
  if (!take.url) throw Error('A take needs an "open <url or path>" line.');
  return take;
}

const smoother = t => t * t * t * (10 + t * (-15 + 6 * t));
const REST_ANGLE = -135 - Math.atan2(120 - 178, (360 - 300) - (360 - 149)) * 180 / Math.PI;

export async function createTakeRunner(page, take) {
  const { fps, width, height, steps } = take;
  const log = [];
  let index = 0, state = null, done = false;
  let camera = { z: 1, x: width / 2, y: height / 2 };
  let mouse = { x: width * .82, y: height * .9, down: false }, angle = REST_ANGLE, prevX = mouse.x;
  if (take.cursor) {
    const png = (await readFile(take.cursor)).toString('base64');
    await page.evaluate(({ png, x, y }) => {
      const size = 32, el = document.createElement('div');
      el.id = 'framepress-cursor';
      el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none';
      el.innerHTML = `<div style="transform-origin:0 0"><img src="data:image/png;base64,${png}" style="position:absolute;left:${-60 / 360 * size}px;top:${-120 / 360 * size}px;width:${size}px;height:${size}px;max-width:none;transform:scaleX(-1);filter:drop-shadow(0 3px 2px #07111f30) drop-shadow(0 9px 8px #07111f1c)"></div>`;
      document.documentElement.append(el);
      const s = document.createElement('style'); s.textContent = '*{cursor:none!important}'; document.head.append(s);
      return el.querySelector('img').decode();
    }, { png, x: mouse.x, y: mouse.y });
  }
  await page.mouse.move(mouse.x, mouse.y);
  const box = async selector => {
    const b = await page.locator(selector).first().boundingBox({ timeout: 2000 }).catch(() => null);
    if (!b) throw Error(`No visible element for "${selector}"`);
    return b;
  };
  const shot = async (selector, pad) => {
    if (!selector) return { z: 1, x: width / 2, y: height / 2 };
    const b = await box(selector);
    return { z: Math.min(width / (b.width + pad * 2), height / (b.height + pad * 2)), x: b.x + b.width / 2, y: b.y + b.height / 2 };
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
      if (!frames) { camera = to; return null; }
      return { from: { ...camera }, to, start: frame, frames };
    }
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
    if (step.kind === 'camera') {
      const t = Math.min(1, (frame - s.start) / s.frames), e = smoother(t);
      camera = { z: s.from.z * (s.to.z / s.from.z) ** e, x: s.from.x + (s.to.x - s.from.x) * e, y: s.from.y + (s.to.y - s.from.y) * e };
      return t >= 1;
    }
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
      const z = camera.z;
      await page.evaluate(({ m, mouse, angle }) => {
        document.documentElement.style.transformOrigin = '0 0';
        document.documentElement.style.transform = `matrix(${m.join(',')})`;
        const c = document.getElementById('framepress-cursor');
        if (c) { c.style.transform = `translate(${mouse.x}px,${mouse.y}px)`; c.firstChild.style.transform = `rotate(${angle}deg) scale(${mouse.down ? .93 : 1})`; }
        window.__framepressSyncAnimations?.();
      }, { m: [z, 0, 0, z, width / 2 - z * camera.x, height / 2 - z * camera.y], mouse, angle });
    },
    // Input and measurement happen in untransformed layout space.
    async afterCapture() { await page.evaluate(() => { document.documentElement.style.transform = 'none'; }); },
  };
}
