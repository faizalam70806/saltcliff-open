// court.js — Centre Court: playing surface (4 looks, canvas-painted wear), ITF lines, net (shakes),
// umpire chair, benches + parasols, review desks, towel boxes, speed boards, advertising boards,
// "SALTCLIFF OPEN" back wall, ball marks and the advice aim reticles.
// Writes: SC.court   (visual only; every API is a safe no-op before init / in headless mode)
//
// API (ARCHITECTURE.md §13): setSurface(id), addMark(pos, {kind, vel, speed, yaw, len, width}) -> handle|null,
// clearMarks(), wear (0..1), netHit(pos, cord, speed?), aimMarker(slot, {x,z}|null).
// Extras: surface (current id), look (current look table), speed (last serve km/h shown).
//
// Draw calls: floor, furniture, lines, marks (instanced), net body, net tape, signs, speed boards,
// 2 aim reticles = 10.
//
// Pixel-art note: ITF line widths (5 / 10 cm) are far below one low-res texel at diorama zoom, so the
// line overlay keeps its outer edges exact and grows inward to at least one screen texel (computed
// from the camera each frame, rebuilt only when it changes). Net tape, centre strap and ball marks
// use the same rule.

var CO = SC.module('court', { order: 60 });
var PC = SC.palette.c;

CO.wear = 0;
CO.surface = null;
CO.look = null;
CO.speed = null;

var TEX_W = 256, TEX_H = 512;     // surface canvas (~7 cm texels over the 18.4 x 36.6 m surface)
var STRIPE_PX = 17;               // grass mowing stripe width in texels (~1.22 m)
var MAX_MARKS = 192;
var WEAR_STEP = 0.0055;           // per point: worn out after ~180 points
var MARK_Y = 0.007, LINE_Y = 0.004, AIM_Y = 0.012;

var V = null;                     // visual state (null until init)

// ------------------------------------------------------------------ helpers
function rgb255(c) { var h = SC.palette.hex(c); return [(h >> 16) & 255, (h >> 8) & 255, h & 255]; }
function css(c) { return SC.palette.css(c); }
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

// Surface looks (data.surfaces colours; carpet uses a deep green / navy textile per the brief)
function lookFor(id) {
  var S = SC.data.surfaces[id] ? id : 'grass';
  if (S === 'clay') {
    return { id: 'clay', inner: PC.clay, alt: PC.clayLight, dark: PC.clayDark, outer: PC.clay, line: PC.white, worn: PC.clayLight, bare: PC.clayLight,
      marker: PC.clayDark, mark: PC.clayDark, slide: PC.clayLight, hold: 0, fade: 0, persist: true, wearK: 0.6, bareOk: false, text: null };
  }
  if (S === 'hard') {
    return { id: 'hard', inner: PC.sea, alt: PC.blue, dark: PC.teal, outer: PC.jade, line: PC.white, worn: PC.sea, bare: PC.sea,
      marker: PC.teal, mark: PC.steel, slide: PC.steel, hold: 0.8, fade: 1.8, persist: false, wearK: 0, bareOk: false, text: PC.white };
  }
  if (S === 'carpet') {
    return { id: 'carpet', inner: PC.green4, alt: PC.teal, dark: PC.seaDeep, outer: PC.navy, line: PC.white, worn: PC.green4, bare: PC.green4,
      marker: PC.night, mark: PC.teal, slide: PC.teal, hold: 0.8, fade: 1.8, persist: false, wearK: 0, bareOk: false, text: PC.gold };
  }
  return { id: 'grass', inner: PC.grass, alt: PC.grassLight, dark: PC.green3, outer: PC.grass, line: PC.white, worn: PC.sandWet, bare: PC.sand,
    marker: PC.green3, mark: PC.lime, slide: PC.lime, hold: 1.5, fade: 2.5, persist: false, wearK: 1, bareOk: true, text: null };
}

// texel <-> world (canvas row 0 = north edge z = -runZ, column 0 = west edge x = -runX)
function wx(px) { var C = SC.layout.COURT; return (px + 0.5) / TEX_W * 2 * C.runX - C.runX; }
function wz(py) { var C = SC.layout.COURT; return (py + 0.5) / TEX_H * 2 * C.runZ - C.runZ; }
function tx(x) { var C = SC.layout.COURT; return Math.floor((x + C.runX) / (2 * C.runX) * TEX_W); }
function tz(z) { var C = SC.layout.COURT; return Math.floor((z + C.runZ) / (2 * C.runZ) * TEX_H); }

// ------------------------------------------------------------------ textured quad geometry (signs)
function TexGeo() { this.p = []; this.n = []; this.uv = []; this.i = []; this.v = 0; }
// Vertical quad, bottom-centre (cx, y0, cz), facing (nx, 0, nz). uv: [u0 left, v0 bottom, u1 right, v1 top]
// as seen by a viewer in front of the face (text reads correctly from either side).
TexGeo.prototype.quad = function (cx, y0, cz, w, h, nx, nz, uv) {
  var rx = nz, rz = -nx, hw = w / 2, v = this.v;
  var xl = cx - rx * hw, zl = cz - rz * hw, xr = cx + rx * hw, zr = cz + rz * hw;
  this.p.push(xl, y0, zl, xr, y0, zr, xr, y0 + h, zr, xl, y0 + h, zl);
  for (var k = 0; k < 4; k++) this.n.push(nx, 0, nz);
  this.uv.push(uv[0], uv[1], uv[2], uv[1], uv[2], uv[3], uv[0], uv[3]);
  this.i.push(v, v + 1, v + 2, v, v + 2, v + 3);
  this.v += 4;
  return this;
};
TexGeo.prototype.geometry = function () {
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
  g.setIndex(this.i);
  g.computeBoundingSphere();
  return g;
};

// ------------------------------------------------------------------ sign atlas (256 x 128)
var ATLAS_W = 256, ATLAS_H = 128;
var CELL_LETTER = [0, 0, 256, 16];
var CELL_PLATE = [0, 80, 48, 16];
var CELL_UMP = [48, 80, 48, 32];
function sponsorCell(i) { var n = SC.data.sponsors.length; i = ((i % n) + n) % n; return [(i % 3) * 80, 16 + Math.floor(i / 3) * 16, 80, 16]; }
// cell -> uv rect; crop = visible centre fraction of the cell width (1 = all)
function cellUV(cell, W, H, crop) {
  crop = crop == null ? 1 : crop;
  var cw = cell[2] * crop, cx = cell[0] + (cell[2] - cw) / 2, e = 0.02;
  return [(cx + e) / W, 1 - (cell[1] + cell[3] - e) / H, (cx + cw - e) / W, 1 - (cell[1] + e) / H];
}
function drawAtlas(ctx) {
  var F = SC.font;
  ctx.fillStyle = css(PC.slate4); ctx.fillRect(0, 0, ATLAS_W, ATLAS_H);
  // back wall lettering
  ctx.fillStyle = css(PC.green4); ctx.fillRect(CELL_LETTER[0], CELL_LETTER[1], CELL_LETTER[2], CELL_LETTER[3]);
  ctx.fillStyle = css(PC.goldDark); ctx.fillRect(0, 0, ATLAS_W, 1); ctx.fillRect(0, 15, ATLAS_W, 1);
  F.draw(ctx, (SC.data.event.short || 'SALTCLIFF OPEN').toUpperCase(), 128, 1, { scale: 2, color: css(PC.chalk), align: 'center' });
  // sponsor boards: name + tag
  SC.data.sponsors.forEach(function (s, i) {
    var c = sponsorCell(i), mid = c[0] + c[2] / 2;
    ctx.fillStyle = css(s.color); ctx.fillRect(c[0], c[1], c[2], c[3]);
    F.draw(ctx, s.name.toUpperCase(), mid, c[1] + 1, { color: css(s.ink), align: 'center' });
    F.draw(ctx, (s.tag || '').toUpperCase(), mid, c[1] + 9, { color: css(s.ink), align: 'center' });
  });
  // net post plate (presenting partner)
  var pl = SC.data.sponsor('tidewell');
  ctx.fillStyle = css(pl.color); ctx.fillRect(CELL_PLATE[0], CELL_PLATE[1], CELL_PLATE[2], CELL_PLATE[3]);
  F.draw(ctx, pl.name.toUpperCase(), CELL_PLATE[0] + 24, CELL_PLATE[1] + 4, { color: css(pl.ink), align: 'center' });
  // umpire chair panel (official timekeeper): name + a pixel clock
  var gw = SC.data.sponsor('gullwing'), ux = CELL_UMP[0], uy = CELL_UMP[1];
  ctx.fillStyle = css(gw.color); ctx.fillRect(ux, uy, CELL_UMP[2], CELL_UMP[3]);
  F.draw(ctx, gw.name.toUpperCase(), ux + 24, uy + 2, { color: css(gw.ink), align: 'center' });
  ctx.fillStyle = css(gw.ink);
  var ccx = ux + 24, ccy = uy + 19, r = 6;
  for (var dy = -r - 1; dy <= r + 1; dy++) for (var dx = -r - 1; dx <= r + 1; dx++) {
    var d = Math.sqrt(dx * dx + dy * dy);
    if (Math.abs(d - r) < 0.6) ctx.fillRect(ccx + dx, ccy + dy, 1, 1);
  }
  ctx.fillRect(ccx, ccy - 4, 1, 5); ctx.fillRect(ccx, ccy, 4, 1);
}

// ------------------------------------------------------------------ speed board canvas (80 x 32)
function drawSpeed(ctx, w, h) {
  var F = SC.font, sp = CO.speed;
  ctx.fillStyle = css(PC.navy); ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = css(PC.goldDark); ctx.fillRect(0, h - 3, w, 1);
  var head = 'SERVE SPEED';
  if (sp && sp.code) head = sp.code + ' ' + (sp.serveNumber === 2 ? '2ND' : '1ST') + ' SERVE';
  F.draw(ctx, head, w / 2, 2, { color: css(PC.gold), align: 'center' });
  F.draw(ctx, sp ? String(sp.kmh) : '---', 48, 12, { scale: 2, color: css(PC.glow), align: 'right' });
  F.draw(ctx, 'KM/H', 52, 19, { color: css(PC.white) });
}

// ------------------------------------------------------------------ wear field (grass / clay)
// Blobs: [x, zFromEnd (signed toward outside), rx, rz, weight]; z = end * (halfL + dz)
function wearField(x, z) {
  var C = SC.layout.COURT, s = z < 0 ? -1 : 1, az = Math.abs(z), f = 0;
  var B = [
    [0, C.halfL + 0.9, 2.6, 1.6, 1.15],        // behind the centre mark
    [0, C.halfL + 0.25, 4.3, 0.85, 0.9],       // shuffling along the baseline
    [0.75, C.halfL + 0.25, 0.65, 0.5, 1.25],   // serve spots
    [-0.75, C.halfL + 0.25, 0.65, 0.5, 1.25],
    [2.7, C.halfL + 1.2, 1.0, 1.0, 0.8],       // return spots
    [-2.7, C.halfL + 1.2, 1.0, 1.0, 0.8],
    [0, C.serviceZ, 1.1, 0.85, 0.75]           // the service T
  ];
  for (var i = 0; i < B.length; i++) {
    var dx = (x - B[i][0]) / B[i][2], dz = (az - B[i][1]) / B[i][3], d2 = dx * dx + dz * dz;
    if (d2 < 1) f = Math.max(f, B[i][4] * (1 - d2));
  }
  return s ? f : 0;
}

// ------------------------------------------------------------------ surface painting (ImageData)
function paintSurface() {
  var C = SC.layout.COURT, Lk = V.look, base = V.base, noise = V.noise;
  var cIn = rgb255(Lk.inner), cAlt = rgb255(Lk.alt), cDark = rgb255(Lk.dark), cOut = rgb255(Lk.outer);
  var id = Lk.id, px, py, o, col, n, x, z, inside, mid = TEX_H / 2;
  for (py = 0; py < TEX_H; py++) {
    z = wz(py);
    var stripe = Math.floor((py - mid) / STRIPE_PX) & 1;
    for (px = 0; px < TEX_W; px++) {
      x = wx(px); o = (py * TEX_W + px) * 4; n = noise[py * TEX_W + px];
      inside = Math.abs(x) <= C.halfWD && Math.abs(z) <= C.halfL;
      if (id === 'grass') {
        col = stripe ? cAlt : cIn;
        if (n < 0.018) col = cDark;
      } else if (id === 'clay') {
        var edge = Math.abs(x) > C.runX - 0.6 || Math.abs(z) > C.runZ - 0.7;
        col = cIn;
        if (n > (edge ? 0.7 : 0.95)) col = cDark; else if (n < 0.03) col = cAlt;
      } else if (id === 'hard') {
        col = inside ? cIn : cOut;
        if (n < 0.03) col = inside ? cAlt : cDark;
      } else {   // carpet: twill weave
        var tw = ((px + py * 2) % 5) === 0;
        col = inside ? (tw ? cAlt : cIn) : (tw ? cDark : cOut);
      }
      base[o] = col[0]; base[o + 1] = col[1]; base[o + 2] = col[2]; base[o + 3] = 255;
    }
  }
  // ball-kid crouch markers (0.5 m squares)
  var mk = rgb255(Lk.marker);
  SC.layout.BALLKIDS.forEach(function (k) { fillRect(base, k.x - 0.25, k.z - 0.25, k.x + 0.25, k.z + 0.25, mk); });
  // painted event name in the run-off behind each baseline (hard / carpet), readable from the south
  if (Lk.text != null) {
    var tc = rgb255(Lk.text), name = (SC.data.event.short || 'SALTCLIFF OPEN').split(' ')[0];
    paintText(base, name, tx(0), tz(-(C.halfL + 3.6)), 2, tc);
    paintText(base, name, tx(0), tz(C.halfL + 3.6), 2, tc);
  }
}
function fillRect(arr, x0, z0, x1, z1, col) {
  var a = clamp(tx(x0), 0, TEX_W - 1), b = clamp(tx(x1), 0, TEX_W - 1), c = clamp(tz(z0), 0, TEX_H - 1), d = clamp(tz(z1), 0, TEX_H - 1);
  for (var py = c; py <= d; py++) for (var px = a; px <= b; px++) {
    var o = (py * TEX_W + px) * 4; arr[o] = col[0]; arr[o + 1] = col[1]; arr[o + 2] = col[2];
  }
}
function paintText(arr, text, cx, cy, s, col) {
  var F = SC.font, w = F.width(text, s), x0 = Math.round(cx - w / 2), y0 = Math.round(cy - (F.H * s) / 2);
  for (var i = 0; i < text.length; i++) {
    var g = F.GLYPHS[text.charAt(i).toUpperCase()] || F.GLYPHS['?'];
    for (var r = 0; r < 7; r++) for (var c = 0; c < 5; c++) {
      if (!(g[r] & (16 >> c))) continue;
      for (var yy = 0; yy < s; yy++) for (var xx = 0; xx < s; xx++) {
        var px = x0 + (i * (F.W + 1) + c) * s + xx, py = y0 + r * s + yy;
        if (px < 0 || py < 0 || px >= TEX_W || py >= TEX_H) continue;
        var o = (py * TEX_W + px) * 4; arr[o] = col[0]; arr[o + 1] = col[1]; arr[o + 2] = col[2];
      }
    }
  }
}
// Copy base -> image, then apply wear on the precomputed wear texels. full: copy everything.
function applyWear(full) {
  var d = V.img.data, base = V.base, Lk = V.look, k = CO.wear * Lk.wearK, changed = !!full;
  if (full) d.set(base);
  var worn = rgb255(Lk.worn), bare = rgb255(Lk.bare);
  for (var j = 0; j < V.wIdx.length; j++) {
    var idx = V.wIdx[j], th = V.wTh[j], o = idx * 4, r, g, b;
    if (k > 0 && Lk.bareOk && k > th + 0.35) { r = bare[0]; g = bare[1]; b = bare[2]; }
    else if (k > 0 && k > th) { r = worn[0]; g = worn[1]; b = worn[2]; }
    else { r = base[o]; g = base[o + 1]; b = base[o + 2]; }
    if (d[o] !== r || d[o + 1] !== g || d[o + 2] !== b) { d[o] = r; d[o + 1] = g; d[o + 2] = b; changed = true; }
  }
  if (changed) { V.surf.ctx.putImageData(V.img, 0, 0); V.surf.tex.needsUpdate = true; }
}
function buildWearList() {
  var C = SC.layout.COURT, idx = [], th = [];
  [-1, 1].forEach(function (s) {
    var za = s * (C.serviceZ - 1.0), zb = s * (C.halfL + 2.8);
    var y0 = clamp(tz(Math.min(za, zb)), 0, TEX_H - 1), y1 = clamp(tz(Math.max(za, zb)), 0, TEX_H - 1);
    var x0 = clamp(tx(-4.5), 0, TEX_W - 1), x1 = clamp(tx(4.5), 0, TEX_W - 1);
    for (var py = y0; py <= y1; py++) for (var px = x0; px <= x1; px++) {
      var f = wearField(wx(px), wz(py));
      if (f <= 0.03) continue;
      var i = py * TEX_W + px;
      idx.push(i); th.push(1 - f * 0.85 + (V.noise2[i] - 0.5) * 0.45);
    }
  });
  V.wIdx = new Int32Array(idx); V.wTh = new Float32Array(th);
}

// ------------------------------------------------------------------ static furniture (one mesh)
function cone(b, cx, y0, cz, r, h, seg, ca, cb) {
  var A = [cx, y0 + h, cz], A2 = [cx, y0 + h * 0.55, cz], ra = SC.geo.rgb(ca), rb = SC.geo.rgb(cb);
  for (var k = 0; k < seg; k++) {
    var a0 = k / seg * Math.PI * 2, a1 = (k + 1) / seg * Math.PI * 2, am = (a0 + a1) / 2, col = k % 2 ? ra : rb;
    var p0 = [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], p1 = [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r];
    b._quad(A, p1, p0, A, Math.cos(am) * 0.35, 0.94, Math.sin(am) * 0.35, col);
    b._quad(A2, p0, p1, A2, 0, -1, 0, col);
  }
}
function buildFurniture(sign) {
  var L = SC.layout, C = L.COURT, U = SC.util, b = SC.geo.builder();
  // court slab sides (top is the textured floor)
  b.box(0, -0.32, 0, C.runX * 2, 0.32, C.runZ * 2, PC.slate3, { faces: { py: false } });

  // net posts, singles sticks, sponsor plates, winding crank
  [-1, 1].forEach(function (s) {
    b.box(s * C.postX, 0, 0, 0.1, C.netHPost + 0.05, 0.1, PC.green4, { top: PC.green3 });
    b.box(s * C.postX, 0, 0, 0.24, 0.03, 0.24, PC.slate4);
    b.box(s * C.stickX, 0, 0, 0.045, C.netHPost, 0.045, PC.green4);
    b.box(s * C.postX, 0.45, 0, 0.62, 0.24, 0.14, PC.slate4);
    sign.quad(s * C.postX, 0.47, 0.073, 0.6, 0.2, 0, 1, cellUV(CELL_PLATE, ATLAS_W, ATLAS_H));
    sign.quad(s * C.postX, 0.47, -0.073, 0.6, 0.2, 0, -1, cellUV(CELL_PLATE, ATLAS_W, ATLAS_H));
  });
  b.box(C.postX + 0.08, 0.86, 0, 0.08, 0.05, 0.05, PC.slate2);
  b.box(C.postX + 0.12, 0.76, 0.03, 0.03, 0.12, 0.03, PC.slate2);

  // umpire's chair: tall ladder chair, seat top at UMPIRE.seatY, faces +x
  var UM = L.UMPIRE, ux = UM.x, uz = UM.z, seatTop = UM.seatY;
  var legX = [ux - 0.35, ux + 0.3], legZ = [uz - 0.42, uz + 0.42], platY = seatTop - 0.3;
  legX.forEach(function (lx) { legZ.forEach(function (lz) { b.box(lx, 0, lz, 0.08, platY, 0.08, PC.green4); }); });
  [0.7, 1.4].forEach(function (y) {
    legX.forEach(function (lx) { b.box(lx, y, uz, 0.06, 0.06, 0.9, PC.green3); });
    legZ.forEach(function (lz) { b.box(ux - 0.025, y, lz, 0.7, 0.06, 0.06, PC.green3); });
  });
  b.box(ux - 0.02, platY, uz, 0.8, 0.08, 0.98, PC.green4, { top: PC.woodDark });
  b.box(ux + 0.5, platY - 0.38, uz, 0.32, 0.06, 0.8, PC.green4);                     // footrest
  b.box(ux + 0.62, platY - 0.38, uz - 0.38, 0.05, 0.38, 0.05, PC.green3);
  b.box(ux + 0.62, platY - 0.38, uz + 0.38, 0.05, 0.38, 0.05, PC.green3);
  b.box(ux - 0.02, seatTop - 0.22, uz, 0.5, 0.22, 0.62, PC.slate4, { top: PC.navy });  // seat (top = seatY)
  b.box(ux - 0.3, platY + 0.08, uz, 0.08, 0.95, 0.66, PC.green4);                      // backrest
  [-1, 1].forEach(function (s) {
    b.box(ux - 0.02, seatTop + 0.18, uz + s * 0.34, 0.52, 0.05, 0.06, PC.green4);      // armrests
    b.box(ux + 0.2, seatTop, uz + s * 0.34, 0.05, 0.18, 0.05, PC.green4);
  });
  b.box(ux + 0.35, 0.9, uz, 0.04, 0.6, 0.86, PC.navy);                                // sponsor panel
  sign.quad(ux + 0.373, 0.93, uz, 0.8, 0.53, 1, 0, cellUV(CELL_UMP, ATLAS_W, ATLAS_H));
  var ladX = ux - 0.5;                                                                 // ladder (west side)
  b.box(ladX, 0, uz - 0.22, 0.05, platY + 0.05, 0.05, PC.slate2);
  b.box(ladX, 0, uz + 0.22, 0.05, platY + 0.05, 0.05, PC.slate2);
  for (var ry = 0.3; ry < platY; ry += 0.32) b.box(ladX, ry, uz, 0.05, 0.04, 0.44, PC.slate1);
  b.box(ux - 0.42, platY, uz, 0.18, 0.04, 0.44, PC.slate2);

  // player benches: bench, towel box, drinks cooler, sponsor parasol
  var parasols = [['tidewell', PC.teal, PC.white], ['gullwing', PC.navy, PC.gold]];
  L.BENCHES.forEach(function (bn, i) {
    var x = bn.x, z = bn.z, s = z < 0 ? -1 : 1;
    b.box(x, 0.4, z, 0.48, 0.06, 1.3, PC.woodLight);
    [-1, 1].forEach(function (a) { [-1, 1].forEach(function (c) { b.box(x + a * 0.19, 0, z + c * 0.58, 0.05, 0.4, 0.05, PC.slate4); }); });
    b.box(x - 0.26, 0.46, z, 0.05, 0.5, 1.3, PC.green4);
    b.box(x + 0.05, 0, z + s * 0.95, 0.4, 0.5, 0.35, PC.chalk, { top: PC.mist });      // towel box
    b.box(x + 0.05, 0.3, z + s * 0.95, 0.42, 0.07, 0.37, PC.green4);
    var cx = x - 0.55, cz = z + s * 0.95;                                              // drinks cooler
    b.box(cx, 0, cz, 0.5, 0.85, 0.55, PC.skyLight, { top: PC.white });
    b.box(cx, 0.58, cz, 0.52, 0.1, 0.57, PC.seaDeep);
    b.box(cx + 0.252, 0.12, cz, 0.01, 0.4, 0.4, PC.foam);
    b.cyl(cx - 0.1, 0.85, cz - 0.12, 0.035, 0.22, 6, PC.skyLight, { top: PC.seaDeep });
    b.cyl(cx + 0.08, 0.85, cz + 0.1, 0.035, 0.22, 6, PC.white, { top: PC.seaDeep });
    var px = x - 0.75, pc = parasols[i % 2];                                           // parasol
    b.box(px, 0, z, 0.36, 0.08, 0.36, PC.slate4);
    b.box(px, 0, z, 0.05, 2.5, 0.05, PC.slate2);
    cone(b, px, 2.05, z, 1.25, 0.42, 8, pc[1], pc[2]);
    b.box(px, 2.45, z, 0.06, 0.1, 0.06, pc[1]);
  });

  // review officials (TrueLine): chair + desk with a monitor facing the official
  L.LINESTAFF.forEach(function (ls) {
    var yaw = ls.yaw, f = U.forward(yaw), x = ls.x, z = ls.z;
    b.box(x, 0.4, z, 0.44, 0.06, 0.44, PC.slate4, { ry: yaw });
    [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]].forEach(function (l) {
      var o = U.rotYaw({ x: l[0], y: 0, z: l[1] }, yaw);
      b.box(x + o.x, 0, z + o.z, 0.04, 0.4, 0.04, PC.slate2);
    });
    b.box(x - f.x * 0.2, 0.46, z - f.z * 0.2, 0.44, 0.45, 0.05, PC.green4, { ry: yaw });
    var dx = x + f.x * 0.62, dz = z + f.z * 0.62;
    b.box(dx, 0, dz, 1.0, 0.74, 0.5, PC.green4, { ry: yaw, top: PC.slate4 });
    var mx = x + f.x * 0.75, mz = z + f.z * 0.75;
    b.box(mx, 0.74, mz, 0.5, 0.34, 0.05, PC.slate4, { ry: yaw });
    b.panel(mx - f.x * 0.03, 0.77, mz - f.z * 0.03, 0.44, 0.28, PC.sky, { ry: yaw + Math.PI });
  });

  // towel boxes at the back corners
  [-1, 1].forEach(function (sx) {
    [-1, 1].forEach(function (sz) {
      var x = sx * 6.5, z = sz * 18.2;
      b.box(x, 0, z, 0.45, 0.8, 0.35, PC.chalk, { top: PC.mist });
      b.box(x, 0.55, z, 0.47, 0.08, 0.37, PC.green4);
    });
  });

  // speed boards: frame + legs (display faces are a separate textured mesh)
  L.SPEED_BOARDS.forEach(function (sb) {
    b.box(sb.x, 0.55, sb.z, 2.1, 0.92, 0.12, PC.slate4);
    b.box(sb.x - 0.85, 0, sb.z, 0.08, 0.55, 0.08, PC.slate3);
    b.box(sb.x + 0.85, 0, sb.z, 0.08, 0.55, 0.08, PC.slate3);
  });

  // advertising boards around the run-off + north "SALTCLIFF OPEN" wall
  var BX = 7.6, BZ0 = 18.69, BZ1 = 18.81, SX0 = 9.69, SX1 = 9.81, SZ = 17.6, H = 0.95;
  var gap = [L.TUNNEL.z0 - 0.4, L.TUNNEL.z1 + 0.4];
  b.boxMinMax(-BX, 0, -BZ1 - 0.04, BX, H + 0.1, -BZ0, PC.green4);        // north wall
  b.boxMinMax(-BX, 0, BZ0, BX, H, BZ1, PC.slate4);                       // south boards
  b.boxMinMax(SX0, 0, -SZ, SX1, H, SZ, PC.slate4);                       // east
  b.boxMinMax(-SX1, 0, -SZ, -SX0, H, gap[0], PC.slate4);                 // west (tunnel gap)
  b.boxMinMax(-SX1, 0, gap[1], -SX0, H, SZ, PC.slate4);
  sign.quad(0, 0.06, -BZ0 + 0.004, BX * 2, 0.94, 0, 1, cellUV(CELL_LETTER, ATLAS_W, ATLAS_H));
  var e = 0.004, y0 = 0.07, h = 0.8;
  boardRun(sign, 0, BZ0 - e, BX * 2, 0, -1, y0, h, 0);
  boardRun(sign, 0, BZ1 + e, BX * 2, 0, 1, y0, h, 3);
  boardRun(sign, SX0 - e, 0, SZ * 2, -1, 0, y0, h, 1);
  boardRun(sign, SX1 + e, 0, SZ * 2, 1, 0, y0, h, 6);
  boardRun(sign, -SX0 + e, (-SZ + gap[0]) / 2, gap[0] + SZ, 1, 0, y0, h, 9);
  boardRun(sign, -SX0 + e, (gap[1] + SZ) / 2, SZ - gap[1], 1, 0, y0, h, 2);
  boardRun(sign, -SX1 - e, (-SZ + gap[0]) / 2, gap[0] + SZ, -1, 0, y0, h, 4);
  boardRun(sign, -SX1 - e, (gap[1] + SZ) / 2, SZ - gap[1], -1, 0, y0, h, 7);
  return b;
}
// A run of sponsor boards along a face centred at (cx, cz), length len, facing (nx, nz)
function boardRun(sign, cx, cz, len, nx, nz, y0, h, start) {
  var SEG = 4.6, rx = nz, rz = -nx;
  if (len < 3) { sign.quad(cx, y0, cz, len, h, nx, nz, cellUV(sponsorCell(start), ATLAS_W, ATLAS_H, len / SEG)); return; }
  var n = Math.max(1, Math.round(len / SEG)), S = len / n;
  for (var i = 0; i < n; i++) {
    var off = -len / 2 + S * (i + 0.5);
    sign.quad(cx + rx * off, y0, cz + rz * off, S, h, nx, nz, cellUV(sponsorCell(start + i), ATLAS_W, ATLAS_H));
  }
}

// ------------------------------------------------------------------ lines (11 quads, widths adapt)
function writeLines(minX, minZ) {
  var C = SC.layout.COURT, pos = V.lineGeo.attributes.position.array, q = 0;
  var bw = Math.max(C.baselineW, minZ), lz = Math.max(C.lineW, minZ), lx = Math.max(C.lineW, minX), cm = Math.max(C.centreMark, minZ);
  function rect(x0, x1, z0, z1) {
    var o = q * 12;
    pos[o] = x0; pos[o + 1] = LINE_Y; pos[o + 2] = z1;
    pos[o + 3] = x1; pos[o + 4] = LINE_Y; pos[o + 5] = z1;
    pos[o + 6] = x1; pos[o + 7] = LINE_Y; pos[o + 8] = z0;
    pos[o + 9] = x0; pos[o + 10] = LINE_Y; pos[o + 11] = z0;
    q++;
  }
  rect(-C.halfWD, C.halfWD, -C.halfL, -C.halfL + bw);           // baselines
  rect(-C.halfWD, C.halfWD, C.halfL - bw, C.halfL);
  rect(-C.halfWD, -C.halfWD + lx, -C.halfL, C.halfL);           // doubles sidelines
  rect(C.halfWD - lx, C.halfWD, -C.halfL, C.halfL);
  rect(-C.halfWS, -C.halfWS + lx, -C.halfL, C.halfL);           // singles sidelines
  rect(C.halfWS - lx, C.halfWS, -C.halfL, C.halfL);
  rect(-C.halfWS, C.halfWS, -C.serviceZ, -C.serviceZ + lz);     // service lines
  rect(-C.halfWS, C.halfWS, C.serviceZ - lz, C.serviceZ);
  rect(-lx / 2, lx / 2, -C.serviceZ, C.serviceZ);               // centre service line
  rect(-lx / 2, lx / 2, -C.halfL + bw, -C.halfL + bw + cm);     // centre marks
  rect(-lx / 2, lx / 2, C.halfL - bw - cm, C.halfL - bw);
  V.lineGeo.attributes.position.needsUpdate = true;
}
function buildLines() {
  var nQ = 11, pos = new Float32Array(nQ * 12), nor = new Float32Array(nQ * 12), idx = [];
  for (var q = 0; q < nQ; q++) {
    for (var k = 0; k < 4; k++) nor[q * 12 + k * 3 + 1] = 1;
    var v = q * 4; idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
  }
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(idx);
  V.lineGeo = g;
  writeLines(0, 0);
  g.computeBoundingSphere();
  V.lineMat = new THREE.MeshPhongMaterial({ color: SC.palette.hex(PC.white), emissive: 0x2a2a2a, specular: 0x000000, shininess: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  var m = new THREE.Mesh(g, V.lineMat);
  m.receiveShadow = false;   // a low sun speckles thin flat quads with shadow-map noise; keep the lines clean
  m.castShadow = false; m.name = 'court-lines';
  return m;
}

// ------------------------------------------------------------------ net (body + tape/strap), shakes
var NET_ROWS = 5;
function netXs() {
  var C = SC.layout.COURT, xs = [-C.postX, -(C.postX + C.stickX) / 2];
  for (var i = 0; i <= 20; i++) xs.push(-C.stickX + i * (2 * C.stickX / 20));
  xs.push((C.postX + C.stickX) / 2, C.postX);
  return xs;
}
function buildNet() {
  var xs = V.netXs = netXs(), nc = xs.length, NR = NET_ROWS, i, r, c;
  V.netMid = 12;   // xs[12] === 0
  // body grid
  var bp = new Float32Array(nc * NR * 3), bn = new Float32Array(nc * NR * 3), bi = [];
  for (i = 0; i < nc * NR; i++) bn[i * 3 + 2] = 1;
  for (c = 0; c < nc - 1; c++) for (r = 0; r < NR - 1; r++) {
    var a = c * NR + r, b2 = (c + 1) * NR + r;
    bi.push(a, b2, b2 + 1, a, b2 + 1, a + 1);
  }
  var bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.BufferAttribute(bp, 3));
  bg.setAttribute('normal', new THREE.BufferAttribute(bn, 3));
  bg.setIndex(bi);
  // tape: per column 4 verts [front-bottom, front-top, back-top, back-bottom]; strap: NR*4 verts
  var nt = nc * 4 + NR * 4, tp = new Float32Array(nt * 3), tn = new Float32Array(nt * 3), ti = [];
  for (c = 0; c < nc; c++) {
    var o = c * 12;
    tn[o + 2] = -1; tn[o + 3 + 1] = 0.6; tn[o + 3 + 2] = -0.8; tn[o + 6 + 1] = 0.6; tn[o + 6 + 2] = 0.8; tn[o + 9 + 2] = 1;
  }
  for (c = 0; c < nc - 1; c++) {
    var A = c * 4, B = (c + 1) * 4;
    ti.push(B, A, A + 1, B, A + 1, B + 1);           // front (faces -z)
    ti.push(A + 3, B + 3, B + 2, A + 3, B + 2, A + 2); // back (faces +z)
    ti.push(A + 2, B + 2, B + 1, A + 2, B + 1, A + 1); // top
  }
  var S0 = nc * 4;
  for (r = 0; r < NR; r++) {
    var so = (S0 + r * 4) * 3;
    tn[so + 2] = -1; tn[so + 3 + 2] = -1; tn[so + 6 + 2] = 1; tn[so + 9 + 2] = 1;
  }
  for (r = 0; r < NR - 1; r++) {
    var s0 = S0 + r * 4, s1 = S0 + (r + 1) * 4;
    // verts per row: 0 front-left(-x), 1 front-right(+x), 2 back-left, 3 back-right
    ti.push(s0 + 1, s0, s1, s0 + 1, s1, s1 + 1);      // front faces -z
    ti.push(s0 + 2, s0 + 3, s1 + 3, s0 + 2, s1 + 3, s1 + 2);  // back faces +z
  }
  var tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.BufferAttribute(tp, 3));
  tg.setAttribute('normal', new THREE.BufferAttribute(tn, 3));
  tg.setIndex(ti);
  V.netBodyGeo = bg; V.netTapeGeo = tg;
  V.netDisp = new Float32Array(nc * NR);
  writeNet(0);
  bg.computeBoundingSphere(); tg.computeBoundingSphere();
  bg.boundingSphere.radius += 0.5; tg.boundingSphere.radius += 0.5;
  var body = new THREE.Mesh(bg, new THREE.MeshLambertMaterial({ color: SC.palette.hex(PC.coal), transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
  body.castShadow = false; body.receiveShadow = false; body.name = 'court-net';
  var tape = new THREE.Mesh(tg, new THREE.MeshLambertMaterial({ color: SC.palette.hex(PC.white), emissive: 0x6a6a6a }));   // flat-lit so the band reads as one unbroken white line
  tape.castShadow = true; tape.receiveShadow = true; tape.name = 'court-net-tape';
  return [body, tape];
}
// displacement of the net plane (z) at column c, height y
function netDisp(x, y, top, T) {
  var C = SC.layout.COURT, anchor = clamp((C.postX - Math.abs(x)) / 1.2, 0, 1), d = 0, sh = V.shake;
  if (V.swayAmp > 0) d += V.swayAmp * Math.sin(T * 1.7 + x * 0.55) * (y / top) * anchor;
  if (sh.active) {
    var env = sh.amp * Math.exp(-sh.decay * sh.t) * Math.sin(sh.w * sh.t);
    var hx = (x - sh.x) / 1.8, horiz = Math.exp(-hx * hx) * anchor, vert;
    if (sh.cord) vert = Math.pow(y / top, 1.5);
    else { var hy = (y - sh.y) / 0.4; vert = 0.8 * Math.exp(-hy * hy) + 0.2 * (y / top); }
    d += sh.sign * env * horiz * vert;
  }
  return d;
}
function writeNet(T) {
  var xs = V.netXs, nc = xs.length, NR = NET_ROWS, L = SC.layout, bp = V.netBodyGeo.attributes.position.array, tp = V.netTapeGeo.attributes.position.array;
  var tapeH = V.tapeH, tapeD = V.tapeD, c, r, o;
  for (c = 0; c < nc; c++) {
    var x = xs[c], top = L.netHeight(x), bodyTop = top - tapeH * 0.6;
    for (r = 0; r < NR; r++) {
      var y = bodyTop * r / (NR - 1), d = netDisp(x, y, top, T);
      o = (c * NR + r) * 3; bp[o] = x; bp[o + 1] = y; bp[o + 2] = d;
      V.netDisp[c * NR + r] = d;
    }
    var dt = netDisp(x, top, top, T), yb = top - tapeH, yt = top + 0.004;
    o = c * 12;
    tp[o] = x; tp[o + 1] = yb; tp[o + 2] = dt - tapeD;
    tp[o + 3] = x; tp[o + 4] = yt; tp[o + 5] = dt - tapeD;
    tp[o + 6] = x; tp[o + 7] = yt; tp[o + 8] = dt + tapeD;
    tp[o + 9] = x; tp[o + 10] = yb; tp[o + 11] = dt + tapeD;
  }
  // centre strap follows the middle column
  var S0 = nc * 4, topM = L.netHeight(0), hw = V.strapHW, sd = tapeD * 0.85;
  for (r = 0; r < NR; r++) {
    var ys = (topM - tapeH) * r / (NR - 1), dm = netDisp(0, ys, topM, T);
    o = (S0 + r * 4) * 3;
    tp[o] = -hw; tp[o + 1] = ys; tp[o + 2] = dm - sd;
    tp[o + 3] = hw; tp[o + 4] = ys; tp[o + 5] = dm - sd;
    tp[o + 6] = -hw; tp[o + 7] = ys; tp[o + 8] = dm + sd;
    tp[o + 9] = hw; tp[o + 10] = ys; tp[o + 11] = dm + sd;
  }
  V.netBodyGeo.attributes.position.needsUpdate = true;
  V.netTapeGeo.attributes.position.needsUpdate = true;
}

// ------------------------------------------------------------------ marks (instanced, ring buffer)
function buildMarks() {
  var g = new THREE.PlaneGeometry(1, 1);
  g.rotateX(-Math.PI / 2);
  var mat = new THREE.MeshPhongMaterial({ color: 0xffffff, specular: 0x000000, shininess: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -3 });
  var m = new THREE.InstancedMesh(g, mat, MAX_MARKS);
  m.frustumCulled = false; m.castShadow = false; m.receiveShadow = true; m.name = 'court-marks';
  V.marks = {
    mesh: m, next: 0, seq: 0,
    x: new Float32Array(MAX_MARKS), z: new Float32Array(MAX_MARKS), w: new Float32Array(MAX_MARKS), l: new Float32Array(MAX_MARKS),
    yaw: new Float32Array(MAX_MARKS), active: new Uint8Array(MAX_MARKS), persist: new Uint8Array(MAX_MARKS),
    fadeAt: new Float32Array(MAX_MARKS), fadeDur: new Float32Array(MAX_MARKS),
    col: new Float32Array(MAX_MARKS * 3), base: new Float32Array(MAX_MARKS * 3), handles: []
  };
  for (var i = 0; i < MAX_MARKS; i++) {
    V.marks.handles.push({ id: -1, index: i, kind: null, x: 0, z: 0, active: false });
    hideMark(i);
    m.setColorAt(i, V.tmpColor.setRGB(1, 1, 1));
  }
  m.instanceMatrix.needsUpdate = true;
  if (m.instanceColor) m.instanceColor.needsUpdate = true;
  return m;
}
function hideMark(i) {
  var d = V.dummy;
  d.position.set(0, -10, 0); d.rotation.set(0, 0, 0); d.scale.set(0, 0, 0); d.updateMatrix();
  V.marks.mesh.setMatrixAt(i, d.matrix);
  V.marks.active[i] = 0; V.marks.handles[i].active = false;
}
function writeMark(i) {
  var M = V.marks, d = V.dummy, mn = V.markMin;
  d.position.set(M.x[i], MARK_Y, M.z[i]); d.rotation.set(0, M.yaw[i], 0);
  d.scale.set(Math.max(M.w[i], mn), 1, Math.max(M.l[i], mn)); d.updateMatrix();
  M.mesh.setMatrixAt(i, d.matrix);
}
function setMarkColor(i, k) {
  var M = V.marks, o = i * 3;
  V.tmpColor.setRGB(M.col[o] + (M.base[o] - M.col[o]) * k, M.col[o + 1] + (M.base[o + 1] - M.col[o + 1]) * k, M.col[o + 2] + (M.base[o + 2] - M.col[o + 2]) * k);
  M.mesh.setColorAt(i, V.tmpColor);
}

// ------------------------------------------------------------------ aim reticles
function buildAim(color) {
  var b = SC.geo.builder(), R = 0.42, T = 0.08, k, a;
  for (k = 0; k < 16; k++) {
    a = (k + 0.5) / 16 * Math.PI * 2;
    b.flat(Math.cos(a) * R, 0, Math.sin(a) * R, 2 * Math.PI * R / 16 * 1.12, T, PC.white, { ry: -a - Math.PI / 2 });
  }
  for (k = 0; k < 4; k++) {
    a = k * Math.PI / 2;
    b.flat(Math.cos(a) * (R + 0.18), 0, Math.sin(a) * (R + 0.18), T, 0.22, PC.white, { ry: -a - Math.PI / 2 });
  }
  b.flat(0, 0, 0, 0.12, 0.12, PC.white);
  var m = new THREE.Mesh(b.geometry(), new THREE.MeshBasicMaterial({ color: SC.palette.hex(color), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 }));
  m.castShadow = false; m.receiveShadow = false; m.visible = false; m.name = 'court-aim';
  m.position.y = AIM_Y;
  return m;
}

// ------------------------------------------------------------------ init
CO.init = function () {
  if (!SC.render || !SC.render.scene || typeof THREE === 'undefined') return;
  var C = SC.layout.COURT, i;
  V = {
    look: null, shake: { active: false, t: 0, x: 0, y: 0.5, amp: 0, w: 11, decay: 3, sign: 1, cord: false },
    swayAmp: 0, tapeH: 0.063, tapeD: 0.015, strapHW: 0.025, markMin: 0, lastMinX: -1, lastMinZ: -1, lastTexel: -1,
    simT: 0, lastHitZ: -1, brush: null, aim: [null, null], aimOn: [false, false], tmpColor: new THREE.Color(), dummy: new THREE.Object3D()
  };
  // deterministic texel noise (two independent fields: surface grain, wear threshold)
  var R = SC.rng.create('court-texture');
  V.noise = new Float32Array(TEX_W * TEX_H); V.noise2 = new Float32Array(TEX_W * TEX_H);
  for (i = 0; i < V.noise.length; i++) { V.noise[i] = R.next(); V.noise2[i] = R.next(); }
  V.rng = SC.rng.stream('court');

  // floor: canvas texture (mipmapped minification against shimmer, nearest magnification)
  V.surf = SC.geo.canvasTex(TEX_W, TEX_H, null);
  V.surf.tex.generateMipmaps = true;
  V.surf.tex.minFilter = THREE.LinearMipmapLinearFilter;
  V.img = V.surf.ctx.createImageData(TEX_W, TEX_H);
  V.base = new Uint8ClampedArray(TEX_W * TEX_H * 4);
  buildWearList();
  var fg = new THREE.PlaneGeometry(C.runX * 2, C.runZ * 2);
  fg.rotateX(-Math.PI / 2);
  V.floorMat = new THREE.MeshPhongMaterial({ color: 0xffffff, map: V.surf.tex, specular: 0x000000, shininess: 0 });
  var floor = new THREE.Mesh(fg, V.floorMat);
  floor.receiveShadow = true; floor.castShadow = false; floor.name = 'court-floor';
  SC.render.add(floor);

  // signs atlas + static furniture
  V.atlas = SC.geo.canvasTex(ATLAS_W, ATLAS_H, drawAtlas);
  var sign = new TexGeo();
  var furn = buildFurniture(sign);
  SC.render.add(furn.mesh({ name: 'court-furniture' }));
  V.signMat = new THREE.MeshLambertMaterial({ color: 0xffffff, map: V.atlas.tex, emissive: 0xffffff, emissiveMap: V.atlas.tex, emissiveIntensity: 0.15 });
  var signs = new THREE.Mesh(sign.geometry(), V.signMat);
  signs.castShadow = false; signs.receiveShadow = true; signs.name = 'court-signs';
  SC.render.add(signs);

  // speed boards (LED: unlit), both faces of both boards share one canvas
  V.speedTex = SC.geo.canvasTex(80, 32, drawSpeed);
  var sg = new TexGeo(), full = [0.001, 0.001, 0.999, 0.999];
  SC.layout.SPEED_BOARDS.forEach(function (sb) {
    sg.quad(sb.x, 0.61, sb.z + 0.064, 2.0, 0.8, 0, 1, full);
    sg.quad(sb.x, 0.61, sb.z - 0.064, 2.0, 0.8, 0, -1, full);
  });
  var speed = new THREE.Mesh(sg.geometry(), new THREE.MeshBasicMaterial({ map: V.speedTex.tex }));
  speed.castShadow = false; speed.receiveShadow = false; speed.name = 'court-speed';
  SC.render.add(speed);

  SC.render.add(buildLines());
  buildNet().forEach(function (m) { SC.render.add(m); });
  SC.render.add(buildMarks());
  V.aimMesh = [buildAim(PC.amber), buildAim(PC.cyan)];
  V.aimMesh.forEach(function (m) { SC.render.add(m); });

  var m0 = SC.state.match;
  CO.setSurface((m0 && m0.surface) || SC.settings.get('surface') || 'grass', true);
  listen();
};

function listen() {
  var bus = SC.bus;
  bus.on('setting:changed', function (e) { if (e.key === 'surface') CO.setSurface(e.value); });
  bus.on('match:new', function (e) {
    CO.wear = 0; V.brush = null;
    CO.speed = null; V.speedTex.redraw();
    var s = e && e.match && e.match.surface;
    if (s && s !== CO.surface) CO.setSurface(s);
    else { CO.clearMarks(); applyWear(true); }
  });
  bus.on('point:end', function (e) {
    if (e && e.replay) return;
    CO.wear = Math.min(1, CO.wear + WEAR_STEP);
    if (V.look.wearK > 0) applyWear(false);
  });
  bus.on('set:won', function () {
    if (CO.surface !== 'clay') return;
    var C = SC.layout.COURT;
    V.brush = { z: -C.runZ - 0.5, speed: (2 * C.runZ + 1) / 9 };
  });
  bus.on('ball:hit', function (e) {
    if (!e) return;
    if (e.pos) V.lastHitZ = e.pos.z;
    if (e.replay || CO.surface !== 'clay' || e.kind === 'serve') return;
    var p = SC.state.live.players[e.slot];
    if (!p || !p.vel) return;
    var sp = Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);
    if (sp > 2.4 && V.rng.chance(0.75)) {
      CO.addMark(p.pos, { kind: 'slide', yaw: Math.atan2(p.vel.x, p.vel.z), len: clamp(0.3 + sp * 0.09, 0.35, 1.0), width: 0.16 });
    }
  });
  bus.on('ball:bounce', function (e) {
    if (!e || e.replay || !e.pos) return;
    CO.addMark(e.pos, { kind: 'bounce', vel: e.vel, speed: e.speed });
  });
  bus.on('ball:net', function (e) { if (e && e.pos) CO.netHit(e.pos, e.cord, e.speed); });
  bus.on('serve:struck', function (e) {
    if (!e || !(e.speedKmh > 0)) return;
    var m = SC.state.match, pl = m && m.players && m.players[e.slot];
    CO.speed = { kmh: Math.round(e.speedKmh), slot: e.slot, code: pl ? pl.code : null, serveNumber: e.serveNumber };
    V.speedTex.redraw();
  });
}

// ------------------------------------------------------------------ public API
CO.setSurface = function (id, force) {
  if (!SC.data.surfaces[id]) id = 'grass';
  if (!V) { CO.surface = id; CO.look = lookFor(id); return; }
  if (id === CO.surface && !force) return;
  CO.surface = id;
  V.look = CO.look = lookFor(id);
  V.brush = null;
  paintSurface();
  applyWear(true);
  V.lineMat.color.setHex(SC.palette.hex(V.look.line));
  CO.clearMarks();
};

CO.clearMarks = function () {
  if (!V || !V.marks) return;
  for (var i = 0; i < MAX_MARKS; i++) if (V.marks.active[i]) hideMark(i);
  V.marks.next = 0;
  V.marks.mesh.instanceMatrix.needsUpdate = true;
};

// addMark(pos, {kind:'bounce'|'slide'|'scuff'|'skid', vel, speed, yaw, len, width}) -> handle | null
CO.addMark = function (pos, opts) {
  if (!V || !V.marks || !pos) return null;
  var C = SC.layout.COURT;
  if (Math.abs(pos.x) > C.runX - 0.05 || Math.abs(pos.z) > C.runZ - 0.05 || (pos.y != null && pos.y > 0.3)) return null;
  opts = opts || {};
  var Lk = V.look, M = V.marks, kind = opts.kind || 'bounce', i = M.next;
  M.next = (M.next + 1) % MAX_MARKS;
  var vel = opts.vel, hs = vel ? Math.sqrt(vel.x * vel.x + vel.z * vel.z) : (opts.speed || 12) * 0.8;
  var yaw = opts.yaw != null ? opts.yaw : (vel && hs > 0.01 ? Math.atan2(vel.x, vel.z) : 0);
  var w, l, col;
  if (kind === 'slide' || kind === 'scuff') {
    w = opts.width || 0.16; l = opts.len || 0.6; col = Lk.slide;
  } else {
    w = opts.width || (Lk.id === 'clay' ? 0.07 : 0.065);
    if (Lk.id === 'clay') l = clamp(0.08 + hs * 0.006, 0.08, 0.3);
    else if (Lk.id === 'grass') l = clamp(0.09 + hs * 0.008, 0.09, 0.4);
    else l = clamp(0.07 + hs * 0.003, 0.07, 0.2);
    if (opts.len) l = opts.len;
    col = Lk.mark;
  }
  // skid mark extends forward from the contact point
  var fx = Math.sin(yaw), fz = Math.cos(yaw), off = kind === 'bounce' ? l * 0.3 : l * 0.45;
  M.x[i] = pos.x + fx * off; M.z[i] = pos.z + fz * off; M.w[i] = w; M.l[i] = l; M.yaw[i] = yaw;
  M.active[i] = 1;
  M.persist[i] = Lk.persist ? 1 : 0;
  M.fadeAt[i] = V.simT + (Lk.persist ? 0 : Lk.hold);
  M.fadeDur[i] = Lk.persist ? 0 : Math.max(0.2, Lk.fade);
  var cr = SC.geo.rgb(col), o = i * 3, px = clamp(tx(pos.x), 0, TEX_W - 1), py = clamp(tz(pos.z), 0, TEX_H - 1), bo = (py * TEX_W + px) * 4;
  M.col[o] = cr[0]; M.col[o + 1] = cr[1]; M.col[o + 2] = cr[2];
  var src = V.img.data;
  M.base[o] = src[bo] / 255; M.base[o + 1] = src[bo + 1] / 255; M.base[o + 2] = src[bo + 2] / 255;
  writeMark(i);
  setMarkColor(i, 0);
  M.mesh.instanceMatrix.needsUpdate = true;
  if (M.mesh.instanceColor) M.mesh.instanceColor.needsUpdate = true;
  var h = M.handles[i];
  h.id = ++M.seq; h.kind = kind; h.x = pos.x; h.z = pos.z; h.active = true; h.persistent = !!M.persist[i];
  return h;
};

CO.netHit = function (pos, cord, speed) {
  if (!V || !V.shake || !pos) return;
  var sh = V.shake, sp = speed > 0 ? speed : 15;
  sh.active = true; sh.t = 0; sh.cord = !!cord;
  sh.x = clamp(pos.x || 0, -5.5, 5.5); sh.y = clamp(pos.y == null ? 0.6 : pos.y, 0.05, 1.05);
  sh.amp = cord ? clamp(0.03 + sp * 0.0015, 0.03, 0.08) : clamp(0.06 + sp * 0.006, 0.06, 0.3);
  sh.w = cord ? 18 : 11; sh.decay = cord ? 5 : 3.2;
  sh.sign = V.lastHitZ < 0 ? 1 : -1;
};

CO.aimMarker = function (slot, p) {
  if (!V || !V.aimMesh) return;
  slot = slot ? 1 : 0;
  if (!p || p.x == null || p.z == null) { V.aimOn[slot] = false; V.aimMesh[slot].visible = false; return; }
  V.aimOn[slot] = true;
  V.aimMesh[slot].position.set(p.x, AIM_Y, p.z);
};

// ------------------------------------------------------------------ per frame
CO.update = function (dt, info) {
  if (!V || !V.marks) return;
  var step = info && info.replay ? (info.realDt || 0) : dt, rt = info ? info.rt : 0;
  V.simT += dt;

  // screen-texel-aware minimum sizes for lines, tape, strap, marks, reticles
  var cam = SC.cam && SC.cam.camera, sizeChanged = false;
  if (cam && SC.render.texelWorld) {
    var e = cam.matrixWorld.elements;
    var projX = Math.sqrt(e[0] * e[0] + e[4] * e[4]), projZ = Math.sqrt(e[2] * e[2] + e[6] * e[6]), projY = Math.abs(e[5]);
    var texel = SC.render.texelWorld(SC.cam.zoom || 64);
    if (texel > 0 && isFinite(texel)) {
      // on-screen thickness of a line is its width measured ACROSS its run, not along the width axis:
      // in a diagonal view that is ~0.66 of the naive figure, which left 1-texel staircases with gaps
      var crossXZ = Math.abs(e[0] * e[6] - e[4] * e[2]);
      var perpX = crossXZ / Math.max(0.05, projZ), perpZ = crossXZ / Math.max(0.05, projX);   // width along x / along z
      var minX = Math.min(0.6, 1.6 * texel / Math.max(0.2, perpX)), minZ = Math.min(0.6, 1.6 * texel / Math.max(0.2, perpZ));
      if (Math.abs(minX - V.lastMinX) > V.lastMinX * 0.03 || Math.abs(minZ - V.lastMinZ) > V.lastMinZ * 0.03) {
        V.lastMinX = minX; V.lastMinZ = minZ;
        writeLines(minX, minZ);
        V.tapeH = clamp(1.8 * texel / Math.max(0.25, projY), 0.063, 0.3);
        V.tapeD = clamp(0.55 * texel / Math.max(0.25, projZ), 0.015, 0.15);
        V.strapHW = clamp(0.55 * texel / Math.max(0.25, projX), 0.025, 0.2);
        V.markMin = 0.9 * texel / Math.max(0.3, Math.min(projX, projZ));
        V.aimScale = Math.max(1, texel / 0.09);
        sizeChanged = true;
      }
    }
  }

  // net: shake + gentle sway in the wind
  var W = SC.weather, sh = V.shake;
  var wind = W && W.windNow && !W.indoor && CO.surface !== 'carpet' ? (W.windNow.speed || 0) : 0;
  var sway = Math.min(0.04, wind * 0.004);
  var swayActive = sway > 0.002 || V.swayAmp > 0;
  V.swayAmp = sway > 0.002 ? sway : 0;
  if (sh.active) { sh.t += step; if (Math.exp(-sh.decay * sh.t) < 0.02) sh.active = false; }
  if (sh.active || swayActive || sizeChanged) writeNet(rt || 0);

  // marks: fades, clay brushing, resize
  var M = V.marks, colorDirty = false, matDirty = false, i;
  if (V.brush) {
    V.brush.z += V.brush.speed * dt;
    for (i = 0; i < MAX_MARKS; i++) {
      if (M.active[i] && M.persist[i] && M.z[i] < V.brush.z) { M.persist[i] = 0; M.fadeAt[i] = V.simT; M.fadeDur[i] = 1.2; }
    }
    if (V.brush.z > SC.layout.COURT.runZ + 0.5) {
      V.brush = null;
      CO.wear *= 0.35;
      applyWear(false);
    }
  }
  for (i = 0; i < MAX_MARKS; i++) {
    if (!M.active[i] || M.persist[i]) { if (sizeChanged && M.active[i]) { writeMark(i); matDirty = true; } continue; }
    var k = (V.simT - M.fadeAt[i]) / M.fadeDur[i];
    if (k >= 1) { hideMark(i); matDirty = true; continue; }
    if (k > 0) { setMarkColor(i, k * k); colorDirty = true; }
    if (sizeChanged) { writeMark(i); matDirty = true; }
  }
  if (matDirty) M.mesh.instanceMatrix.needsUpdate = true;
  if (colorDirty && M.mesh.instanceColor) M.mesh.instanceColor.needsUpdate = true;

  // aim reticles: blink + pulse (real time, keeps going while paused)
  var blink = ((rt || 0) * 2.2) % 1 < 0.72, pulse = 1 + 0.08 * Math.sin((rt || 0) * 9), as = (V.aimScale || 1) * pulse;
  for (i = 0; i < 2; i++) {
    var am = V.aimMesh[i];
    am.visible = V.aimOn[i] && blink;
    if (am.visible) am.scale.set(as, 1, as);
  }

  // LED-ish signage glows more at night
  var night = (SC.lighting && SC.lighting.night) || 0;
  V.signMat.emissiveIntensity = 0.15 + 0.5 * night;
};
