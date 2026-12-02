// Backdrop recipes built from the grain generators (grain.mjs). Each is a GLSL function of q,
// a point in output pixels (y down), reading the preset's uniforms: uBg, uA, uB, uC colours,
// uP and uQ parameters, uSeed. S scales pixel sizes from 1080 lines; px is one output pixel.
// Modes 13 and up; 0 to 12 are the hand-built shaders in studio.mjs.
export const RECIPE_MODES = {
  gradient: 13, solid: 14, dither: 15, duotone: 16, cork: 17, lino: 18, anodised: 19,
  concrete: 20, paper: 21, stripes: 22, checker: 23, topo: 24, fabric: 25, riso: 26,
};

export const RECIPES_GLSL = `
float S_(){ return uRes.y / 1080.; }
vec2 ctr(vec2 q){ return (q - uRes * .5) / uRes.y; }
float aspect_(){ return uRes.x / uRes.y; }
// A broad key light from a corner (uQ.zw in frame fractions, default above left).
float keyAt(vec2 q, vec2 at, float k){ vec2 u = (q - uRes * at) / uRes.y; return exp(-dot(u, u) * k); }

// 13. Grainy gradient. uP: stops, angle, warp, radial. Fine tooth so it reads as print.
vec3 rGradient(vec2 q){
  vec3 c = grainyGradient(ctr(q), uBg, uA, uB, uC, uP.x, uP.y, uP.z, uSeed, uP.w, aspect_());
  c *= 1. + (fbmS(q / (2.5 * S_()), uSeed + 7., 2) - .5) * .045;
  return c * vignette(q, .16);
}
// 14. Solid ink under a soft key light. The lit side drifts toward uA in OKLab, the way coloured
// paper warms under a lamp. uP: falloff, key x, key y, mottle.
vec3 rSolid(vec2 q){
  float key = keyAt(q, uP.yz, uP.x);
  vec3 c = mixOk(uBg, uA, key * .6);
  float mott = (fbmS(q / uRes.y * 2.5, uSeed, 5) - .5) * uP.w;
  return c * (.8 + .28 * key + mott) * vignette(q, .24);
}
// 15. Ordered dither: ink uA on paper uBg, density rising from the centre to the frame edges.
// uP: cell px, reach, start, warp.
vec3 rDither(vec2 q){
  vec2 u = ctr(q);
  float w = (fbmS(u * 1.4, uSeed, 5) - .5) * uP.w;
  float level = clamp(length(u * vec2(.82, 1.12)) * uP.y - uP.z + w, 0., 1.);
  float ink = dither(q, level, uP.x * S_());
  vec3 paper = uBg * (1. + (fbmS(q / (3. * S_()), uSeed + 3., 3) - .5) * .06);
  return mix(paper, uA * (.92 + .16 * vnoise(q / (40. * S_()), uSeed + 4.)), ink);
}
// 16. Duotone screenprint: two halftone plates at 15 and 75 degrees from opposite corners,
// multiplied on paper, the second plate a few pixels off register. uP: cell px, reach, misregister.
vec3 rDuotone(vec2 q){
  vec2 u = ctr(q); float S = S_(), a = aspect_();
  float w = (fbmS(u * 1.3, uSeed, 5) - .5) * .35;
  float ca = smoothstep(uP.y, .05, length((u - vec2(-.5 * a, -.5)) * vec2(.75, 1.)) + w);
  float cb = smoothstep(uP.y, .05, length((u - vec2(.5 * a, .5)) * vec2(.75, 1.)) - w);
  vec2 off = vec2(uP.z, -uP.z * .6) * S;
  float ia = halftone(q, ca * .82, uP.x * S, 15., 1. / uBgCam.z, uSeed + 1.);
  float ib = halftone(q + off, cb * .82, uP.x * S, 75., 1. / uBgCam.z, uSeed + 2.);
  vec3 paper = uBg * (1. + (fbmS(q / (3. * S), uSeed + 3., 3) - .5) * .05);
  return paper * mix(vec3(1), uA, ia * .95) * mix(vec3(1), uB, ib * .95);
}
// 17. Cork: pressed granules in three browns, darker seams, a few deep pores.
vec3 rCork(vec2 q){
  float S = S_(); vec2 w1 = worley(q / (6. * S), uSeed), w2 = worley(q / (17. * S), uSeed + 3.);
  float tone = mix(w1.y, w2.y, .45);
  vec3 c = tone < .5 ? mixOk(uB, uBg, tone * 2.) : mixOk(uBg, uA, tone * 2. - 1.);
  c *= .78 + .3 * smoothstep(.0, .55, w1.x) * (.7 + .3 * w2.x);
  vec2 p = worley(q / (13. * S), uSeed + 7.);
  c *= 1. - .55 * step(.86, p.y) * smoothstep(.22, .1, p.x);
  c *= 1. + (vnoise(q / (1.2 * S), uSeed + 8.) - .5) * .1;
  return c * (.85 + .2 * keyAt(q, vec2(.25, -.1), .5)) * vignette(q, .25);
}
// 18. Marbled linoleum: long warped streaks of uA through uBg, uB flecks, a jute back texture.
vec3 rLino(vec2 q){
  vec2 u = q / uRes.y;
  vec2 w = vec2(fbmS(u * vec2(.8, 3.), uSeed, 5), fbmS(u * vec2(.8, 3.) + 4., uSeed + 1., 5));
  // Calendered marble: thin veins stretched along x, low contrast, plus fine flecks.
  float m = fbmS(vec2(u.x * .5, u.y * 9.) + w * 1.6, uSeed + 2., 6);
  float vein = 1. - smoothstep(.0, .05, abs(m - .5));
  vec3 c = mixOk(uBg, uA, smoothstep(.3, .75, m) * .55 + vein * .35);
  float fl = step(.93, hashi(ivec2(floor(q / (2. * S_()))), uSeed + 3.)) * smoothstep(.45, .6, fbmS(u * 6., uSeed + 4., 3));
  c = mixOk(c, uB, fl * .3);
  c *= 1. + (vnoise(q / (1.5 * S_()), uSeed + 4.) - .5) * .05;
  return c * (.82 + .26 * keyAt(q, vec2(.3, -.15), .45)) * vignette(q, .22);
}
// 19. Anodised aluminium: bead-blasted micro texture, faint brushing, a satin highlight band.
vec3 rAnodised(vec2 q){
  float S = S_(); vec2 u = q / uRes.y;
  float bead = vnoise(q / (.9 * S), uSeed) + vnoise(q / (2.2 * S), uSeed + 1.) - 1.;
  float brush = vnoise(vec2(q.x / (300. * S), q.y / (1.4 * S)), uSeed + 2.) - .5;
  float band = exp(-pow((u.x / aspect_() - .28 - .3 * u.y) / .32, 2.));
  vec3 c = uBg * (.66 + .5 * band) * (1. + bead * .07 + brush * .06);
  return (c + band * .05 * mixOk(uBg, vec3(1), .7)) * vignette(q, .3);
}
// 20. Poured concrete: two scales of mottle, pale aggregate, scattered air pits, a trowel sweep.
vec3 rConcrete(vec2 q){
  float S = S_(); vec2 u = q / uRes.y;
  float m = fbmS(u * 2.6, uSeed, 6), m2 = fbmS(u * 13., uSeed + 1., 4);
  float sweep = sin((u.x + .35 * fbmS(u * .8, uSeed + 9., 3)) * 3.) * .025;
  vec3 c = uBg * (.8 + .32 * m + .12 * (m2 - .5) + sweep);
  vec2 a = worley(q / (4.5 * S), uSeed + 2.);
  c = mix(c, uA, step(.8, a.y) * smoothstep(.38, .2, a.x) * .45);
  vec2 p = worley(q / (21. * S), uSeed + 3.);
  float pit = step(.82, p.y) * smoothstep(.15, .07, p.x);
  c *= 1. - pit * .5; c += pit * .03 * smoothstep(.0, .15, p.x);
  return c * (.86 + .2 * keyAt(q, vec2(.3, -.1), .5)) * vignette(q, .25);
}
// 21. Paper: fibres, tooth, dark flecks (uP.y), and an optional printed grid (uP.x) in uA.
vec3 rPaper(vec2 q){
  float S = S_(), px = 1. / uBgCam.z;
  float fib = felt(q / S, uSeed);
  float tooth = fbmS(q / (2.2 * S), uSeed + 5., 3);
  vec3 c = uBg * (.92 + .1 * tooth + .08 * (fib - .5));
  float a = hashi(ivec2(3, 9), uSeed) * 3.1416; mat2 R = mat2(cos(a), -sin(a), sin(a), cos(a));
  float fl = smoothstep(.9, .96, vnoise(R * q / S * vec2(.05, .5), uSeed + 6.)) * smoothstep(.5, .7, vnoise(q / (60. * S), uSeed + 7.));
  c = mixOk(c, uB, fl * uP.y);
  if (uP.x > .5) {
    float g = uRes.y / 36.; vec2 o = q - uRes * .5;
    float fine = max(gridLine(o.x, g, .9 * px), gridLine(o.y, g, .9 * px));
    float bold = max(gridLine(o.x, g * 4., 1.8 * px), gridLine(o.y, g * 4., 1.8 * px));
    c = mixOk(c, uA, max(fine * .35, bold * .7) * (.85 + .15 * tooth));
  }
  return c * (.88 + .16 * keyAt(q, vec2(.3, -.15), .45)) * vignette(q, .2);
}
// Shared by stripes and checker: a soft-edged band of width .5 of the period, ink spread
// noise on the edge. x is in periods; returns ink 0..1.
float band_(float x, float periodPx, float spread){
  float f = fract(x), d = (.25 - min(f, 1. - f)) * periodPx + spread;
  return smoothstep(-.7, .7, d * uBgCam.z) ;
}
// 22. Stripes: uBg and uA bands, uP: period (frame heights), angle, ink spread px.
vec3 rStripes(vec2 q){
  float a = radians(uP.y), per = uP.x * uRes.y; vec2 d = vec2(cos(a), sin(a));
  float spread = (fbmS(q / (4. * S_()), uSeed, 4) - .5) * uP.z * S_();
  float ink = band_(dot(q - uRes * .5, d) / per, per, spread);
  float dens = .88 + .12 * fbmS(q / (70. * S_()), uSeed + 2., 4);
  vec3 paper = uBg * (1. + (fbmS(q / (2.5 * S_()), uSeed + 3., 3) - .5) * .05);
  return mix(paper, uA * dens, ink) * vignette(q, .2);
}
// 23. Checker: two bands crossed, XOR. uP: square (frame heights), angle, spread px.
vec3 rChecker(vec2 q){
  float a = radians(uP.y), per = uP.x * 2. * uRes.y; vec2 d = vec2(cos(a), sin(a)), n = vec2(-d.y, d.x);
  float spread = (fbmS(q / (4. * S_()), uSeed, 4) - .5) * uP.z * S_();
  vec2 o = q - uRes * .5;
  float s1 = band_(dot(o, d) / per + .25, per, spread), s2 = band_(dot(o, n) / per + .25, per, spread);
  float ink = s1 + s2 - 2. * s1 * s2;
  float dens = .88 + .12 * fbmS(q / (70. * S_()), uSeed + 2., 4);
  vec3 paper = uBg * (1. + (fbmS(q / (2.5 * S_()), uSeed + 3., 3) - .5) * .05);
  return mix(paper, uA * dens, ink) * vignette(q, .2);
}
// 24. Topographic contours of an fbm terrain: uA lines on uBg, every fifth line heavier, the
// low ground a touch darker. uP: levels, line px, terrain scale.
vec3 rTopo(vec2 q){
  vec2 u = q / uRes.y; float px = 1. / uBgCam.z;
  float h = fbmS(u * uP.z, uSeed, 4);
  float n = h * uP.x, fw = fwidth(n);
  float dist = abs(fract(n - .5) - .5) / max(fw, 1e-5) * px;
  float idx = 1. - step(.5, abs(mod(floor(n + .5), 5.)));
  float wpx = uP.y * S_() * (1. + idx * 1.1);
  float line = 1. - smoothstep(wpx * .5, wpx * .5 + px, dist);
  vec3 c = uBg * (.9 + .2 * smoothstep(.2, .8, h)) * (1. + (fbmS(q / (2.5 * S_()), uSeed + 3., 3) - .5) * .04);
  return mixOk(c, uA, line * (.7 + .3 * idx)) * vignette(q, .22);
}
// 25. Fabric: uP.x thread px, uP.y kind (0 plain, 1 twill, 2 felt). Warp uBg, weft uA.
vec3 rFabric(vec2 q){
  float S = S_(); vec3 c;
  if (uP.y > 1.5) { float f = felt(q / S, uSeed); c = mixOk(uBg * .82, uA, f * .55) * (.8 + .4 * f); }
  else { vec2 w = weave(q / (uP.x * S), uP.y, uSeed);
    c = mixOk(uBg, uA, w.y * .85) * (.62 + .48 * w.x);
    c *= .92 + .16 * fbmS(q / (120. * S), uSeed + 5., 4); }
  return c * (.8 + .3 * keyAt(q, vec2(.3, -.15), .45)) * vignette(q, .25);
}
// 26. Riso print: two inks on paper with real riso plates (stochastic screen, uneven ink,
// misregistration). uP.x picks the composition: 0 large overlapping discs, 1 bands.
vec3 rRiso(vec2 q){
  vec2 u = ctr(q); float S = S_(), a = aspect_();
  float w = (fbmS(u * 1.5, uSeed, 5) - .5) * .25;
  float ca, cb;
  if (uP.x < .5) {
    ca = smoothstep(.62, .58, length(u - vec2(-.42 * a, -.28)) + w) * .9;
    cb = smoothstep(.55, .51, length(u - vec2(.38 * a, .32)) - w) * .85;
    ca = max(ca, smoothstep(.52, .2, length(u - vec2(-.42 * a, -.28))) * .2);
  } else {
    float k = dot(u, normalize(vec2(1., .55))) + w;
    ca = smoothstep(.04, .0, abs(fract(k * 2.6) - .5) - .22) * .88;
    cb = smoothstep(.5, -.2, k) * .7;
  }
  vec3 paper = uBg * (1. + (fbmS(q / (2.5 * S), uSeed + 3., 3) - .5) * .05);
  vec3 c = risoInk(paper, uA, ca, q, uSeed + 1., 1.4 * S);
  return risoInk(c, uB, cb, q + vec2(4., -3.) * S, uSeed + 2., 1.4 * S);
}
vec3 recipeFor(vec2 q){
  if (uMode < 13.5) return rGradient(q);
  if (uMode < 14.5) return rSolid(q);
  if (uMode < 15.5) return rDither(q);
  if (uMode < 16.5) return rDuotone(q);
  if (uMode < 17.5) return rCork(q);
  if (uMode < 18.5) return rLino(q);
  if (uMode < 19.5) return rAnodised(q);
  if (uMode < 20.5) return rConcrete(q);
  if (uMode < 21.5) return rPaper(q);
  if (uMode < 22.5) return rStripes(q);
  if (uMode < 23.5) return rChecker(q);
  if (uMode < 24.5) return rTopo(q);
  if (uMode < 25.5) return rFabric(q);
  return rRiso(q);
}
`;
