// core/walk.js — walk grid for people: 1 m cells over the whole diorama, heights + zones + A*.
// Writes: SC.walk
// Zones: 0 blocked, 1 plaza, 2 beach, 3 boardwalk, 4 pier, 5 stair, 6 court, 7 tunnel, 8 terrace,
//        9 entrance (stand doors), 10 practice court.  Court/tunnel cells need opts.allowCourt.

var W = SC.module('walk', { headless: true, order: 0 });
var Z = W.ZONES = { blocked: 0, plaza: 1, beach: 2, boardwalk: 3, pier: 4, stair: 5, court: 6, tunnel: 7, terrace: 8, entrance: 9, practice: 10 };
W.MAX_STEP = 0.9;    // max height change between neighbouring cells

W.build = function () {
  var L = SC.layout, WD = L.WORLD;
  var x0 = WD.x0, z0 = WD.z0, w = WD.x1 - WD.x0, h = WD.z1 - WD.z0;
  var g = W.grid = { x0: x0, z0: z0, w: w, h: h, cell: 1, height: new Float32Array(w * h), zone: new Uint8Array(w * h) };
  function inRect(x, z, r) { return x >= r.x0 && x < r.x1 && z >= r.z0 && z < r.z1; }
  function set(cx, cz, zone, y) { var i = cz * w + cx; g.zone[i] = zone; g.height[i] = y; }
  function rect(r, zone, y) {
    for (var cz = Math.max(0, Math.floor(r.z0 - z0)); cz < Math.min(h, Math.ceil(r.z1 - z0)); cz++)
      for (var cx = Math.max(0, Math.floor(r.x0 - x0)); cx < Math.min(w, Math.ceil(r.x1 - x0)); cx++) set(cx, cz, zone, y);
  }
  var cz, cx, x, z;
  // base: plateau / beach / sea
  for (cz = 0; cz < h; cz++) for (cx = 0; cx < w; cx++) {
    x = x0 + cx + 0.5; z = z0 + cz + 0.5;
    var zone = Z.blocked, y = WD.seaY;
    for (var k = 0; k < L.PLATEAU.length; k++) if (inRect(x, z, L.PLATEAU[k])) { zone = Z.plaza; y = 0; }
    if (zone === Z.blocked && inRect(x, z, L.BEACH)) { zone = Z.beach; y = WD.beachY; }
    set(cx, cz, zone, y);
  }
  // keep a 1-cell blocked margin on the plateau edges (railings)
  for (cz = 0; cz < h; cz++) for (cx = 0; cx < w; cx++) {
    var i = cz * w + cx;
    if (g.zone[i] !== Z.plaza) continue;
    var edge = false;
    for (var dz = -1; dz <= 1 && !edge; dz++) for (var dx = -1; dx <= 1; dx++) {
      var nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= w || nz >= h) { continue; }
      if (g.zone[nz * w + nx] === Z.blocked || g.zone[nz * w + nx] === Z.beach) { edge = true; break; }
    }
    if (edge) g.zone[i] = Z.blocked;
  }
  rect(L.TERRACE, Z.terrace, 0);
  rect(L.BOARDWALK, Z.boardwalk, L.BOARDWALK.y);
  rect(L.PIER, Z.pier, L.PIER.y);
  rect({ x0: L.PRACTICE.x - L.PRACTICE.halfL, x1: L.PRACTICE.x + L.PRACTICE.halfL, z0: L.PRACTICE.z - L.PRACTICE.halfW, z1: L.PRACTICE.z + L.PRACTICE.halfW }, Z.practice, L.PRACTICE.y);
  L.STALLS.forEach(function (s) { rect({ x0: s.x - s.w / 2, x1: s.x + s.w / 2, z0: s.z - s.d / 2, z1: s.z + s.d / 2 }, Z.blocked, L.BEACH.y); });
  // stair: height rises linearly with x
  var S = L.STAIR;
  for (cz = Math.floor(S.z0 - z0); cz < Math.ceil(S.z1 - z0); cz++)
    for (cx = Math.floor(S.x0 - x0); cx < Math.ceil(S.x1 - x0); cx++) {
      x = x0 + cx + 0.5;
      set(cx, cz, Z.stair, S.yBottom + (S.yTop - S.yBottom) * SC.util.clamp((x - S.x0) / (S.x1 - S.x0), 0, 1));
    }
  // open the railing where the stair meets the plateau
  rect({ x0: S.x1 - 4, x1: S.x1 + 1, z0: S.z0 - 3, z1: S.z0 }, Z.plaza, 0);
  // buildings and fixtures (blocked)
  var C = L.CLUBHOUSE; rect(C, Z.blocked, 0);
  rect({ x0: L.MEDIA_TENT.x0, x1: L.MEDIA_TENT.x1, z0: L.MEDIA_TENT.z0, z1: L.MEDIA_TENT.z1 }, Z.blocked, 0);
  rect({ x0: L.LIGHTHOUSE.x - 4, x1: L.LIGHTHOUSE.x + 4, z0: L.LIGHTHOUSE.z - 4, z1: L.LIGHTHOUSE.z + 4 }, Z.blocked, 0);
  L.FLOOD_TOWERS.forEach(function (t) { rect({ x0: t.x - 1.5, x1: t.x + 1.5, z0: t.z - 1.5, z1: t.z + 1.5 }, Z.blocked, 0); });
  [-1, 1].forEach(function (sx) { rect({ x0: L.LED_BOARD.x + sx * 9 - 1, x1: L.LED_BOARD.x + sx * 9 + 1, z0: L.LED_BOARD.z - 1, z1: L.LED_BOARD.z + 1 }, Z.blocked, 0); });
  // stands: block the whole footprint (inner edge .. back wall)
  var outer = L.STAND_OUTER + 0.3;
  rect({ x0: -10.5 - outer, x1: -10.0, z0: -18.6, z1: 18.6 }, Z.blocked, 0);
  rect({ x0: 10.0, x1: 10.5 + outer, z0: -18.6, z1: 18.6 }, Z.blocked, 0);
  rect({ x0: -9.2, x1: 9.2, z0: -19.9 - outer, z1: -19.4 }, Z.blocked, 0);
  [L.SECTIONS[5], L.SECTIONS[6]].forEach(function (s) {
    for (cz = 0; cz < h; cz++) for (cx = 0; cx < w; cx++) {
      x = x0 + cx + 0.5; z = z0 + cz + 0.5;
      var ddx = x - s.c.x, ddz = z - s.c.z, r = Math.sqrt(ddx * ddx + ddz * ddz);
      var a = Math.atan2(ddz, ddx); if (a < 0) a += 2 * Math.PI;
      var a0 = s.a0 % (2 * Math.PI), a1 = s.a1 === 2 * Math.PI ? 2 * Math.PI : s.a1;
      if (r >= s.r0 - 0.3 && r <= s.r0 + outer && a >= a0 - 0.02 && a <= a1 + 0.02) set(cx, cz, Z.blocked, 0);
    }
  });
  // court (playing surface incl. run-off)
  rect({ x0: -SC.layout.COURT.runX, x1: SC.layout.COURT.runX, z0: -SC.layout.COURT.runZ, z1: SC.layout.COURT.runZ }, Z.court, 0);
  // walkway between court run-off and stands/terrace
  rect({ x0: -10.0, x1: -9.2, z0: -18.6, z1: 18.6 }, Z.court, 0);
  rect({ x0: 9.2, x1: 10.0, z0: -18.6, z1: 18.6 }, Z.court, 0);
  rect({ x0: -10.0, x1: 10.0, z0: 18.3, z1: 21 }, Z.court, 0);
  // players' tunnel through the west stand
  // (the covered walkway from the clubhouse door to the stand stays plaza so fans can cross it)
  rect({ x0: -10.5 - outer - 0.2, x1: L.TUNNEL.x1, z0: L.TUNNEL.z0, z1: L.TUNNEL.z1 }, Z.tunnel, 0);
  // stand entrances (doors in the back walls)
  Object.keys(L.ENTRANCES).forEach(function (k) {
    var e = L.ENTRANCES[k];
    rect({ x0: e.x - 1, x1: e.x + 1, z0: e.z - 1, z1: e.z + 1 }, Z.entrance, 0);
  });
  return g;
};

W.cellOf = function (x, z) {
  var g = W.grid;
  var cx = Math.floor(x - g.x0), cz = Math.floor(z - g.z0);
  if (cx < 0 || cz < 0 || cx >= g.w || cz >= g.h) return -1;
  return cz * g.w + cx;
};
W.zoneAt = function (x, z) { var i = W.cellOf(x, z); return i < 0 ? 0 : W.grid.zone[i]; };
W.heightAt = function (x, z) {
  var i = W.cellOf(x, z);
  if (i < 0) return SC.layout.WORLD.seaY;
  var S = SC.layout.STAIR;
  if (W.grid.zone[i] === Z.stair) return S.yBottom + (S.yTop - S.yBottom) * SC.util.clamp((x - S.x0) / (S.x1 - S.x0), 0, 1);
  return W.grid.height[i];
};
function passable(zone, opts) {
  if (zone === Z.blocked) return false;
  if ((zone === Z.court || zone === Z.tunnel) && !(opts && opts.allowCourt)) return false;
  return true;
}
W.walkable = function (x, z, opts) { return passable(W.zoneAt(x, z), opts); };

// Binary-heap A* on 8-connected cells. Returns [{x,y,z}, ...] (string-pulled) or null.
W.path = function (from, to, opts) {
  opts = opts || {};
  var g = W.grid, w = g.w, n = w * g.h;
  var s = W.cellOf(from.x, from.z), t = W.cellOf(to.x, to.z);
  if (s < 0 || t < 0) return null;
  if (!passable(g.zone[t], opts)) t = W.nearestWalkable(to.x, to.z, opts);
  if (t < 0) return null;
  var gScore = W._g || (W._g = new Float32Array(n)), came = W._c || (W._c = new Int32Array(n)), closed = W._cl || (W._cl = new Uint8Array(n));
  gScore.fill(Infinity); came.fill(-1); closed.fill(0);
  var heap = [], hf = [];
  function push(i, f) { heap.push(i); hf.push(f); var k = heap.length - 1; while (k > 0) { var p = (k - 1) >> 1; if (hf[p] <= hf[k]) break; swap(p, k); k = p; } }
  function swap(a, b) { var ti = heap[a]; heap[a] = heap[b]; heap[b] = ti; var tf = hf[a]; hf[a] = hf[b]; hf[b] = tf; }
  function pop() {
    var top = heap[0], li = heap.pop(), lf = hf.pop();
    if (heap.length) { heap[0] = li; hf[0] = lf; var k = 0; for (;;) { var l = 2 * k + 1, r = l + 1, m = k; if (l < heap.length && hf[l] < hf[m]) m = l; if (r < heap.length && hf[r] < hf[m]) m = r; if (m === k) break; swap(m, k); k = m; } }
    return top;
  }
  var tx = t % w, tz = (t / w) | 0;
  function hcost(i) { var dx = Math.abs(i % w - tx), dz = Math.abs(((i / w) | 0) - tz); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); }
  gScore[s] = 0; push(s, hcost(s));
  var DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1], DC = [1, 1, 1, 1, 1.414, 1.414, 1.414, 1.414];
  var found = false, iter = 0;
  while (heap.length && iter++ < 60000) {
    var cur = pop();
    if (cur === t) { found = true; break; }
    if (closed[cur]) continue;
    closed[cur] = 1;
    var cx = cur % w, cz = (cur / w) | 0, ch = W.heightAtCell(cur);
    for (var k = 0; k < 8; k++) {
      var nx = cx + DX[k], nz = cz + DZ[k];
      if (nx < 0 || nz < 0 || nx >= w || nz >= g.h) continue;
      var ni = nz * w + nx;
      if (closed[ni] || !passable(g.zone[ni], opts)) continue;
      if (k >= 4 && (!passable(g.zone[cz * w + nx], opts) || !passable(g.zone[nz * w + cx], opts))) continue;
      if (Math.abs(W.heightAtCell(ni) - ch) > W.MAX_STEP) continue;
      var ng = gScore[cur] + DC[k];
      if (ng < gScore[ni]) { gScore[ni] = ng; came[ni] = cur; push(ni, ng + hcost(ni)); }
    }
  }
  if (!found) return null;
  var cells = [];
  for (var c = t; c !== -1; c = came[c]) cells.push(c);
  cells.reverse();
  // string pulling: keep a cell only if the straight line from the last kept cell is not clear
  var pts = [], last = 0;
  pts.push(cellPt(cells[0]));
  for (var j = 2; j < cells.length; j++) {
    if (!W.lineClear(cells[last], cells[j], opts)) { last = j - 1; pts.push(cellPt(cells[last])); }
  }
  if (cells.length > 1) pts.push(cellPt(cells[cells.length - 1]));
  pts[pts.length - 1] = { x: to.x, y: W.heightAt(to.x, to.z), z: to.z };
  return pts;
};
function cellPt(i) {
  var g = W.grid, x = g.x0 + (i % g.w) + 0.5, z = g.z0 + ((i / g.w) | 0) + 0.5;
  return { x: x, y: W.heightAt(x, z), z: z };
}
W.heightAtCell = function (i) {
  var g = W.grid;
  if (g.zone[i] === Z.stair) { var x = g.x0 + (i % g.w) + 0.5; return W.heightAt(x, g.z0 + ((i / g.w) | 0) + 0.5); }
  return g.height[i];
};
W.lineClear = function (a, b, opts) {
  var g = W.grid, w = g.w;
  var ax = a % w + 0.5, az = ((a / w) | 0) + 0.5, bx = b % w + 0.5, bz = ((b / w) | 0) + 0.5;
  var steps = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(bz - az)) * 2) || 1, prevH = W.heightAtCell(a);
  for (var k = 1; k <= steps; k++) {
    var x = ax + (bx - ax) * k / steps, z = az + (bz - az) * k / steps;
    var i = Math.floor(z) * w + Math.floor(x);
    if (!passable(g.zone[i], opts)) return false;
    var hh = W.heightAtCell(i);
    if (Math.abs(hh - prevH) > W.MAX_STEP) return false;
    prevH = hh;
  }
  return true;
};
W.nearestWalkable = function (x, z, opts) {
  var g = W.grid;
  for (var r = 0; r < 12; r++) for (var dz = -r; dz <= r; dz++) for (var dx = -r; dx <= r; dx++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
    var i = W.cellOf(x + dx, z + dz);
    if (i >= 0 && passable(g.zone[i], opts)) return i;
  }
  return -1;
};
// Random walkable point in a zone (rng: an SC.rng stream)
W.randomIn = function (zone, rng) {
  var g = W.grid;
  for (var k = 0; k < 400; k++) {
    var cx = rng.int(0, g.w - 1), cz = rng.int(0, g.h - 1), i = cz * g.w + cx;
    if (g.zone[i] === zone) { var x = g.x0 + cx + 0.5, z = g.z0 + cz + 0.5; return { x: x, y: W.heightAt(x, z), z: z }; }
  }
  return null;
};
// Fans' route anchors
W.ANCHORS = {
  pierEnd: { x: 40, z: 90 }, pierRoot: { x: 40, z: 67 }, stairBottom: { x: 7, z: 57 }, stairTop: { x: 38, z: 47 },
  plazaSouth: { x: 30, z: 30 }, tunnelClub: { x: -37, z: -14 }, tunnelMouth: { x: -9.6, z: -14 }
};

W.init = function () { W.build(); };
