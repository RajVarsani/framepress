// Studio look: composites each captured page frame as a window on a backdrop, with a
// spring camera, motion blur from subframes and a drawn cursor. Runs on the GPU in a
// second headless page; the recorded page itself is never transformed.
import { readFile } from 'node:fs/promises';

// Window frame proportions as fractions of the output's short side, measured on public
// Screen Studio exports: 10% top and bottom padding, corner radius about 0.7% of frame
// height, one soft shadow with sigma 0.035 to 0.048 and drop 0.017 to 0.036 of frame height.
// Shadow layers are [dx, dy, sigma, alpha]; the first is a tight contact shadow.
export const LOOK = { pad: 0.10, radius: 0.009, shadow: [[0, 0.003, 0.004, 0.22], [0, 0.024, 0.04, 0.55]] };

export function layoutFor(take) {
  const [W, H] = take.output, C = take.clip ?? { x: 0, y: 0, width: take.width, height: take.height }, aspect = C.width / C.height;
  const pad = take.backdrop === 'none' ? 0 : LOOK.pad * Math.min(W, H);
  let w = W - 2 * pad, h = w / aspect;
  if (h > H - 2 * pad) { h = H - 2 * pad; w = h * aspect; }
  const win = { x: (W - w) / 2, y: (H - h) / 2, w, h };
  return { W, H, win, clip: C, s0: w / C.width, radius: take.backdrop === 'none' ? 0 : LOOK.radius * Math.min(W, H) };
}

const vert = `#version 300 es
in vec2 a; out vec2 v; void main(){ v = a; gl_Position = vec4(a * 2. - 1., 0, 1); }`;

const sceneFrag = `#version 300 es
precision highp float;
uniform vec2 uRes; uniform vec3 uCam; uniform vec4 uWin; uniform float uRad, uPlain, uFlat; uniform vec3 uBg;
uniform vec4 uSh0, uSh1; uniform sampler2D uPage;
out vec4 o;
float h21(vec2 p){ p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float sdBox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
float erf_(float x){ float a = .147, x2 = x * x; return sign(x) * sqrt(1. - exp(-x2 * (1.2732 + a * x2) / (1. + a * x2))); }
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
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 q = (p - uRes * .5) / uCam.z + uCam.xy;
  float px = 1. / uCam.z;
  vec2 c = uWin.xy + uWin.zw * .5, hb = uWin.zw * .5;
  vec3 col = uPlain > .5 ? vec3(1) : uFlat > .5 ? flatBackdrop(q) : pow(backdrop(q), vec3(1. / 2.2));
  if (uPlain < .5) {
    float sh = 0.;
    for (int i = 0; i < 2; i++) { vec4 S = i == 0 ? uSh0 : uSh1;
      float dd = sdBox(q - c - S.xy, hb, uRad);
      sh = 1. - (1. - sh) * (1. - S.w * .5 * (1. - erf_(dd / (S.z * 1.4142)))); }
    col *= 1. - sh;
  }
  float dw = sdBox(q - c, hb, uRad);
  vec2 uv = (q - uWin.xy) / uWin.zw;
  vec3 pg = texture(uPage, uv).rgb;
  float cov = clamp(.5 - dw / px, 0., 1.);
  col = mix(col, pg, cov);
  // A hairline where glass meets steel, like a real window edge.
  col = mix(col, vec3(0), (uPlain > .5 ? 0. : .16) * clamp(1. - abs(dw / px + .5), 0., 1.));
  o = vec4(col, 1);
}`;

const cursorVert = `#version 300 es
in vec2 a; uniform vec2 uRes, uTip, uOff; uniform float uSize, uAng, uPress; out vec2 v;
void main(){
  vec2 l = (vec2(-60., -120.) / 360. + a) * uSize * uPress;
  float c = cos(uAng), s = sin(uAng);
  vec2 p = uTip + vec2(c * l.x - s * l.y, s * l.x + c * l.y) + uOff;
  v = vec2(1. - a.x, a.y);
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

function compositorPage(W, H, cursorDataUrl, plain, bg) {
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:#000;overflow:hidden}canvas{display:block}
#cap{position:absolute;left:50%;bottom:${Math.round(H * 0.045)}px;transform:translate(-50%,0);opacity:0;white-space:nowrap;
display:flex;align-items:center;gap:${Math.round(W * 0.012)}px;padding:${Math.round(W * 0.0125)}px ${Math.round(W * 0.02)}px;border-radius:999px;
background:rgba(16,18,20,.72);backdrop-filter:blur(14px) saturate(1.2);-webkit-backdrop-filter:blur(14px);
box-shadow:0 1px 0 rgba(255,255,255,.10) inset,0 0 0 1px rgba(255,255,255,.06),0 10px 30px rgba(0,0,0,.25);
font:500 ${Math.round(W * 0.0225)}px/1.2 "SF Mono",ui-monospace,Menlo,monospace;letter-spacing:-.01em;color:#f2f3ee;-webkit-font-smoothing:antialiased}
#cap b{font:600 ${Math.round(W * 0.0175)}px/1 -apple-system,"Helvetica Neue",sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#f5c542}
#cap i{font-style:normal;color:#9da29a}
</style><canvas id="c" width="${W}" height="${H}"></canvas><div id="cap"></div>
<script>
const W=${W},H=${H},PLAIN=${plain},BG=${JSON.stringify(bg)};
const gl=c.getContext('webgl2',{antialias:false,preserveDrawingBuffer:true,premultipliedAlpha:false});
gl.getExtension('EXT_color_buffer_float');
const sh=(t,s)=>{const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);if(!gl.getShaderParameter(x,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(x));return x};
const prog=(v,f)=>{const p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,v));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,f));gl.bindAttribLocation(p,0,'a');gl.linkProgram(p);
  const u={};const n=gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);for(let i=0;i<n;i++){const nm=gl.getActiveUniform(p,i).name;u[nm.replace('[0]','')]=gl.getUniformLocation(p,nm)}return{p,u}};
const P={scene:prog(${JSON.stringify(vert)},${JSON.stringify(sceneFrag)}),cursor:prog(${JSON.stringify(cursorVert)},${JSON.stringify(cursorFrag)}),
  accum:prog(${JSON.stringify(vert)},${JSON.stringify(accumFrag)}),fin:prog(${JSON.stringify(vert)},${JSON.stringify(finalFrag)})};
const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0,1,0,0,1,1,1]),gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
const tex=(mip)=>{const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,mip?gl.LINEAR_MIPMAP_LINEAR:gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);return t};
const target=fmt=>{const t=tex(false);gl.texImage2D(gl.TEXTURE_2D,0,fmt,W,H,0,gl.RGBA,fmt===gl.RGBA16F?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,null);
  const f=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,f);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t,0);return{t,f}};
const sub=target(gl.RGBA8),acc=target(gl.RGBA16F);
const pageTex=tex(true),curTex=tex(true);
let curReady=null;
if(${!!cursorDataUrl}){const im=new Image();im.src=${JSON.stringify(cursorDataUrl || '')};curReady=im.decode().then(()=>{gl.bindTexture(gl.TEXTURE_2D,curTex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,im);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.generateMipmap(gl.TEXTURE_2D)})}
window.ready=Promise.resolve(curReady);
window.setPage=async b64=>{const bin=Uint8Array.from(atob(b64),ch=>ch.charCodeAt(0));const bmp=await createImageBitmap(new Blob([bin],{type:'image/jpeg'}));
  gl.bindTexture(gl.TEXTURE_2D,pageTex);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,bmp);gl.generateMipmap(gl.TEXTURE_2D);bmp.close()};
window.draw=f=>{
  gl.viewport(0,0,W,H);
  gl.bindFramebuffer(gl.FRAMEBUFFER,acc.f);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
  const n=f.subs.length;
  for(const s of f.subs){
    gl.bindFramebuffer(gl.FRAMEBUFFER,sub.f);gl.disable(gl.BLEND);
    let u=P.scene.u;gl.useProgram(P.scene.p);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,pageTex);gl.uniform1i(u.uPage,0);
    gl.uniform2f(u.uRes,W,H);gl.uniform3f(u.uCam,s.cam.x,s.cam.y,s.cam.z);gl.uniform4f(u.uWin,f.win.x,f.win.y,f.win.w,f.win.h);
    gl.uniform1f(u.uRad,f.radius);gl.uniform1f(u.uPlain,PLAIN);gl.uniform1f(u.uFlat,BG?1:0);gl.uniform3fv(u.uBg,BG||[0,0,0]);gl.uniform4fv(u.uSh0,f.shadow[0]);gl.uniform4fv(u.uSh1,f.shadow[1]);
    gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    if(s.cursor){u=P.cursor.u;gl.useProgram(P.cursor.p);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      gl.bindTexture(gl.TEXTURE_2D,curTex);gl.uniform1i(u.uTex,0);gl.uniform2f(u.uRes,W,H);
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
  gl.finish();
};
</script>`;
}

export async function createStudio(browser, take) {
  const L = layoutFor(take);
  const cursorUrl = take.cursor ? `data:image/png;base64,${(await readFile(take.cursor)).toString('base64')}` : null;
  const page = await browser.newPage({ viewport: { width: L.W, height: L.H }, deviceScaleFactor: 1 });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const hex = take.backdrop === 'cobalt' ? '#2f4fd6' : /^#/.test(take.backdrop) ? take.backdrop : null;
  const bg = hex && [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  await page.setContent(compositorPage(L.W, L.H, cursorUrl, take.backdrop === 'none' ? 1 : 0, bg));
  await page.evaluate(() => window.ready);
  if (errors.length) throw Error(`Compositor: ${errors.join('\n')}`);
  const shadow = LOOK.shadow.map(([x, y, b, a]) => [x * L.H, y * L.H, b * L.H, bg ? a * .8 : a]);
  return {
    layout: L,
    // Page CSS point to composite point.
    toComposite: (x, y) => ({ x: L.win.x + (x - L.clip.x) * L.s0, y: L.win.y + (y - L.clip.y) * L.s0 }),
    async render(pageJpeg, frame) {
      await page.evaluate(b64 => window.setPage(b64), pageJpeg);
      await page.evaluate(f => window.draw(f), { ...frame, win: L.win, radius: L.radius, shadow });
      if (errors.length) throw Error(`Compositor: ${errors.join('\n')}`);
      // Playwright's capture covers the whole output; a raw CDP clip came back cropped.
      return (await page.screenshot({ type: 'jpeg', quality: 97 })).toString('base64');
    },
    close: () => page.close(),
  };
}
