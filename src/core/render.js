// core/render.js — renderer, low-res target, post pass (depth/crease outlines, OKLab palette
// quantisation, 4x4 ordered dither) and nearest-neighbour upscale with sub-texel camera snapping.
// Writes: SC.render
//
// Frame: scene -> sceneRT (lowW x lowH, depth texture) -> post -> postRT (low) -> blit -> canvas.
// The low-res size = ceil(devicePixels / scale) + 2*margin, scale = round(pixelSize * dpr).

var R = SC.module('render', { order: 100 });
R.margin = 2; R.scale = 3; R.lowW = 320; R.lowH = 180; R.viewW = 316; R.viewH = 176;
R.snap = { x: 0, y: 0 };          // sub-texel offset of the true camera vs the snapped one (texels)
R.ditherOrigin = { x: 0, y: 0 };  // snapped camera position in texels (keeps the dither glued to the world)
R.stats = { calls: 0, tris: 0 };

var VS = [
  'varying vec2 vUv;',
  'void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }'
].join('\n');

var POST_FS = [
  'varying vec2 vUv;',
  'uniform sampler2D tColor; uniform highp sampler2D tDepth;',
  'uniform vec2 res; uniform float near; uniform float far; uniform float texelWorld;',
  'uniform float outline; uniform float dither; uniform float quant; uniform vec2 ditherOrigin;',
  'uniform vec3 palRGB[64]; uniform vec3 palLab[64];',
  'float lin(float d){ return near + d * (far - near); }',
  'float D(vec2 uv){ return lin(texture2D(tDepth, uv).x); }',
  'vec3 toLin(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }',
  'vec3 oklab(vec3 c){',
  '  c = toLin(clamp(c, 0.0, 1.0));',
  '  float l = 0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b;',
  '  float m = 0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b;',
  '  float s = 0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b;',
  '  l = pow(max(l, 0.0), 1.0/3.0); m = pow(max(m, 0.0), 1.0/3.0); s = pow(max(s, 0.0), 1.0/3.0);',
  '  return vec3(0.2104542553*l + 0.7936177850*m - 0.0040720468*s, 1.9779984951*l - 2.4285922050*m + 0.4505937099*s, 0.0259040371*l + 0.7827717662*m - 0.8086757660*s);',
  '}',
  'float bayer2(vec2 a){ a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }',
  'float bayer4(vec2 a){ return bayer2(0.5 * a) * 0.25 + bayer2(a); }',
  'void main(){',
  '  vec2 tx = 1.0 / res;',
  '  vec3 col = texture2D(tColor, vUv).rgb;',
  '  float raw = texture2D(tDepth, vUv).x;',
  '  if (outline > 0.5 && raw < 0.99999) {',
  '    float dc = lin(raw);',
  '    float dl = D(vUv - vec2(tx.x, 0.0)), dr = D(vUv + vec2(tx.x, 0.0));',
  '    float dd = D(vUv - vec2(0.0, tx.y)), du = D(vUv + vec2(0.0, tx.y));',
  '    float thr = texelWorld * 2.5 + 0.08;',
  '    float farDiff = max(max(dl - dc, dr - dc), max(dd - dc, du - dc));',
  '    if (farDiff > thr) {',
  '      col *= 0.45;',                                         // silhouette: darken the near side
  '    } else {',
  '      float lap = (dl + dr + dd + du) * 0.25 - dc;',         // >0 convex crease, <0 concave
  '      float ct = texelWorld * 0.18;',
  '      if (lap > ct) col = min(col * 1.22 + 0.03, vec3(1.0));',
  '      else if (lap < -ct) col *= 0.86;',
  '    }',
  '  }',
  '  if (quant > 0.5) {',
  '    vec3 L = oklab(col);',
  '    float b = bayer4(gl_FragCoord.xy + ditherOrigin) - 0.46875;',
  '    L.x += b * dither * 0.085; L.y += b * dither * 0.02; L.z += b * dither * 0.02;',
  '    float best = 1e9; vec3 bc = col;',
  '    for (int i = 0; i < 64; i++) {',
  '      vec3 d = L - palLab[i]; d.x *= 1.35;',
  '      float e = dot(d, d);',
  '      if (e < best) { best = e; bc = palRGB[i]; }',
  '    }',
  '    col = bc;',
  '  }',
  '  gl_FragColor = vec4(col, 1.0);',
  '}'
].join('\n');

var BLIT_FS = [
  'uniform sampler2D tex; uniform vec2 lowRes; uniform vec2 deviceRes; uniform float scale; uniform vec2 snap;',
  'void main(){',
  '  vec2 t = (gl_FragCoord.xy - deviceRes * 0.5) / scale + lowRes * 0.5 + snap;',
  '  vec2 uv = (floor(t) + 0.5) / lowRes;',
  '  gl_FragColor = vec4(texture2D(tex, uv).rgb, 1.0);',
  '}'
].join('\n');

// init (visual mode only — render is not headless): the scene exists before any non-core module's init
R.init = function () {
  R.scene = new THREE.Scene();
  R.scene.background = new THREE.Color(SC.palette.c.sky);
  R.stage = document.getElementById('sc-stage') || document.body;
  R.resize();
};
R.initVisual = function () {
  if (SC.config.smoke) { R.renderer = null; R.resize(); return; }
  var r = R.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false, depth: true, alpha: false });
  r.setPixelRatio(1);
  r.shadowMap.enabled = true;
  r.shadowMap.type = THREE.BasicShadowMap;
  r.shadowMap.autoUpdate = true;
  R.canvas = r.domElement;
  R.canvas.id = 'sc-canvas';
  R.canvas.style.width = '100%'; R.canvas.style.height = '100%'; R.canvas.style.display = 'block';
  R.canvas.style.touchAction = 'none';
  R.stage.appendChild(R.canvas);

  var palRGB = SC.palette.rgbList.map(function (c) { return new THREE.Vector3(c[0], c[1], c[2]); });
  var palLab = SC.palette.labList.map(function (c) { return new THREE.Vector3(c[0], c[1], c[2]); });
  R.postMat = new THREE.ShaderMaterial({
    vertexShader: VS, fragmentShader: POST_FS, depthTest: false, depthWrite: false,
    uniforms: {
      tColor: { value: null }, tDepth: { value: null }, res: { value: new THREE.Vector2(1, 1) },
      near: { value: 1 }, far: { value: 1000 }, texelWorld: { value: 0.1 },
      outline: { value: 1 }, dither: { value: 0.55 }, quant: { value: 1 }, ditherOrigin: { value: new THREE.Vector2() },
      palRGB: { value: palRGB }, palLab: { value: palLab }
    }
  });
  R.blitMat = new THREE.ShaderMaterial({
    vertexShader: VS, fragmentShader: BLIT_FS, depthTest: false, depthWrite: false,
    uniforms: { tex: { value: null }, lowRes: { value: new THREE.Vector2(1, 1) }, deviceRes: { value: new THREE.Vector2(1, 1) }, scale: { value: 3 }, snap: { value: new THREE.Vector2() } }
  });
  R.quadScene = new THREE.Scene();
  R.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  R.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), R.postMat);
  R.quad.frustumCulled = false;
  R.quadScene.add(R.quad);

  R.resize();
  window.addEventListener('resize', function () { R.resize(); });
  if (typeof ResizeObserver !== 'undefined') { R._ro = new ResizeObserver(function () { R.resize(); }); R._ro.observe(R.stage); }
  SC.bus.on('setting:changed', function (e) {
    if (e.key === 'pixelSize') R.resize();
  });
};

function makeTargets() {
  if (R.sceneRT) { R.sceneRT.dispose(); R.sceneRT.depthTexture.dispose(); R.postRT.dispose(); }
  var opt = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, format: THREE.RGBAFormat, depthBuffer: true, stencilBuffer: false, generateMipmaps: false };
  R.sceneRT = new THREE.WebGLRenderTarget(R.lowW, R.lowH, opt);
  R.sceneRT.depthTexture = new THREE.DepthTexture(R.lowW, R.lowH);
  R.sceneRT.depthTexture.type = THREE.UnsignedIntType;
  R.sceneRT.depthTexture.format = THREE.DepthFormat;
  R.postRT = new THREE.WebGLRenderTarget(R.lowW, R.lowH, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false, generateMipmaps: false });
}

R.resize = function () {
  var st = R.stage;
  var w = Math.max(1, (st && st.clientWidth) || (typeof window !== 'undefined' ? window.innerWidth : 1280) || 1280);
  var h = Math.max(1, (st && st.clientHeight) || (typeof window !== 'undefined' ? window.innerHeight : 720) || 720);
  var dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 3);
  var dw = Math.round(w * dpr), dh = Math.round(h * dpr);
  var scale = Math.max(1, Math.round(SC.settings.get('pixelSize') * dpr));
  var viewW = Math.ceil(dw / scale), viewH = Math.ceil(dh / scale);
  var changed = viewW !== R.viewW || viewH !== R.viewH || dw !== R.deviceW || dh !== R.deviceH || scale !== R.scale;
  R.cssW = w; R.cssH = h; R.dpr = dpr; R.deviceW = dw; R.deviceH = dh; R.scale = scale;
  R.viewW = viewW; R.viewH = viewH; R.lowW = viewW + 2 * R.margin; R.lowH = viewH + 2 * R.margin;
  if (!R.renderer) { if (changed) SC.bus.emit('render:resize', { w: w, h: h, lowW: R.lowW, lowH: R.lowH, scale: scale }); return; }
  if (!changed && R.sceneRT) return;
  R.renderer.setSize(dw, dh, false);
  makeTargets();
  R.postMat.uniforms.res.value.set(R.lowW, R.lowH);
  R.blitMat.uniforms.lowRes.value.set(R.lowW, R.lowH);
  R.blitMat.uniforms.deviceRes.value.set(dw, dh);
  R.blitMat.uniforms.scale.value = scale;
  SC.bus.emit('render:resize', { w: w, h: h, lowW: R.lowW, lowH: R.lowH, scale: scale });
};

// World size of one low-res texel for a given orthographic zoom (visible world height in metres)
// zoom = visible world height, but on portrait screens keep at least 1.25 × zoom of width visible
R.texelWorld = function (zoom) { return Math.max(zoom / R.viewH, zoom * 1.25 / R.viewW); };

R.render = function () {
  var r = R.renderer;
  if (!r || !SC.cam || !SC.cam.camera) return;
  var cam = SC.cam.camera, S = SC.settings.values;
  r.setRenderTarget(R.sceneRT);
  r.render(R.scene, cam);
  R.stats.calls = r.info.render.calls; R.stats.tris = r.info.render.triangles;
  var u = R.postMat.uniforms;
  u.tColor.value = R.sceneRT.texture; u.tDepth.value = R.sceneRT.depthTexture;
  u.near.value = cam.near; u.far.value = cam.far; u.texelWorld.value = R.texelWorld(SC.cam.zoom);
  u.outline.value = S.outlines ? 1 : 0; u.dither.value = S.dither; u.quant.value = S.palette ? 1 : 0;
  u.ditherOrigin.value.set(((R.ditherOrigin.x % 4) + 4) % 4, ((R.ditherOrigin.y % 4) + 4) % 4);
  R.quad.material = R.postMat;
  r.setRenderTarget(R.postRT);
  r.render(R.quadScene, R.quadCam);
  R.blitMat.uniforms.tex.value = R.postRT.texture;
  R.blitMat.uniforms.snap.value.set(R.snap.x, R.snap.y);
  R.quad.material = R.blitMat;
  r.setRenderTarget(null);
  r.render(R.quadScene, R.quadCam);
};
R.add = function (obj) { R.scene.add(obj); return obj; };
// Set the sky gradient (called by lighting): colours as hex
R.setSky = function (top, bottom) {
  if (!R.scene) return;
  if (!R._sky) {
    R._sky = SC.geo.canvasTex(1, 64, null);
    R._sky.tex.magFilter = THREE.LinearFilter; R._sky.tex.minFilter = THREE.LinearFilter;
  }
  R._sky.redraw(function (ctx, w, h) {
    var g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, SC.util.hex(top)); g.addColorStop(1, SC.util.hex(bottom));
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
  R.scene.background = R._sky.tex;
};
