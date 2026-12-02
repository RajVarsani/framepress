// Studio look: composites each captured page frame as a window on a backdrop, with a
// spring camera, motion blur from subframes and a drawn cursor. Runs on the GPU in a
// second headless page; the recorded page itself is never transformed.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { BACKDROPS } from './backdrops/presets.mjs';
import { GRAIN_GLSL, seedOf } from './backdrops/grain.mjs';
import { RECIPES_GLSL } from './backdrops/recipes.mjs';
import { MAX_ZOOM } from './camera.mjs';

// Default backdrop when a take names none: Raj picked the cutting mat (Nov 30).
export const DEFAULT_BACKDROP = 'cutting-mat';

// Named backdrops live in backdrops/presets.mjs; `backdrop #rrggbb` is a flat ink.
// mode: 0 brushed steel, 1 flat ink with dot screen, 2 grain, 3 riso, 4 cutting mat,
// 5 river photo, 6 giant 88, 7 pegboard, 8 deep ink, 9 three stop gradient, 10 halftone,
// 11 walnut, 12 sunburst; 13 and up are recipes built from the grain generators.
export { BACKDROPS };
// Built-in cursors on a 360 box (the arrow box is 32 points): a plain arrow for recordings
// without the chrome arrow, a pointing hand and an I-beam. hot is the hotspot in the 0..1 box.
const svgUrl = body => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360" viewBox="0 0 360 360">${body}</svg>`).toString('base64')}`;
const HAND = '<rect x="9" y="1" width="4" height="13" rx="2"/><rect x="13" y="7" width="3.6" height="8" rx="1.8"/><rect x="16.4" y="8" width="3.6" height="8" rx="1.8"/><rect x="19.8" y="9.5" width="3.4" height="8" rx="1.7"/><path d="M9 12 L23.2 12 L23.2 17 Q23.2 23 18 23.5 L13 23.5 Q10 23.5 8 21 L3.5 15.5 Q2.6 13.8 4.3 13.3 Q5.5 13 7 14.5 L9 16.5 Z"/>';
const IBEAM = 'M-26 -100 Q-6 -100 0 -86 Q6 -100 26 -100 M0 -86 L0 86 M-26 100 Q-6 100 0 86 Q6 100 26 100 M-15 0 L15 0';
export const CURSOR_SHAPES = {
  arrow: { url: svgUrl('<path transform="translate(60,40) scale(9)" d="M1 1 L1 23 L6.5 17.5 L10 25.5 L13.5 24 L10 16.5 L17.5 16.5 Z" fill="#000" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>'), hot: [69 / 360, 49 / 360], flip: false },
  pointer: { url: svgUrl(`<g transform="translate(60,30) scale(10)" stroke-linejoin="round"><g fill="#fff" stroke="#fff" stroke-width="2.6">${HAND}</g><g fill="#000" stroke="#000" stroke-width="1.4">${HAND}</g><g fill="#fff">${HAND}</g><path d="M13 10.5V14M16.4 11V14.5M19.8 12V15.5" stroke="#000" stroke-width=".7" stroke-linecap="round"/></g>`), hot: [170 / 360, 40 / 360], flip: false },
  probe: { url: svgUrl('<circle cx="180" cy="180" r="40" fill="#ff0000"/>'), hot: [.5, .5], flip: false },
  ibeam: { url: svgUrl(`<g transform="translate(180,180)" fill="none" stroke-linecap="round"><path d="${IBEAM}" stroke="#fff" stroke-width="20"/><path d="${IBEAM}" stroke="#000" stroke-width="9"/></g>`), hot: [.5, .5], flip: false },
};
const hexRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);

// Window corners. radius is a fraction of frame height. nest: the window corner wraps the
// fitted element's own corner (element radius + fit gap), so the two curves are concentric.
// hug: no visible frame, the window shrinks to the fitted element and takes its radius, so
// the element floats on the backdrop with the shadow under its own shape. squircle: a
// superellipse corner (continuous curvature, like macOS windows) instead of a circular arc.
// nest and hug need a `fit`; without one they fall back to measured.
export const CORNERS = {
  measured: { radius: 0.007 }, // Screen Studio exports: about 5 px at 720p.
  medium: { radius: 0.02 },
  large: { radius: 0.035 },
  concentric: { nest: true },
  frameless: { hug: true },
  squircle: { radius: 0.045, squircle: true },
};

// Window frame proportions as fractions of the output's short side. Screen Studio exports
// measure 10% top and bottom padding; 14% leaves more backdrop around a tall fitted device.
// One soft shadow with sigma 0.035 to 0.048 and drop 0.017 to 0.036 of frame height.
// Shadow layers are [dx, dy, sigma, alpha]; the first is a tight contact shadow.
// corner names the CORNERS entry; a take can override it with `corner <name>`.
// Backdrop zoom and screen-space pan follow the window at the measured fraction.
export const PARALLAX = { zoom: 0.5, pan: 1, over: 1.1 };

export const LOOK = { pad: 0.14, corner: 'measured', shadow: [[0, 0.003, 0.004, 0.22], [0, 0.024, 0.04, 0.55]] };

function cornerFor(take, s0, H) {
  const k = CORNERS[take.corner ?? LOOK.corner] ?? CORNERS.measured, f = take.fit;
  const none = { radius: [0, 0], inset: [0, 0, 0, 0], squircle: 0 };
  if (take.backdrop === 'none') return none;
  // A captured macOS window: its own corner radius in source points, plus half a point so
  // the mask covers the anti-aliased edge the capture left over black.
  if (take.windowRadius) { const r = (take.windowRadius + 0.5) * s0; return { ...none, radius: [r, r], squircle: 0 }; }
  if ((k.nest || k.hug) && f?.radii && f.gap) {
    const [tl, tr, br, bl] = f.radii, top = (tl + tr) / 2, bottom = (br + bl) / 2, g = f.gap;
    if (k.hug) return { ...none, radius: [top * s0, bottom * s0], inset: [g.l, g.t, g.r, g.b].map(v => v * s0) };
    return { ...none, radius: [(top + g.t) * s0, (bottom + g.b) * s0] };
  }
  const r = (k.radius ?? CORNERS.measured.radius) * H;
  return { ...none, radius: [r, r], squircle: k.squircle ? 1 : 0 };
}

export function layoutFor(take) {
  const [W, H] = take.output, C = take.clip ?? { x: 0, y: 0, width: take.width, height: take.height }, aspect = C.width / C.height;
  const pad = take.backdrop === 'none' ? 0 : (take.pad ?? LOOK.pad) * Math.min(W, H);
  let w = W - 2 * pad, h = w / aspect;
  if (h > H - 2 * pad) { h = H - 2 * pad; w = h * aspect; }
  const win = { x: (W - w) / 2, y: (H - h) / 2, w, h };
  return { W, H, win, clip: C, s0: w / C.width, corner: cornerFor(take, w / C.width, H) };
}

const vert = `#version 300 es
in vec2 a; out vec2 v; void main(){ v = a; gl_Position = vec4(a * 2. - 1., 0, 1); }`;

// Bake pass: draws the backdrop once per render into an oversized texture (uBake, uBakeOver
// times the frame, uBgCam.z texels per output pixel). The scene pass pans and zooms over it.
const bakeFrag = `#version 300 es
precision highp float;
uniform vec2 uRes, uBake; uniform float uMode, uDim, uOver, uSeed, uBakeOver; uniform vec3 uBgCam; uniform vec3 uBg, uA, uB, uC; uniform vec4 uP, uQ;
uniform sampler2D uImg; uniform vec2 uImgSize;
out vec4 o;
`+GRAIN_GLSL+`
float h21(vec2 p){ p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
// Brushed stainless: long anisotropic streaks under a soft studio key light.
vec3 backdrop(vec2 q){
  vec2 u = q / uRes.y;
  float ang = -.035; vec2 d = vec2(cos(ang), sin(ang)), n = vec2(-d.y, d.x);
  float al = dot(q, d), ac = dot(q, n);
  float s = (vn(vec2(al * .0035, ac * .75)) - .5) * .55 + (vn(vec2(al * .012, ac * 2.1 + 9.)) - .5) * .35
          + (vn(vec2(al * .0012, ac * .16 + 3.)) - .5) * .5 + (vn(vec2(al * .03, ac * 4.7 + 1.)) - .5) * .18;
  // Two softboxes: a wide warm key at left, a narrow cool strip at right.
  float band = exp(-pow((u.x - .2 + .22 * u.y) / .17, 2.));
  float strip = exp(-pow((u.x - .93 + .1 * u.y) / .045, 2.));
  float fall = 1. - .55 * smoothstep(.15, 1.1, length((u - vec2(.3, .2)) * vec2(1., .75)));
  float lum = (.075 + .42 * band + .22 * strip) * fall;
  lum *= 1. + s * (.16 + .5 * band + .4 * strip);
  vec3 tint = mix(vec3(.80, .86, .95), vec3(1., .95, .86), band);
  return tint * lum;
}
// Flat print colour: one bold ink, a fine dot screen a shade darker, paper grain. No glow.
vec3 flatBackdrop(vec2 q){
  float g = uRes.y * .018; vec2 cell = mod(q, g) - g * .5;
  float dot = 1. - smoothstep(g * .07, g * .07 + 1.2, length(cell));
  vec3 c = uBg * (1. - .10 * dot);
  c *= 1. + (h21(floor(q * .5)) - .5) * .035;
  return c;
}
float fbm(vec2 p){ return .5 * vn(p) + .25 * vn(p * 2.03 + 7.1) + .125 * vn(p * 4.01 + 3.7) + .125 * vn(p * 8.1 + 1.3); }
// Soft lens falloff toward the corners, in output space.
float vignette(vec2 q, float k){ vec2 u = (q - uRes * .5) / uRes.y; return 1. - k * smoothstep(.3, 1., length(u * vec2(1., .82))); }
// 1. One deep ink with a faint top-left lift.
vec3 grainBackdrop(vec2 q){
  vec2 u = q / uRes;
  return uBg * vignette(q, .32) * (1. + .07 * (1. - u.y) - .03 * u.x) * (1. + (fbm(q / uRes.y * 5.) - .5) * .05);
}
// 2. Risograph: two inks multiply on cream paper. Each ink is laid by a stochastic screen
// (coverage against a clumpy threshold), the second plate is a few pixels off register.
float plate(vec2 q, float cov){
  float t = .4 * h21(floor(q / 1.3)) + .6 * vn(q / 1.8);
  return smoothstep(t - .04, t + .04, cov * 1.08 - .04);
}
vec3 risoBackdrop(vec2 q){
  vec2 u = q / uRes.y;
  float w = (fbm(u * 1.4 + 2.) - .5) * .3;
  float k = u.y + .35 * u.x / (uRes.x / uRes.y) + w;
  float ca = 1. - smoothstep(.5, .85, k), cb = smoothstep(.42, .78, k);
  float a = plate(q, ca), b = plate(q + vec2(3.5, -2.5), cb);
  vec3 col = uBg * mix(vec3(1), uA, a) * mix(vec3(1), uB, b);
  return col * (1. + (vn(q / 5.) - .5) * .05);
}
// 3. Cutting mat: 1 cm grid, bold every 5 cm, 45 degree guides, numbered-ruler ticks along the
// top and left edges, knife scores and a slightly mottled rubber surface.
float gridLine(float x, float g, float wpx){ float d = abs(mod(x + g * .5, g) - g * .5); return 1. - smoothstep(wpx * .5, wpx * .5 + 1. / uBgCam.z, d); }
vec3 matBackdrop(vec2 q){
  float g = uRes.y / 34., px = 1. / uBgCam.z;
  vec2 o = q - vec2(g * .5);
  float fine = max(gridLine(o.x, g, 1.1 * px), gridLine(o.y, g, 1.1 * px));
  float bold = max(gridLine(o.x, g * 5., 2.2 * px), gridLine(o.y, g * 5., 2.2 * px));
  float diag = max(gridLine(o.x - o.y, g * 10. * 1.4142, 1. * px), gridLine(o.x + o.y, g * 10. * 1.4142, 1. * px)) * .5;
  // Ruler ticks hang off the outer lines, longer at every fifth.
  float tick = 0.;
  { float d = abs(mod(o.x + g * .25, g * .5) - g * .25), len = mod(floor(o.x / (g * .5) + .5), 10.) == 0. ? g * .9 : mod(floor(o.x / (g * .5) + .5), 2.) == 0. ? g * .55 : g * .3;
    tick = max(tick, (1. - smoothstep(.6 * px, .6 * px + px, d)) * step(q.y, g * .55 + len) * step(g * .55, q.y)); }
  { float d = abs(mod(o.y + g * .25, g * .5) - g * .25), len = mod(floor(o.y / (g * .5) + .5), 10.) == 0. ? g * .9 : mod(floor(o.y / (g * .5) + .5), 2.) == 0. ? g * .55 : g * .3;
    tick = max(tick, (1. - smoothstep(.6 * px, .6 * px + px, d)) * step(q.x, g * .55 + len) * step(g * .55, q.x)); }
  float ink = max(max(fine * .33, bold * .62), max(diag * .4, tick * .7));
  vec3 base = uBg * (1. + (fbm(q / uRes.y * 9.) - .5) * .09) * vignette(q, .25);
  // Knife scores: a few long faint lines, lighter where the rubber was opened.
  float sc = 0.;
  for (int i = 0; i < 7; i++) { float fi = float(i);
    float an = h21(vec2(fi, 3.)) * 3.1416; vec2 dir = vec2(cos(an), sin(an)), c0 = vec2(h21(vec2(fi, 1.)), h21(vec2(fi, 2.))) * uRes;
    float along = dot(q - c0, dir), dist = abs(dot(q - c0, vec2(-dir.y, dir.x)));
    sc = max(sc, (1. - smoothstep(0., 1.2 * px, dist)) * step(abs(along), uRes.y * (.12 + .25 * h21(vec2(fi, 4.)))) * (.5 + .5 * vn(vec2(along * .05, fi)))); }
  base = mix(base, base * 1.25 + .03, sc * .55);
  return mix(base, uA, ink * .85);
}
// 4. A photo cover-fitted to the frame, darkened toward the edges.
vec3 imageBackdrop(vec2 q){
  vec2 u = (q / uRes - .5) / uOver + .5, s = (uRes / uRes.y) / (uImgSize / uImgSize.y);
  vec3 c = texture(uImg, (u - .5) * (s.x > s.y ? vec2(1., s.y / s.x) : vec2(s.x / s.y, 1.)) + .5).rgb;
  return c * uDim * vignette(q, .35);
}
// 5. Seven-segment 8: hexagonal-ended bars in a slightly italic cell.
float seg(vec2 p, vec2 a, vec2 b, float t){
  vec2 d = b - a; float L = length(d); vec2 dir = d / L, n = vec2(-dir.y, dir.x);
  vec2 l = vec2(dot(p - a, dir), dot(p - a, n));
  float x = l.x < L * .5 ? l.x : L - l.x;
  return max(abs(l.y) - t * .5 + max(0., t * .5 - x) , -x);
}
float eight(vec2 p, vec2 o, vec2 sz, float t){
  p -= o; p.x -= (sz.y - p.y) * .06;
  float gap = t * .18, x0 = t * .5, x1 = sz.x - t * .5, y0 = t * .5, y1 = sz.y * .5, y2 = sz.y - t * .5;
  float d = 1e9;
  d = min(d, seg(p, vec2(x0 + gap, y0), vec2(x1 - gap, y0), t));
  d = min(d, seg(p, vec2(x0 + gap, y1), vec2(x1 - gap, y1), t));
  d = min(d, seg(p, vec2(x0 + gap, y2), vec2(x1 - gap, y2), t));
  d = min(d, seg(p, vec2(x0, y0 + gap), vec2(x0, y1 - gap), t));
  d = min(d, seg(p, vec2(x1, y0 + gap), vec2(x1, y1 - gap), t));
  d = min(d, seg(p, vec2(x0, y1 + gap), vec2(x0, y2 - gap), t));
  d = min(d, seg(p, vec2(x1, y1 + gap), vec2(x1, y2 - gap), t));
  return d;
}
vec3 eightBackdrop(vec2 q){
  float t = uRes.y * .062, px = 1. / uBgCam.z;
  vec2 sz = vec2(uRes.x * .46, uRes.y * .975), o = vec2(uRes.x * .035, uRes.y * .012);
  float d = min(eight(q, o, sz, t), eight(q, o + vec2(uRes.x * .5, 0.), sz, t));
  float ds = min(eight(q - vec2(5., 7.), o, sz, t), eight(q - vec2(5., 7.), o + vec2(uRes.x * .5, 0.), sz, t));
  // Reflector behind the glass: a faint polariser sheen.
  vec3 base = uBg * (1. + .05 * (1. - q.y / uRes.y)) * (1. + (fbm(q / uRes.y * 6.) - .5) * .04);
  base *= 1. - .12 * (1. - smoothstep(-px, px, ds));
  float ink = 1. - smoothstep(-px, px, d);
  return mix(base, uA, ink);
}
// 6. Pegboard: tempered hardboard, 1 inch hole grid, holes with a lit lower lip.
vec3 pegBackdrop(vec2 q){
  float s = uRes.y / 24., r = s * .15, px = 1. / uBgCam.z;
  vec2 cell = mod(q - s * .5, s) - s * .5;
  float fib = fbm(vec2(q.x / uRes.y * 40., q.y / uRes.y * 3.)) * .6 + fbm(q / uRes.y * 14.) * .4;
  vec3 board = uBg * (.92 + .16 * fib) * vignette(q, .3);
  float d = length(cell) - r;
  float hole = 1. - smoothstep(-px, px, d);
  // Inside the hole: dark wall, the top inner edge in shadow, a little light on the bottom.
  vec3 inside = mix(vec3(.07, .05, .035), vec3(.2, .14, .09), smoothstep(-r, r, cell.y) * .6);
  float rim = smoothstep(px * 2.5, 0., d) * (1. - hole);
  vec3 col = mix(board, inside, hole);
  col *= 1. - .25 * rim * smoothstep(0., r, -cell.y);
  col += .12 * rim * smoothstep(0., r, cell.y) * uBg;
  // Drop shadow from each hole's top edge onto the board below it.
  return col * (1. - .12 * (1. - smoothstep(0., r * .7, length(cell - vec2(0., -r * .35)) - r)) * (1. - hole));
}
// 7. Deep ink with a broad key light from above left and a faint painted mottle.
vec3 inkBackdrop(vec2 q){
  vec2 u = (q - uRes * vec2(.28, -.15)) / uRes.y;
  float key = exp(-dot(u, u) * .55);
  float mott = (fbm(q / uRes.y * 2.2 + 4.) - .5) * .06;
  return uBg * (.62 + .55 * key + mott) * vignette(q, .18);
}
// 8. Three stops along a diagonal bent by low noise; mixed in linear light so the mids stay rich.
vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
vec3 gradBackdrop(vec2 q){
  vec2 u = q / uRes.y;
  float k = (u.x / (uRes.x / uRes.y)) * .62 + u.y * .55 + (fbm(u * 1.1 + 5.) - .5) * .5 - .08;
  k = clamp(k, 0., 1.);
  vec3 c = k < .5 ? mix(lin(uBg), lin(uA), smoothstep(0., .5, k)) : mix(lin(uA), lin(uB), smoothstep(.5, 1., k));
  return pow(c, vec3(1. / 2.2)) * (1. + (fbm(q / uRes.y * 7.) - .5) * .03);
}
// 9. Halftone: a 45 degree screen of separate dots that grow from nothing near the window to
// about half coverage at the frame corners, with uneven ink at each dot edge and paper tooth.
vec3 halftoneBackdrop(vec2 q){
  float g = uRes.y / 30., px = 1. / uBgCam.z;
  vec2 c = q - uRes * .5, r = vec2(c.x + c.y, c.y - c.x) * .70710678;
  vec2 cell = mod(r, g) - g * .5, id = floor(r / g);
  vec2 cc = (id + .5) * g; cc = vec2(cc.x - cc.y, cc.x + cc.y) * .70710678;
  vec2 n = cc / uRes * vec2(2., 2.1);
  float t = smoothstep(.75, 1.6, length(n));
  float rad = g * .4 * sqrt(t);
  float d = length(cell) - rad + (vn(q * .3) - .5) * 1.4;
  float ink = (1. - smoothstep(-px, px, d)) * step(.03, t);
  vec3 paper = uBg * (1. + (vn(q * .6) - .5) * .05 + (fbm(q / uRes.y * 4.) - .5) * .05);
  return mix(paper, uA * (1. + (vn(q * .4) - .5) * .25), ink * .94);
}
// 10. Walnut: long, nearly straight growth lines with slow cathedral bends, fine pores
// along the grain, a soft key light from above left and a broad oiled sheen.
vec3 walnutBackdrop(vec2 q){
  vec2 u = q / uRes.y;
  float bend = (fbm(vec2(u.x * .35, u.y * 1.2) + 3.) - .5) * .9 + .25 * sin(u.x * 1.7 + u.y * 2.);
  float y = u.y + bend * .35;
  float fine = vn(vec2(u.x * 2., y * 260.));
  float med = vn(vec2(u.x * .8, y * 55. + 4.));
  float broad = fbm(vec2(u.x * .6, y * 9.));
  vec3 c = mix(uB, uBg, .25 + .9 * broad);
  c = mix(c, uA, smoothstep(.55, .95, med) * .35);
  c *= .86 + .22 * fine;
  vec2 pc = vec2(q.x / 7., (y * uRes.y) / 1.6); vec2 pi = floor(pc), pf = fract(pc) - .5;
  c *= 1. - .3 * step(.9, h21(pi)) * (1. - smoothstep(.2, .45, abs(pf.y)));
  vec2 k = (q - uRes * vec2(.3, -.15)) / uRes.y;
  float key = exp(-dot(k, k) * .5);
  float sheen = exp(-pow((u.x - .35 - .4 * u.y) / .5, 2.)) * .07;
  return c * (.6 + .65 * key) * vignette(q, .25) + sheen * vec3(1., .85, .7);
}
// 11. Sunburst: rays from the frame centre, antialiased in screen space, a soft centre glow-free falloff.
vec3 burstBackdrop(vec2 q){
  vec2 c = q - uRes * .5;
  float a = atan(c.y, c.x) / 6.2831853 * 36.;
  float f = abs(fract(a) - .5) * 2.;
  float e = fwidth(a) * 2.;
  float ray = smoothstep(.5 - e, .5 + e, f);
  vec3 col = mix(uBg, uA, ray);
  return col * vignette(q, .3) * (1. + (fbm(q / uRes.y * 5.) - .5) * .05);
}
`+RECIPES_GLSL+`
vec3 backdropFor(vec2 q){
  if (uMode < .5) return pow(backdrop(q), vec3(1. / 2.2));
  if (uMode < 1.5) return flatBackdrop(q);
  if (uMode < 2.5) return grainBackdrop(q);
  if (uMode < 3.5) return risoBackdrop(q);
  if (uMode < 4.5) return matBackdrop(q);
  if (uMode < 5.5) return imageBackdrop(q);
  if (uMode < 6.5) return eightBackdrop(q);
  if (uMode < 7.5) return pegBackdrop(q);
  if (uMode < 8.5) return inkBackdrop(q);
  if (uMode < 9.5) return gradBackdrop(q);
  if (uMode < 10.5) return halftoneBackdrop(q);
  if (uMode < 11.5) return walnutBackdrop(q);
  if (uMode < 12.5) return burstBackdrop(q);
  return recipeFor(q);
}
void main(){
  vec2 p = vec2(gl_FragCoord.x, uBake.y - gl_FragCoord.y);
  o = vec4(clamp(backdropFor(uRes * .5 + (p - uBake * .5) / uBgCam.z), 0., 1.), 1);
}`;

const sceneFrag = `#version 300 es
precision highp float;
uniform vec2 uRes; uniform vec3 uCam; uniform vec4 uWin, uInset; uniform vec2 uRad; uniform float uSquircle, uPlain, uGrain, uGrainSize, uChroma, uSeed, uBakeOver; uniform vec3 uBgCam;
uniform vec4 uSh0, uSh1; uniform sampler2D uPage, uPrev, uBakeTex; uniform float uMix;
out vec4 o;
`+GRAIN_GLSL+`
// Rounded box with its own top and bottom radius; superellipse corners when uSquircle is set.
float sdBox(vec2 p, vec2 b, vec2 rr){ float r = p.y < 0. ? rr.x : rr.y; vec2 q = abs(p) - b + r, m = max(q, 0.);
  float l = uSquircle > .5 ? pow(pow(m.x, 5.) + pow(m.y, 5.), .2) : length(m);
  return l + min(max(q.x, q.y), 0.) - r; }
float erf_(float x){ float a = .147, x2 = x * x; return sign(x) * sqrt(1. - exp(-x2 * (1.2732 + a * x2) / (1. + a * x2))); }
vec3 backdropFor(vec2 q){ vec2 uv = (q - uRes * .5) / (uRes * uBakeOver) + .5; return texture(uBakeTex, vec2(uv.x, 1. - uv.y)).rgb; }
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 q = (p - uRes * .5) / uCam.z + uCam.xy;
  float px = 1. / uCam.z;
  // The visible shape is the window inset by uInset (left, top, right, bottom); the page still maps to uWin.
  vec2 c = uWin.xy + uWin.zw * .5 + (uInset.xy - uInset.zw) * .5, hb = uWin.zw * .5 - (uInset.xy + uInset.zw) * .5;
  vec3 col = uPlain > .5 ? vec3(1) : backdropFor((p - uRes * .5) / uBgCam.z + uBgCam.xy);
  // Film grain sits on the glass, not the scene: screen space, so it never scales with zoom.
  col *= 1. + filmGrain(gl_FragCoord.xy, uSeed + 31., uGrainSize * uRes.y / 1080., uChroma) * uGrain;
  if (uPlain < .5) {
    float sh = 0.;
    for (int i = 0; i < 2; i++) { vec4 S = i == 0 ? uSh0 : uSh1;
      float dd = sdBox(q - c - S.xy, hb, uRad);
      sh = 1. - (1. - sh) * (1. - S.w * .5 * (1. - erf_(dd / (S.z * 1.4142)))); }
    col *= 1. - sh;
  }
  float dw = sdBox(q - c, hb, uRad);
  vec2 uv = (q - uWin.xy) / uWin.zw;
  // Recordings blend the previous source frame by subframe time; web takes use uMix 1.
  vec3 pg = uMix > .999 ? texture(uPage, uv).rgb : mix(texture(uPrev, uv).rgb, texture(uPage, uv).rgb, uMix);
  float cov = clamp(.5 - dw / px, 0., 1.);
  col = mix(col, pg, cov);
  // A hairline where glass meets steel, like a real window edge.
  col = mix(col, vec3(0), (uPlain > .5 ? 0. : .16) * clamp(1. - abs(dw / px + .5), 0., 1.));
  o = vec4(col, 1);
}`;

const cursorVert = `#version 300 es
in vec2 a; uniform vec2 uRes, uTip, uOff, uHot; uniform float uSize, uAng, uPress, uFlip; out vec2 v;
void main(){
  // uHot: the hotspot in quad space; uFlip mirrors the image (the chrome arrow is drawn mirrored).
  vec2 l = (a - uHot) * uSize * uPress;
  float c = cos(uAng), s = sin(uAng);
  vec2 p = uTip + vec2(c * l.x - s * l.y, s * l.x + c * l.y) + uOff;
  v = vec2(uFlip > .5 ? 1. - a.x : a.x, a.y);
  gl_Position = vec4(p.x / uRes.x * 2. - 1., 1. - p.y / uRes.y * 2., 0, 1);
}`;
const cursorFrag = `#version 300 es
precision highp float; in vec2 v; uniform sampler2D uTex; uniform float uShadow, uBias; out vec4 o;
void main(){ vec4 t = texture(uTex, v, uBias); o = uShadow > 0. ? vec4(.03, .07, .12, 1) * t.a * uShadow : t; }`;

const accumFrag = `#version 300 es
precision highp float; uniform sampler2D uSub; uniform float uW; uniform vec2 uRes; out vec4 o;
void main(){ o = vec4(pow(texelFetch(uSub, ivec2(gl_FragCoord.xy), 0).rgb, vec3(2.2)) * uW, uW); }`;
const finalFrag = `#version 300 es
precision highp float; uniform sampler2D uAcc; out vec4 o;
float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main(){ vec3 c = pow(texelFetch(uAcc, ivec2(gl_FragCoord.xy), 0).rgb, vec3(1. / 2.2));
  c += (h(gl_FragCoord.xy) + h(gl_FragCoord.yx + 7.) - 1.) / 255.;
  o = vec4(c, 1); }`;

function compositorPage(W, H, cursors, plain, bd) {
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:#000;overflow:hidden}canvas{display:block}
#cap{position:absolute;left:50%;bottom:${Math.round(H * 0.045)}px;transform:translate(-50%,0);opacity:0;white-space:nowrap;
display:flex;align-items:center;gap:${Math.round(W * 0.012)}px;padding:${Math.round(W * 0.0125)}px ${Math.round(W * 0.02)}px;border-radius:999px;
background:rgba(16,18,20,.72);backdrop-filter:blur(14px) saturate(1.2);-webkit-backdrop-filter:blur(14px);
box-shadow:0 1px 0 rgba(255,255,255,.10) inset,0 0 0 1px rgba(255,255,255,.06),0 10px 30px rgba(0,0,0,.25);
font:500 ${Math.round(W * 0.0225)}px/1.2 "SF Mono",ui-monospace,Menlo,monospace;letter-spacing:-.01em;color:#f2f3ee;-webkit-font-smoothing:antialiased}
#cap b{font:600 ${Math.round(W * 0.0175)}px/1 -apple-system,"Helvetica Neue",sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#f5c542}
#cap i{font-style:normal;color:#9da29a}
#dbg{position:absolute;left:0;top:0}
</style><canvas id="c" width="${W}" height="${H}"></canvas><div id="cap"></div><svg id="dbg" width="${W}" height="${H}"></svg>
<script>
const W=${W},H=${H},PLAIN=${plain},BD=${JSON.stringify(bd)};
const gl=c.getContext('webgl2',{antialias:false,preserveDrawingBuffer:true,premultipliedAlpha:false});
gl.getExtension('EXT_color_buffer_float');
const sh=(t,s)=>{const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);if(!gl.getShaderParameter(x,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(x));return x};
const prog=(v,f)=>{const p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,v));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,f));gl.bindAttribLocation(p,0,'a');gl.linkProgram(p);
  const u={};const n=gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);for(let i=0;i<n;i++){const nm=gl.getActiveUniform(p,i).name;u[nm.replace('[0]','')]=gl.getUniformLocation(p,nm)}return{p,u}};
const P={bake:prog(${JSON.stringify(vert)},${JSON.stringify(bakeFrag)}),scene:prog(${JSON.stringify(vert)},${JSON.stringify(sceneFrag)}),cursor:prog(${JSON.stringify(cursorVert)},${JSON.stringify(cursorFrag)}),
  accum:prog(${JSON.stringify(vert)},${JSON.stringify(accumFrag)}),fin:prog(${JSON.stringify(vert)},${JSON.stringify(finalFrag)})};
const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0,1,0,0,1,1,1]),gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
const tex=(mip)=>{const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,mip?gl.LINEAR_MIPMAP_LINEAR:gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);return t};
const target=fmt=>{const t=tex(false);gl.texImage2D(gl.TEXTURE_2D,0,fmt,W,H,0,gl.RGBA,fmt===gl.RGBA16F?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,null);
  const f=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,f);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t,0);return{t,f}};
const sub=target(gl.RGBA8),acc=target(gl.RGBA16F);
let pageTex=tex(true),prevTex=tex(true);
// Cursor shapes: {name: {url, hot: [x, y] in the image's 0..1 box, flip}}. The first is the default.
const CUR=${JSON.stringify(cursors)},curTex={};
const curReady=Promise.all(Object.entries(CUR).map(([k,c])=>{const t=curTex[k]=tex(true),im=new Image();im.src=c.url;return im.decode().then(()=>{gl.bindTexture(gl.TEXTURE_2D,t);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,im);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.generateMipmap(gl.TEXTURE_2D)})}));
const curDefault=Object.keys(CUR)[0];
const imgTex=tex(true);let imgReady=null,imgSize=[1,1];
if(BD.image){const im=new Image();im.src=BD.image;imgReady=im.decode().then(()=>{imgSize=[im.naturalWidth,im.naturalHeight];gl.bindTexture(gl.TEXTURE_2D,imgTex);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,im);gl.generateMipmap(gl.TEXTURE_2D)})}
// The backdrop, drawn once into an oversized mipmapped texture, in strips so no single
// draw runs long. BD.bake: {w, h, scale, over}.
const bakeTex=tex(true);
const bake=()=>{const B=BD.bake;gl.bindTexture(gl.TEXTURE_2D,bakeTex);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,B.w,B.h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
  const f=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,f);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,bakeTex,0);
  const u=P.bake.u;gl.useProgram(P.bake.p);gl.viewport(0,0,B.w,B.h);gl.disable(gl.BLEND);
  gl.uniform2f(u.uRes,W,H);gl.uniform2f(u.uBake,B.w,B.h);gl.uniform3f(u.uBgCam,0,0,B.scale);gl.uniform1f(u.uOver,B.over);gl.uniform1f(u.uMode,BD.mode);
  for(const k of ['uBg','uA','uB','uC'])if(u[k])gl.uniform3fv(u[k],BD[k.slice(1).toLowerCase()]);
  if(u.uP)gl.uniform4fv(u.uP,BD.p);if(u.uQ)gl.uniform4fv(u.uQ,BD.q);gl.uniform1f(u.uSeed,BD.seed);if(u.uDim)gl.uniform1f(u.uDim,BD.dim);
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,imgTex);gl.uniform1i(u.uImg,1);gl.uniform2fv(u.uImgSize,imgSize);gl.activeTexture(gl.TEXTURE0);
  gl.enable(gl.SCISSOR_TEST);for(let y=0;y<B.h;y+=256){gl.scissor(0,y,B.w,256);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.finish()}gl.disable(gl.SCISSOR_TEST);
  gl.bindTexture(gl.TEXTURE_2D,bakeTex);gl.generateMipmap(gl.TEXTURE_2D);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.deleteFramebuffer(f)};
window.maxTexture=gl.getParameter(gl.MAX_TEXTURE_SIZE);
window.ready=Promise.all([curReady,imgReady]).then(()=>{if(!PLAIN)bake()});
// keep: the current page becomes the previous one, for subframe blending of recordings.
window.setPage=async(b64,keep)=>{if(keep)[pageTex,prevTex]=[prevTex,pageTex];const bin=Uint8Array.from(atob(b64),ch=>ch.charCodeAt(0));const bmp=await createImageBitmap(new Blob([bin],{type:'image/jpeg'}));
  gl.bindTexture(gl.TEXTURE_2D,pageTex);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,bmp);gl.generateMipmap(gl.TEXTURE_2D);bmp.close()};
window.draw=f=>{
  gl.viewport(0,0,W,H);
  gl.bindFramebuffer(gl.FRAMEBUFFER,acc.f);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
  const n=f.subs.length;
  for(const s of f.subs){
    gl.bindFramebuffer(gl.FRAMEBUFFER,sub.f);gl.disable(gl.BLEND);
    let u=P.scene.u;gl.useProgram(P.scene.p);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,pageTex);gl.uniform1i(u.uPage,0);
    gl.uniform2f(u.uRes,W,H);gl.uniform3f(u.uCam,s.cam.x,s.cam.y,s.cam.z);gl.uniform3f(u.uBgCam,s.bg.x,s.bg.y,s.bg.z);gl.uniform1f(u.uOver,f.over);gl.uniform4f(u.uWin,f.win.x,f.win.y,f.win.w,f.win.h);
    gl.uniform2fv(u.uRad,f.corner.radius);gl.uniform4fv(u.uInset,f.corner.inset);gl.uniform1f(u.uSquircle,f.corner.squircle);gl.uniform1f(u.uPlain,PLAIN);gl.uniform1f(u.uGrain,BD.grain);gl.uniform1f(u.uGrainSize,BD.grainSize);gl.uniform1f(u.uChroma,BD.chroma);gl.uniform1f(u.uSeed,BD.seed);gl.uniform1f(u.uBakeOver,BD.bake.over);
    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,bakeTex);gl.uniform1i(u.uBakeTex,1);gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,s.mix===undefined?pageTex:prevTex);gl.uniform1i(u.uPrev,2);gl.uniform1f(u.uMix,s.mix??1);
    gl.activeTexture(gl.TEXTURE0);gl.uniform4fv(u.uSh0,f.shadow[0]);gl.uniform4fv(u.uSh1,f.shadow[1]);
    gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    if(s.cursor&&curDefault){u=P.cursor.u;gl.useProgram(P.cursor.p);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      const k=CUR[s.cursor.shape]?s.cursor.shape:curDefault;gl.bindTexture(gl.TEXTURE_2D,curTex[k]);gl.uniform1i(u.uTex,0);gl.uniform2f(u.uRes,W,H);gl.uniform2fv(u.uHot,CUR[k].hot);gl.uniform1f(u.uFlip,CUR[k].flip?1:0);
      const C=s.cursor;gl.uniform2f(u.uTip,C.x,C.y);gl.uniform1f(u.uSize,C.size);gl.uniform1f(u.uAng,C.angle*Math.PI/180);gl.uniform1f(u.uPress,C.press);
      for(const [oy,bias,a] of [[C.size*.09,2.2,.19],[C.size*.28,3.6,.13],[0,0,0]]){gl.uniform2f(u.uOff,0,oy);gl.uniform1f(u.uBias,bias);gl.uniform1f(u.uShadow,a);gl.drawArrays(gl.TRIANGLE_STRIP,0,4)}}
    gl.bindFramebuffer(gl.FRAMEBUFFER,acc.f);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);
    u=P.accum.u;gl.useProgram(P.accum.p);gl.bindTexture(gl.TEXTURE_2D,sub.t);gl.uniform1i(u.uSub,0);gl.uniform1f(u.uW,1/n);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
  }
  gl.disable(gl.BLEND);gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  const u=P.fin.u;gl.useProgram(P.fin.p);gl.bindTexture(gl.TEXTURE_2D,acc.t);gl.uniform1i(u.uAcc,0);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
  const cap=document.getElementById('cap');
  if(f.caption){if(cap.dataset.html!==f.caption.html){cap.innerHTML=f.caption.html;cap.dataset.html=f.caption.html}
    cap.style.opacity=f.caption.alpha;cap.style.transform='translate(-50%,'+((1-f.caption.alpha)*10).toFixed(2)+'px)'}else cap.style.opacity=0;
  // Debug marks: a crosshair and a 2 px ring on each point, for checking cursor alignment.
  dbg.innerHTML=(f.marks||[]).map(m=>'<g stroke="#ff2a6d" fill="none" stroke-width="1"><path d="M'+(m.x-14)+' '+m.y+'h10M'+(m.x+4)+' '+m.y+'h10M'+m.x+' '+(m.y-14)+'v10M'+m.x+' '+(m.y+4)+'v10"/><circle cx="'+m.x+'" cy="'+m.y+'" r="2"/></g>').join('');
  gl.finish();
};
</script>`;
}

// Zoom about the window's anchor, then apply the independent pan in screen pixels.
export function backdropCam(cam, W, H, P, image = false) {
  if (!P) return cam;
  const zb = cam.z ** P.zoom, d = cam.z - 1;
  const anchorFactor = Math.abs(d) < 1e-6 ? P.zoom : cam.z * (1 - 1 / zb) / d;
  const panFactor = P.zoom * P.pan * cam.z / zb;
  const center = (position, pan, half) => {
    const offset = (position - half - pan) * anchorFactor + pan * panFactor;
    // Image backdrops have finite overscan. Procedural backdrops are unbounded.
    const limit = image ? Math.max(0, half * (P.over - 1 / zb)) : Infinity;
    return half + Math.max(-limit, Math.min(limit, offset));
  };
  return { x: center(cam.x, cam.panX ?? 0, W / 2), y: center(cam.y, cam.panY ?? 0, H / 2), z: zb };
}

// Bake texture size: the frame times `over` (the parallax overscan plus a margin), at as many
// texels per output pixel as the deepest backdrop zoom needs, within the GPU's texture limit.
export function bakeSize(W, H, P, maxTexture = 8192) {
  const over = (P ? P.over : 1) + 0.05, zoom = P ? MAX_ZOOM ** P.zoom : MAX_ZOOM;
  const scale = Math.min(zoom, maxTexture / (W * over), maxTexture / (H * over));
  return { over, scale, w: Math.round(W * over * scale), h: Math.round(H * over * scale) };
}
export function backdropUniforms(preset, seed, bake, image = null) {
  const p = [0, 0, 0, 0].map((v, i) => preset.p?.[i] ?? v), q = [0, 0, 0, 0].map((v, i) => preset.q?.[i] ?? v);
  return { mode: preset.mode, image, grain: preset.grain ?? 0, grainSize: preset.grainSize ?? 1, chroma: preset.chroma ?? 0, dim: preset.dim ?? 1, seed: seed % 997, p, q, bake,
    ...Object.fromEntries(['bg', 'a', 'b', 'c'].map(k => [k, hexRgb(preset[k] ?? '#000000')])) };
}

export async function createStudio(browser, take) {
  const L = layoutFor(take);
  // The take's cursor image is the arrow; recordings also get a hand and an I-beam.
  const cursors = {};
  if (take.cursor) cursors.arrow = { url: `data:image/png;base64,${(await readFile(take.cursor)).toString('base64')}`, hot: [60 / 360, 120 / 360], flip: true };
  else if (take.cursorShapes) cursors.arrow = CURSOR_SHAPES.arrow;
  if (take.cursorShapes) Object.assign(cursors, { pointer: CURSOR_SHAPES.pointer, ibeam: CURSOR_SHAPES.ibeam });
  // Alignment probe: every shape becomes a dot centred on its hotspot.
  if (take.probe) { for (const k in cursors) delete cursors[k]; cursors.arrow = CURSOR_SHAPES.probe; }
  const page = await browser.newPage({ viewport: { width: L.W, height: L.H }, deviceScaleFactor: 1 });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const preset = /^#/.test(take.backdrop) ? { mode: 1, bg: take.backdrop, shadow: .8 } : BACKDROPS[take.backdrop] ?? BACKDROPS[DEFAULT_BACKDROP];
  const image = preset.image && `data:image/jpeg;base64,${(await readFile(fileURLToPath(new URL(`../assets/backdrops/${preset.image}`, import.meta.url)))).toString('base64')}`;
  const P = take.parallax === undefined ? PARALLAX : take.parallax, over = P ? P.over : 1;
  const bd = backdropUniforms(preset, take.backdropSeed ?? seedOf(take.backdrop), bakeSize(L.W, L.H, P), image);
  await page.setContent(compositorPage(L.W, L.H, cursors, take.backdrop === 'none' ? 1 : 0, bd));
  await page.evaluate(() => window.ready);
  if (errors.length) throw Error(`Compositor: ${errors.join('\n')}`);
  const shadow = (take.shadow ?? LOOK.shadow).map(([x, y, b, a]) => [x * L.H, y * L.H, b * L.H, a * (preset.shadow ?? 1)]);
  return {
    layout: L,
    // Page CSS point to composite point.
    toComposite: (x, y) => ({ x: L.win.x + (x - L.clip.x) * L.s0, y: L.win.y + (y - L.clip.y) * L.s0 }),
    // keepPrev: the last page stays bound as the previous frame (recordings).
    async render(pageJpeg, frame, keepPrev = false) {
      if (pageJpeg) await page.evaluate(([b64, keep]) => window.setPage(b64, keep), [pageJpeg, keepPrev]);
      await page.evaluate(f => window.draw(f), { ...frame, subs: frame.subs.map(s => ({ ...s, bg: backdropCam(s.cam, L.W, L.H, P, true) })), win: L.win, corner: L.corner, shadow, over });
      if (errors.length) throw Error(`Compositor: ${errors.join('\n')}`);
      // Playwright's capture covers the whole output; a raw CDP clip came back cropped.
      return (await page.screenshot({ type: 'jpeg', quality: 97 })).toString('base64');
    },
    close: () => page.close(),
  };
}
