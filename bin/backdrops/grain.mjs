// Grain generators: small, seeded GLSL functions every backdrop is built from. They run in
// the bake pass (once per render, into an oversized texture the camera pans over) except
// filmGrain, which sits on the output glass and runs per pixel.
//
//   filmGrain(p, seed, size, chroma)            zero-mean film grain, luma or per channel, clumped to `size` px
//   risoInk(base, ink, cov, q, seed, size)       a risograph plate: stochastic screen, uneven ink, multiplied on base
//   halftone(q, cov, cell, angle, px, seed)      AM dot screen with ragged edges; dots under 50% and holes over it
//   dither(q, level, cell)                       8x8 ordered (Bayer) dither in `cell` px blocks
//   grainyGradient(u, c0..c3, n, angle, warp, seed, radial)
//                                                2 to 4 stops mixed in OKLab along a noise-warped axis
//   weave(q, kind, seed) / felt(q, seed)          fabric microtexture: plain or twill weave, or pressed felt
//
// Seeds are floats; the same seed always gives the same pixels. Sizes are in output pixels
// at 1080 lines (multiply by S = uRes.y / 1080), so 1080p and 4K look the same.
export const GRAIN_GLSL = `
uint pcg(uint v){ uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
float hashi(ivec2 p, float seed){ return float(pcg(uint(p.x) * 1597334677u ^ pcg(uint(p.y) ^ pcg(uint(int(seed * 977.)))))) * (1. / 4294967295.); }
float vnoise(vec2 p, float s){ vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f); ivec2 I = ivec2(i);
  return mix(mix(hashi(I, s), hashi(I + ivec2(1, 0), s), u.x), mix(hashi(I + ivec2(0, 1), s), hashi(I + ivec2(1, 1), s), u.x), u.y); }
float fbmS(vec2 p, float s, int oct){ float a = .5, t = 0., n = 0.;
  for (int i = 0; i < 7; i++) { if (i >= oct) break; t += a * vnoise(p, s + float(i) * 13.); n += a; p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= .5; }
  return t / n; }
// Cellular noise: x is the distance to the nearest feature point (cell units), y a hash of its cell.
vec2 worley(vec2 p, float s){ vec2 i = floor(p), f = fract(p); float d = 9., id = 0.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 o = vec2(x, y); ivec2 c = ivec2(i + o);
    vec2 r = o + vec2(hashi(c, s), hashi(c, s + 1.)) - f; float dd = dot(r, r); if (dd < d) { d = dd; id = hashi(c, s + 2.); } }
  return vec2(sqrt(d), id); }

// OKLab, so mixes between saturated inks keep their chroma instead of going muddy.
vec3 srgbLin(vec3 c){ return mix(c / 12.92, pow((c + .055) / 1.055, vec3(2.4)), step(.04045, c)); }
vec3 linSrgb(vec3 c){ c = max(c, 0.); return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c)); }
vec3 toOk(vec3 c){ c = srgbLin(c);
  vec3 l = vec3(.4122214708 * c.r + .5363325363 * c.g + .0514459929 * c.b, .2119034982 * c.r + .6806995451 * c.g + .1073969566 * c.b, .0883024619 * c.r + .2817188376 * c.g + .6299787005 * c.b);
  l = pow(max(l, 0.), vec3(1. / 3.));
  return vec3(.2104542553 * l.x + .7936177850 * l.y - .0040720468 * l.z, 1.9779984951 * l.x - 2.4285922050 * l.y + .4505937099 * l.z, .0259040371 * l.x + .7827717662 * l.y - .8086757660 * l.z); }
vec3 fromOk(vec3 o){ vec3 l = vec3(o.x + .3963377774 * o.y + .2158037573 * o.z, o.x - .1055613458 * o.y - .0638541728 * o.z, o.x - .0894841775 * o.y - 1.2914855480 * o.z); l = l * l * l;
  return linSrgb(vec3(4.0767416621 * l.x - 3.3077115913 * l.y + .2309699292 * l.z, -1.2684380046 * l.x + 2.6097574011 * l.y - .3413193965 * l.z, -.0041960863 * l.x - .7034186147 * l.y + 1.7076147010 * l.z)); }
vec3 mixOk(vec3 a, vec3 b, float t){ return fromOk(mix(toOk(a), toOk(b), t)); }

// G1. Film grain: roughly Gaussian (two uniforms), clumped to size px; chroma 0 is luma only.
vec3 filmGrain(vec2 p, float seed, float size, float chroma){
  if (size <= 1.01) { ivec2 I = ivec2(floor(p));
    float l = hashi(I, seed) + hashi(I, seed + 1.) - 1.;
    vec3 c = vec3(hashi(I, seed + 2.), hashi(I, seed + 3.), hashi(I, seed + 4.)) - .5;
    return mix(vec3(l), c * 1.7, chroma); }
  vec2 g = p / size;
  float l = vnoise(g, seed) + vnoise(g + 71.3, seed + 1.) - 1.;
  vec3 c = vec3(vnoise(g, seed + 2.), vnoise(g, seed + 3.), vnoise(g, seed + 4.)) - .5;
  return mix(vec3(l), c * 1.7, chroma) * 1.6;
}

// G2. Risograph plate: ink coverage cov laid by a clumpy stochastic screen, with uneven density.
// Pass q + offset for misregistration between plates.
float risoPlate(vec2 q, float cov, float seed, float size){
  float t = .45 * hashi(ivec2(floor(q / size)), seed) + .55 * vnoise(q / (size * 1.6), seed + 9.);
  return smoothstep(t - .05, t + .05, cov * 1.1 - .05);
}
vec3 risoInk(vec3 base, vec3 ink, float cov, vec2 q, float seed, float size){
  float a = risoPlate(q, cov, seed, size), dens = .8 + .2 * fbmS(q / (90. * size), seed + 5., 3);
  return base * mix(vec3(1), ink, a * dens);
}

// G3. Halftone: round dots below 50% coverage, round holes above, ragged by ink spread.
float halftone(vec2 q, float cov, float cell, float ang, float px, float seed){
  float a = radians(ang); vec2 r = mat2(cos(a), -sin(a), sin(a), cos(a)) * q;
  float c = clamp(cov, 0., 1.), d;
  if (c < .5) d = length(fract(r / cell) - .5) * cell - cell * sqrt(c / 3.14159);
  else d = cell * sqrt((1. - c) / 3.14159) - length(fract(r / cell + .5) - .5) * cell;
  d += (vnoise(q / (2. * px + 1.), seed) - .5) * cell * .08;
  return (1. - smoothstep(-px, px, d)) * step(.015, c);
}
// G3b. Ordered dither, 8x8 Bayer matrix, in cell px blocks.
float bayer8(ivec2 p){ int x = p.x & 7, y = p.y & 7, a = x ^ y;
  int v = ((a & 1) << 5) | ((y & 1) << 4) | ((a & 2) << 2) | ((y & 2) << 1) | ((a & 4) >> 1) | ((y & 4) >> 2);
  return (float(v) + .5) / 64.; }
float dither(vec2 q, float level, float cell){ return step(bayer8(ivec2(floor(q / cell))), level); }

// G4. Grainy gradient: n stops (2 to 4) along angle (degrees), the axis bent by fbm (warp),
// mixed in OKLab. radial 1 measures distance from the corner the angle points away from.
// u is centred, in frame heights.
float gradAxis(vec2 u, float ang, float warp, float seed, float radial, float aspect){
  vec2 d = vec2(cos(radians(ang)), sin(radians(ang)));
  vec2 w = vec2(fbmS(u * 1.2, seed, 5), fbmS(u * 1.2 + 5.2, seed + 3., 5)) - .5;
  vec2 uu = u + w * warp;
  float span = abs(d.x) * aspect + abs(d.y);
  float k = radial > .5 ? length((uu + d * vec2(aspect, 1.) * .5) * vec2(1. / aspect, 1.)) / 1.25 : dot(uu, d) / span + .5;
  return clamp(k, 0., 1.);
}
vec3 grainyGradient(vec2 u, vec3 c0, vec3 c1, vec3 c2, vec3 c3, float n, float ang, float warp, float seed, float radial, float aspect){
  float k = gradAxis(u, ang, warp, seed, radial, aspect) * (n - 1.);
  float i = min(floor(k), n - 2.), f = smoothstep(0., 1., k - i);
  vec3 a = i < .5 ? c0 : i < 1.5 ? c1 : c2, b = i < .5 ? c1 : i < 1.5 ? c2 : c3;
  return mixOk(a, b, f);
}

// G5. Fabric. weave: x is thread height 0..1, y is 1 on weft threads. kind 0 plain, 1 twill (2/1).
vec2 weave(vec2 g, float kind, float seed){
  vec2 i = floor(g), f = fract(g);
  float warpOver = kind > .5 ? step(.5, mod(i.x + i.y, 3.)) : step(.5, mod(i.x + i.y, 2.));
  float slub = vnoise(vec2(i.x * 3.1, g.y * .08), seed) * .5 + vnoise(vec2(g.x * .08, i.y * 3.7), seed + 1.) * .5;
  float hw = sin(f.x * 3.1416) * (.55 + .45 * sin(f.y * 3.1416)), hf = sin(f.y * 3.1416) * (.55 + .45 * sin(f.x * 3.1416));
  float fib = vnoise(warpOver > .5 ? vec2(g.x * 9., g.y * 1.5) : vec2(g.x * 1.5, g.y * 9.), seed + 2.);
  return vec2((warpOver > .5 ? hw : hf) * (.8 + .2 * fib) * (.85 + .3 * slub), 1. - warpOver);
}
// Pressed felt: matted fibres at two scales.
float felt(vec2 q, float seed){
  float f = 0.;
  for (int i = 0; i < 4; i++) { float a = hashi(ivec2(i, 7), seed) * 3.1416; mat2 R = mat2(cos(a), -sin(a), sin(a), cos(a));
    f += vnoise(R * q * vec2(.08, .9), seed + float(i)); }
  return f * .25 * .6 + fbmS(q / 14., seed + 9., 4) * .4;
}
`;

// FNV-1a of a string: the default seed of a preset, so each looks the same on every render.
export function seedOf(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return (h % 997) + 1;
}
