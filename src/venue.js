// venue.js — the club diorama: voxel plinth with chalk strata, cliffs, headland and sea stacks, the
// animated banded sea, beach / boardwalk / food stalls / pier / ferry "MV Gannet", beach practice
// court, plateau plazas (paths, hedges, trees, benches, lamps), clubhouse "The Chalk House" with its
// balcony and the players' tunnel, lighthouse "Saltcliff Light" with clock and beam, LED board,
// media tent, terrace "The Bluff", seagulls, the seven stand sections with their roofs, and the
// retractable roof over Centre Court.
// Writes: SC.venue (and SC.cutaway.roofClosed — shared write, see ARCHITECTURE §3)
//
// API (ARCHITECTURE §13): roof {closed, progress}, setRoof(closed, instant?), ferry {state, pos, yaw},
// ferryArrive() -> Task (emits ferry:docked {pos (gangway on the pier), fans}), ferryDepart(),
// board.show({kind:'score'|'text'|'replay'|'speed'|'idle', text?, tone?, dur?}), clock {h, m, minutes, text},
// seaHeight(x, z) (animated water level, for anything that floats).

var VE = SC.module('venue', { order: 62 });
VE.roof = { closed: false, progress: 0 };
VE.ferry = { state: 'away', pos: { x: 140, y: -22, z: 86 }, yaw: -Math.PI / 2, visible: false };
VE.clock = { h: 10, m: 0, minutes: 600, text: '10:00' };
VE.board = { kind: 'idle', text: '', show: function (o) { boardShow(o || {}); } };
VE.objects = {};

var TOPY = -0.03;       // plateau top; the court surface (court module) sits on it at y 0
var SLAB = -31;         // top of the rock slab; land stacks and the water body start here
var FERRY_FANS = 48;
var GANGWAY = { x: 41.2, y: -19.4, z: 86 };

// ------------------------------------------------------------------ small helpers
function PC() { return SC.palette.c; }
function quad(b, p0, p1, p2, p3, color, hint) {
  var ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
  var bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
  var nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  if (hint && nx * hint[0] + ny * hint[1] + nz * hint[2] < 0) { var t = p1; p1 = p3; p3 = t; nx = -nx; ny = -ny; nz = -nz; }
  var l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  b._quad(p0, p1, p2, p3, nx / l, ny / l, nz / l, SC.geo.rgb(color));
}
// Annular sector (axis Y) between radii r0..r1 and angles a0..a1 (point = c + r(cos a, sin a)).
function ringSector(b, cx, cz, r0, r1, a0, a1, y0, y1, col, o) {
  o = o || {};
  var f = o.faces || {}, topC = o.top != null ? o.top : col, sg = a1 > a0 ? 1 : -1;
  var segs = o.segs || Math.max(1, Math.ceil(Math.abs(a1 - a0) * r1 / 1.2));
  function P(r, a, y) { return [cx + r * Math.cos(a), y, cz + r * Math.sin(a)]; }
  for (var i = 0; i < segs; i++) {
    var aa = a0 + (a1 - a0) * i / segs, ab = a0 + (a1 - a0) * (i + 1) / segs, am = (aa + ab) / 2;
    var rad = [Math.cos(am), 0, Math.sin(am)];
    if (f.top !== false) quad(b, P(r0, aa, y1), P(r1, aa, y1), P(r1, ab, y1), P(r0, ab, y1), topC, [0, 1, 0]);
    if (f.bottom) quad(b, P(r0, aa, y0), P(r1, aa, y0), P(r1, ab, y0), P(r0, ab, y0), col, [0, -1, 0]);
    if (f.outer !== false) quad(b, P(r1, aa, y0), P(r1, ab, y0), P(r1, ab, y1), P(r1, aa, y1), o.outerColor != null ? o.outerColor : col, rad);
    if (f.inner !== false && r0 > 0.01) {
      var iy0 = o.innerY0 != null ? o.innerY0 : y0;
      quad(b, P(r0, aa, iy0), P(r0, ab, iy0), P(r0, ab, y1), P(r0, aa, y1), o.innerColor != null ? o.innerColor : col, [-rad[0], 0, -rad[2]]);
    }
  }
  if (f.caps !== false) {
    quad(b, P(r0, a0, y0), P(r1, a0, y0), P(r1, a0, y1), P(r0, a0, y1), col, [Math.sin(a0) * sg, 0, -Math.cos(a0) * sg]);
    quad(b, P(r0, a1, y0), P(r1, a1, y0), P(r1, a1, y1), P(r0, a1, y1), col, [-Math.sin(a1) * sg, 0, Math.cos(a1) * sg]);
  }
}
// Cone / umbrella with alternating colour segments (apex up)
function stripedCone(b, cx, y0, cz, r, h, seg, c1, c2) {
  for (var k = 0; k < seg; k++) {
    var a0 = k / seg * Math.PI * 2, a1 = (k + 1) / seg * Math.PI * 2, am = (a0 + a1) / 2;
    var p0 = [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], p1 = [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r], ap = [cx, y0 + h, cz];
    quad(b, p0, p1, ap, ap, k % 2 ? c2 : c1, [Math.cos(am), 0.6, Math.sin(am)]);
    quad(b, p0, p1, [cx, y0 + 0.02, cz], [cx, y0 + 0.02, cz], k % 2 ? c2 : c1, [0, -1, 0]);
  }
}
// Straight stand frame: axis-aligned (t along a->b, d outward)
function frameOf(s) {
  var dx = s.b.x - s.a.x, dz = s.b.z - s.a.z, len = Math.sqrt(dx * dx + dz * dz);
  return { a: s.a, u: { x: dx / len, z: dz / len }, o: s.outward, len: len };
}
function fpt(F, t, d) { return { x: F.a.x + F.u.x * t + F.o.x * d, z: F.a.z + F.u.z * t + F.o.z * d }; }
function fbox(b, F, t0, t1, d0, d1, y0, y1, col, opts) {
  var p = fpt(F, t0, d0), q = fpt(F, t1, d1);
  b.boxMinMax(Math.min(p.x, q.x), y0, Math.min(p.z, q.z), Math.max(p.x, q.x), y1, Math.max(p.z, q.z), col, opts);
}
// Box in a rotated local frame around (cx,cz): local offset (lx, lz)
function boxAt(b, cx, cz, ry, lx, lz, w, y0, h, d, col, o) {
  var p = SC.util.rotYaw({ x: lx, y: 0, z: lz }, ry);
  o = o || {}; o.ry = ry;
  b.box(cx + p.x, y0, cz + p.z, w, h, d, col, o);
}
// Seat blocks between aisles: [[i0, i1], ...] and aisle slots
function seatBlocks(n) {
  var out = [], every = SC.layout.STAND.aisleEvery, start = -1;
  for (var i = 0; i < n; i++) {
    var aisle = i % every === every - 1;
    if (!aisle && start < 0) start = i;
    if ((aisle || i === n - 1) && start >= 0) { out.push([start, aisle ? i - 1 : i]); start = -1; }
  }
  return out;
}
function inRect(x, z, r) { return x >= r.x0 && x < r.x1 && z >= r.z0 && z < r.z1; }

// Textured quads (signs, clock faces): list of {x, y (bottom), z, w, h, yaw (normal dir), u0, v0, u1, v1}
function texQuadGeo(list) {
  var pos = [], nor = [], uv = [], idx = [], v = 0;
  list.forEach(function (q) {
    var c = Math.cos(q.yaw), s = Math.sin(q.yaw), hw = q.w / 2, rx = c * hw, rz = -s * hw, y0 = q.y, y1 = q.y + q.h;
    pos.push(q.x - rx, y0, q.z - rz, q.x + rx, y0, q.z + rz, q.x + rx, y1, q.z + rz, q.x - rx, y1, q.z - rz);
    for (var k = 0; k < 4; k++) nor.push(s, 0, c);
    uv.push(q.u0, q.v0, q.u1, q.v0, q.u1, q.v1, q.u0, q.v1);
    idx.push(v, v + 1, v + 2, v, v + 2, v + 3); v += 4;
  });
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

// ------------------------------------------------------------------ sea waves (GLSL twin below)
function waveRaw(x, z, t) {
  return Math.sin(x * 0.16 + t * 0.85) * 0.34 + Math.sin(z * 0.21 - t * 1.05 + x * 0.04) * 0.28 + Math.sin((x + z) * 0.083 + t * 0.47) * 0.24;
}
var shoreField = null;     // {w, h, x0, z0, d: Float32Array} distance (m) to land
function shoreAt(x, z) {
  var f = shoreField; if (!f) return 30;
  var i = Math.floor(x - f.x0), j = Math.floor(z - f.z0);
  if (i < 0 || j < 0 || i >= f.w || j >= f.h) return 30;
  return f.d[j * f.w + i];
}
function edgeAmp(x, z) {
  var W = SC.layout.WORLD;
  return SC.util.clamp(Math.min(Math.min(x - W.x0, W.x1 - x), Math.min(z - W.z0, W.z1 - z)) / 5, 0, 1);
}
var seaT = 0;
VE.seaHeight = function (x, z) {
  var amp = SC.util.clamp(shoreAt(x, z) / 7, 0.3, 1) * edgeAmp(x, z);
  return SC.layout.WORLD.seaY + waveRaw(x, z, seaT) * amp;
};
var SEA_VS = [
  'uniform float uTime;',
  'uniform vec4 uBounds;',
  'attribute float aShore;',
  'varying float vW;',
  'varying float vShore;',
  'varying vec2 vXZ;',
  'void main(){',
  '  vec3 p = position;',
  '  float t = uTime;',
  '  float w = sin(p.x * 0.16 + t * 0.85) * 0.34 + sin(p.z * 0.21 - t * 1.05 + p.x * 0.04) * 0.28 + sin((p.x + p.z) * 0.083 + t * 0.47) * 0.24;',
  '  float edge = clamp(min(min(p.x - uBounds.x, uBounds.y - p.x), min(p.z - uBounds.z, uBounds.w - p.z)) / 5.0, 0.0, 1.0);',
  '  float amp = clamp(aShore / 7.0, 0.3, 1.0) * edge;',
  '  p.y += w * amp;',
  '  vW = w; vShore = aShore; vXZ = p.xz;',
  '  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);',
  '}'
].join('\n');
var SEA_FS = [
  'uniform vec3 uDeep; uniform vec3 uSea; uniform vec3 uShallow; uniform vec3 uFoam;',
  'uniform float uTime;',
  'varying float vW;',
  'varying float vShore;',
  'varying vec2 vXZ;',
  'void main(){',
  '  vec3 c = uSea;',
  '  float wob = sin(vXZ.x * 0.35 + uTime * 0.6) * 0.6 + sin(vXZ.y * 0.27 - uTime * 0.5) * 0.5;',
  '  if (vShore > 20.0 + wob * 3.0) c = uDeep;',
  '  if (vW < -0.48) c = uDeep;',
  '  if (vShore < 6.5 + wob) c = uShallow;',
  '  if (vW > 0.68 && vShore > 4.0) c = uFoam;',
  '  float band = fract(vShore * 0.16 + uTime * 0.22);',
  '  if (vShore < 11.0 && band < 0.09) c = uFoam;',
  '  float swash = 1.3 + 0.7 * sin(uTime * 0.9 + vXZ.x * 0.13 + vXZ.y * 0.11);',
  '  if (vShore < swash) c = uFoam;',
  '  gl_FragColor = vec4(c, 1.0);',
  '}'
].join('\n');

// ------------------------------------------------------------------ state
var R = null;            // per-session render objects
var rngV = null;

VE.init = function () {
  var L = SC.layout;
  rngV = SC.rng.create('venue-layout');
  R = { lightsMat: new THREE.MeshLambertMaterial({ vertexColors: true }), emissiveK: -1, seaCols: {}, dummy: new THREE.Object3D() };
  R.landRects = [];   // extra land footprints for the shore field (rocks, stacks)
  var b = {
    terrain: SC.geo.builder(), ground: SC.geo.builder(), beach: SC.geo.builder(), props: SC.geo.builder(),
    club: SC.geo.builder(), light: SC.geo.builder(), north: SC.geo.builder(), lights: SC.geo.builder()
  };
  R.signs = [];
  R.atlas = buildAtlas();
  buildPlinth(b);
  buildSouthCliff(b.terrain);
  buildSeaCliffs(b.terrain);
  buildBeach(b.beach, b.lights);
  buildStair(b.terrain);
  buildPier(b.beach, b.lights);
  buildPractice(b.beach);
  buildPlateau(b.ground, b.props, b.lights);
  buildTerrace(b.ground, b.props);
  buildClubhouse(b.club, b.lights);
  buildLighthouse(b.light, b.lights);
  buildMediaAndBoard(b.north, b.lights);
  // merged static meshes
  var add = function (name, bb, opts) { if (!bb.count()) return null; var m = bb.mesh(opts); m.name = 'venue-' + name; SC.render.add(m); VE.objects[name] = m; return m; };
  add('terrain', b.terrain);
  add('ground', b.ground, { material: SC.geo.phong(PC().white, { vertexColors: true }), cast: false });
  add('beach', b.beach); add('props', b.props); add('club', b.club); add('lighthouse', b.light); add('north', b.north);
  add('lights', b.lights, { material: R.lightsMat, cast: false });
  var sm = new THREE.Mesh(texQuadGeo(R.signs), R.atlas.mat); sm.name = 'venue-signs'; sm.receiveShadow = true; SC.render.add(sm); VE.objects.signs = sm;
  buildShoreField();
  buildSea();
  buildStands();
  buildRoof();
  buildBoardScreen();
  buildClockFaces();
  buildBeam();
  buildFerry();
  buildFlags();
  buildGulls();
  // events
  SC.bus.on('setting:changed', function (e) {
    if (e.key === 'surface') VE.setRoof(e.value === 'carpet');
    if (e.key === 'tod') clockReset(e.value);
  });
  SC.bus.on('match:new', function (e) { if (e.match) VE.setRoof(e.match.surface === 'carpet'); boardSet('score'); });
  SC.bus.on('score:changed', function () { BS.dirty = true; });
  SC.bus.on('flash', function (e) { if (e.replay) return; boardSet('text', e.text, e.tone, 3); });
  SC.bus.on('serve:struck', function (e) {
    if (e.replay || BS.kind === 'replay') return;
    BS.lastSpeed = Math.round(e.speedKmh); BS.lastServe = e.serveNumber;
    if (BS.kind === 'score' || BS.kind === 'speed' || BS.kind === 'idle') boardSet('speed', String(BS.lastSpeed), null, 2.5);
    else BS.dirty = true;
  });
  SC.bus.on('replay:start', function () { boardSet('replay'); });
  SC.bus.on('replay:end', function () { if (BS.kind === 'replay') boardSet('score'); });
  SC.bus.on('match:end', function (e) {
    var m = e.match, w = e.winner;
    if (m && m.players && w != null && m.players[w]) boardSet('text', 'CHAMPION ' + m.players[w].last, 'gold', 6);
  });
  SC.bus.on('lighting:changed', function (e) { if (e.mode !== CK.mode) clockReset(e.mode); });
  VE.setRoof(SC.settings.get('surface') === 'carpet', true);
  clockReset(SC.settings.get('tod') || 'morning');
  boardSet(SC.state.match ? 'score' : 'idle');
};

// ------------------------------------------------------------------ text atlas (signs)
function buildAtlas() {
  var P = PC(), st = SC.data.stalls, entries = [];
  function lum(c) { var r = SC.palette.rgb(SC.palette.hex(c)); return 0.3 * r[0] + 0.59 * r[1] + 0.11 * r[2]; }
  st.forEach(function (s, i) { entries.push({ key: 'stall' + i, text: s.name.toUpperCase(), w: 128, bg: s.color, fg: lum(s.color) > 0.6 ? P.ink : P.white }); });
  entries.push({ key: 'club', text: SC.data.brands.clubhouse.toUpperCase(), w: 128, bg: P.navy, fg: P.gold });
  entries.push({ key: 'bluff', text: SC.data.brands.terrace.toUpperCase(), w: 64, bg: P.green4, fg: P.white });
  entries.push({ key: 'media', text: 'MEDIA CENTRE', w: 128, bg: P.navy, fg: P.white });
  entries.push({ key: 'players', text: 'PLAYERS', w: 64, bg: P.ink, fg: P.white });
  entries.push({ key: 'ferry', text: SC.data.brands.ferry.toUpperCase(), w: 64, bg: P.navy, fg: P.white });
  entries.push({ key: 'practice', text: 'PRACTICE COURT', w: 128, bg: P.teal, fg: P.white });
  entries.push({ key: 'pier', text: 'SALTCLIFF PIER', w: 128, bg: P.white, fg: P.navy });
  entries.push({ key: 'open', text: SC.data.event.short + ' ' + SC.data.event.year, w: 128, bg: P.navy, fg: P.gold });
  var RH = 12, H = 256, W = 128, map = {};
  var tex = SC.geo.canvasTex(W, H, function (ctx) {
    ctx.fillStyle = SC.palette.css(P.ink); ctx.fillRect(0, 0, W, H);
    entries.forEach(function (e, i) {
      var y = i * RH;
      ctx.fillStyle = SC.palette.css(e.bg); ctx.fillRect(0, y, e.w, RH);
      var txt = e.text;
      while (SC.font.width(txt, 1) > e.w - 4 && txt.length > 1) txt = txt.slice(0, -1);
      SC.font.draw(ctx, txt, e.w / 2, y + 3, { color: SC.palette.css(e.fg), align: 'center' });
    });
  });
  entries.forEach(function (e, i) { map[e.key] = { u0: 0, u1: e.w / W, v1: 1 - (i * RH) / H, v0: 1 - ((i + 1) * RH) / H, aspect: e.w / RH }; });
  var mat = new THREE.MeshLambertMaterial({ map: tex.tex });
  return { tex: tex, map: map, mat: mat };
}
// sign(key, x, yBottom, z, width, yaw) -> pushes a quad into a list (default: static signs mesh)
function sign(key, x, y, z, w, yaw, list) {
  var e = R.atlas.map[key];
  (list || R.signs).push({ x: x, y: y, z: z, w: w, h: w / e.aspect, yaw: yaw, u0: e.u0, v0: e.v0, u1: e.u1, v1: e.v1 });
}

// ------------------------------------------------------------------ plinth: slab, land stacks, water body
function chalkBands(yTop, yBot, withTurf) {
  var P = PC(), out = [], y = yTop, cyc = [P.chalk, P.white, P.chalk2, P.chalk, P.chalkShade], i = 0;
  if (withTurf) { out.push([y - 0.6, y, P.green3]); out.push([y - 1.4, y - 0.6, P.woodDark]); y -= 1.4; }
  while (y > yBot + 0.01) {
    var h = Math.min(2.5, y - yBot);
    out.push([y - h, y, y - h < -24 ? P.chalkShade : cyc[i % cyc.length]]); y -= h; i++;
    if (y - 0.3 > yBot) { out.push([y - 0.3, y, P.slate4]); y -= 0.3; }
  }
  return out;
}
function stack(b, x0, z0, x1, z1, bands, faces, topColor) {
  bands.forEach(function (bd, i) {
    var f = Object.assign({}, faces || {});
    if (!(i === 0 && topColor != null)) f.py = false;
    b.boxMinMax(x0, bd[0], z0, x1, bd[1], z1, bd[2], { faces: f, top: topColor });
  });
}
function buildPlinth(b) {
  var P = PC(), L = SC.layout, W = L.WORLD, t = b.terrain;
  // rock / earth slab under everything
  stack(t, W.x0, W.z0, W.x1, W.z1, [[-33, SLAB, P.slate3], [-35.5, -33, P.wood3], [-37.5, -35.5, P.woodDark], [W.baseBottom, -37.5, P.coal]]);
  // plateau + headland (tops come from the phong ground mesh)
  var pb = chalkBands(TOPY, SLAB, true);
  L.PLATEAU.forEach(function (r) { stack(t, r.x0, r.z0, r.x1, r.z1, pb); });
  // fill under the cliff face (between plateau and beach)
  stack(t, W.x0, 50, 54, 56.5, chalkBands(-20, SLAB, false), { py: false });
  // beach shelf
  var B = L.BEACH;
  stack(t, B.x0, B.z0, B.x1, B.z1, [[-20.9, B.y, P.sand], [-21.6, -20.9, P.sandWet]].concat(chalkBands(-21.6, SLAB, false).map(function (x) { return [x[0], x[1], x[2] === P.white ? P.chalkShade : x[2]]; })), {}, P.sand);
  // wet sand terraces sloping into the sea
  [[76, 77.2, -20.45], [77.2, 78.4, -21.05], [78.4, 79.6, -21.85]].forEach(function (s) { t.boxMinMax(B.x0, SLAB, s[0], B.x1, s[1], s[2], P.sandWet, { top: P.sandWet }); });
  R.landRects.push({ x0: B.x0, x1: B.x1, z0: 76, z1: 79.6 });
  // rubble between the beach and the headland
  for (var z = 56; z < 62; z += 2) { var h = rngV.float(-21.8, -20.6); t.boxMinMax(52, SLAB, z, 54, h, z + 2, P.slate3, { top: P.slate2 }); }
  R.landRects.push({ x0: 52, x1: 54, z0: 56, z1: 62 });
  // water body (sides visible on the diorama edges only), its top hidden below the animated surface
  var g = P.seaDeep, top = W.seaY - 0.05;
  t.boxMinMax(W.x0, SLAB, 76, W.x1, top, W.z1, g, { faces: { py: false, nz: false } });
  t.boxMinMax(52, SLAB, 56, W.x1, top, 76, g, { faces: { py: false, nz: false, nx: false, pz: false } });
  t.boxMinMax(70, SLAB, W.z0, W.x1, top, 56, g, { faces: { py: false, nx: false, pz: false } });
  // a lighter band at the water line on the outside faces
  t.boxMinMax(W.x0 - 0.02, W.seaY - 1.2, W.z1 - 0.3, W.x1 + 0.02, top + 0.01, W.z1 + 0.02, P.sea, { faces: { py: false, nz: false } });
  t.boxMinMax(W.x1 - 0.3, W.seaY - 1.2, W.z0 - 0.02, W.x1 + 0.02, top + 0.01, W.z1, P.sea, { faces: { py: false, nx: false } });
  // ground (phong) tops of the plateau and headland
  var gr = b.ground;
  gr.flat(-13, TOPY, -15, 166, 130, P.grass);
  gr.flat(76, TOPY, 46, 12, 32, P.grass);
  gr.flat(62, TOPY, 56, 16, 12, P.grass);
}

// ------------------------------------------------------------------ cliffs
function strataColor(y) {
  var P = PC(), k = Math.floor(-y / 2.2);
  if (y > -0.6) return P.green3;
  if (y < -18) return P.chalkShade;
  return [P.white, P.chalk, P.chalk2, P.chalk][k % 4];
}
function buildSouthCliff(t) {
  var P = PC(), S = SC.layout.STAIR;
  for (var x = -96; x < 54; x += 2) {
    if (x >= S.x0 && x + 2 <= S.x1) continue;
    var ze = 50;
    for (var k = 0; k < 10; k++) {
      var y1 = k === 0 ? TOPY : -2 * k, y0 = -2 * k - 2;
      ze = Math.max(ze, Math.min(55.6, 50.25 + 0.56 * k + rngV.float(-0.35, 0.45)));
      var ledge = k === 0 ? P.grass : (rngV.chance(0.25) ? P.grassLight : P.chalk2);
      t.boxMinMax(x, y0, 50, x + 2, y1, ze, k === 0 ? P.green3 : strataColor(y0 + 1), { top: ledge, faces: { nz: false } });
      if (k % 3 === 1) t.boxMinMax(x, y1 - 0.4, 50, x + 2, y1 - 0.12, ze + 0.1, P.slate4, { faces: { nz: false } });
      if (k > 0 && k < 5 && rngV.chance(0.2)) t.box(x + 1, y1, ze - 0.4, 1.2, 0.35, 0.6, P.grass, { top: P.grassLight });
    }
    // fallen chalk at the foot (keep the stalls, stair foot and practice court clear)
    var clear = (x > -88 && x < -64) || (x > 4 && x < 40) || SC.layout.STALLS.some(function (s) { return Math.abs(s.x - x - 1) < 5; });
    if (!clear && rngV.chance(0.3)) t.box(x + 1, -20, 56.3, rngV.float(0.8, 1.6), rngV.float(0.4, 0.9), 0.9, P.chalk2, { top: P.chalk });
  }
}
// Jagged sea cliff along a face: axis 'x' (face normal along x) or 'z'
function seaCliff(t, axis, at, dir, s0, s1) {
  var P = PC();
  for (var s = s0; s < s1; s += 4) {
    var base = rngV.float(0.1, 1.2), prot = base;
    var e = Math.min(s + 4, s1);
    for (var k = 0; k < 14; k++) {
      var y1 = -1.2 - k * 2.2, y0 = Math.max(SLAB, y1 - 2.2);
      if (y1 <= SLAB) break;
      prot = Math.max(prot, Math.min(2.6, base + 0.12 * k + rngV.float(-0.3, 0.4)));
      var c0 = at - dir * 0.5, c1 = at + dir * prot, col = strataColor(y1 - 1);
      if (axis === 'x') t.boxMinMax(Math.min(c0, c1), y0, s, Math.max(c0, c1), y1, e, col, { top: P.chalk2 });
      else t.boxMinMax(s, y0, Math.min(c0, c1), e, y1, Math.max(c0, c1), col, { top: P.chalk2 });
      if (k % 4 === 2) {
        var f0 = at, f1 = at + dir * (prot + 0.1);
        if (axis === 'x') t.boxMinMax(Math.min(f0, f1), y1 - 0.4, s, Math.max(f0, f1), y1 - 0.15, e, P.slate4);
        else t.boxMinMax(s, y1 - 0.4, Math.min(f0, f1), e, y1 - 0.15, Math.max(f0, f1), P.slate4);
      }
    }
    // rocks at the foot
    if (rngV.chance(0.35)) {
      var off = at + dir * (prot + rngV.float(0.8, 2.5)), sz = rngV.float(1, 2.2), m = rngV.float(s, e);
      if (axis === 'x') { t.box(off, SLAB, m, sz, -21.3 - SLAB + rngV.float(-0.4, 0.3), sz, P.slate3, { top: P.slate2 }); R.landRects.push({ x0: off - sz / 2, x1: off + sz / 2, z0: m - sz / 2, z1: m + sz / 2 }); }
      else { t.box(m, SLAB, off, sz, -21.3 - SLAB + rngV.float(-0.4, 0.3), sz, P.slate3, { top: P.slate2 }); R.landRects.push({ x0: m - sz / 2, x1: m + sz / 2, z0: off - sz / 2, z1: off + sz / 2 }); }
    }
  }
}
function buildSeaCliffs(t) {
  var P = PC();
  seaCliff(t, 'x', 70, 1, -80, 30);
  seaCliff(t, 'z', 30, -1, 70, 82);
  seaCliff(t, 'x', 82, 1, 30, 62);
  seaCliff(t, 'z', 62, 1, 54, 82);
  // chalk sea stacks
  [{ x: 88, z: 68, r: 2.6, top: -6 }, { x: 92.5, z: 74.5, r: 1.6, top: -12 }, { x: 89, z: 44, r: 2.2, top: -9 }].forEach(function (st) {
    var y = SLAB, k = 0, r = st.r;
    while (y < st.top) {
      var h = Math.min(2.5, st.top - y), w = r * 2 * (1 - k * 0.025);
      t.box(st.x, y, st.z, w, h, w * 0.9, k % 3 === 2 ? P.chalk2 : P.chalk, { top: y + h >= st.top ? P.grass : P.chalk2 });
      if (k % 3 === 1) t.box(st.x, y + h - 0.35, st.z, w + 0.15, 0.25, w * 0.9 + 0.15, P.slate4);
      y += h; k++;
    }
    R.landRects.push({ x0: st.x - r, x1: st.x + r, z0: st.z - r * 0.9, z1: st.z + r * 0.9 });
  });
}

// ------------------------------------------------------------------ shore distance + sea surface
function buildShoreField() {
  var L = SC.layout, W = L.WORLD, w = W.x1 - W.x0, h = W.z1 - W.z0, d = new Float32Array(w * h), BIG = 1e6;
  for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) {
    var x = W.x0 + i + 0.5, z = W.z0 + j + 0.5, land = false;
    for (var k = 0; k < L.PLATEAU.length && !land; k++) land = inRect(x, z, L.PLATEAU[k]);
    if (!land && x < 54 && z < 56) land = true;
    if (!land && inRect(x, z, L.BEACH)) land = true;
    for (k = 0; k < R.landRects.length && !land; k++) land = inRect(x, z, R.landRects[k]);
    d[j * w + i] = land ? 0 : BIG;
  }
  var D = 1.4142;
  function relax(i, j, ni, nj, c) { if (ni < 0 || nj < 0 || ni >= w || nj >= h) return; var v = d[nj * w + ni] + c; if (v < d[j * w + i]) d[j * w + i] = v; }
  for (j = 0; j < h; j++) for (i = 0; i < w; i++) { relax(i, j, i - 1, j, 1); relax(i, j, i, j - 1, 1); relax(i, j, i - 1, j - 1, D); relax(i, j, i + 1, j - 1, D); }
  for (j = h - 1; j >= 0; j--) for (i = w - 1; i >= 0; i--) { relax(i, j, i + 1, j, 1); relax(i, j, i, j + 1, 1); relax(i, j, i + 1, j + 1, D); relax(i, j, i - 1, j + 1, D); }
  for (i = 0; i < d.length; i++) if (d[i] > 60) d[i] = 60;
  shoreField = { w: w, h: h, x0: W.x0, z0: W.z0, d: d };
}
function buildSea() {
  var L = SC.layout, W = L.WORLD, P = PC();
  var rects = [{ x0: W.x0, x1: W.x1, z0: 76, z1: W.z1 }, { x0: 52, x1: W.x1, z0: 56, z1: 76 }, { x0: 70, x1: W.x1, z0: W.z0, z1: 56 }];
  var pos = [], sh = [], idx = [], base = 0, STEP = 2;
  rects.forEach(function (r) {
    var nx = Math.round((r.x1 - r.x0) / STEP), nz = Math.round((r.z1 - r.z0) / STEP);
    for (var j = 0; j <= nz; j++) for (var i = 0; i <= nx; i++) {
      var x = r.x0 + i * STEP, z = r.z0 + j * STEP;
      pos.push(x, W.seaY, z);
      sh.push(shoreAt(SC.util.clamp(x, W.x0 + 0.5, W.x1 - 0.5), SC.util.clamp(z, W.z0 + 0.5, W.z1 - 0.5)));
    }
    for (j = 0; j < nz; j++) for (i = 0; i < nx; i++) {
      var a = base + j * (nx + 1) + i, bb = a + 1, c = a + nx + 1, dd = c + 1;
      idx.push(a, c, bb, bb, c, dd);
    }
    base += (nx + 1) * (nz + 1);
  });
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aShore', new THREE.Float32BufferAttribute(sh, 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  var mat = new THREE.ShaderMaterial({
    vertexShader: SEA_VS, fragmentShader: SEA_FS, side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 }, uBounds: { value: new THREE.Vector4(W.x0, W.x1, W.z0, W.z1) },
      uDeep: { value: new THREE.Color(P.seaDeep) }, uSea: { value: new THREE.Color(P.sea) },
      uShallow: { value: new THREE.Color(P.shallow) }, uFoam: { value: new THREE.Color(P.foam) }
    }
  });
  var sea = new THREE.Mesh(g, mat);
  sea.name = 'venue-sea'; sea.frustumCulled = false;
  SC.render.add(sea);
  R.sea = sea; VE.objects.sea = sea;
  // foam rings around pier piles and sea stacks (instanced, bob with the waves)
  R.foamSpots = [];
  for (var z = 80; z <= 92; z += 4) { R.foamSpots.push({ x: 38.4, z: z, s: 1 }); R.foamSpots.push({ x: 41.6, z: z, s: 1 }); }
  [[88, 68, 3.4], [92.5, 74.5, 2.2], [89, 44, 2.9]].forEach(function (s) { R.foamSpots.push({ x: s[0], z: s[1], s: s[2] }); });
  var rg = new THREE.RingGeometry(0.45, 0.85, 10, 1); rg.rotateX(-Math.PI / 2);
  R.foamMat = new THREE.MeshBasicMaterial({ color: P.foam });
  var fm = new THREE.InstancedMesh(rg, R.foamMat, R.foamSpots.length);
  fm.name = 'venue-foam'; fm.frustumCulled = false;
  SC.render.add(fm); R.foam = fm;
}

// ------------------------------------------------------------------ beach, boardwalk, stalls
function lampPost(b, lights, x, y, z, h) {
  var P = PC(); h = h || 3.4;
  b.box(x, y, z, 0.18, h, 0.18, P.slate4);
  b.box(x, y, z, 0.4, 0.3, 0.4, P.slate4);
  b.box(x, y + h, z, 0.5, 0.12, 0.5, P.slate4);
  lights.box(x, y + h - 0.45, z, 0.38, 0.45, 0.38, P.mist);
}
function bench(b, x, y, z, yaw) {
  var P = PC();
  boxAt(b, x, z, yaw, 0, 0, 1.6, y + 0.42, 0.08, 0.45, P.wood1);
  boxAt(b, x, z, yaw, 0, -0.24, 1.6, y + 0.5, 0.45, 0.07, P.wood2);
  boxAt(b, x, z, yaw, -0.7, 0, 0.08, y, 0.42, 0.4, P.slate4);
  boxAt(b, x, z, yaw, 0.7, 0, 0.08, y, 0.42, 0.4, P.slate4);
}
function buildBeach(b, lights) {
  var P = PC(), L = SC.layout, B = L.BEACH, BW = L.BOARDWALK, y = B.y;
  // sand patches and the wet band
  for (var i = 0; i < 26; i++) {
    var px = rngV.float(B.x0 + 4, B.x1 - 4), pz = rngV.float(66.5, 74.5);
    b.flat(px, y + 0.01, pz, rngV.float(2, 5), rngV.float(1, 2.5), P.sandLight);
  }
  b.flat((B.x0 + B.x1) / 2, y + 0.008, 75.3, B.x1 - B.x0, 1.4, P.sandWet);
  // boardwalk deck on posts with plank seams
  var dy = BW.y;
  b.boxMinMax(BW.x0, dy - 0.25, BW.z0, BW.x1, dy, BW.z1, P.wood1, { top: P.woodLight });
  for (var x = BW.x0 + 1; x < BW.x1; x += 1.5) b.flat(x, dy + 0.005, (BW.z0 + BW.z1) / 2, 0.1, BW.z1 - BW.z0, P.wood1);
  for (x = BW.x0 + 0.5; x < BW.x1; x += 4) { b.box(x, y, BW.z0 + 0.2, 0.25, dy - y, 0.25, P.wood3); b.box(x, y, BW.z1 - 0.2, 0.25, dy - y, 0.25, P.wood3); }
  for (x = BW.x0 + 6; x < BW.x1 - 2; x += 14) { if (Math.abs(x - 40) > 3) lampPost(b, lights, x, dy, BW.z1 - 0.25); }
  [-45, -22, 2, 26].forEach(function (bx) { bench(b, bx, dy, BW.z1 - 0.6, Math.PI); });
  // food stalls (index matches SC.data.stalls)
  L.STALLS.forEach(function (s, k) {
    var col = SC.data.stalls[k] ? SC.data.stalls[k].color : P.red, x0 = s.x - s.w / 2, x1 = s.x + s.w / 2, z0 = s.z - s.d / 2, z1 = s.z + s.d / 2;
    b.boxMinMax(x0, y, z0, x1, y + 2.6, z1, P.white, { top: P.chalk2 });
    b.boxMinMax(x0, y, z1 - 0.02, x1, y + 0.4, z1 + 0.02, col);
    b.boxMinMax(x0 + 0.4, y + 0.95, z1, x1 - 0.4, y + 2.1, z1 + 0.03, P.coal);
    b.boxMinMax(x0 + 0.2, y + 0.9, z1, x1 - 0.2, y + 1.0, z1 + 0.45, P.wood1);
    lights.boxMinMax(x0 + 0.5, y + 2.0, z1 + 0.03, x1 - 0.5, y + 2.08, z1 + 0.1, P.mist);
    // striped awning, stepped down to the front
    for (var j = 0; j < 6; j++) {
      var sx0 = x0 + j * s.w / 6, sx1 = sx0 + s.w / 6, c = j % 2 ? P.white : col;
      b.boxMinMax(sx0, y + 2.55, z1, sx1, y + 2.75, z1 + 0.7, c);
      b.boxMinMax(sx0, y + 2.35, z1 + 0.7, sx1, y + 2.55, z1 + 1.4, c);
      b.boxMinMax(sx0, y + 2.1, z1 + 1.35, sx1, y + 2.35, z1 + 1.45, c);
    }
    // sign board on the roof
    b.boxMinMax(x0 + 0.1, y + 2.6, z1 - 0.3, x1 - 0.1, y + 3.55, z1 - 0.1, col);
    sign('stall' + k, s.x, y + 2.75, z1 - 0.08, s.w - 0.5, 0);
  });
  // beach huts by the practice court
  [[-64.6, P.coral], [-62.4, P.sky], [-60.2, P.yellow]].forEach(function (h) {
    b.box(h[0], y, 58.2, 1.8, 2.1, 2, h[1]);
    b.gable(h[0], y + 2.1, 58.2, 2.1, 0.8, 2.3, P.white, { ry: Math.PI / 2, gableColor: h[1] });
    b.box(h[0], y, 59.22, 0.8, 1.7, 0.04, P.white);
  });
  // umbrellas, deckchairs, windbreaks
  [[-50, 70], [-38, 72.5], [-27, 69.5], [-12, 72], [4, 70], [18, 73], [28, 69]].forEach(function (u, i) {
    var cols = [[P.red, P.white], [P.blue, P.white], [P.yellow, P.orange], [P.jade, P.white]][i % 4];
    b.box(u[0], y, u[1], 0.1, 2.2, 0.1, P.white);
    stripedCone(b, u[0], y + 2.0, u[1], 1.4, 0.55, 8, cols[0], cols[1]);
    b.box(u[0] - 0.9, y, u[1] + 0.7, 0.6, 0.35, 1.2, cols[0], { top: cols[1] });
    b.box(u[0] - 0.9, y + 0.35, u[1] + 0.15, 0.6, 0.45, 0.12, cols[0]);
  });
  for (i = 0; i < 4; i++) { b.boxMinMax(-34 + i * 0.9, y, 74.2, -33.2 + i * 0.9, y + 1.1, 74.3, i % 2 ? P.white : P.crimson); }
  // welcome banner at the foot of the cliff stair
  b.box(4.6, y, 57.2, 0.2, 3.2, 0.2, P.white); b.box(9.4, y, 57.2, 0.2, 3.2, 0.2, P.white);
  b.boxMinMax(4.5, y + 2.6, 57.1, 9.5, y + 3.3, 57.3, P.navy);
  sign('open', 7, y + 2.73, 57.31, 4.8, 0);
  lampPost(b, lights, 3.8, y, 57.6);
}
function buildPier(b, lights) {
  var P = PC(), L = SC.layout, PI = L.PIER, dy = PI.y;
  b.boxMinMax(PI.x0, dy - 0.3, PI.z0, PI.x1, dy, PI.z1, P.wood2, { top: P.wood1 });
  for (var z = PI.z0 + 0.8; z < PI.z1; z += 1.2) b.flat((PI.x0 + PI.x1) / 2, dy + 0.005, z, PI.x1 - PI.x0, 0.08, P.wood2);
  for (z = 68; z <= 92; z += 4) {
    [PI.x0 + 0.4, PI.x1 - 0.4].forEach(function (x) { b.box(x, SLAB, Math.min(z, PI.z1 - 0.3), 0.4, dy - 0.3 - SLAB, 0.4, P.wood3); });
    b.boxMinMax(PI.x0 + 0.4, -21.2, Math.min(z, PI.z1 - 0.3) - 0.1, PI.x1 - 0.4, -20.9, Math.min(z, PI.z1 - 0.3) + 0.1, P.woodDark);
  }
  // railings (gap at the gangway on the east side)
  for (z = PI.z0 + 0.2; z <= PI.z1; z += 2) {
    b.box(PI.x0 + 0.08, dy, z, 0.12, 1.0, 0.12, P.white);
    if (z < 84 || z > 88.5) b.box(PI.x1 - 0.08, dy, z, 0.12, 1.0, 0.12, P.white);
  }
  b.boxMinMax(PI.x0, dy + 0.95, PI.z0, PI.x0 + 0.14, dy + 1.08, PI.z1, P.white);
  b.boxMinMax(PI.x1 - 0.14, dy + 0.95, PI.z0, PI.x1, dy + 1.08, 84, P.white);
  b.boxMinMax(PI.x1 - 0.14, dy + 0.95, 88.5, PI.x1, dy + 1.08, PI.z1, P.white);
  b.boxMinMax(PI.x0, dy + 0.95, PI.z1 - 0.14, PI.x1, dy + 1.08, PI.z1, P.white);
  // bollards at the berth, lamps, entrance arch
  [83.5, 89].forEach(function (bz) { b.box(PI.x1 - 0.35, dy, bz, 0.3, 0.45, 0.3, P.slate4); });
  lampPost(b, lights, PI.x0 + 0.3, dy, 76); lampPost(b, lights, PI.x1 - 0.3, dy, 80); lampPost(b, lights, PI.x0 + 0.3, dy, 91.4);
  b.box(PI.x0 + 0.15, dy, 67, 0.3, 3.4, 0.3, P.white); b.box(PI.x1 - 0.15, dy, 67, 0.3, 3.4, 0.3, P.white);
  b.boxMinMax(PI.x0, dy + 2.8, 66.85, PI.x1, dy + 3.45, 67.15, P.white);
  sign('pier', (PI.x0 + PI.x1) / 2, dy + 2.84, 66.83, 3.8, Math.PI);
}
function buildPractice(b) {
  var P = PC(), C = SC.layout.PRACTICE, y = C.y, x0 = C.x - C.halfL, x1 = C.x + C.halfL, z0 = C.z - C.halfW, z1 = C.z + C.halfW;
  b.flat(C.x, y + 0.01, C.z, C.halfL * 2 + 2, C.halfW * 2 + 2, P.sandLight);
  var lw = 0.12, ly = y + 0.02;
  b.flat(C.x, ly, z0 + lw / 2, C.halfL * 2, lw, P.white); b.flat(C.x, ly, z1 - lw / 2, C.halfL * 2, lw, P.white);
  b.flat(x0 + lw / 2, ly, C.z, lw, C.halfW * 2, P.white); b.flat(x1 - lw / 2, ly, C.z, lw, C.halfW * 2, P.white);
  b.flat(C.x - 3.2, ly, C.z, lw, C.halfW * 2, P.white); b.flat(C.x + 3.2, ly, C.z, lw, C.halfW * 2, P.white);
  b.flat(C.x, ly, C.z, 6.4, lw, P.white);
  // net across the long axis at the centre
  b.box(C.x, y, z0 - 0.4, 0.12, 1.25, 0.12, P.slate4); b.box(C.x, y, z1 + 0.4, 0.12, 1.25, 0.12, P.slate4);
  b.box(C.x, y + 0.15, C.z, 0.04, 0.85, C.halfW * 2 + 0.8, P.ink);
  b.box(C.x, y + 1.0, C.z, 0.07, 0.08, C.halfW * 2 + 0.8, P.white);
  // fences with a gate gap on the east side
  var fx0 = x0 - 1.5, fx1 = x1 + 1.5, fz0 = z0 - 1.5, fz1 = z1 + 1.5, fh = 2.4, x, z;
  for (x = fx0; x <= fx1 + 0.01; x += 2) { b.box(x, y, fz0, 0.1, fh, 0.1, P.slate4); b.box(x, y, fz1, 0.1, fh, 0.1, P.slate4); }
  for (z = fz0 + 2; z < fz1; z += 2) { b.box(fx0, y, z, 0.1, fh, 0.1, P.slate4); if (z < C.z - 1.5 || z > C.z + 1.5) b.box(fx1, y, z, 0.1, fh, 0.1, P.slate4); }
  b.boxMinMax(fx0, y + fh - 0.1, fz0 - 0.04, fx1, y + fh, fz0 + 0.04, P.slate3);
  b.boxMinMax(fx0, y, fz0 - 0.03, fx1, y + 1.3, fz0 + 0.03, P.green4);
  b.boxMinMax(fx0, y + fh - 0.1, fz1 - 0.04, fx1, y + fh, fz1 + 0.04, P.slate3);
  b.boxMinMax(fx0 - 0.04, y + fh - 0.1, fz0, fx0 + 0.04, y + fh, fz1, P.slate3);
  b.boxMinMax(fx1 - 0.04, y + fh - 0.1, fz0, fx1 + 0.04, y + fh, C.z - 1.5, P.slate3);
  b.boxMinMax(fx1 - 0.04, y + fh - 0.1, C.z + 1.5, fx1 + 0.04, y + fh, fz1, P.slate3);
  b.boxMinMax(C.x - 3, y + 1.4, fz0 - 0.08, C.x + 3, y + 2.0, fz0 - 0.04, P.teal);
  sign('practice', C.x, y + 1.45, fz0 - 0.09, 5.6, Math.PI);
}
// ------------------------------------------------------------------ cliff stair
function buildStair(t) {
  var P = PC(), S = SC.layout.STAIR, n = Math.round((S.x1 - S.x0) / 0.5);
  function hAt(x) { return S.yBottom + (S.yTop - S.yBottom) * SC.util.clamp((x - S.x0) / (S.x1 - S.x0), 0, 1); }
  for (var k = 0; k < n; k++) {
    var x0 = S.x0 + k * 0.5, top = hAt(x0 + 0.25) + 0.12;
    t.boxMinMax(x0, -20.6, S.z0, x0 + 0.5, Math.min(top, TOPY), S.z1 - 0.2, P.chalkShade, { top: k % 2 ? P.chalk2 : P.chalk });
  }
  t.boxMinMax(S.x0 - 2.4, -20.6, S.z0 + 0.8, S.x0, S.yBottom, S.z1, P.chalkShade, { top: P.chalk2 });
  // sea-side wall + railing, cliff-side handrail (stepped voxel rails)
  for (var x = S.x0; x < S.x1; x += 2) {
    var y = hAt(x + 1);
    t.boxMinMax(x, -20.6, S.z1 - 0.2, x + 2, y + 0.35, S.z1 + 0.1, P.chalk, { top: P.chalk2 });
    t.box(x + 0.1, y + 0.35, S.z1 - 0.05, 0.1, 0.75, 0.1, P.white);
    t.boxMinMax(x, y + 1.0, S.z1 - 0.1, x + 2, y + 1.12, S.z1, P.white);
    if (x + 2 <= 34) { t.box(x + 0.1, y, S.z0 + 0.12, 0.1, 1.0, 0.1, P.white); t.boxMinMax(x, y + 0.9, S.z0 + 0.05, x + 2, y + 1.0, S.z0 + 0.18, P.white); }
  }
}

// ------------------------------------------------------------------ plateau: paths, hedges, trees, lamps, railings
var PATHS = [
  { x0: -30, x1: 30, z0: -42, z1: 21, c: 'chalk2' },          // stadium concourse
  { x0: -10.5, x1: 10.5, z0: -19.9, z1: 21, c: 'slate1' },     // court walkway
  { x0: -70, x1: 56, z0: 46, z1: 49.6, c: 'sandLight' },       // cliff-top promenade
  { x0: 30, x1: 36.5, z0: 21, z1: 46, c: 'chalk2' },           // east path to the stair
  { x0: 31, x1: 37, z0: 46, z1: 50, c: 'sandLight' },          // stair head
  { x0: -66, x1: -30, z0: -26, z1: 2, c: 'chalk2' },           // clubhouse forecourt
  { x0: 24, x1: 48, z0: -50, z1: -30, c: 'chalk2' },           // media compound
  { x0: -30, x1: 24, z0: -46, z1: -42, c: 'chalk2' },          // north walk
  { x0: 44, x1: 70, z0: 41, z1: 46, c: 'sandLight' },          // headland path
  { x0: 59, x1: 73, z0: 39, z1: 53, c: 'chalk2' }              // lighthouse yard
];
function buildPlateau(g, b, lights) {
  var P = PC(), L = SC.layout;
  PATHS.forEach(function (p, i) { g.flat((p.x0 + p.x1) / 2, TOPY + 0.008 + i * 0.0015, (p.z0 + p.z1) / 2, p.x1 - p.x0, p.z1 - p.z0, P[p.c]); });
  // flower beds on the north lawn
  [[-40, -60], [-20, -64], [0, -60], [20, -64]].forEach(function (f) {
    b.box(f[0], TOPY, f[1], 7, 0.35, 3, P.woodDark, { top: P.green3 });
    for (var k = 0; k < 6; k++) b.box(f[0] - 2.8 + k * 1.1, TOPY + 0.35, f[1] + (k % 2 ? 0.6 : -0.6), 0.5, 0.25, 0.5, [P.pink, P.yellow, P.coral, P.lilac][k % 4]);
  });
  // hedges
  [[-66, -27.5, -30, -26.5], [-66, 2.5, -40, 3.5], [29, 22, 29.8, 44], [36.7, 22, 37.5, 44], [-60, -52, -48, -51], [-32, -52, 32, -51],
   [57, 38, 59, 54], [73, 38, 75, 54], [-24, -48, -12, -47], [12, -48, 22, -47]].forEach(function (h) {
    b.boxMinMax(h[0], TOPY, h[1], h[2], 1.05, h[3], P.green4, { top: P.green3 });
  });
  // trees (deterministic scatter with rejection)
  var avoid = PATHS.concat([L.CLUBHOUSE, L.MEDIA_TENT, L.TERRACE, { x0: 54, x1: 82, z0: 30, z1: 62 }, { x0: -96, x1: 70, z0: 42, z1: 50 }]);
  var trees = [], zones = [[-94, -68, -78, 40, 16], [-60, 20, -78, -54, 10], [50, 68, -78, -10, 8], [40, 68, 0, 28, 5], [-66, -34, -40, -30, 4]];
  zones.forEach(function (zn) {
    for (var n = 0, tries = 0; n < zn[4] && tries < 200; tries++) {
      var x = rngV.float(zn[0], zn[1]), z = rngV.float(zn[2], zn[3]), ok = true;
      for (var k = 0; k < avoid.length && ok; k++) { var a = avoid[k]; if (x > a.x0 - 2 && x < a.x1 + 2 && z > a.z0 - 2 && z < a.z1 + 2) ok = false; }
      for (k = 0; k < trees.length && ok; k++) if (Math.abs(trees[k][0] - x) < 3.5 && Math.abs(trees[k][1] - z) < 3.5) ok = false;
      L.FLOOD_TOWERS.forEach(function (ft) { if (Math.abs(ft.x - x) < 3 && Math.abs(ft.z - z) < 3) ok = false; });
      if (!ok) continue;
      trees.push([x, z]); n++;
      var s = rngV.float(0.8, 1.25);
      b.box(x, TOPY, z, 0.45 * s, 2.2 * s, 0.45 * s, P.wood3);
      b.box(x, 1.6 * s, z, 2.6 * s, 1.8 * s, 2.6 * s, P.green3, { top: P.grass });
      b.box(x + 0.2, 3.4 * s, z - 0.1, 1.7 * s, 1.1 * s, 1.7 * s, P.grass, { top: P.grassLight });
    }
  });
  // benches and lamps along the promenade / paths
  [-64, -55, -46, -37, -28, 24].forEach(function (x) { bench(b, x, TOPY, 48.6, 0); });
  [48, 52].forEach(function (x) { bench(b, x, TOPY, 44.6, 0); });
  for (var x = -66; x <= 30; x += 12) lampPost(b, lights, x, TOPY, 46.35);
  for (var z = 26; z <= 42; z += 8) lampPost(b, lights, 37.1, TOPY, z);
  [[-28, -40], [28, -40], [-28, 19.5], [28, 19.5], [-28, -10], [28, -10], [-36, -25], [-36, 1], [24.5, -48], [47.5, -48], [60, 41.5]].forEach(function (p) { lampPost(b, lights, p[0], TOPY, p[1]); });
  // cliff-top railings (sea-facing edges)
  function rail(x0, z0, x1, z1) {
    var len = Math.max(Math.abs(x1 - x0), Math.abs(z1 - z0)), n = Math.max(1, Math.round(len / 2.5));
    for (var k = 0; k <= n; k++) b.box(x0 + (x1 - x0) * k / n, TOPY, z0 + (z1 - z0) * k / n, 0.12, 1.0, 0.12, P.white);
    b.boxMinMax(Math.min(x0, x1) - 0.05, 0.9, Math.min(z0, z1) - 0.05, Math.max(x0, x1) + 0.05, 1.02, Math.max(z0, z1) + 0.05, P.white);
  }
  rail(-95.5, 49.7, 34.3, 49.7); rail(37.2, 49.7, 54, 49.7); rail(54.3, 50, 54.3, 61.7); rail(54.3, 61.7, 81.7, 61.7);
  rail(81.7, 30.3, 81.7, 61.7); rail(70.3, 30.3, 81.7, 30.3); rail(69.7, -79.5, 69.7, 30);
}
function buildTerrace(g, b) {
  var P = PC(), T = SC.layout.TERRACE;
  g.flat(0, TOPY + 0.03, (T.z0 + T.z1) / 2, T.x1 - T.x0, T.z1 - T.z0, P.grassLight);
  for (var x = T.x0 + 2.5; x < T.x1; x += 5) g.flat(x, TOPY + 0.032, (T.z0 + T.z1) / 2, 2.5, T.z1 - T.z0, P.grass);
  // picket fences along the sides with an opening
  [T.x0 + 0.1, T.x1 - 0.1].forEach(function (fx) {
    for (var z = T.z0 + 0.5; z < T.z1; z += 1.2) if (z < 30 || z > 32.5) b.box(fx, TOPY, z, 0.1, 0.9, 0.1, P.white);
    b.boxMinMax(fx - 0.04, 0.6, T.z0 + 0.5, fx + 0.04, 0.7, 30, P.white);
    b.boxMinMax(fx - 0.04, 0.6, 32.5, fx + 0.04, 0.7, T.z1 - 0.4, P.white);
  });
  // parasols over picnic tables
  [[-16.5, 25], [16.5, 25], [-16.5, 31.5], [16.5, 31.5], [-16.5, 38], [16.5, 38], [-10, 43], [10, 43], [-4.5, 43.4], [4.5, 43.4]].forEach(function (p, i) {
    var c = [[P.red, P.white], [P.navy, P.white], [P.teal, P.chalk], [P.amber, P.white]][i % 4];
    b.box(p[0], TOPY, p[1], 1.8, 0.75, 0.9, P.wood1, { top: P.woodLight });
    b.box(p[0], TOPY, p[1] - 0.8, 1.8, 0.45, 0.3, P.wood2); b.box(p[0], TOPY, p[1] + 0.8, 1.8, 0.45, 0.3, P.wood2);
    b.box(p[0], 0.75, p[1], 0.08, 1.6, 0.08, P.white);
    stripedCone(b, p[0], 2.2, p[1], 1.6, 0.6, 8, c[0], c[1]);
  });
  // arch at the promenade with the terrace name
  b.box(-3, TOPY, 46, 0.3, 3.9, 0.3, P.white); b.box(3, TOPY, 46, 0.3, 3.9, 0.3, P.white);
  b.boxMinMax(-3.3, 3.3, 45.85, 3.3, 3.85, 46.15, P.green4);
  sign('bluff', 0, 3.34, 46.16, 2.6, 0);
  R.flagSpots = (R.flagSpots || []).concat([{ x: -3, y: 4.9, z: 46, c: P.navy }, { x: 3, y: 4.9, z: 46, c: P.gold }]);
  b.box(-3, 3.85, 46, 0.07, 1.4, 0.07, P.slate4); b.box(3, 3.85, 46, 0.07, 1.4, 0.07, P.slate4);
}

// ------------------------------------------------------------------ clubhouse + tunnel canopy
function buildClubhouse(b, lights) {
  var P = PC(), C = SC.layout.CLUBHOUSE, H = C.floors * C.floorH, cx = (C.x0 + C.x1) / 2, cz = (C.z0 + C.z1) / 2;
  b.boxMinMax(C.x0, TOPY, C.z0, C.x1, H, C.z1, P.white);
  b.boxMinMax(C.x0 - 0.08, TOPY, C.z0 - 0.08, C.x1 + 0.08, 0.6, C.z1 + 0.08, P.slate2);
  b.boxMinMax(C.x0 - 0.12, C.floorH - 0.1, C.z0 - 0.12, C.x1 + 0.12, C.floorH + 0.1, C.z1 + 0.12, P.chalk2);
  b.boxMinMax(C.x0 - 0.15, H - 0.2, C.z0 - 0.15, C.x1 + 0.15, H, C.z1 + 0.15, P.chalk2);
  b.gable(cx, H, cz, C.x1 - C.x0 + 1, 4.5, C.z1 - C.z0 + 1.2, P.slate3, { gableColor: P.white });
  b.box(cx - 6, H + 2, cz - 3, 1.2, 4.2, 1.2, P.chalkShade, { top: P.slate4 }); b.box(cx + 5, H + 2, cz + 3, 1.2, 4.2, 1.2, P.chalkShade, { top: P.slate4 });
  // windows: x-faces and z-faces, both floors
  function win(x, y, z, axis, dir, w, h) {
    var o = 0.06;
    if (axis === 'x') { lights.boxMinMax(x, y, z - w / 2, x + dir * o, y + h, z + w / 2, P.slate3); b.boxMinMax(x, y - 0.15, z - w / 2 - 0.1, x + dir * 0.2, y, z + w / 2 + 0.1, P.chalk2); }
    else { lights.boxMinMax(x - w / 2, y, z, x + w / 2, y + h, z + dir * o, P.slate3); b.boxMinMax(x - w / 2 - 0.1, y - 0.15, z, x + w / 2 + 0.1, y, z + dir * 0.2, P.chalk2); }
  }
  var f, s;
  for (f = 0; f < 2; f++) {
    var wy = f * C.floorH + 1.3;
    for (s = C.x0 + 2; s < C.x1 - 1; s += 3) { win(s, wy, C.z0, 'z', -1, 1.2, 1.7); win(s, wy, C.z1, 'z', 1, 1.2, 1.7); }
    for (s = C.z0 + 2; s < C.z1 - 1; s += 3) {
      win(C.x0, wy, s, 'x', -1, 1.2, 1.7);
      if (f === 1) win(C.x1, C.floorH + 0.1, s, 'x', 1, 1.3, 2.5);     // French doors onto the balcony
      else if (Math.abs(s - C.door.z) > 2) win(C.x1, wy, s, 'x', 1, 1.2, 1.7);
    }
  }
  // front door (players leave through here into the tunnel walkway)
  b.boxMinMax(C.x1, TOPY, C.door.z - 1.2, C.x1 + 0.08, 3.0, C.door.z + 1.2, P.woodDark);
  b.boxMinMax(C.x1, 3.0, C.door.z - 1.45, C.x1 + 0.2, 3.25, C.door.z + 1.45, P.chalk2);
  lights.boxMinMax(C.x1, 3.25, C.door.z - 1.0, C.x1 + 0.07, 3.65, C.door.z + 1.0, P.slate3);
  // east balcony at y 4 on posts, with railing and flag poles
  var bal = C.balcony, bx1 = C.x1 + bal.depth, bz0 = C.z0 + 0.5, bz1 = C.z1 - 0.5;
  b.boxMinMax(C.x1, bal.y - 0.3, bz0, bx1, bal.y, bz1, P.chalk2, { top: P.wood1, bottom: true });
  [-21, -17, -10.5, -6, -3].forEach(function (z) { b.box(bx1 - 0.25, TOPY, z, 0.3, bal.y - 0.3 - TOPY, 0.3, P.white); });
  for (var z = bz0 + 0.1; z <= bz1; z += 1.2) b.box(bx1 - 0.08, bal.y, z, 0.1, 1.0, 0.1, P.white);
  for (var x = C.x1 + 0.4; x < bx1; x += 1.0) { b.box(x, bal.y, bz0 + 0.05, 0.1, 1.0, 0.1, P.white); b.box(x, bal.y, bz1 - 0.05, 0.1, 1.0, 0.1, P.white); }
  b.boxMinMax(bx1 - 0.15, bal.y + 0.95, bz0, bx1, bal.y + 1.08, bz1, P.white);
  b.boxMinMax(C.x1, bal.y + 0.95, bz0, bx1, bal.y + 1.08, bz0 + 0.12, P.white);
  b.boxMinMax(C.x1, bal.y + 0.95, bz1 - 0.12, bx1, bal.y + 1.08, bz1, P.white);
  var fc = [P.navy, P.crimson, P.gold];
  [-20, -9, -3.6].forEach(function (z, i) {
    b.box(bx1 - 0.08, bal.y, z, 0.08, 3.6, 0.08, P.slate4);
    R.flagSpots = (R.flagSpots || []).concat([{ x: bx1 - 0.08, y: bal.y + 3.55, z: z, c: fc[i] }]);
  });
  // name on the east gable
  sign('club', C.x1 + 0.56, H + 0.55, C.door.z + 2, 6.4, Math.PI / 2);
  // covered tunnel walkway from the balcony to the west stand
  var T = SC.layout.TUNNEL, wx0 = bx1, wx1 = -22.75;
  b.boxMinMax(wx0, 3.0, T.z0 - 0.3, wx1, 3.25, T.z1 + 0.3, P.navy, { top: P.slate3, bottom: true });
  for (x = wx0 + 0.5; x < wx1; x += 3) { b.box(x, TOPY, T.z0 - 0.25, 0.18, 3.03, 0.18, P.white); b.box(x, TOPY, T.z1 + 0.25, 0.18, 3.03, 0.18, P.white); }
  for (x = wx0 + 1; x < wx1; x += 6) lights.box(x, 2.85, (T.z0 + T.z1) / 2, 0.5, 0.15, 0.5, P.mist);
}

// ------------------------------------------------------------------ lighthouse
function buildLighthouse(b, lights) {
  var P = PC(), LH = SC.layout.LIGHTHOUSE, x = LH.x, z = LH.z, H = LH.h;
  b.cyl(x, TOPY, z, 4.3, 1.0, 8, P.slate2, { top: P.chalk2 });
  var n = 8, y0 = 1.0;
  for (var k = 0; k < n; k++) {
    var ya = y0 + (H - y0) * k / n, yb = y0 + (H - y0) * (k + 1) / n;
    var ra = LH.r - 0.8 * (ya / H), rb = LH.r - 0.8 * (yb / H);
    b.cyl(x, ya, z, ra, yb - ya, 12, k % 2 ? P.white : P.red, { r1: rb, cap: false });
  }
  b.box(x, 1.0, z + LH.r - 0.1, 1.4, 2.4, 0.5, P.navy);
  [6, 11, 22].forEach(function (wy, i) { var a = i * 2.1, r = LH.r - 0.8 * wy / H + 0.02; lights.box(x + Math.cos(a) * r, wy, z + Math.sin(a) * r, 0.6, 1.0, 0.6, P.slate3, { ry: -a + Math.PI / 2 }); });
  // clock stage at y 18
  var cy = LH.clockY;
  b.box(x, cy - 1.45, z, 6.0, 2.9, 6.0, P.white, { top: P.slate3 });
  b.box(x, cy - 1.6, z, 6.3, 0.2, 6.3, P.navy); b.box(x, cy + 1.45, z, 6.3, 0.2, 6.3, P.navy);
  // gallery + lantern
  b.cyl(x, H, z, 3.7, 0.4, 12, P.slate3, { top: P.slate2 });
  for (k = 0; k < 16; k++) { var a = k / 16 * Math.PI * 2; b.box(x + Math.cos(a) * 3.55, H + 0.4, z + Math.sin(a) * 3.55, 0.1, 1.0, 0.1, P.slate4); }
  b.cyl(x, H + 1.3, z, 3.6, 0.1, 16, P.slate4, { cap: false });
  b.cyl(x, H + 0.4, z, 2.0, 0.4, 10, P.slate4);
  lights.cyl(x, H + 0.8, z, 1.8, 2.4, 10, P.skyLight, { cap: false });
  for (k = 0; k < 6; k++) { a = k / 6 * Math.PI * 2; b.box(x + Math.cos(a) * 1.82, H + 0.8, z + Math.sin(a) * 1.82, 0.14, 2.4, 0.14, P.slate4); }
  b.cyl(x, H + 3.2, z, 2.3, 1.7, 10, P.red, { r1: 0.25 });
  b.box(x, H + 4.9, z, 0.35, 0.35, 0.35, P.gold); b.box(x, H + 5.2, z, 0.06, 1.1, 0.06, P.slate4);
  // keeper's cottage
  b.box(x - 6.5, TOPY, z + 4.5, 4, 2.6, 3, P.white); b.gable(x - 6.5, 2.6, z + 4.5, 4.4, 1.4, 3.4, P.red, { gableColor: P.white });
  lights.box(x - 6.5, 1.0, z + 6.0, 0.9, 0.9, 0.06, P.slate3);
  R.flagSpots = (R.flagSpots || []).concat([{ x: x - 8.2, y: 6.2, z: z + 6.5, c: P.white }]);
  b.box(x - 8.2, TOPY, z + 6.5, 0.1, 6.2, 0.1, P.slate4);
}

// ------------------------------------------------------------------ media tent + LED board frame
function buildMediaAndBoard(b, lights) {
  var P = PC(), M = SC.layout.MEDIA_TENT, LB = SC.layout.LED_BOARD, cz = (M.z0 + M.z1) / 2;
  b.boxMinMax(M.x0, TOPY, M.z0, M.x1, 3.0, M.z1, P.chalk);
  for (var k = 0; k < 8; k++) {
    var sx = M.x0 - 0.2 + (k + 0.5) * (M.x1 - M.x0 + 0.4) / 8;
    b.gable(sx, 3.0, cz, (M.x1 - M.x0 + 0.4) / 8, 2.6, M.z1 - M.z0 + 0.6, k % 2 ? P.navy : P.white, { gableColor: P.white });
  }
  b.boxMinMax(M.x0 - 0.05, TOPY, cz - 1.2, M.x0, 2.4, cz + 1.2, P.coal);
  sign('media', M.x0 - 0.06, 2.45, cz, 4.4, -Math.PI / 2);
  for (var z = M.z0 + 1.5; z < M.z1 - 1; z += 3) lights.boxMinMax(M.x1, 1.2, z - 0.8, M.x1 + 0.05, 2.0, z + 0.8, P.slate3);
  // satellite dishes and an outside-broadcast truck
  [[M.x1 - 1.5, M.z0 - 1.5], [M.x1 - 4.5, M.z0 - 1.5]].forEach(function (d) { b.box(d[0], TOPY, d[1], 0.2, 1.6, 0.2, P.slate3); b.cyl(d[0], 1.6, d[1], 1.1, 0.3, 10, P.silver, { r1: 0.5 }); });
  b.box(36, TOPY, -48.6, 8, 2.8, 2.6, P.white); b.box(36, 0.9, -47.29, 8, 0.4, 0.02, P.blue); b.box(39.2, TOPY, -48.6, 1.6, 2.4, 2.62, P.slate4);
  b.cyl(35, 2.8, -48.6, 0.9, 0.25, 10, P.silver, { r1: 0.4 });
  // LED board structure (screen texture is its own mesh)
  [-9, 9].forEach(function (lx) { b.box(LB.x + lx, TOPY, LB.z - 0.4, 1.2, LB.y0 + 0.2, 1.2, P.slate3); });
  b.boxMinMax(LB.x - LB.w / 2 - 0.5, LB.y0 - 0.5, LB.z - 1.2, LB.x + LB.w / 2 + 0.5, LB.y1 + 0.5, LB.z, P.slate4, { bottom: true });
  b.boxMinMax(LB.x - LB.w / 2 - 0.5, LB.y1 + 0.5, LB.z - 1.2, LB.x + LB.w / 2 + 0.5, LB.y1 + 0.8, LB.z + 0.1, P.navy);
}

// ------------------------------------------------------------------ stands (cut-away aware)
var SEAT = null;
function seatColours() {
  var P = PC();
  return {
    'W-N': [P.teal, P.green4], 'W-S': [P.jade, P.teal], 'E-N': [P.teal, P.green4], 'E-S': [P.jade, P.teal],
    'N': [P.navy, P.night], 'NW': [P.seaTeal, P.navy], 'NE': [P.seaTeal, P.navy]
  };
}
function buildStands() {
  SEAT = seatColours();
  SC.layout.SECTIONS.forEach(function (s) {
    var b = SC.geo.builder();
    if (s.kind === 'straight') straightStand(b, s); else arcStand(b, s);
    var mesh = b.mesh({ name: 'venue-stand-' + s.id });
    SC.render.add(mesh); SC.cutaway.attach(mesh, s.id);
    VE.objects['stand-' + s.id] = mesh;
    if (s.id === 'W-N') {
      var list = [];
      sign('players', -10.11, 2.17, -14, 2.2, Math.PI / 2, list);
      sign('players', -23.01, 2.88, -14, 2.4, -Math.PI / 2, list);
      var sm = new THREE.Mesh(texQuadGeo(list), R.atlas.mat);
      SC.render.add(sm); SC.cutaway.attach(sm, s.id);
    }
    var rb = SC.geo.builder();
    standRoof(rb, s);
    var rm = rb.mesh({ name: 'venue-standroof-' + s.id });
    SC.render.add(rm); SC.cutaway.attach(rm, s.id + ':roof');
    VE.objects['standroof-' + s.id] = rm;
  });
}
function straightStand(b, s) {
  var P = PC(), L = SC.layout, ST = L.STAND, rd = ST.rowDepth, F = frameOf(s), outer = L.STAND_OUTER, wallTop = L.stepY(ST.rows - 1) + 1.2;
  var n = Math.floor(F.len / ST.seatPitch), blocks = seatBlocks(n), cols = SEAT[s.id], slot = F.len / n;
  fbox(b, F, 0, F.len, -0.12, 0, TOPY, 1.3, P.green4, { top: P.slate2 });
  for (var r = 0; r < ST.rows; r++) {
    var d0 = r * rd, y = L.stepY(r), sc = r < 3 ? P.crimson : cols[0], bc = r < 3 ? P.maroon : cols[1];
    fbox(b, F, 0, F.len, d0, d0 + rd, TOPY, y, P.slate2, { top: P.slate1 });
    blocks.forEach(function (bl) {
      var t0 = bl[0] * slot + 0.04, t1 = (bl[1] + 1) * slot - 0.04;
      fbox(b, F, t0, t1, d0 + 0.25, d0 + 0.7, y, y + ST.seatH, sc);
      fbox(b, F, t0, t1, d0 + 0.7, d0 + 0.79, y, y + 0.95, bc);
    });
    for (var i = ST.aisleEvery - 1; i < n; i += ST.aisleEvery) fbox(b, F, i * slot + 0.06, (i + 1) * slot - 0.06, d0, d0 + 0.42, y, y + 0.25, P.chalkShade);
  }
  // back wall, coping, pilasters
  fbox(b, F, 0, F.len, outer, outer + 0.3, TOPY, wallTop, P.chalk2, { top: P.slate2 });
  fbox(b, F, 0, F.len, outer - 0.05, outer + 0.4, wallTop, wallTop + 0.2, P.slate2);
  for (var t = 1.2; t < F.len - 0.5; t += 4.6) fbox(b, F, t - 0.25, t + 0.25, outer + 0.3, outer + 0.45, TOPY, wallTop, P.slate1);
  fbox(b, F, 0, F.len, outer + 0.3, outer + 0.36, TOPY, 0.6, P.slate3);
  // entrance door at ground level
  var E = L.ENTRANCES[s.id];
  if (E) {
    var te = (E.x - F.a.x) * F.u.x + (E.z - F.a.z) * F.u.z;
    fbox(b, F, te - 1.1, te + 1.1, outer + 0.3, outer + 0.35, TOPY, 2.6, P.coal);
    fbox(b, F, te - 1.4, te - 1.1, outer + 0.3, outer + 0.5, TOPY, 2.9, P.white);
    fbox(b, F, te + 1.1, te + 1.4, outer + 0.3, outer + 0.5, TOPY, 2.9, P.white);
    fbox(b, F, te - 1.6, te + 1.6, outer + 0.3, outer + 1.4, 2.9, 3.1, cols[0], { bottom: true });
  }
  if (s.id === 'W-N') {
    // tunnel mouth hood at the court and the arch in the back wall
    b.boxMinMax(-10.75, TOPY, -15.6, -10.15, 2.6, -12.4, P.white, { top: P.navy });
    b.boxMinMax(-10.16, TOPY, -15.1, -10.12, 2.12, -12.9, P.coal);
    b.boxMinMax(-10.8, 2.6, -15.7, -10.1, 2.85, -12.3, P.navy);
    b.boxMinMax(-22.75, TOPY, -15.2, -22.7, 2.8, -12.8, P.coal);
    b.boxMinMax(-23.0, TOPY, -15.6, -22.7, 3.4, -15.2, P.navy);
    b.boxMinMax(-23.0, TOPY, -12.8, -22.7, 3.4, -12.4, P.navy);
    b.boxMinMax(-23.0, 2.8, -15.6, -22.7, 3.4, -12.4, P.navy);
  }
}
function arcStand(b, s) {
  var P = PC(), L = SC.layout, ST = L.STAND, rd = ST.rowDepth, outer = L.STAND_OUTER, wallTop = L.stepY(ST.rows - 1) + 1.2;
  var cx = s.c.x, cz = s.c.z, a0 = s.a0, a1 = s.a1, span = a1 - a0, cols = SEAT[s.id];
  ringSector(b, cx, cz, s.r0 - 0.12, s.r0, a0, a1, TOPY, 1.3, P.green4, { top: P.slate2, segs: 4 });
  for (var r = 0; r < ST.rows; r++) {
    var R0 = s.r0 + r * rd, y = L.stepY(r), sc = r < 3 ? P.crimson : cols[0], bc = r < 3 ? P.maroon : cols[1];
    ringSector(b, cx, cz, R0, R0 + rd, a0, a1, TOPY, y, P.slate2, { top: P.slate1, innerY0: r ? L.stepY(r - 1) : TOPY, faces: { outer: false }, segs: 4 + r });
    var Rs = R0 + rd * 0.55, m = Math.max(1, Math.floor(Rs * Math.abs(span) / ST.seatPitch)), inset = 0.04 / Rs;
    seatBlocks(m).forEach(function (bl) {
      var sa = a0 + span * bl[0] / m + inset, sb = a0 + span * (bl[1] + 1) / m - inset, sg = Math.max(1, Math.ceil(Math.abs(sb - sa) * Rs / 1.0));
      ringSector(b, cx, cz, R0 + 0.25, R0 + 0.7, sa, sb, y, y + ST.seatH, sc, { segs: sg });
      ringSector(b, cx, cz, R0 + 0.7, R0 + 0.79, sa, sb, y, y + 0.95, bc, { segs: sg });
    });
    for (var j = ST.aisleEvery - 1; j < m; j += ST.aisleEvery) {
      ringSector(b, cx, cz, R0, R0 + 0.42, a0 + span * j / m + inset, a0 + span * (j + 1) / m - inset, y, y + 0.25, P.chalkShade, { segs: 1 });
    }
  }
  var Rw = s.r0 + outer;
  ringSector(b, cx, cz, Rw, Rw + 0.3, a0, a1, TOPY, wallTop, P.chalk2, { top: P.slate2, segs: 12 });
  ringSector(b, cx, cz, Rw - 0.05, Rw + 0.4, a0, a1, wallTop, wallTop + 0.2, P.slate2, { segs: 12 });
  var E = L.ENTRANCES[s.id];
  if (E) {
    var ae = Math.atan2(E.z - cz, E.x - cx);
    while (ae < Math.min(a0, a1)) ae += Math.PI * 2;
    var ry = Math.atan2(Math.cos(ae), Math.sin(ae)), px = cx + Math.cos(ae) * (Rw + 0.3), pz = cz + Math.sin(ae) * (Rw + 0.3);
    boxAt(b, px, pz, ry, 0, 0.03, 2.2, TOPY, 2.6 - TOPY, 0.06, P.coal);
    boxAt(b, px, pz, ry, -1.25, 0.1, 0.3, TOPY, 2.9 - TOPY, 0.2, P.white);
    boxAt(b, px, pz, ry, 1.25, 0.1, 0.3, TOPY, 2.9 - TOPY, 0.2, P.white);
    boxAt(b, px, pz, ry, 0, 0.55, 3.2, 2.9, 0.2, 1.1, cols[0], { bottom: true });
  }
}
function standRoof(b, s) {
  var P = PC(), L = SC.layout, outer = L.STAND_OUTER, wallTop = L.stepY(L.STAND.rows - 1) + 1.2, cols = SEAT[s.id];
  var low = s.id === 'N', y0 = low ? 9.6 : 11.2, d0 = low ? 9.9 : 7.2;
  if (s.kind === 'straight') {
    var F = frameOf(s);
    for (var t = 0.6; t < F.len; t += 4.6) fbox(b, F, t - 0.13, t + 0.13, outer + 0.05, outer + 0.3, wallTop + 0.2, y0, P.slate3);
    fbox(b, F, 0, F.len, d0, outer + 0.6, y0, y0 + 0.25, P.white, { bottom: true, top: P.chalk2 });
    fbox(b, F, 0, F.len, d0 - 0.2, d0, y0 - 0.4, y0 + 0.3, cols[0], { bottom: true });
  } else {
    var Ri = s.r0 + d0, Ro = s.r0 + outer + 0.6, n = 4;
    for (var k = 0; k <= n; k++) {
      var a = s.a0 + (s.a1 - s.a0) * k / n, rr = s.r0 + outer + 0.17;
      b.box(s.c.x + Math.cos(a) * rr, wallTop + 0.2, s.c.z + Math.sin(a) * rr, 0.26, y0 - wallTop - 0.2, 0.26, P.slate3);
    }
    ringSector(b, s.c.x, s.c.z, Ri, Ro, s.a0, s.a1, y0, y0 + 0.25, P.white, { top: P.chalk2, faces: { bottom: true }, segs: 10 });
    ringSector(b, s.c.x, s.c.z, Ri - 0.2, Ri, s.a0, s.a1, y0 - 0.4, y0 + 0.3, cols[0], { faces: { bottom: true }, segs: 10 });
  }
}

// ------------------------------------------------------------------ retractable roof (cut-away 'ROOF')
// Fixed outer panels sit over the east/west stands; two inner panels slide from over them to meet
// at the centre line. Open = parked over the outer panels.
function buildRoof() {
  var P = PC(), RF = SC.layout.ROOF, b = SC.geo.builder(), y = RF.y, z0 = RF.z0, z1 = RF.z1, X = 22.9;
  // columns
  [[-X, z0], [X, z0], [-X, z1], [X, z1], [-11.4, z1 + 0.4], [11.4, z1 + 0.4], [-11.4, z0 - 0.2], [11.4, z0 - 0.2], [-X, 0.5], [X, 0.5]].forEach(function (c) {
    b.box(c[0], TOPY, c[1], 0.8, y - 1.2 - TOPY, 0.8, P.slate3);
  });
  // girders: north/south (rails for the sliding panels) and the sides
  [z0, z1].forEach(function (z) {
    b.boxMinMax(-X - 0.5, y - 1.4, z - 0.4, X + 0.5, y, z + 0.4, P.slate3, { bottom: true, top: P.steel });
    for (var x = -X; x < X; x += 3) b.box(x + 1.5, y - 1.3, z - 0.42, 0.25, 1.2, 0.02, P.slate4);
  });
  [-X, X].forEach(function (x) { b.boxMinMax(x - 0.5, y - 1.2, z0, x + 0.5, y, z1, P.slate3, { bottom: true }); });
  // fixed outer panels with ribs underneath
  [-1, 1].forEach(function (sg) {
    var xa = sg * 11.2, xb = sg * X;
    b.boxMinMax(Math.min(xa, xb), y, z0, Math.max(xa, xb), y + 0.3, z1, P.chalk, { bottom: true, top: P.white });
    for (var z = z0 + 4.35; z < z1; z += 4.35) b.boxMinMax(Math.min(xa, xb), y - 0.25, z - 0.12, Math.max(xa, xb), y, z + 0.12, P.steel);
    b.boxMinMax(sg > 0 ? xa : xa - 0.15, y - 0.1, z0, sg > 0 ? xa + 0.15 : xa, y + 0.35, z1, P.slate2);
  });
  var g = new THREE.Group(); g.name = 'venue-roof';
  var fixed = b.mesh(); g.add(fixed);
  function panel(yb) {
    var pb = SC.geo.builder(), w = 11.75;
    pb.boxMinMax(-w / 2, yb, z0, w / 2, yb + 0.3, z1, P.chalk, { bottom: true, top: P.white });
    for (var z = z0 + 2.2; z < z1; z += 4.35) pb.boxMinMax(-w / 2, yb + 0.3, z - 0.12, w / 2, yb + 0.5, z + 0.12, P.steel);
    pb.boxMinMax(-w / 2, yb - 0.05, z0, -w / 2 + 0.2, yb + 0.4, z1, P.slate2);
    pb.boxMinMax(w / 2 - 0.2, yb - 0.05, z0, w / 2, yb + 0.4, z1, P.slate2);
    var m = pb.mesh(); g.add(m); return m;
  }
  R.roofW = panel(y + 0.35); R.roofE = panel(y + 0.42);
  SC.render.add(g);
  SC.cutaway.attach(g, 'ROOF');
  R.roof = g; VE.objects.roof = g;
  placeRoof();
}
var ROOF_OPEN_X = 17.05, ROOF_CLOSED_X = 5.725;
function placeRoof() {
  if (!R || !R.roofW) return;
  var e = SC.util.ease(VE.roof.progress), x = SC.util.lerp(ROOF_OPEN_X, ROOF_CLOSED_X, e);
  R.roofW.position.x = -x; R.roofE.position.x = x;
}
VE.setRoof = function (closed, instant) {
  closed = !!closed;
  VE.roof.closed = closed;
  if (instant) VE.roof.progress = closed ? 1 : 0;
  if (!closed || VE.roof.progress >= 0.999) SC.cutaway.roofClosed = closed;
  placeRoof();
};
function updateRoof(rdt) {
  var rf = VE.roof, goal = rf.closed ? 1 : 0;
  if (rf.progress !== goal) {
    rf.progress = goal > rf.progress ? Math.min(goal, rf.progress + rdt / 10) : Math.max(goal, rf.progress - rdt / 10);
    placeRoof();
  }
  var c = rf.closed && rf.progress >= 0.999;
  if (SC.cutaway.roofClosed !== c) SC.cutaway.roofClosed = c;
}

// ------------------------------------------------------------------ LED board
var BS = { kind: 'idle', text: '', tone: 'white', until: 0, dirty: true, key: '', lastSpeed: null, lastServe: 1 };
var boardRT = 0;
function boardSet(kind, text, tone, dur) {
  BS.kind = kind; BS.text = text == null ? '' : String(text); BS.tone = tone || 'white';
  BS.until = dur ? boardRT + dur : 0; BS.dirty = true;
  VE.board.kind = kind; VE.board.text = BS.text;
}
function boardShow(o) {
  var k = o.kind || 'text';
  if (k === 'score' || k === 'idle') boardSet(k);
  else if (k === 'replay') boardSet('replay', o.text);
  else if (k === 'speed') boardSet('speed', o.text != null ? o.text : BS.lastSpeed, null, o.dur || 2.5);
  else boardSet('text', o.text || '', o.tone, o.dur || 3);
}
function buildBoardScreen() {
  var LB = SC.layout.LED_BOARD;
  R.board = SC.geo.canvasTex(192, 96, null);
  var m = new THREE.Mesh(new THREE.PlaneGeometry(LB.w, LB.y1 - LB.y0), new THREE.MeshBasicMaterial({ map: R.board.tex }));
  m.position.set(LB.x, (LB.y0 + LB.y1) / 2, LB.z + 0.06);
  m.rotation.y = LB.yaw || 0;
  m.name = 'venue-ledboard';
  SC.render.add(m); VE.objects.board = m;
}
function toneCss(t) { var P = PC(); return SC.palette.css({ gold: P.gold, red: P.coral, blue: P.sky, white: P.white }[t] || P.white); }
function boardKey() {
  var m = SC.state.match, s = m && m.score;
  var k = BS.kind + '|' + BS.text + '|' + BS.tone;
  if (BS.kind === 'score') {
    if (!s) return 'idle';
    k += '|' + m.players.map(function (p) { return p.last; }).join(',') + '|' + JSON.stringify(s.sets.map(function (x) { return x.g; })) + '|' + s.g.join(',') + '|' + s.p.join(',') + '|' + s.server + '|' + !!s.tb + '|' + s.winner + '|' + BS.lastSpeed;
  }
  if (BS.kind === 'speed') k += '|' + BS.lastServe;
  return k;
}
function drawBoard(ctx, w, h) {
  var P = PC(), F = SC.font, css = SC.palette.css, m = SC.state.match, s = m && m.score;
  ctx.fillStyle = css(P.ink); ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = css(P.slate4); ctx.fillRect(0, 0, w, 1); ctx.fillRect(0, h - 1, w, 1); ctx.fillRect(0, 0, 1, h); ctx.fillRect(w - 1, 0, 1, h);
  var kind = BS.kind === 'score' && !s ? 'idle' : BS.kind;
  if (kind === 'idle') {
    F.draw(ctx, SC.data.event.short, w / 2, 26, { scale: 2, color: css(P.gold), align: 'center' });
    F.draw(ctx, SC.data.event.court.toUpperCase(), w / 2, 50, { scale: 1, color: css(P.white), align: 'center' });
    F.draw(ctx, SC.data.event.round.toUpperCase() + ' ' + SC.data.event.year, w / 2, 64, { scale: 1, color: css(P.sky), align: 'center' });
    return;
  }
  if (kind === 'score') {
    F.draw(ctx, SC.data.event.short, 6, 4, { color: css(P.gold) });
    F.draw(ctx, SC.data.event.round.toUpperCase(), w - 6, 4, { color: css(P.sky), align: 'right' });
    ctx.fillStyle = css(P.slate3); ctx.fillRect(4, 14, w - 8, 1);
    var pts = SC.scoring.display(s);
    for (var i = 0; i < 2; i++) {
      var y = 22 + i * 28, name = (m.players[i] ? m.players[i].last : 'PLAYER').toUpperCase().slice(0, 8);
      if (s.winner == null && s.server === i) { ctx.fillStyle = css(P.ball); ctx.fillRect(5, y + 5, 4, 4); }
      F.draw(ctx, name, 13, y, { scale: 2, color: css(s.winner === i ? P.gold : P.white) });
      var cols = s.sets.map(function (st) { return { v: st.g[i], won: st.winner === i }; });
      if (s.winner == null) cols.push({ v: s.g[i], cur: true });
      cols = cols.slice(-4);
      cols.forEach(function (c, k) { F.draw(ctx, String(c.v), 114 + k * 13, y, { scale: 2, color: css(c.cur ? P.white : (c.won ? P.amber : P.slate1)) }); });
      if (s.winner == null) F.draw(ctx, pts[i], w - 5, y, { scale: 2, color: css(P.yellow), align: 'right' });
    }
    ctx.fillStyle = css(P.slate3); ctx.fillRect(4, 76, w - 8, 1);
    var foot = BS.lastSpeed ? SC.data.brands.speedGun.toUpperCase() + ' ' + BS.lastSpeed + ' KM/H' : SC.data.event.court.toUpperCase();
    F.draw(ctx, foot, w / 2, 83, { color: css(P.cyan), align: 'center' });
    return;
  }
  if (kind === 'replay') {
    F.draw(ctx, 'INSTANT', w / 2, 16, { scale: 1, color: css(P.white), align: 'center' });
    F.draw(ctx, 'REPLAY', w / 2, 32, { scale: 5, color: css(P.coral), align: 'center' });
    F.draw(ctx, SC.data.event.short, w / 2, 78, { scale: 1, color: css(P.gold), align: 'center' });
    return;
  }
  if (kind === 'speed') {
    F.draw(ctx, SC.data.brands.speedGun.toUpperCase(), w / 2, 8, { color: css(P.gold), align: 'center' });
    F.draw(ctx, BS.text, w / 2 - 18, 30, { scale: 5, color: css(P.white), align: 'center' });
    F.draw(ctx, 'KM/H', w - 10, 52, { scale: 2, color: css(P.cyan), align: 'right' });
    F.draw(ctx, (BS.lastServe === 2 ? 'SECOND' : 'FIRST') + ' SERVE', w / 2, 80, { color: css(P.sky), align: 'center' });
    return;
  }
  // big text (flash, champion...)
  var col = toneCss(BS.tone), words = BS.text.toUpperCase().split(/\s+/), lines = null, sc = 5;
  for (; sc >= 1; sc--) {
    var maxW = w - 10, cur = '', out = [];
    words.forEach(function (wd) { var t = cur ? cur + ' ' + wd : wd; if (F.width(t, sc) <= maxW || !cur) cur = t; else { out.push(cur); cur = wd; } });
    if (cur) out.push(cur);
    if (out.length <= 2 && out.every(function (l) { return F.width(l, sc) <= maxW; })) { lines = out; break; }
  }
  if (!lines) { lines = [BS.text.toUpperCase().slice(0, 30)]; sc = 1; }
  var lh = 7 * sc, gap = sc * 3, th = lines.length * lh + (lines.length - 1) * gap, y0 = Math.round((h - th) / 2);
  lines.forEach(function (l, k) { F.draw(ctx, l, w / 2, y0 + k * (lh + gap), { scale: sc, color: col, align: 'center' }); });
  ctx.fillStyle = col; ctx.fillRect(3, 3, w - 6, 1); ctx.fillRect(3, h - 4, w - 6, 1);
}
function updateBoard(rt) {
  boardRT = rt;
  if (BS.until && rt > BS.until) boardSet(SC.state.match ? 'score' : 'idle');
  if (!BS.dirty || !R.board) return;
  BS.dirty = false;
  var k = boardKey();
  if (k === BS.key) return;
  BS.key = k;
  R.board.redraw(drawBoard);
}

// ------------------------------------------------------------------ lighthouse clock + beam
var CK = { mode: 'morning', base: 600, t0: 0, lastMin: -1 };
var CLOCK_BASE = { morning: 600, golden: 1170, night: 1305 };
function clockReset(mode) { CK.mode = mode; CK.base = CLOCK_BASE[mode] != null ? CLOCK_BASE[mode] : 600; CK.t0 = SC.clock.time; CK.lastMin = -1; }
function buildClockFaces() {
  var LH = SC.layout.LIGHTHOUSE, list = [], d = 3.02, s = 2.3, y = LH.clockY - s / 2;
  R.clockTex = SC.geo.canvasTex(32, 32, null);
  [0, Math.PI / 2, Math.PI, -Math.PI / 2].forEach(function (yaw) {
    list.push({ x: LH.x + Math.sin(yaw) * d, y: y, z: LH.z + Math.cos(yaw) * d, w: s, h: s, yaw: yaw, u0: 0, v0: 0, u1: 1, v1: 1 });
  });
  var m = new THREE.Mesh(texQuadGeo(list), new THREE.MeshBasicMaterial({ map: R.clockTex.tex }));
  m.name = 'venue-clock'; SC.render.add(m); VE.objects.clock = m;
}
function drawClock(ctx, w, h) {
  var P = PC(), css = SC.palette.css, cx = 15.5, cy = 15.5, y, half;
  ctx.fillStyle = css(P.navy); ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = css(P.gold);
  for (y = 0; y < h; y++) { half = Math.sqrt(Math.max(0, 15.2 * 15.2 - (y - cy) * (y - cy))); if (half > 0) ctx.fillRect(Math.round(cx - half), y, Math.round(half * 2), 1); }
  ctx.fillStyle = css(P.white);
  for (y = 0; y < h; y++) { half = Math.sqrt(Math.max(0, 13.6 * 13.6 - (y - cy) * (y - cy))); if (half > 0) ctx.fillRect(Math.round(cx - half), y, Math.round(half * 2), 1); }
  ctx.fillStyle = css(P.ink);
  for (var k = 0; k < 12; k++) { var a = k / 12 * Math.PI * 2, r = k % 3 ? 11.5 : 11; ctx.fillRect(Math.round(cx + Math.sin(a) * r - 0.5), Math.round(cy - Math.cos(a) * r - 0.5), k % 3 ? 1 : 2, k % 3 ? 1 : 2); }
  function hand(ang, len, th, col) {
    ctx.fillStyle = col;
    for (var t = 0; t <= len; t += 0.5) ctx.fillRect(Math.round(cx + Math.sin(ang) * t - th / 2), Math.round(cy - Math.cos(ang) * t - th / 2), th, th);
  }
  var hh = VE.clock.h % 12, mm = VE.clock.m;
  hand((hh + mm / 60) / 12 * Math.PI * 2, 7, 2, css(P.ink));
  hand(mm / 60 * Math.PI * 2, 10.5, 1, css(P.crimson));
  ctx.fillStyle = css(P.gold); ctx.fillRect(15, 15, 2, 2);
}
function updateClock(t) {
  var mins = CK.base + Math.max(0, t - CK.t0) / 60, whole = Math.floor(mins) % 1440;
  if (whole === CK.lastMin) return;
  CK.lastMin = whole;
  var c = VE.clock; c.minutes = whole; c.h = Math.floor(whole / 60); c.m = whole % 60;
  c.text = c.h + ':' + (c.m < 10 ? '0' : '') + c.m;
  if (R.clockTex) R.clockTex.redraw(drawClock);
}
function buildBeam() {
  var LH = SC.layout.LIGHTHOUSE, b = SC.geo.builder();
  b.cyl(0, 0.8, 0, 0.5, 44, 8, PC().glow, { r1: 6, cap: false });
  b.cyl(0, -44.8, 0, 6, 44, 8, PC().glow, { r1: 0.5, cap: false });
  var mat = new THREE.MeshBasicMaterial({ color: PC().glow, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  var m = new THREE.Mesh(b.geometry(), mat);
  m.rotation.z = Math.PI / 2 + 0.05;
  m.renderOrder = 10;
  var g = new THREE.Group();
  g.position.set(LH.x, LH.h + 2.0, LH.z);
  g.add(m); g.visible = false; g.name = 'venue-beam';
  SC.render.add(g);
  R.beam = g; R.beamMat = mat;
}

// ------------------------------------------------------------------ ferry
var FS = { u: 0, mode: 'away', task: null, requested: false, dwell: 0, away: 0, real: 0, lastRequested: false };
var ARRIVE_T = 22, LEAVE_T = 18;
function buildFerry() {
  var P = PC(), b = SC.geo.builder(), lt = SC.geo.builder();
  // hull (local +z = bow), stepped bow
  [[-9, 5, 3.5], [5, 7, 2.8], [7, 8.5, 1.8], [8.5, 9.4, 0.8]].forEach(function (s) {
    var hw = s[2];
    b.boxMinMax(-hw, -1.6, s[0], hw, 0.3, s[1], P.crimson);
    b.boxMinMax(-hw, 0.3, s[0], hw, 1.4, s[1], P.navy);
    b.boxMinMax(-hw, 1.4, s[0], hw, 2.0, s[1], P.white, { top: P.wood1 });
  });
  b.boxMinMax(-3.5, 2.0, -9, 3.5, 2.8, -8.85, P.white);
  [-1, 1].forEach(function (sg) {
    b.boxMinMax(sg > 0 ? 3.4 : -3.5, 2.0, -9, sg > 0 ? 3.5 : -3.4, 2.8, 4, P.white);
    b.boxMinMax(sg * 2.2 - 0.4, 4.4, -4.5, sg * 2.2 + 0.4, 4.9, -1.5, P.orange);
  });
  b.boxMinMax(-2.8, 2.0, -6, 2.8, 4.4, 4, P.white, { top: P.chalk2 });
  lt.boxMinMax(-2.86, 3.0, -5.5, 2.86, 3.7, 3.5, P.slate3);
  b.boxMinMax(-2.4, 4.4, 0, 2.4, 6.0, 4, P.white, { top: P.slate2 });
  lt.boxMinMax(-2.0, 5.0, 4, 2.0, 5.6, 4.06, P.slate3);
  b.cyl(0, 4.4, -3.5, 0.9, 3.2, 8, P.gold, { top: P.ink });
  b.cyl(0, 7.0, -3.5, 0.93, 0.6, 8, P.navy, { top: P.ink });
  b.box(0, 6.0, 2, 0.12, 2.6, 0.12, P.slate4);
  b.box(0, 8.0, 2, 1.4, 0.08, 0.08, P.slate4);
  var hull = b.mesh(); hull.name = 'venue-ferry';
  var lights = lt.mesh({ material: R.lightsMat, cast: false });
  var names = [];
  sign('ferry', 3.52, 0.45, 2.5, 4.2, Math.PI / 2, names);
  sign('ferry', -3.52, 0.45, 2.5, 4.2, -Math.PI / 2, names);
  var nm = new THREE.Mesh(texQuadGeo(names), R.atlas.mat);
  var gb = SC.geo.builder();
  gb.boxMinMax(3.5, 1.95, -0.2, 5.4, 2.15, 1.2, P.slate2);
  gb.boxMinMax(3.5, 2.15, -0.2, 5.4, 2.9, -0.12, P.white); gb.boxMinMax(3.5, 2.15, 1.12, 5.4, 2.9, 1.2, P.white);
  var gang = gb.mesh(); gang.visible = false;
  var g = new THREE.Group();
  g.add(hull); g.add(lights); g.add(nm); g.add(gang);
  g.visible = false;
  SC.render.add(g);
  R.ferry = g; R.gangway = gang; VE.objects.ferry = g;
  placeFerry(140, -Math.PI / 2);
}
function placeFerry(x, yaw) {
  var f = VE.ferry, B = SC.layout.FERRY.berth;
  f.pos.x = x; f.pos.z = B.z; f.yaw = yaw;
}
function ferryPath(arriving, u) {
  var B = SC.layout.FERRY.berth, A = SC.layout.FERRY.approachFrom, x, yaw;
  if (arriving) { x = B.x + (A.x - B.x) * (1 - u) * (1 - u); yaw = SC.util.lerp(-Math.PI / 2, -Math.PI, SC.util.smoothstep(0.55, 0.9, u)); }
  else { x = B.x + (A.x - B.x) * u * u; yaw = SC.util.lerp(Math.PI, Math.PI / 2, SC.util.smoothstep(0.1, 0.45, u)); }
  return { x: x, yaw: yaw };
}
function startArrival(requested) {
  var u0 = FS.mode === 'leaving' ? 1 - FS.u : 0;
  FS.mode = 'arriving'; FS.u = u0; FS.real = 0;
  FS.requested = !!requested;
  VE.ferry.state = 'arriving';
  if (requested && !FS.task) FS.task = SC.util.task('ferry');
}
function dockedPayload() { return { pos: { x: GANGWAY.x, y: GANGWAY.y, z: GANGWAY.z }, ferry: { x: VE.ferry.pos.x, y: VE.ferry.pos.y, z: VE.ferry.pos.z }, fans: FERRY_FANS }; }
VE.ferryArrive = function () {
  if (FS.mode === 'docked') {
    FS.dwell = Math.max(FS.dwell, 150); FS.lastRequested = true;
    SC.bus.emit('ferry:docked', dockedPayload());
    return SC.util.doneTask('ferry');
  }
  if (FS.mode === 'arriving') { FS.requested = true; if (!FS.task) FS.task = SC.util.task('ferry'); return FS.task; }
  startArrival(true);
  return FS.task;
};
VE.ferryDepart = function () {
  if (FS.mode !== 'docked') return false;
  FS.mode = 'leaving'; FS.u = 0; VE.ferry.state = 'leaving';
  if (FS.lastRequested) SC.bus.emit('ferry:depart', {});
  FS.lastRequested = false;
  return true;
};
function updateFerry(dt, rdt) {
  var f = VE.ferry, B = SC.layout.FERRY.berth;
  if (FS.mode === 'away') {
    FS.away += dt;
    if (FS.away > 70) startArrival(false);
  } else if (FS.mode === 'arriving') {
    FS.u = Math.min(1, FS.u + dt / ARRIVE_T); FS.real += rdt;
    if (FS.real > ARRIVE_T + 12) FS.u = 1;     // never stall a director scene (paused / replay)
    var p = ferryPath(true, FS.u);
    f.pos.x = p.x; f.yaw = FS.u >= 1 ? -Math.PI : SC.util.dampAngle(f.yaw, p.yaw, 4, Math.max(dt, 1e-4));
    if (FS.u >= 1) {
      FS.mode = 'docked'; f.state = 'docked'; f.pos.x = B.x; f.yaw = -Math.PI;
      FS.dwell = FS.requested ? 150 : 80; FS.lastRequested = FS.requested;
      if (FS.requested) {
        SC.bus.emit('ferry:docked', dockedPayload());
        if (FS.task) FS.task.finish(dockedPayload());
      }
      FS.task = null; FS.requested = false;
    }
  } else if (FS.mode === 'docked') {
    FS.dwell -= dt;
    if (FS.dwell <= 0) VE.ferryDepart();
  } else if (FS.mode === 'leaving') {
    FS.u = Math.min(1, FS.u + dt / LEAVE_T);
    var q = ferryPath(false, FS.u);
    f.pos.x = q.x; f.yaw = SC.util.dampAngle(f.yaw, q.yaw, 4, Math.max(dt, 1e-4));
    if (FS.u >= 1) { FS.mode = 'away'; f.state = 'away'; FS.away = 0; }
  }
  f.pos.z = B.z;
  var bob = waveRaw(f.pos.x, f.pos.z, seaT) * 0.3;
  f.pos.y = SC.layout.WORLD.seaY + bob;
  f.visible = FS.mode !== 'away' && f.pos.x < 106;
  if (R.ferry) {
    R.ferry.visible = f.visible;
    R.ferry.position.set(f.pos.x, f.pos.y, f.pos.z);
    R.ferry.rotation.set(0, f.yaw, Math.sin(seaT * 0.9) * 0.025);
    R.gangway.visible = FS.mode === 'docked';
  }
}

// ------------------------------------------------------------------ flags + gulls
function buildFlags() {
  var P = PC(), spots = R.flagSpots || [];
  var L = SC.layout;
  spots.push({ x: L.PIER.x0 + 0.3, y: L.PIER.y + 5.2, z: L.PIER.z1 - 0.3, c: P.red, pole: true });
  spots.push({ x: 44, y: 5.6, z: -34.5, c: P.sky, pole: true });
  var pb = SC.geo.builder();
  spots.forEach(function (s) { if (s.pole) pb.box(s.x, s.y - 5.2, s.z, 0.08, 5.3, 0.08, P.slate4); });
  if (pb.count()) SC.render.add(pb.mesh());
  var geo = new THREE.PlaneGeometry(1.4, 0.85, 1, 1); geo.translate(0.7, -0.43, 0);
  var mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  var im = new THREE.InstancedMesh(geo, mat, spots.length);
  spots.forEach(function (s, i) { im.setColorAt(i, new THREE.Color(SC.palette.hex(s.c))); s.ph = i * 1.7; });
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.name = 'venue-flags'; im.frustumCulled = false;
  SC.render.add(im);
  R.flags = im; R.flagList = spots;
}
function updateFlags(rt) {
  var W = SC.weather && SC.weather.windNow, wx = 0.35, wz = -1, sp = 2.5;
  if (W && W.speed > 0.3) { wx = W.x; wz = W.z; sp = W.speed; }
  var l = Math.sqrt(wx * wx + wz * wz) || 1, base = Math.atan2(-wz / l, wx / l), d = R.dummy, amp = 0.12 + Math.min(sp, 12) * 0.02;
  var stretch = 0.55 + 0.45 * SC.util.clamp(sp / 6, 0, 1);
  for (var i = 0; i < R.flagList.length; i++) {
    var s = R.flagList[i];
    d.position.set(s.x, s.y, s.z);
    d.rotation.set(0, base + Math.sin(rt * (5 + sp * 0.4) + s.ph) * amp, 0);
    d.scale.set(stretch * (0.92 + 0.08 * Math.sin(rt * 9 + s.ph)), 1, 1);
    d.updateMatrix();
    R.flags.setMatrixAt(i, d.matrix);
  }
  R.flags.instanceMatrix.needsUpdate = true;
}
function buildGulls() {
  var P = PC(), b = SC.geo.builder();
  b.box(0, -0.1, 0, 0.24, 0.2, 0.75, P.white);
  b.box(0, -0.02, 0.42, 0.12, 0.1, 0.18, P.gold);
  [-1, 1].forEach(function (sg) {
    b.box(sg * 0.35, -0.02, 0, 0.5, 0.05, 0.36, P.mist);
    b.box(sg * 0.8, 0.22, -0.02, 0.45, 0.05, 0.3, P.mist);
    b.box(sg * 1.08, 0.22, -0.04, 0.12, 0.05, 0.26, P.slate4);
  });
  var mat = SC.geo.vc({ side: THREE.DoubleSide });
  var groups = [{ x: 0, z: 72, y: -6, r: 22, n: 3 }, { x: 40, z: 82, y: -12, r: 10, n: 2 }, { x: -8, z: 4, y: 30, r: 34, n: 3 }, { x: 66, z: 46, y: 33, r: 9, n: 1 }];
  var list = [], rg = SC.rng.create('venue-gulls');
  groups.forEach(function (g) {
    for (var k = 0; k < g.n; k++) list.push({ c: g, a: rg.float(0, Math.PI * 2), dir: rg.sign(), v: rg.float(5, 8), dy: rg.float(-3, 3), ph: rg.float(0, 6), fr: rg.float(5, 7), s: rg.float(1.2, 1.5) });
  });
  var im = new THREE.InstancedMesh(b.geometry(), mat, list.length);
  im.name = 'venue-gulls'; im.frustumCulled = false; im.castShadow = true;
  SC.render.add(im);
  R.gulls = im; R.gullList = list;
}
function updateGulls(rdt, rt) {
  var d = R.dummy;
  d.rotation.order = 'YXZ';
  for (var i = 0; i < R.gullList.length; i++) {
    var g = R.gullList[i], c = g.c;
    g.a += g.dir * g.v * rdt / c.r;
    var x = c.x + Math.cos(g.a) * c.r, z = c.z + Math.sin(g.a) * c.r;
    var vx = -Math.sin(g.a) * g.dir, vz = Math.cos(g.a) * g.dir;
    var glide = Math.sin(rt * 0.5 + g.ph) > 0.2, flap = glide ? 0.35 : Math.sin(rt * g.fr + g.ph);
    d.position.set(x, c.y + g.dy + Math.sin(rt * 0.7 + g.ph) * 1.2, z);
    d.rotation.set(0, Math.atan2(vx, vz), -g.dir * 0.32);
    d.scale.set(g.s, g.s * flap, g.s);
    d.updateMatrix();
    R.gulls.setMatrixAt(i, d.matrix);
  }
  d.rotation.order = 'XYZ';
  d.scale.set(1, 1, 1);
  R.gulls.instanceMatrix.needsUpdate = true;
}
function updateFoam(rt) {
  var d = R.dummy;
  for (var i = 0; i < R.foamSpots.length; i++) {
    var s = R.foamSpots[i], k = s.s * (1 + 0.15 * Math.sin(rt * 1.6 + i));
    d.position.set(s.x, VE.seaHeight(s.x, s.z) + 0.05, s.z);
    d.rotation.set(0, i * 0.7, 0);
    d.scale.set(k, 1, k);
    d.updateMatrix();
    R.foam.setMatrixAt(i, d.matrix);
  }
  d.scale.set(1, 1, 1);
  R.foam.instanceMatrix.needsUpdate = true;
}

// ------------------------------------------------------------------ per frame
function setCol(u, hex) { if (u.value.getHex() !== hex) u.value.setHex(hex); }
VE.update = function (dt, info) {
  if (!R) return;
  var rdt = Math.min(info.realDt, 0.1), P = PC(), cur = SC.lighting && SC.lighting.current;
  seaT += rdt;
  var u = R.sea.material.uniforms;
  u.uTime.value = seaT;
  setCol(u.uSea, cur && cur.sea != null ? cur.sea : P.sea);
  setCol(u.uDeep, cur && cur.seaDeep != null ? cur.seaDeep : P.seaDeep);
  setCol(u.uShallow, cur && cur.seaShallow != null ? cur.seaShallow : P.shallow);
  var foam = cur && cur.foam != null ? cur.foam : P.foam;
  setCol(u.uFoam, foam);
  if (R.foamMat.color.getHex() !== foam) R.foamMat.color.setHex(foam);
  // night glow: windows, lamps, lantern; lighthouse beam
  var night = SC.lighting ? SC.lighting.night || 0 : 0, k = Math.round(SC.util.clamp(night * 1.1, 0, 1) * 20) / 20;
  if (k !== R.emissiveK) { R.emissiveK = k; R.lightsMat.emissive.setHex(P.glow).multiplyScalar(k); }
  var bo = SC.util.clamp((night - 0.2) / 0.6, 0, 1) * 0.17;
  R.beam.visible = bo > 0.005;
  if (R.beam.visible) { R.beamMat.opacity = bo; R.beam.rotation.y += rdt * 0.9; }
  updateFerry(dt, rdt);
  updateRoof(rdt);
  updateFlags(info.rt);
  updateGulls(rdt, info.rt);
  updateFoam(info.rt);
  updateClock(info.t);
  updateBoard(info.rt);
};
