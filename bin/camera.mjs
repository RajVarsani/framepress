// Camera rig shared by web takes and screen recordings: spring camera, auto zoom and pan,
// drawn cursor, press spring and the subframe poses the compositor draws with motion blur.
// Web takes drive it from a script (take.mjs); recordings drive it from events (video.mjs).
//
// Motion is modelled on per-frame tracks of public Screen Studio exports (see the
// Framepress motion notes): the camera only retargets on cues, clicks, or when the
// cursor heads out of a dead zone.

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
export const MAX_ZOOM = 2, SUB = 32, SHUTTER = 1.0, CURSOR_SHUTTER = 0.85;
export const REST_ANGLE = -135 - Math.atan2(120 - 178, (360 - 300) - (360 - 149)) * 180 / Math.PI;

// layout: studio layout. toComposite: source point to composite point. start: first cursor
// position in source points. cursorSize: drawn cursor box at zoom 1 in composite px (null hides it).
// Optional, for recordings: tipAt(t) gives the drawn tip at time t in source points, downAt(t)
// the button state, shapeAt(t) the cursor shape. Without them the tip is the raw path through
// the cursor spring and the press follows raw.down.
export function createRig({ layout: L, fps, toComposite, start, cursorSize, tipAt, downAt, shapeAt, log = [] }) {
  const track = [];
  const wide = { z: 1, x: L.W / 2, y: L.H / 2 };
  // The spring acts on linear scale: one zeta (1.1) fits both zoom in and zoom out there,
  // while log scale would need 1.24 in and 1.01 out (motion notes, svar.py).
  const cam = { ...wide, panX: 0, panY: 0, vz: 0, vx: 0, vy: 0, vpanX: 0, vpanY: 0 };
  let goal = { ...wide, panX: 0, panY: 0 }, omega = SPRING.omegaSettle / SPRING.settle, zeta = SPRING.zeta;
  // Auto camera state. mode: off | wide | in.
  const auto = { mode: 'off', zoom: AUTO.zoom, idle: AUTO.idle, zoomAt: null, panAt: null, lastActive: 0, aim: null };
  // raw: where the real mouse is. drawn: what the viewer sees.
  const raw = { ...start, down: false }, rawPrev = { ...start };
  const drawn = { x: start.x, y: start.y, vx: 0, vy: 0 };
  let angle = REST_ANGLE, press = 1, pressV = 0, prevDrawnX = start.x, lastShape = null;
  const rig = { cam, auto, raw, rawPrev, drawn, wide, log, track, framed: null, get goal() { return goal; } };

  const clampView = rig.clampView = (cx, cy, z) => {
    const clamp = (c, half, lo, hi) => half * 2 <= hi - lo ? Math.min(hi - half, Math.max(lo + half, c)) : (lo + hi) / 2;
    return { x: z <= 1.0001 ? L.W / 2 : clamp(cx, L.W / z / 2, L.win.x, L.win.x + L.win.w), y: z <= 1.0001 ? L.H / 2 : clamp(cy, L.H / z / 2, L.win.y, L.win.y + L.win.h) };
  };
  // One spring for every axis of a move, so the view travels in a straight line.
  const setGoal = rig.setGoal = (to, over, z = SPRING.zeta, omegaSettle = SPRING.omegaSettle) => {
    // Same-zoom retargets contribute only pan. A new zoom retargets the anchor.
    const panning = to.z === goal.z;
    goal = { z: to.z, x: to.x, y: to.y,
      panX: panning ? goal.panX + to.x - goal.x : 0,
      panY: panning ? goal.panY + to.y - goal.y : 0 };
    if (to.rect !== undefined) rig.framed = to.rect;
    omega = omegaSettle / (over ?? SPRING.settle);
    zeta = z;
  };
  // Auto zoom-in aims at the click the cursor is heading for.
  const aimPoint = () => { const r = auto.aim ?? raw; return toComposite(r.x, r.y); };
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
  // Pan only when the cursor heads out of the dead zone; land it at FOLLOW.land.
  const follow = to => {
    const z = goal.z;
    if (z < 1.05) return false;
    // A scripted shot frames its element on purpose; targets inside it never pan.
    const f = rig.framed;
    if (f && to.x >= f.x && to.x <= f.x + f.width && to.y >= f.y && to.y <= f.y + f.height) return false;
    const p = toComposite(to.x, to.y), hw = L.W / z / 2, hh = L.H / z / 2;
    const ox = (p.x - goal.x) / hw, oy = (p.y - goal.y) / hh;
    if (Math.abs(ox) <= FOLLOW.trigger && Math.abs(oy) <= FOLLOW.trigger) return false;
    const nx = Math.abs(ox) > FOLLOW.trigger ? p.x - Math.sign(ox) * FOLLOW.land * hw : goal.x;
    const ny = Math.abs(oy) > FOLLOW.trigger ? p.y - Math.sign(oy) * FOLLOW.land * hh : goal.y;
    setGoal({ z: goal.z, ...clampView(nx, ny, z), rect: null });
    return true;
  };
  // The cursor sets off for a click at `to` on this frame. Returns true when a follow pan fired.
  rig.aim = (to, frame) => {
    if (auto.mode !== 'off') {
      auto.aim = to;
      if (auto.mode === 'wide' && auto.zoomAt === null) auto.zoomAt = frame + Math.round(AUTO.lead * fps);
      else if (auto.mode === 'in') auto.panAt = frame + Math.round(AUTO.lead * fps);
      return false;
    }
    return follow(to);
  };
  rig.startAuto = (zoom, idle, frame) => Object.assign(auto, { mode: goal.z > 1.05 ? 'in' : 'wide', zoom: Math.min(MAX_ZOOM, zoom), idle, lastActive: frame });

  const isDown = t => downAt ? downAt(t) : raw.down;
  const stepPhysics = (dt, rx, ry, t) => {
    for (const a of ['z', 'x', 'y', 'panX', 'panY']) {
      const k = omega * omega, c = 2 * zeta * omega, v = 'v' + a;
      cam[v] += (-k * (cam[a] - goal[a]) - c * cam[v]) * dt; cam[a] += cam[v] * dt;
    }
    if (tipAt) {
      const p = tipAt(t);
      drawn.vx = (p.x - drawn.x) / dt; drawn.vy = (p.y - drawn.y) / dt; drawn.x = p.x; drawn.y = p.y;
    } else {
      const kc = CURSOR.omega ** 2, cc = 2 * CURSOR.zeta * CURSOR.omega;
      drawn.vx += (-kc * (drawn.x - rx) - cc * drawn.vx) * dt; drawn.x += drawn.vx * dt;
      drawn.vy += (-kc * (drawn.y - ry) - cc * drawn.vy) * dt; drawn.y += drawn.vy * dt;
    }
    const kp = PRESS.omega ** 2, cp = 2 * PRESS.omega;
    pressV += (-kp * (press - (isDown(t) ? PRESS.depth : 1)) - cp * pressV) * dt; press += pressV * dt;
  };

  // Zoom in when a click's travel has run for the lead time; zoom out after an idle pause.
  // active: extra activity this frame that moves no cursor (typing, scrolling).
  rig.autoCamera = (frame, active = false) => {
    if (auto.mode === 'off') return;
    if (active || raw.down || raw.x !== rawPrev.x || raw.y !== rawPrev.y || Math.hypot(drawn.vx, drawn.vy) > 30) auto.lastActive = frame;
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
  };

  // Integrate SUB subframes across this frame; draw the ones inside the shutter.
  // Each sub carries t, its time within the frame (0 is the previous frame, 1 this one).
  rig.pose = (frame, caption) => {
    const states = [];
    for (let j = 1; j <= SUB; j++) {
      const u = j / SUB, t = (frame - 1 + u) / fps;
      if (frame > 0) stepPhysics(1 / (fps * SUB), rawPrev.x + (raw.x - rawPrev.x) * u, rawPrev.y + (raw.y - rawPrev.y) * u, t);
      else if (tipAt) { const p = tipAt(0); Object.assign(drawn, { x: p.x, y: p.y }); }
      else Object.assign(drawn, { x: raw.x, y: raw.y });
      states.push({ cam: { x: cam.x, y: cam.y, z: cam.z, panX: cam.panX, panY: cam.panY }, tip: { x: drawn.x, y: drawn.y }, press, t: u });
    }
    const vx = (drawn.x - prevDrawnX) * fps; prevDrawnX = drawn.x;
    const shape = shapeAt?.(frame / fps);
    // Only the arrow banks with velocity; hand and I-beam stay upright and the arrow
    // comes back at its resting angle instead of swinging in from upright.
    const bank = REST_ANGLE + 40 * Math.tanh(vx / 400), upright = shape && shape !== 'arrow';
    if (upright) angle = 0;
    else if (lastShape && lastShape !== 'arrow') angle = bank;
    else angle += (bank - angle) * .35;
    lastShape = shape;
    const at = t => { const f = Math.min(SUB - 1, Math.max(0, t * SUB - 1)), i = Math.floor(f), w = f - i, a = states[i], b = states[Math.min(SUB - 1, i + 1)];
      return { x: a.tip.x + (b.tip.x - a.tip.x) * w, y: a.tip.y + (b.tip.y - a.tip.y) * w, press: a.press + (b.press - a.press) * w }; };
    const open = states.slice(Math.round(SUB * (1 - SHUTTER)));
    const toOut = (c, q) => ({ x: (q.x - c.x) * c.z + L.W / 2, y: (q.y - c.y) * c.z + L.H / 2 });
    const subs = open.map(st => {
      // The cursor smears over less of the frame than the camera does.
      const ct = 1 - (1 - st.t) * CURSOR_SHUTTER / SHUTTER, q = at(ct), tip = toComposite(q.x, q.y), o = toOut(st.cam, tip);
      const cursor = cursorSize && { x: o.x, y: o.y, size: cursorSize * st.cam.z, angle, press: q.press };
      if (cursor && shape) cursor.shape = shape;
      return shapeAt ? { cam: st.cam, cursor, t: st.t } : { cam: st.cam, cursor };
    });
    const last = states.at(-1);
    track.push({ f: frame, rx: +raw.x.toFixed(2), ry: +raw.y.toFixed(2), dx: +last.tip.x.toFixed(3), dy: +last.tip.y.toFixed(3), down: (downAt ? downAt(frame / fps) : raw.down) ? 1 : 0, press: +last.press.toFixed(4),
      cz: +last.cam.z.toFixed(5), cx: +last.cam.x.toFixed(3), cy: +last.cam.y.toFixed(3) });
    const a = subs[0], z = subs.at(-1);
    const moved = Math.hypot(a.cam.x - z.cam.x, a.cam.y - z.cam.y) * z.cam.z + Math.abs(a.cam.z - z.cam.z) * L.W / 2 + (a.cursor && z.cursor ? Math.hypot(a.cursor.x - z.cursor.x, a.cursor.y - z.cursor.y) : 0);
    return { subs: moved > 0.35 ? subs : [z], caption };
  };
  return rig;
}
