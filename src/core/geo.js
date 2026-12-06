// core/geo.js — voxel geometry builder (merged, vertex-coloured), material cache, canvas textures.
// Writes: SC.geo   (visual only: call from init/initVisual, never at load time)
//
// Draw-call budget: merge static scenery with a builder (one mesh per builder), use InstancedMesh
// for repeated dynamic things. Colours are hex numbers or SC.palette names.

var G = SC.module('geo', { order: 0 });

function rgbOf(c) { var h = SC.palette.hex(c); return [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255]; }
G.rgb = rgbOf;
G.color = function (c) { return new THREE.Color(SC.palette.hex(c)); };

// ------------------------------------------------------------ Builder
function Builder() { this.p = []; this.n = []; this.c = []; this.i = []; this.v = 0; }
G.builder = function () { return new Builder(); };
Builder.prototype._quad = function (a, b, cc, d, nx, ny, nz, col) {
  // a,b,c,d: [x,y,z] counter-clockwise seen from the normal side
  var v = this.v, P = this.p, N = this.n, C = this.c;
  [a, b, cc, d].forEach(function (q) { P.push(q[0], q[1], q[2]); N.push(nx, ny, nz); C.push(col[0], col[1], col[2]); });
  this.i.push(v, v + 1, v + 2, v, v + 2, v + 3);
  this.v += 4;
};
// Generic transform helper: local (lx,ly,lz) rotated by ry about the box centre axis, then translated
function tf(o, lx, ly, lz) {
  var c = o.c, s = o.s;
  return [o.x + lx * c + lz * s, o.y + ly, o.z - lx * s + lz * c];
}
function tn(o, nx, ny, nz) { return [nx * o.c + nz * o.s, ny, -nx * o.s + nz * o.c]; }
// box(cx, y0, cz, w, h, d, color, opts) — bottom-centred box. opts: { ry, top: color, bottom: true,
// faces: {px,nx,py,ny,pz,nz:false to skip}, shade: true (darken sides slightly for readability) }
Builder.prototype.box = function (cx, y0, cz, w, h, d, color, o) {
  o = o || {};
  var ry = o.ry || 0, T = { x: cx, y: y0, z: cz, c: Math.cos(ry), s: Math.sin(ry) };
  var col = rgbOf(color), top = o.top != null ? rgbOf(o.top) : col, f = o.faces || {};
  var hw = w / 2, hd = d / 2, self = this;
  function face(key, corners, n) {
    if (f[key] === false) return;
    var nn = tn(T, n[0], n[1], n[2]);
    self._quad(tf(T, corners[0][0], corners[0][1], corners[0][2]), tf(T, corners[1][0], corners[1][1], corners[1][2]),
      tf(T, corners[2][0], corners[2][1], corners[2][2]), tf(T, corners[3][0], corners[3][1], corners[3][2]), nn[0], nn[1], nn[2], key === 'py' ? top : col);
  }
  face('px', [[hw, 0, hd], [hw, 0, -hd], [hw, h, -hd], [hw, h, hd]], [1, 0, 0]);
  face('nx', [[-hw, 0, -hd], [-hw, 0, hd], [-hw, h, hd], [-hw, h, -hd]], [-1, 0, 0]);
  face('py', [[-hw, h, hd], [hw, h, hd], [hw, h, -hd], [-hw, h, -hd]], [0, 1, 0]);
  if (o.bottom) face('ny', [[-hw, 0, -hd], [hw, 0, -hd], [hw, 0, hd], [-hw, 0, hd]], [0, -1, 0]);
  face('pz', [[-hw, 0, hd], [hw, 0, hd], [hw, h, hd], [-hw, h, hd]], [0, 0, 1]);
  face('nz', [[hw, 0, -hd], [-hw, 0, -hd], [-hw, h, -hd], [hw, h, -hd]], [0, 0, -1]);
  return this;
};
// boxMinMax(x0,y0,z0,x1,y1,z1,color,opts)
Builder.prototype.boxMinMax = function (x0, y0, z0, x1, y1, z1, color, o) {
  return this.box((x0 + x1) / 2, Math.min(y0, y1), (z0 + z1) / 2, Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), color, o);
};
// Flat horizontal quad (decals, lines) at height y, centred, rotated by ry
Builder.prototype.flat = function (cx, y, cz, w, d, color, o) {
  o = o || {};
  var ry = o.ry || 0, T = { x: cx, y: y, z: cz, c: Math.cos(ry), s: Math.sin(ry) }, hw = w / 2, hd = d / 2;
  this._quad(tf(T, -hw, 0, hd), tf(T, hw, 0, hd), tf(T, hw, 0, -hd), tf(T, -hw, 0, -hd), 0, 1, 0, rgbOf(color));
  return this;
};
// Vertical quad facing +z in its local frame (signs, boards): centre bottom at (cx,y0,cz)
Builder.prototype.panel = function (cx, y0, cz, w, h, color, o) {
  o = o || {};
  var ry = o.ry || 0, T = { x: cx, y: y0, z: cz, c: Math.cos(ry), s: Math.sin(ry) }, hw = w / 2, nn = tn(T, 0, 0, 1);
  this._quad(tf(T, -hw, 0, 0), tf(T, hw, 0, 0), tf(T, hw, h, 0), tf(T, -hw, h, 0), nn[0], nn[1], nn[2], rgbOf(color));
  return this;
};
// Low-poly cylinder (axis Y), seg sides, optional cap
Builder.prototype.cyl = function (cx, y0, cz, r, h, seg, color, o) {
  o = o || {};
  seg = seg || 8;
  var col = rgbOf(color), top = o.top != null ? rgbOf(o.top) : col, r1 = o.r1 != null ? o.r1 : r;
  for (var k = 0; k < seg; k++) {
    var a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2, am = (a0 + a1) / 2;
    var p0 = [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], p1 = [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r];
    var q1 = [cx + Math.cos(a1) * r1, y0 + h, cz + Math.sin(a1) * r1], q0 = [cx + Math.cos(a0) * r1, y0 + h, cz + Math.sin(a0) * r1];
    this._quad(p1, p0, q0, q1, Math.cos(am), (r - r1) / Math.max(0.001, h), Math.sin(am), col);
    if (o.cap !== false) {
      var c = [cx, y0 + h, cz];
      this._quad(c, q1, q0, c, 0, 1, 0, top);
    }
  }
  return this;
};
// Gable roof: ridge along local x, slopes down to +-z. (cx,y0,cz) = centre of eaves rectangle.
Builder.prototype.gable = function (cx, y0, cz, w, h, d, color, o) {
  o = o || {};
  var ry = o.ry || 0, T = { x: cx, y: y0, z: cz, c: Math.cos(ry), s: Math.sin(ry) }, hw = w / 2, hd = d / 2, col = rgbOf(color);
  var sl = Math.sqrt(h * h + hd * hd), ny = hd / sl, nz = h / sl, n1 = tn(T, 0, ny, nz), n2 = tn(T, 0, ny, -nz), ne = tn(T, 1, 0, 0), nw = tn(T, -1, 0, 0);
  this._quad(tf(T, -hw, 0, hd), tf(T, hw, 0, hd), tf(T, hw, h, 0), tf(T, -hw, h, 0), n1[0], n1[1], n1[2], col);
  this._quad(tf(T, hw, 0, -hd), tf(T, -hw, 0, -hd), tf(T, -hw, h, 0), tf(T, hw, h, 0), n2[0], n2[1], n2[2], col);
  var gc = o.gableColor != null ? rgbOf(o.gableColor) : col;
  this._quad(tf(T, hw, 0, hd), tf(T, hw, 0, -hd), tf(T, hw, h, 0), tf(T, hw, h, 0), ne[0], ne[1], ne[2], gc);
  this._quad(tf(T, -hw, 0, -hd), tf(T, -hw, 0, hd), tf(T, -hw, h, 0), tf(T, -hw, h, 0), nw[0], nw[1], nw[2], gc);
  return this;
};
// Append another builder (already in world coords)
Builder.prototype.merge = function (b) {
  var off = this.v;
  Array.prototype.push.apply(this.p, b.p); Array.prototype.push.apply(this.n, b.n); Array.prototype.push.apply(this.c, b.c);
  for (var k = 0; k < b.i.length; k++) this.i.push(b.i[k] + off);
  this.v += b.v;
  return this;
};
Builder.prototype.count = function () { return this.v; };
Builder.prototype.geometry = function () {
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
  g.setIndex(this.v > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
};
// mesh(opts): { material, cast (default true), receive (default true), name }
Builder.prototype.mesh = function (o) {
  o = o || {};
  var m = new THREE.Mesh(this.geometry(), o.material || G.vc());
  m.castShadow = o.cast !== false; m.receiveShadow = o.receive !== false;
  if (o.name) m.name = o.name;
  return m;
};

// ------------------------------------------------------------ materials (cached)
var cache = {};
// Vertex-colour Lambert (the default for builder meshes). opts: { emissive (0..1 self-light), side }
G.vc = function (o) {
  o = o || {};
  var key = 'vc|' + (o.emissive || 0) + '|' + (o.side || 0) + '|' + (o.transparent ? o.opacity : '');
  if (!cache[key]) {
    var m = new THREE.MeshLambertMaterial({ vertexColors: true, side: o.side || THREE.FrontSide });
    if (o.emissive) { m.emissive = new THREE.Color(o.emissive, o.emissive, o.emissive); }
    if (o.transparent) { m.transparent = true; m.opacity = o.opacity; m.depthWrite = false; }
    cache[key] = m;
  }
  return cache[key];
};
// Plain colour Lambert. opts: { emissive: hex, emissiveIntensity, side, transparent, opacity }
G.mat = function (color, o) {
  o = o || {};
  var key = 'l|' + SC.palette.hex(color) + '|' + JSON.stringify(o);
  if (!cache[key]) {
    var m = new THREE.MeshLambertMaterial({ color: SC.palette.hex(color), side: o.side || THREE.FrontSide });
    if (o.emissive != null) { m.emissive = new THREE.Color(SC.palette.hex(o.emissive)); m.emissiveIntensity = o.emissiveIntensity == null ? 1 : o.emissiveIntensity; }
    if (o.transparent) { m.transparent = true; m.opacity = o.opacity == null ? 0.5 : o.opacity; m.depthWrite = false; }
    cache[key] = m;
  }
  return cache[key];
};
// Per-pixel lit material for large flat surfaces lit by spotlights (court, plaza)
G.phong = function (color, o) {
  o = o || {};
  var key = 'p|' + SC.palette.hex(color) + '|' + JSON.stringify(o);
  if (!cache[key]) {
    var m = new THREE.MeshPhongMaterial({ color: SC.palette.hex(color), specular: 0x000000, shininess: 0, vertexColors: !!o.vertexColors });
    if (o.map) m.map = o.map;
    cache[key] = m;
  }
  return cache[key];
};
// Unlit colour (LED faces, lamps, UI-ish props)
G.basic = function (color, o) {
  o = o || {};
  var key = 'b|' + SC.palette.hex(color) + '|' + JSON.stringify(o);
  if (!cache[key]) {
    var m = new THREE.MeshBasicMaterial({ color: SC.palette.hex(color), side: o.side || THREE.FrontSide });
    if (o.transparent) { m.transparent = true; m.opacity = o.opacity == null ? 0.5 : o.opacity; m.depthWrite = false; }
    if (o.additive) { m.blending = THREE.AdditiveBlending; m.transparent = true; m.depthWrite = false; }
    cache[key] = m;
  }
  return cache[key];
};

// ------------------------------------------------------------ canvas textures
// canvasTex(w, h, draw(ctx, w, h)) -> { tex, canvas, ctx, redraw(fn?) }  (nearest filtering, no mips)
G.canvasTex = function (w, h, draw) {
  var cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  var ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  var tex = new THREE.CanvasTexture(cv);
  // crisp when magnified, area-averaged when minified so 1-px glyph strokes never drop out at low resolution
  tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true;
  var o = { tex: tex, canvas: cv, ctx: ctx, w: w, h: h };
  o.redraw = function (fn) { (fn || draw)(ctx, w, h); tex.needsUpdate = true; };
  if (draw) o.redraw();
  return o;
};
// Textured flat quad / panel helpers (single mesh, own material)
G.texPanel = function (texObj, w, h, o) {
  o = o || {};
  var geo = new THREE.PlaneGeometry(w, h);
  var mat = o.unlit ? new THREE.MeshBasicMaterial({ map: texObj.tex, transparent: !!o.transparent }) : new THREE.MeshLambertMaterial({ map: texObj.tex, transparent: !!o.transparent });
  var m = new THREE.Mesh(geo, mat);
  m.castShadow = !!o.cast; m.receiveShadow = o.receive !== false;
  return m;
};
G.add = function (obj) { SC.render.scene.add(obj); return obj; };
