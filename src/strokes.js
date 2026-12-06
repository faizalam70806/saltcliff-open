// strokes.js — stroke & serve kinematics. Headless, pure maths. Writes: SC.strokes
//
// Every stroke is a list of keyframes authored for a right-handed 1.80 m player in the character
// frame (+X = the character's LEFT, +Z forward). A keyframe gives the body (hips/spine/head/legs)
// directly and the racket by a TARGET (sweet spot position, shaft direction, face normal); a small
// IK pass (pattern search over shoulder/elbow/wrist/racket angles) turns targets into joint angles
// once, lazily, per stroke. Keyframes are grounded (feet on the floor) by forward kinematics, then
// interpolated with monotone cubic Hermite splines, so the racket keeps its speed through contact.
// contact() is the FK sweet spot of the t = 0 keyframe, so pose and contact agree exactly.
// Heights scale uniformly (positions × height/1.8); left-handers are SC.rig.mirror images.
//
// API (ARCHITECTURE §8/§9): STROKES, forehandSide, contact, timing, reach, serveRoutine, tossBall,
// pose. Additions: contact('serve', profile, kind), serveRoutine(profile, kind, bounces?),
// serveDrift(profile, t, routine) (forward step into the court after the serve), quirks(profile),
// diag() (IK residuals, for tests).
// pose() returns an object reused per profile (one per player): copy it if you need to keep it.

var SK = SC.module('strokes', { headless: true, order: 55 });
var U = SC.util, RG = SC.rig;

SK.STROKES = ['fh', 'bh', 'fhSlice', 'bhSlice', 'fhVolley', 'bhVolley', 'smash', 'fhDrop', 'bhDrop', 'fhLob', 'bhLob', 'fhBlock', 'bhBlock', 'serve'];
SK.SERVE_KINDS = ['flat', 'slice', 'kick'];
var G = 9.81, BALL_R = 0.0335;

// ------------------------------------------------------------------ skeleton tables
var ORDER = RG.ORDER, NJ = ORDER.length, NV = 1 + NJ * 3, JI = {};
ORDER.forEach(function (n, i) { JI[n] = i; });
var PAR_R = new Int8Array(NJ), PAR_L = new Int8Array(NJ), OFF = new Float64Array(NJ * 3), MIR = new Int8Array(NJ);
ORDER.forEach(function (n, i) {
  var d = RG.JOINTS[n];
  PAR_R[i] = d[0] == null ? -1 : JI[d[0]];
  OFF[i * 3] = d[1][0]; OFF[i * 3 + 1] = d[1][1]; OFF[i * 3 + 2] = d[1][2];
  var e = n.charAt(n.length - 1), base = n.slice(0, -1);
  MIR[i] = e === 'R' && RG.JOINTS[base + 'L'] ? JI[base + 'L'] : e === 'L' && RG.JOINTS[base + 'R'] ? JI[base + 'R'] : i;
});
PAR_L.set(PAR_R); PAR_L[JI.racket] = JI.wristL;
function ix(name, axis) { return 1 + JI[name] * 3 + axis; }
var SWEET = -RG.RACKET.sweet[1];   // 0.50 along the shaft
var PALM = [0, -0.085, 0.03];      // ball held in the off hand, wrist frame

// ------------------------------------------------------------------ fast FK (base 1.80 m, no allocation)
var FPOS = new Float64Array(NJ * 3), FROT = new Float64Array(NJ * 9), TM = new Float64Array(9);
var ALL_J = ORDER.map(function (n, i) { return i; });
var CHAIN_R = [JI.shoulderR, JI.elbowR, JI.wristR, JI.racket], CHAIN_L = [JI.shoulderL, JI.elbowL, JI.wristL];
// fk(P, hand[, list]): list = joint indices to recompute (parents must already be current)
function fk(P, hand, list) {
  var par = hand === 'L' ? PAR_L : PAR_R;
  list = list || ALL_J;
  for (var li = 0; li < list.length; li++) {
    var i = list[li];
    var b = 1 + i * 3, rx = P[b], ry = P[b + 1], rz = P[b + 2];
    var a = Math.cos(rx), bb = Math.sin(rx), c = Math.cos(ry), d = Math.sin(ry), e = Math.cos(rz), f = Math.sin(rz);
    var ae = a * e, af = a * f, be = bb * e, bf = bb * f;
    TM[0] = c * e; TM[1] = af + be * d; TM[2] = bf - ae * d;
    TM[3] = -c * f; TM[4] = ae - bf * d; TM[5] = be + af * d;
    TM[6] = d; TM[7] = -bb * c; TM[8] = a * c;
    var p = par[i], o = i * 3, r = i * 9, k;
    if (p < 0) {
      FPOS[o] = OFF[o]; FPOS[o + 1] = OFF[o + 1] + P[0]; FPOS[o + 2] = OFF[o + 2];
      for (k = 0; k < 9; k++) FROT[r + k] = TM[k];
    } else {
      var pr = p * 9, po = p * 3, x = OFF[o], y = OFF[o + 1], z = OFF[o + 2];
      FPOS[o] = FPOS[po] + FROT[pr] * x + FROT[pr + 3] * y + FROT[pr + 6] * z;
      FPOS[o + 1] = FPOS[po + 1] + FROT[pr + 1] * x + FROT[pr + 4] * y + FROT[pr + 7] * z;
      FPOS[o + 2] = FPOS[po + 2] + FROT[pr + 2] * x + FROT[pr + 5] * y + FROT[pr + 8] * z;
      for (var col = 0; col < 3; col++) for (var row = 0; row < 3; row++) {
        FROT[r + col * 3 + row] = FROT[pr + row] * TM[col * 3] + FROT[pr + 3 + row] * TM[col * 3 + 1] + FROT[pr + 6 + row] * TM[col * 3 + 2];
      }
    }
  }
}
function jpos(name, out) { var o = JI[name] * 3; out[0] = FPOS[o]; out[1] = FPOS[o + 1]; out[2] = FPOS[o + 2]; return out; }
function racketInfo(out) {   // after fk: sweet[0..2], shaft dir[3..5] (grip->head), normal[6..8], grip[9..11]
  var o = JI.racket * 3, r = JI.racket * 9;
  out[3] = -FROT[r + 3]; out[4] = -FROT[r + 4]; out[5] = -FROT[r + 5];
  out[0] = FPOS[o] + out[3] * SWEET; out[1] = FPOS[o + 1] + out[4] * SWEET; out[2] = FPOS[o + 2] + out[5] * SWEET;
  out[6] = FROT[r]; out[7] = FROT[r + 1]; out[8] = FROT[r + 2];
  out[9] = FPOS[o]; out[10] = FPOS[o + 1]; out[11] = FPOS[o + 2];
  return out;
}
function palmL(out) {   // after fk: ball-in-off-hand position
  var o = JI.wristL * 3, r = JI.wristL * 9;
  for (var k = 0; k < 3; k++) out[k] = FPOS[o + k] + FROT[r + k] * PALM[0] + FROT[r + 3 + k] * PALM[1] + FROT[r + 6 + k] * PALM[2];
  return out;
}

// ------------------------------------------------------------------ IK (build time only)
var ARM_R = [ix('shoulderR', 0), ix('shoulderR', 1), ix('shoulderR', 2), ix('elbowR', 0), ix('elbowR', 1), ix('wristR', 0), ix('wristR', 2), ix('racket', 0)];
var LIM_R = [[-3.4, 1.3], [-1.7, 1.7], [-2.9, 0.7], [-2.6, 0], [-1.7, 1.7], [-1.2, 1.2], [-1.0, 1.0], [-1.9, 0.9]];
var ARM_L = [ix('shoulderL', 0), ix('shoulderL', 1), ix('shoulderL', 2), ix('elbowL', 0), ix('elbowL', 1)];
var LIM_L = [[-3.4, 1.3], [-1.7, 1.7], [-0.7, 2.9], [-2.6, 0], [-1.7, 1.7]];
var RI = new Float64Array(12), T3 = new Float64Array(3), INIT = new Float64Array(8);
var REG = 0.0006;
function costR(P, tg) {
  fk(P, 'R', CHAIN_R); racketInfo(RI);
  var e = 0, dx, dy, dz;
  if (tg.p) { dx = RI[0] - tg.p[0]; dy = RI[1] - tg.p[1]; dz = RI[2] - tg.p[2]; e += dx * dx + dy * dy + dz * dz; }
  if (tg.w) { jpos('wristR', T3); dx = T3[0] - tg.w[0]; dy = T3[1] - tg.w[1]; dz = T3[2] - tg.w[2]; e += dx * dx + dy * dy + dz * dz; }
  if (tg.d) e += 0.12 * (1 - (RI[3] * tg.d[0] + RI[4] * tg.d[1] + RI[5] * tg.d[2]));
  if (tg.n) e += 0.06 * (1 - Math.abs(RI[6] * tg.n[0] + RI[7] * tg.n[1] + RI[8] * tg.n[2]));
  return e;
}
function costL(P, tg) {
  fk(P, 'R', CHAIN_L); jpos('wristL', T3);
  var dx = T3[0] - tg[0], dy = T3[1] - tg[1], dz = T3[2] - tg[2];
  return dx * dx + dy * dy + dz * dz;
}
function solve(P, idx, lim, cost, tg) {
  var n = idx.length, k;
  fk(P, 'R');   // full pass once; the cost functions then only refresh their arm chain
  for (k = 0; k < n; k++) INIT[k] = P[idx[k]];
  var reg = function () { var r = 0; for (var q = 0; q < n; q++) { var d = P[idx[q]] - INIT[q]; r += d * d; } return r * REG; };
  var best = cost(P, tg) + reg(), step = 0.24;
  for (var it = 0; it < 160 && step > 0.003; it++) {
    var improved = false;
    for (k = 0; k < n; k++) {
      var j = idx[k], v = P[j];
      for (var sgn = -1; sgn <= 1; sgn += 2) {
        var nv = U.clamp(v + sgn * step, lim[k][0], lim[k][1]);
        if (nv === v) continue;
        P[j] = nv;
        var c = cost(P, tg) + reg();
        if (c < best) { best = c; v = nv; improved = true; break; }
        P[j] = v;
      }
    }
    if (!improved) step *= 0.5;
  }
  return cost(P, tg);
}

// ------------------------------------------------------------------ keyframe specs -> pose vectors
function nrm(v) { if (!v) return v; var l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
function setJ(P, name, r) { var b = 1 + JI[name] * 3; P[b] = r[0]; P[b + 1] = r[1]; P[b + 2] = r[2]; }
function leg(P, side, k, f, w, toe) {
  var a = k / 2 + f, sg = side === 'R' ? -1 : 1;
  setJ(P, 'hip' + side, [-a, 0, sg * w]);
  setJ(P, 'knee' + side, [k, 0, 0]);
  setJ(P, 'ankle' + side, [a - k + toe, 0, -sg * w]);
}
function pick(o, a, b, d) { return o[a] != null ? o[a] : o[b] != null ? o[b] : d; }
var DIAG = [];
// Build a pose vector from a spec, continuing the arm solution of `prev` (keeps IK on one branch).
function build(spec, prev, label) {
  var P = new Float64Array(NV), k;
  if (prev) P.set(prev);
  else {
    setJ(P, 'shoulderR', [-0.5, 0, -0.15]); setJ(P, 'elbowR', [-1.2, 0, 0]); setJ(P, 'racket', [-1.0, 0, 0]);
    setJ(P, 'shoulderL', [-0.4, 0, 0.15]); setJ(P, 'elbowL', [-1.2, 0, 0]);
  }
  P[0] = 0;
  var hips = typeof spec.hips === 'number' ? [0, spec.hips, 0] : (spec.hips || [0, 0, 0]);
  var spine = spec.spine || [0, 0, 0];
  setJ(P, 'hips', hips); setJ(P, 'spine', spine);
  setJ(P, 'head', spec.head || [0.12 - spine[0] * 0.6, -0.75 * (hips[1] + spine[1]), -spine[2] * 0.6]);
  var L = spec.L || {};
  leg(P, 'R', pick(L, 'kR', 'k', 0.3), pick(L, 'fR', 'f_', 0), pick(L, 'wR', 'w', 0.12), pick(L, 'toeR', 'toe', 0));
  leg(P, 'L', pick(L, 'kL', 'k', 0.3), pick(L, 'fL', 'f_', 0), pick(L, 'wL', 'w', 0.12), pick(L, 'toeL', 'toe', 0));
  // dominant arm
  var res = { label: label, r: 0, l: 0 };
  if (spec.R) {
    P[ix('racket', 1)] = 0; P[ix('racket', 2)] = 0; P[ix('wristR', 1)] = 0; P[ix('elbowR', 2)] = 0;
    var tg = { p: spec.R.p, w: spec.R.w, d: nrm(spec.R.d), n: nrm(spec.R.n) };
    solve(P, ARM_R, LIM_R, costR, tg);
    fk(P, 'R'); racketInfo(RI);
    if (tg.p) res.r = Math.sqrt(Math.pow(RI[0] - tg.p[0], 2) + Math.pow(RI[1] - tg.p[1], 2) + Math.pow(RI[2] - tg.p[2], 2));
    if (tg.w) { jpos('wristR', T3); res.r = Math.sqrt(Math.pow(T3[0] - tg.w[0], 2) + Math.pow(T3[1] - tg.w[1], 2) + Math.pow(T3[2] - tg.w[2], 2)); }
    if (tg.d) res.d = Math.acos(U.clamp(RI[3] * tg.d[0] + RI[4] * tg.d[1] + RI[5] * tg.d[2], -1, 1));
  }
  // off arm
  var O = spec.O;
  if (O) {
    var target = null;
    fk(P, 'R'); racketInfo(RI); jpos('wristR', T3);
    if (O === 'grip') target = [T3[0] + RI[3] * 0.10, T3[1] + RI[4] * 0.10, T3[2] + RI[5] * 0.10];
    else if (O === 'throat') target = [T3[0] + RI[3] * 0.26, T3[1] + RI[4] * 0.26, T3[2] + RI[5] * 0.26];
    else if (O === 'rest') { setJ(P, 'shoulderL', [0, 0, 0.12]); setJ(P, 'elbowL', [-0.35, 0, 0]); }
    else target = O;
    if (target) {
      P[ix('elbowL', 2)] = 0;
      res.l = Math.sqrt(solve(P, ARM_L, LIM_L, costL, target));
    }
  }
  if (spec.wristL) setJ(P, 'wristL', spec.wristL);
  // explicit additive tweaks
  if (spec.j) Object.keys(spec.j).forEach(function (n) { var b = 1 + JI[n] * 3, r = spec.j[n]; P[b] += r[0]; P[b + 1] += r[1]; P[b + 2] += r[2]; });
  // ground the lowest ankle (rest ankle height), then add the jump
  fk(P, 'R');
  var lowA = Math.min(FPOS[JI.ankleR * 3 + 1], FPOS[JI.ankleL * 3 + 1]);
  P[0] = (OFF[1] + OFF[JI.hipR * 3 + 1] + OFF[JI.kneeR * 3 + 1] + OFF[JI.ankleR * 3 + 1]) - lowA + (spec.lift || 0);
  DIAG.push(res);
  return P;
}
// mirror a forehand-side spec to the backhand side (racket arm still the right one)
function fx(v) { return v ? [-v[0], v[1], v[2]] : v; }
function flip(spec, over) {
  var o = {};
  Object.keys(spec).forEach(function (k) { o[k] = spec[k]; });
  if (typeof spec.hips === 'number') o.hips = -spec.hips;
  else if (spec.hips) o.hips = [spec.hips[0], -spec.hips[1], -spec.hips[2]];
  if (spec.spine) o.spine = [spec.spine[0], -spec.spine[1], -spec.spine[2]];
  if (spec.head) o.head = [spec.head[0], -spec.head[1], -spec.head[2]];
  if (spec.R) o.R = { p: fx(spec.R.p), w: fx(spec.R.w), d: fx(spec.R.d), n: fx(spec.R.n) };
  if (Array.isArray(spec.O)) o.O = fx(spec.O);
  if (spec.L) {
    var L = spec.L, M = {};
    Object.keys(L).forEach(function (k) { M[k] = L[k]; });
    M.fR = L.fL; M.fL = L.fR; M.kR = L.kL; M.kL = L.kR; M.wR = L.wL; M.wL = L.wR; M.toeR = L.toeL; M.toeL = L.toeR;
    o.L = M;
  }
  if (over) Object.keys(over).forEach(function (k) { o[k] = over[k]; });
  return o;
}
function ext(spec, over) { var o = {}; Object.keys(spec).forEach(function (k) { o[k] = spec[k]; }); Object.keys(over).forEach(function (k) { o[k] = over[k]; }); return o; }

// ------------------------------------------------------------------ the stroke book
var READY = { hips: 0, spine: [0.3, 0, 0], head: [-0.18, 0, 0], L: { k: 0.85, w: 0.17 },
  R: { p: [-0.05, 1.28, 0.8], d: [0.08, 0.5, 0.86], n: [1, 0, 0] }, O: 'throat' };
// returns forehand-side keys [t, spec]; side 'bh' flips, offMode = 'grip'|'one' (two-hander / one-hander)
var BOOK = {
  fh: function () {
    return { windup: 0.62, follow: 0.62, keys: [
      [-0.62, READY],
      [-0.4, { hips: -0.6, spine: [0.15, -0.55, 0], L: { k: 0.85, w: 0.2, fL: 0.12, fR: -0.12 }, R: { p: [-0.72, 1.5, -0.45], d: [-0.15, 0.75, -0.4] }, O: [-0.22, 1.3, 0.45] }],
      [-0.17, { hips: -0.42, spine: [0.2, -0.42, 0], L: { k: 0.95, w: 0.2, fL: 0.12, fR: -0.12 }, R: { p: [-0.8, 0.62, -0.3], d: [-0.2, -0.7, -0.55] }, O: [0.02, 1.25, 0.45] }],
      [0, { hips: -0.06, spine: [0.15, 0.1, 0], L: { k: 0.6, w: 0.2, fL: 0.18, fR: -0.15 }, R: { p: [-0.88, 0.95, 0.5], d: [-1, -0.05, 0.08], n: [0, -0.1, 1] }, O: [0.4, 1.15, 0.15] }],
      [0.18, { hips: 0.25, spine: [0.1, 0.3, 0], L: { k: 0.5, w: 0.2, fL: 0.15, fR: -0.1 }, R: { p: [-0.15, 1.45, 0.8], d: [0.45, 0.7, 0.5] }, O: [0.42, 1.1, 0.0] }],
      [0.4, { hips: 0.45, spine: [0.05, 0.55, 0], L: { k: 0.5, w: 0.18 }, R: { p: [0.38, 1.6, -0.3], d: [0.25, 0.35, -0.9] }, O: 'throat' }],
      [0.62, ext(READY, { hips: 0.12, spine: [0.28, 0.18, 0] })]
    ] };
  },
  bh_two: function () {
    return { windup: 0.62, follow: 0.62, keys: [
      [-0.62, READY],
      [-0.4, { hips: 0.62, spine: [0.15, 0.6, 0], L: { k: 0.85, w: 0.2, fR: 0.12, fL: -0.12 }, R: { p: [0.72, 1.35, -0.5], d: [0.15, 0.55, -0.8] }, O: 'grip' }],
      [-0.17, { hips: 0.45, spine: [0.2, 0.45, 0], L: { k: 0.95, w: 0.2, fR: 0.12, fL: -0.12 }, R: { p: [0.66, 0.7, -0.28], d: [0.15, -0.7, -0.65] }, O: 'grip' }],
      [0, { hips: 0.1, spine: [0.15, 0.05, 0], L: { k: 0.6, w: 0.2, fR: 0.18, fL: -0.15 }, R: { p: [0.78, 0.92, 0.55], d: [1, -0.05, 0.15], n: [0, -0.1, 1] }, O: 'grip' }],
      [0.18, { hips: -0.2, spine: [0.1, -0.3, 0], L: { k: 0.5, w: 0.2, fR: 0.15, fL: -0.1 }, R: { p: [0.12, 1.45, 0.8], d: [-0.45, 0.7, 0.5] }, O: 'grip' }],
      [0.4, { hips: -0.4, spine: [0.05, -0.5, 0], L: { k: 0.5, w: 0.18 }, R: { p: [-0.4, 1.62, -0.28], d: [-0.25, 0.35, -0.9] }, O: 'grip' }],
      [0.62, ext(READY, { hips: -0.12, spine: [0.28, -0.18, 0] })]
    ] };
  },
  bh_one: function () {
    return { windup: 0.62, follow: 0.62, keys: [
      [-0.62, READY],
      [-0.4, { hips: 0.75, spine: [0.2, 0.72, 0], L: { k: 0.85, w: 0.2, fR: 0.14, fL: -0.12 }, R: { p: [0.68, 1.42, -0.45], d: [0.2, 0.6, -0.75] }, O: 'throat' }],
      [-0.17, { hips: 0.66, spine: [0.25, 0.6, 0], L: { k: 0.95, w: 0.2, fR: 0.14, fL: -0.12 }, R: { p: [0.68, 0.65, -0.3], d: [0.2, -0.7, -0.6] }, O: 'throat' }],
      [0, { hips: 0.45, spine: [0.2, 0.3, 0], L: { k: 0.6, w: 0.2, fR: 0.2, fL: -0.15 }, R: { p: [0.85, 0.95, 0.68], d: [0.95, -0.1, 0.3], n: [0, -0.1, 1] }, O: [0.45, 1.1, -0.45] }],
      [0.2, { hips: 0.45, spine: [0.1, 0.3, 0], L: { k: 0.5, w: 0.2, fR: 0.18, fL: -0.12 }, R: { p: [0.75, 1.6, 0.55], d: [0.4, 0.8, 0.2] }, O: [0.42, 1.15, -0.5] }],
      [0.4, { hips: 0.4, spine: [0.05, 0.35, 0], L: { k: 0.5, w: 0.18 }, R: { p: [0.75, 1.95, 0.05], d: [0.2, 0.75, -0.6] }, O: [0.38, 1.2, -0.5] }],
      [0.62, ext(READY, { hips: -0.05, spine: [0.28, -0.1, 0] })]
    ] };
  },
  fhSlice: function () {
    return { windup: 0.56, follow: 0.5, keys: [
      [-0.56, READY],
      [-0.3, { hips: -0.65, spine: [0.15, -0.6, 0], L: { k: 0.8, w: 0.2, fL: 0.2, fR: -0.1 }, R: { p: [-0.5, 1.72, -0.35], d: [-0.1, 0.8, -0.55] }, O: [-0.15, 1.25, 0.45] }],
      [0, { hips: -0.25, spine: [0.25, -0.1, 0], L: { k: 0.9, w: 0.18, fL: 0.3, fR: -0.15 }, R: { p: [-0.82, 0.85, 0.55], d: [-0.9, 0.35, 0.15], n: [0, 0.45, 0.9] }, O: [0.36, 1.1, 0.0] }],
      [0.22, { hips: -0.05, spine: [0.25, 0.05, 0], L: { k: 0.85, w: 0.18, fL: 0.3, fR: -0.15 }, R: { p: [-0.3, 0.85, 0.95], d: [0.05, 0.3, 0.95], n: [0, 0.95, -0.3] }, O: [0.4, 1.1, -0.15] }],
      [0.5, READY]
    ] };
  },
  fhVolley: function () {
    return { windup: 0.3, follow: 0.32, keys: [
      [-0.3, READY],
      [-0.13, { hips: -0.3, spine: [0.25, -0.35, 0], L: { k: 0.95, w: 0.2 }, R: { p: [-0.6, 1.5, 0.3], d: [-0.35, 0.9, 0.1] }, O: 'throat' }],
      [0, { hips: -0.15, spine: [0.3, -0.15, 0], L: { k: 1.05, w: 0.15, fL: 0.35, fR: -0.1 }, R: { p: [-0.62, 1.15, 0.72], d: [-0.6, 0.55, 0.55], n: [0, 0.25, 1] }, O: [0.32, 1.2, 0.25] }],
      [0.14, { hips: -0.12, spine: [0.32, -0.1, 0], L: { k: 1.05, w: 0.15, fL: 0.38, fR: -0.1 }, R: { p: [-0.45, 1.0, 0.9], d: [-0.5, 0.5, 0.7], n: [0, 0.5, 0.8] }, O: [0.35, 1.15, 0.2] }],
      [0.32, READY]
    ] };
  },
  smash: function () {
    return { windup: 0.72, follow: 0.55, keys: [
      [-0.72, READY],
      [-0.42, { hips: -0.95, spine: [-0.1, -0.5, -0.1], L: { k: 0.6, w: 0.15, fL: 0.25, fR: -0.2 }, R: { w: [-0.45, 1.45, -0.3], p: [-0.42, 2.0, -0.2], d: [0.05, 0.95, 0.2] }, O: [0.15, 1.92, 0.42] }],
      [-0.14, { hips: -0.75, spine: [-0.15, -0.4, -0.15], L: { k: 0.75, w: 0.15, fL: 0.25, fR: -0.2 }, R: { p: [-0.3, 1.2, -0.3], d: [0.0, -0.95, -0.3] }, O: [0.2, 1.8, 0.45] }],
      [0, { hips: -0.3, spine: [0.0, -0.05, -0.2], L: { k: 0.25, w: 0.1, fL: 0.12, fR: -0.12, toe: 0.45 }, lift: 0.08, R: { p: [-0.3, 2.45, 0.42], d: [-0.05, 0.9, 0.4], n: [0, -0.4, 0.9] }, O: [0.3, 1.25, 0.25] }],
      [0.15, { hips: 0.1, spine: [0.4, 0.2, 0], L: { k: 0.35, w: 0.12, fL: 0.2, fR: -0.3, toe: 0.3 }, lift: 0.03, R: { p: [-0.1, 1.4, 0.95], d: [0.1, -0.4, 0.9] }, O: [0.35, 1.15, 0.2] }],
      [0.55, { hips: 0.35, spine: [0.35, 0.35, 0], L: { k: 0.85, w: 0.16 }, R: { p: [0.5, 0.55, 0.45], d: [0.25, -0.9, 0.3] }, O: [0.35, 1.05, 0.1] }]
    ] };
  },
  fhDrop: function () {
    return { windup: 0.52, follow: 0.42, keys: [
      [-0.52, READY],
      [-0.28, { hips: -0.6, spine: [0.15, -0.55, 0], L: { k: 0.8, w: 0.2, fL: 0.2, fR: -0.1 }, R: { p: [-0.55, 1.6, -0.22], d: [-0.1, 0.8, -0.5] }, O: [-0.15, 1.25, 0.45] }],
      [0, { hips: -0.25, spine: [0.28, -0.12, 0], L: { k: 0.95, w: 0.18, fL: 0.3, fR: -0.15 }, R: { p: [-0.8, 0.9, 0.5], d: [-0.85, 0.45, 0.25], n: [0, 0.65, 0.75] }, O: [0.36, 1.1, 0.05] }],
      [0.18, { hips: -0.2, spine: [0.28, -0.08, 0], L: { k: 0.95, w: 0.18, fL: 0.3, fR: -0.15 }, R: { p: [-0.55, 0.95, 0.8], d: [-0.45, 0.45, 0.75], n: [0, 0.9, -0.4] }, O: [0.38, 1.1, 0.0] }],
      [0.42, READY]
    ] };
  },
  fhLob: function () {
    return { windup: 0.6, follow: 0.62, keys: [
      [-0.6, READY],
      [-0.38, { hips: -0.6, spine: [0.15, -0.55, 0], L: { k: 0.9, w: 0.2, fL: 0.12, fR: -0.12 }, R: { p: [-0.72, 1.45, -0.45], d: [-0.15, 0.75, -0.4] }, O: [-0.22, 1.3, 0.45] }],
      [-0.16, { hips: -0.45, spine: [0.25, -0.42, 0], L: { k: 1.15, w: 0.22, fL: 0.12, fR: -0.12 }, R: { p: [-0.75, 0.42, -0.25], d: [-0.15, -0.8, -0.5] }, O: [0.02, 1.2, 0.45] }],
      [0, { hips: -0.12, spine: [0.15, 0.0, 0], L: { k: 0.8, w: 0.2, fL: 0.18, fR: -0.15 }, R: { p: [-0.85, 0.85, 0.45], d: [-1, 0.05, 0.1], n: [0, 0.55, 0.85] }, O: [0.4, 1.15, 0.15] }],
      [0.25, { hips: 0.1, spine: [-0.05, 0.1, 0], L: { k: 0.35, w: 0.2, fL: 0.15, fR: -0.1, toe: 0.2 }, R: { p: [-0.25, 1.9, 0.55], d: [0.1, 0.95, 0.2] }, O: [0.42, 1.15, 0.05] }],
      [0.62, ext(READY, { hips: 0.05, spine: [0.25, 0.05, 0] })]
    ] };
  },
  fhBlock: function () {
    return { windup: 0.3, follow: 0.32, keys: [
      [-0.3, READY],
      [-0.14, { hips: -0.45, spine: [0.2, -0.4, 0], L: { k: 0.9, w: 0.22 }, R: { p: [-0.8, 1.15, -0.05], d: [-0.75, 0.5, -0.4] }, O: [-0.05, 1.25, 0.45] }],
      [0, { hips: -0.15, spine: [0.22, -0.05, 0], L: { k: 0.85, w: 0.2, fL: 0.15, fR: -0.1 }, R: { p: [-0.75, 1.0, 0.5], d: [-0.95, 0.15, 0.25], n: [0, 0, 1] }, O: [0.36, 1.15, 0.15] }],
      [0.15, { hips: -0.05, spine: [0.22, 0.05, 0], L: { k: 0.85, w: 0.2, fL: 0.15, fR: -0.1 }, R: { p: [-0.45, 1.1, 0.85], d: [-0.6, 0.35, 0.7] }, O: [0.38, 1.12, 0.1] }],
      [0.32, READY]
    ] };
  }
};
// backhand-side variants built from the forehand-side book
// adj: {t: racket sweet-spot override} for cross-body positions the mirrored target cannot reach
function bhFrom(fhName, mode, adj) {
  var src = BOOK[fhName](), n = src.keys.length;
  var keys = src.keys.map(function (kf, i) {
    var t = kf[0], s = kf[1];
    if (s === READY || i === 0) return [t, READY];
    var f = flip(s);
    if (adj && adj[t]) f.R = { p: adj[t], d: f.R.d, n: f.R.n };
    if (mode === 'grip') f.O = 'grip';
    else f.O = t < 0 ? 'throat' : [0.44, 1.12, -0.42];
    if (i === n - 1) f.O = 'throat';
    return [t, f];
  });
  return { windup: src.windup, follow: src.follow, keys: keys };
}
var VARIANTS = {   // key -> builder of {windup, follow, keys}
  fh: BOOK.fh, 'bh:two': BOOK.bh_two, 'bh:one': BOOK.bh_one,
  fhSlice: BOOK.fhSlice, bhSlice: function () { return bhFrom('fhSlice', 'one'); },
  fhVolley: BOOK.fhVolley, bhVolley: function () { return bhFrom('fhVolley', 'one'); },
  smash: BOOK.smash,
  fhDrop: BOOK.fhDrop, bhDrop: function () { return bhFrom('fhDrop', 'one'); },
  fhLob: BOOK.fhLob, 'bhLob:two': function () { return bhFrom('fhLob', 'grip', BHLOB); }, 'bhLob:one': function () { return bhFrom('fhLob', 'one', BHLOB); },
  fhBlock: BOOK.fhBlock, 'bhBlock:two': function () { return bhFrom('fhBlock', 'grip'); }, 'bhBlock:one': function () { return bhFrom('fhBlock', 'one'); }
};
var BHLOB = { '-0.38': [0.68, 1.35, -0.42], '-0.16': [0.66, 0.6, -0.25], '0': [0.76, 0.86, 0.48] };
var TWO_DEP = { bh: 1, bhLob: 1, bhBlock: 1 };
function variantKey(stroke, profile) {
  if (!VARIANTS[stroke] && !TWO_DEP[stroke]) stroke = stroke === 'serve' ? 'smash' : 'fh';
  if (TWO_DEP[stroke]) return stroke + ':' + (profile && profile.backhand === 'one' ? 'one' : 'two');
  return stroke;
}

// ------------------------------------------------------------------ tracks (monotone cubic Hermite)
function makeTrack(times, vecs) {
  var n = times.length, tan = [];
  for (var i = 0; i < n; i++) {
    var m = new Float64Array(NV);
    if (i > 0 && i < n - 1) {
      var a = vecs[i - 1], b = vecs[i], c = vecs[i + 1], dt = times[i + 1] - times[i - 1];
      for (var k = 0; k < NV; k++) {
        var d0 = b[k] - a[k], d1 = c[k] - b[k];
        m[k] = d0 * d1 <= 0 ? 0 : (c[k] - a[k]) / dt;
        // keep the spline inside the neighbouring keys (no overshoot)
        var lim0 = 3 * d0 / (times[i] - times[i - 1]), lim1 = 3 * d1 / (times[i + 1] - times[i]);
        if (Math.abs(m[k]) > Math.abs(lim0)) m[k] = lim0;
        if (Math.abs(m[k]) > Math.abs(lim1)) m[k] = lim1;
      }
    }
    tan.push(m);
  }
  return { t: times, v: vecs, m: tan, n: n };
}
function evalTrack(tr, t, out) {
  var n = tr.n, k;
  if (t <= tr.t[0]) { out.set(tr.v[0]); return out; }
  if (t >= tr.t[n - 1]) { out.set(tr.v[n - 1]); return out; }
  var i = 0;
  while (i < n - 2 && t >= tr.t[i + 1]) i++;
  var h = tr.t[i + 1] - tr.t[i], u = (t - tr.t[i]) / h, u2 = u * u, u3 = u2 * u;
  var h00 = 2 * u3 - 3 * u2 + 1, h10 = (u3 - 2 * u2 + u) * h, h01 = -2 * u3 + 3 * u2, h11 = (u3 - u2) * h;
  var p0 = tr.v[i], p1 = tr.v[i + 1], m0 = tr.m[i], m1 = tr.m[i + 1];
  for (k = 0; k < NV; k++) out[k] = h00 * p0[k] + h10 * m0[k] + h01 * p1[k] + h11 * m1[k];
  return out;
}

// ------------------------------------------------------------------ lazily built stroke tracks
var TRACKS = {}, READY_V = null, SPLIT_TR = null;
function readyVec() { if (!READY_V) READY_V = build(READY, null, 'ready'); return READY_V; }
function strokeTrack(key) {
  var tr = TRACKS[key];
  if (tr) return tr;
  var def = VARIANTS[key](), prev = readyVec(), times = [], vecs = [], contactV = null;
  def.keys.forEach(function (kf, i) {
    var v = kf[1] === READY ? (i === 0 ? readyVec() : build(READY, prev, key + '@' + kf[0])) : build(kf[1], prev, key + '@' + kf[0]);
    times.push(kf[0]); vecs.push(v); prev = v;
    if (kf[0] === 0) contactV = v;
  });
  tr = makeTrack(times, vecs);
  tr.windup = def.windup; tr.follow = def.follow;
  tr.contact = sweetOf(contactV);
  TRACKS[key] = tr;
  return tr;
}
// contact via the shared rig FK (the same code people's meshes follow)
var JTMP = { y: 0, joints: {}, ballInHand: false };
function toPose(V, out, hand, s) {
  out.y = V[0] * s;
  var J = out.joints, sg = hand === 'L' ? -1 : 1;
  for (var i = 0; i < NJ; i++) {
    var name = ORDER[hand === 'L' ? MIR[i] : i], a = J[name], b = 1 + i * 3;
    if (!a) a = J[name] = [0, 0, 0];
    a[0] = V[b]; a[1] = sg * V[b + 1]; a[2] = sg * V[b + 2];
  }
  return out;
}
function sweetOf(V) { var f = RG.fk(toPose(V, JTMP, 'R', 1), { hand: 'R', height: RG.BASE_HEIGHT }); return [f.racketSweet.x, f.racketSweet.y, f.racketSweet.z]; }
function splitTrack() {
  if (SPLIT_TR) return SPLIT_TR;
  var r = readyVec();
  var up = build(ext(READY, { L: { k: 0.35, w: 0.12, toe: 0.35 }, lift: 0.07 }), r, 'split-up');
  var land = build(ext(READY, { spine: [0.36, 0, 0], L: { k: 1.1, w: 0.26 } }), up, 'split-land');
  SPLIT_TR = makeTrack([0, 0.11, 0.24, 0.42], [r, up, land, r]);
  return SPLIT_TR;
}

// ------------------------------------------------------------------ serve library (base poses)
var SERVE_LIB = null;
var BSTANCE = { hips: -0.35, spine: [0.32, -0.15, 0], head: [0.25, 0.35, 0], L: { k: 0.4, w: 0.12, fL: 0.15, fR: -0.15 },
  R: { p: [-0.32, 0.5, 0.5], d: [-0.05, -0.65, 0.75] } };
function serveLib() {
  if (SERVE_LIB) return SERVE_LIB;
  var L = {}, prev = readyVec();
  function add(name, spec) { prev = L[name] = build(spec, prev, 'serve:' + name); return prev; }
  add('bHold', ext(BSTANCE, { O: [0.08, 0.84, 0.42] }));
  add('bDown', ext(BSTANCE, { spine: [0.4, -0.15, 0], L: { k: 0.5, w: 0.12, fL: 0.15, fR: -0.15 }, O: [0.08, 0.68, 0.5] }));
  add('bCatch', ext(BSTANCE, { O: [0.08, 0.88, 0.42] }));
  // quirks
  prev = L.bHold;
  add('glance', ext(BSTANCE, { spine: [0.18, -0.1, 0], head: [-0.05, 0.75, 0], O: [0.08, 0.86, 0.4] }));
  prev = L.bHold;
  add('lookUp', ext(BSTANCE, { spine: [0.05, -0.1, 0], head: [-0.6, 0.45, 0], L: { k: 0.2, w: 0.12, fL: 0.15, fR: -0.15 }, O: [0.1, 0.9, 0.35] }));
  prev = L.bHold;
  add('pocket1', ext(BSTANCE, { spine: [0.2, -0.05, 0], head: [0.2, 0.2, 0], O: [0.22, 0.9, 0.0] }));
  add('pocket2', ext(BSTANCE, { spine: [0.22, -0.05, 0], head: [0.2, 0.2, 0], O: [0.23, 0.82, -0.01] }));
  prev = L.bHold;
  add('spin', ext(BSTANCE, { spine: [0.15, -0.1, 0], head: [0.3, 0.1, 0], R: { p: [-0.12, 1.35, 0.62], d: [0.1, 0.8, 0.6] }, O: [0.12, 0.92, 0.38] }));
  prev = L.bHold;
  add('brow1', ext(BSTANCE, { spine: [0.1, -0.1, 0], head: [0.3, 0.2, 0], R: { w: [0.06, 1.66, 0.2], d: [-0.4, 0.6, 0.7] }, O: [0.12, 0.9, 0.35] }));
  add('brow2', ext(BSTANCE, { spine: [0.1, -0.1, 0], head: [0.3, 0.2, 0], R: { w: [-0.16, 1.66, 0.18], d: [-0.6, 0.6, 0.5] }, O: [0.12, 0.9, 0.35] }));
  add('sleeve1', ext(BSTANCE, { spine: [0.15, -0.15, 0], head: [0.25, -0.4, 0], R: { p: [-0.45, 0.55, 0.3], d: [-0.2, -0.75, 0.6] }, O: [-0.25, 1.3, 0.1] }));
  add('sleeve2', ext(BSTANCE, { spine: [0.15, -0.15, 0], head: [0.25, -0.4, 0], R: { p: [-0.45, 0.55, 0.3], d: [-0.2, -0.75, 0.6] }, O: [-0.27, 1.22, 0.08] }));
  // stance and toss
  prev = L.bHold;
  var SET = { hips: -0.95, spine: [0.05, -0.15, 0], head: [0.05, 0.9, 0], L: { k: 0.25, w: 0.22, fL: 0.08, fR: -0.04 },
    R: { p: [-0.02, 1.12, 0.85], d: [0.15, 0.25, 0.95], n: [1, 0, 0] }, O: [0.02, 1.07, 0.62] };
  add('setup', SET);
  add('rockBack', ext(SET, { spine: [-0.08, -0.2, 0], L: { k: 0.12, w: 0.22, fL: 0.1, fR: -0.04 }, O: [0.02, 1.1, 0.58] }));
  add('rockFwd', ext(SET, { spine: [0.32, -0.12, 0], L: { k: 0.55, w: 0.22, fL: 0.1, fR: -0.04 }, O: [0.04, 1.0, 0.66] }));
  prev = L.setup;
  add('down', ext(SET, { spine: [-0.06, -0.15, 0], L: { k: 0.2, w: 0.22, fL: 0.08, fR: -0.04 }, R: { p: [-0.25, 0.55, 0.55], d: [-0.05, -0.6, 0.8] }, O: [0.12, 0.95, 0.42] }));
  var K = {
    flat: { rel: [0.15, 1.93, 0.32], cz: 0 },
    slice: { rel: [0.02, 1.93, 0.32], cz: 0 },
    kick: { rel: [0.06, 1.93, 0.12], cz: 0 }
  };
  SK.SERVE_KINDS.forEach(function (k) {
    prev = L.down;
    var kick = k === 'kick', slice = k === 'slice';
    add('release_' + k, { hips: -1.0, spine: [-0.1, -0.25, -0.1], head: [-0.45, 0.85, 0], L: { k: 0.45, w: 0.22, fL: 0.15, fR: -0.05 },
      R: { p: [-0.55, 1.25, -0.6], d: [-0.15, 0.35, -0.9] }, O: K[k].rel, ball: true });
    add('trophy_' + k, { hips: -1.0, spine: kick ? [-0.45, -0.3, 0.12] : [-0.25, -0.35, -0.12], head: [-0.6, 0.8, 0],
      L: { k: kick ? 1.3 : 1.05, w: 0.22, fL: 0.2, fR: -0.05 },
      R: { w: [-0.42, 1.5, -0.28], p: [-0.38, 2.04, -0.17], d: [0.05, 0.95, 0.2] }, O: [K[k].rel[0] + 0.05, 1.9, K[k].rel[2] + 0.05] });
    add('drop_' + k, { hips: -0.75, spine: kick ? [-0.4, -0.55, -0.05] : [-0.2, -0.6, -0.2], head: [-0.6, 0.6, 0],
      L: { k: 0.45, w: 0.2, fL: 0.15, fR: -0.05 }, lift: 0.05,
      R: { p: [-0.35, 0.95, -0.45], d: [0.05, -0.95, -0.25] }, O: [0.3, 1.45, 0.35] });
    add('contact_' + k, { hips: kick ? -0.55 : -0.4, spine: kick ? [-0.12, -0.1, -0.15] : slice ? [0.1, -0.1, -0.12] : [0.15, -0.05, -0.2],
      head: [-0.5, 0.2, 0], L: { k: 0.0, w: 0.1, fL: 0.08, fR: -0.12, toe: 0.55 }, lift: 0.14,
      R: SERVE_TARGET[k], O: [0.34, 1.25, 0.2] });
    add('pron_' + k, { hips: kick ? -0.3 : -0.1, spine: [0.45, kick ? 0.0 : 0.2, 0], head: [-0.1, 0, 0], L: { k: 0.1, w: 0.1, fL: 0.12, fR: -0.4, toe: 0.4 }, lift: 0.1,
      R: kick ? { p: [-0.35, 1.75, 0.9], d: [-0.35, -0.3, 0.9], n: [1, 0, 0.2] } : { p: [0.05, 1.75, 0.95], d: [0.25, -0.35, 0.9], n: [-1, 0, 0.2] }, O: [0.35, 1.15, 0.1] });
    add('land_' + k, { hips: kick ? 0.0 : 0.2, spine: [0.45, kick ? 0.1 : 0.4, 0], L: { kL: 0.7, fL: 0.25, kR: 0.9, fR: -0.7, w: 0.12 },
      R: kick ? { p: [-0.45, 0.7, 0.45], d: [-0.3, -0.85, 0.3] } : { p: [0.55, 0.6, 0.35], d: [0.3, -0.85, 0.3] }, O: [0.3, 1.05, 0.2] });
  });
  prev = L.land_flat;
  add('recover', ext(READY, { spine: [0.28, 0.1, 0] }));
  SERVE_LIB = L;
  L._contact = {};
  SK.SERVE_KINDS.forEach(function (k) { L._contact[k] = sweetOf(L['contact_' + k]); });
  return L;
}
// serve contact targets (right-handed, 1.80 m): flat in front, slice to the dominant side, kick over the head
var SERVE_TARGET = {
  flat: { p: [-0.15, 2.58, 0.42], d: [-0.05, 0.92, 0.38], n: [0, -0.38, 0.92] },
  slice: { p: [-0.4, 2.5, 0.36], d: [-0.25, 0.9, 0.32], n: [0.45, -0.25, 0.86] },
  kick: { p: [-0.02, 2.45, 0.08], d: [0.15, 0.97, 0.12], n: [0.35, -0.15, 0.92] }
};

// ------------------------------------------------------------------ public: geometry & timing
function scaleOf(profile) { return ((profile && profile.height) || RG.BASE_HEIGHT) / RG.BASE_HEIGHT; }
function handOf(profile) { return profile && profile.hand === 'L' ? 'L' : 'R'; }
SK.forehandSide = function (stroke) { return stroke.charAt(0) === 'f' || stroke === 'smash' || stroke === 'serve'; };

// Racket sweet spot at contact, character local frame. For the serve, kind = 'flat'|'slice'|'kick' (default flat).
SK.contact = function (stroke, profile, kind) {
  var c;
  if (stroke === 'serve') c = serveLib()._contact[SERVE_TARGET[kind] ? kind : 'flat'];
  else c = strokeTrack(variantKey(stroke, profile)).contact;
  var s = scaleOf(profile), m = handOf(profile) === 'L' ? -1 : 1;
  return { x: c[0] * s * m, y: c[1] * s, z: c[2] * s };
};
var TIMING = {
  fh: [0.62, 0.62], bh: [0.62, 0.62], fhSlice: [0.56, 0.5], bhSlice: [0.56, 0.5], fhVolley: [0.3, 0.32], bhVolley: [0.3, 0.32],
  smash: [0.72, 0.55], fhDrop: [0.52, 0.42], bhDrop: [0.52, 0.42], fhLob: [0.6, 0.62], bhLob: [0.6, 0.62],
  fhBlock: [0.3, 0.32], bhBlock: [0.3, 0.32], serve: [1.4, 0.85]
};
SK.timing = function (stroke) { var t = TIMING[stroke] || TIMING.fh; return { windup: t[0], follow: t[1] }; };

// How far from the body centre the sweet spot can meet the ball (with a step), and the contact
// height window. Scales with height; two-handers reach less, net players volley wider, quick
// movers stretch further.
SK.reach = function (stroke, profile) {
  var s = scaleOf(profile), st = profile && profile.style, two = !profile || profile.backhand !== 'one';
  var mv = profile && profile.ratings ? (profile.ratings.movement - 75) / 300 : 0;
  var lat = 1.2, low = 0.32, high = 1.75;
  switch (stroke) {
    case 'bh': lat = two ? 1.08 : 1.18; high = two ? 1.62 : 1.72; break;
    case 'fhSlice': case 'bhSlice': lat = 1.28; low = 0.16; high = 1.5; break;
    case 'fhVolley': case 'bhVolley': lat = 1.38; low = 0.12; high = 2.1; break;
    case 'smash': lat = 0.85; low = 1.9; high = 2.95; break;
    case 'fhDrop': case 'bhDrop': lat = 1.18; low = 0.2; high = 1.4; break;
    case 'fhLob': lat = 1.22; low = 0.22; high = 1.45; break;
    case 'bhLob': lat = two ? 1.1 : 1.2; low = 0.22; high = 1.4; break;
    case 'fhBlock': lat = 1.3; low = 0.3; high = 1.6; break;
    case 'bhBlock': lat = two ? 1.15 : 1.28; low = 0.3; high = 1.55; break;
    case 'serve': lat = 0.6; low = 2.3; high = 2.75; break;
  }
  if (/Volley/.test(stroke) && (st === 'serveVolley' || st === 'allCourt')) lat += 0.08;
  if (st === 'counterpuncher' && stroke !== 'smash' && stroke !== 'serve') lat += 0.06;
  return { lateral: (lat + mv) * s, low: low * s, high: high * s };
};

// ------------------------------------------------------------------ serve routine
var QUIRK_RX = [['glance', /glance/], ['pocket', /pocket|skirt/], ['spin', /spin/], ['brow', /brow|wipe/], ['sleeve', /sleeve/],
  ['rock', /rock/], ['lookUp', /look(s)? up|clock|sky/], ['pause', /pause/]];
function parseQuirk(text) {
  var q = String(text || '').toLowerCase(), found = [];
  QUIRK_RX.forEach(function (e) { var m = q.search(e[1]); if (m >= 0) found.push([m, e[0]]); });
  found.sort(function (a, b) { return a[0] - b[0]; });
  return { list: found.map(function (f) { return f[1]; }), quick: /quick|fast|rapid/.test(q), goes: /\bgoes\b|straight/.test(q) };
}
SK.quirks = function (profile) { return parseQuirk(profile && profile.serve && profile.serve.quirk); };

var ROUTINES = {};
function routineKey(profile, kind, nb) {
  return (profile && profile.id || 'anon') + '|' + (profile && profile.height || 1.8) + '|' + kind + '|' + nb + '|' + (profile && profile.serve ? profile.serve.tossHeight + profile.serve.quirk : '');
}
function buildRoutine(profile, kind, nb) {
  var lib = serveLib(), sv = (profile && profile.serve) || {}, q = parseQuirk(sv.quirk);
  var s = scaleOf(profile), H = (sv.tossHeight || 0.8) + (kind === 'kick' ? 0.05 : 0);
  var times = [], vecs = [], spin = 0;
  function key(t, name, extraSpin) {
    var v = lib[name];
    if (spin || extraSpin) { v = new Float64Array(v); v[ix('racket', 1)] += spin + (extraSpin || 0); }
    if (times.length && t <= times[times.length - 1] + 1e-4) t = times[times.length - 1] + 0.02;
    times.push(t); vecs.push(v);
    return t;
  }
  var d = q.quick ? 0.13 : 0.16, u = q.quick ? 0.2 : 0.26, p = q.quick ? 0.05 : 0.2;
  var bounces = [], flights = [], r = 0.45, t, i;
  key(0, 'bHold');
  for (i = 0; i < nb; i++) {
    if (i === 0) key(r - 0.14, 'bHold');
    key(r, 'bDown');
    var c = r + d + u;
    bounces.push(r + d); flights.push([r, r + d, c]);
    key(c, 'bCatch');
    if (p >= 0.12 && i < nb - 1) key(c + p * 0.6, 'bHold');
    r = c + p;
  }
  t = (nb ? flights[nb - 1][2] : 0.3) + 0.25;
  key(t, 'bHold');
  q.list.forEach(function (name) {
    if (name === 'glance') { key(t + 0.25, 'glance'); key(t + 0.7, 'glance'); t = key(t + 0.95, 'bHold'); }
    else if (name === 'lookUp') { key(t + 0.3, 'lookUp'); key(t + 0.85, 'lookUp'); t = key(t + 1.15, 'bHold'); }
    else if (name === 'pocket') { key(t + 0.25, 'pocket1'); key(t + 0.38, 'pocket2'); key(t + 0.5, 'pocket1'); key(t + 0.62, 'pocket2'); t = key(t + 0.9, 'bHold'); }
    else if (name === 'spin') { key(t + 0.25, 'spin'); key(t + 0.42, 'spin', Math.PI); key(t + 0.58, 'spin', 2 * Math.PI); spin += 2 * Math.PI; t = key(t + 0.9, 'bHold'); }
    else if (name === 'brow') { key(t + 0.3, 'brow1'); key(t + 0.55, 'brow2'); t = key(t + 0.95, 'bHold'); }
    else if (name === 'sleeve') { key(t + 0.25, 'sleeve1'); key(t + 0.38, 'sleeve2'); key(t + 0.5, 'sleeve1'); t = key(t + 0.78, 'bHold'); }
    else if (name === 'pause') { t = key(t + 0.8, 'bHold'); }
  });
  var setupDur = q.goes ? 0.32 : 0.5;
  t = key(t + setupDur, 'setup');
  if (q.list.indexOf('rock') >= 0) { key(t + 0.22, 'rockBack'); key(t + 0.45, 'rockFwd'); key(t + 0.65, 'rockBack'); t = key(t + 0.8, 'setup'); }
  var tossStart = key(t + (q.goes ? 0.05 : 0.22), 'setup');
  key(tossStart + 0.2, 'down');
  var release = key(tossStart + 0.45, 'release_' + kind);
  // ballistic toss: release (palm) -> apex (contact + H) -> contact
  fk(lib['release_' + kind], 'R');
  var rel = palmL(new Float64Array(3)), cb = lib._contact[kind];
  var Pr = [rel[0] * s, rel[1] * s, rel[2] * s], C = [cb[0] * s, cb[1] * s, cb[2] * s];
  var apex = C[1] + H, tr = Math.sqrt(2 * Math.max(0.05, apex - Pr[1]) / G), tf = Math.sqrt(2 * H / G);
  var contact = release + tr + tf;
  var trophy = key(release + tr * 0.85, 'trophy_' + kind);
  key(contact - 0.13, 'drop_' + kind);
  key(contact, 'contact_' + kind);
  key(contact + 0.1, 'pron_' + kind);
  key(contact + 0.34, 'land_' + kind);
  var end = key(contact + 0.85, 'recover');
  var track = makeTrack(times, vecs);
  // sample the ball in the off hand from 0 to release (base frame, right-handed)
  var N = Math.max(2, Math.ceil(release * 60) + 1), dt = release / (N - 1), palm = new Float32Array(N * 3), V = new Float64Array(NV), tmp = new Float64Array(3);
  for (i = 0; i < N; i++) { evalTrack(track, i * dt, V); fk(V, 'R'); palmL(tmp); palm[i * 3] = tmp[0]; palm[i * 3 + 1] = tmp[1]; palm[i * 3 + 2] = tmp[2]; }
  var vy = Math.sqrt(2 * G * Math.max(0.05, apex - Pr[1]));
  var drift = 0.5 + (profile && profile.style === 'serveVolley' ? 0.45 : profile && profile.tactics ? profile.tactics.netRush * 0.4 : 0) + (kind === 'kick' ? 0.1 : 0);
  return {
    kind: kind, s: s, track: track, bounces: bounces, flights: flights, tossStart: tossStart, release: release, trophy: trophy, contact: contact, end: end,
    H: H, Pr: Pr, C: C, vy: vy, apex: apex, palm: palm, pdt: dt, pn: N, drift: drift * s, quirks: q.list.slice()
  };
}
function getRoutine(profile, kind, nb) {
  kind = SERVE_TARGET[kind] ? kind : 'flat';
  if (nb == null || !(nb >= 0)) nb = profile && profile.serve && profile.serve.bounces != null ? profile.serve.bounces : 3;
  nb = Math.max(0, Math.min(12, nb | 0));
  var k = routineKey(profile, kind, nb);
  return ROUTINES[k] || (ROUTINES[k] = buildRoutine(profile, kind, nb));
}
// serveRoutine(profile, kind, bounces?) -> times in seconds since the routine began
SK.serveRoutine = function (profile, kind, bounces) {
  var R = getRoutine(profile, kind, bounces);
  return { bounces: R.bounces.slice(), tossStart: R.tossStart, release: R.release, trophy: R.trophy, contact: R.contact, end: R.end,
    tossHeight: R.H, kind: R.kind, quirks: R.quirks.slice(), _r: R };
};
function internal(profile, routine) {
  if (routine && routine._r) return routine._r;
  return getRoutine(profile, routine && routine.kind, routine && routine.bounces ? routine.bounces.length : null);
}
// Ball position (character local frame) during the routine; null after contact.
SK.tossBall = function (profile, t, routine) {
  var R = internal(profile, routine), m = handOf(profile) === 'L' ? -1 : 1, s = R.s;
  if (t > R.contact + 1e-9) return null;
  if (t >= R.contact - 1e-9) return { x: R.C[0] * m, y: R.C[1], z: R.C[2] };
  if (t >= R.release) {
    var tau = t - R.release, k = tau / (R.contact - R.release);
    return { x: U.lerp(R.Pr[0], R.C[0], k) * m, y: R.Pr[1] + R.vy * tau - 0.5 * G * tau * tau, z: U.lerp(R.Pr[2], R.C[2], k) };
  }
  for (var i = 0; i < R.flights.length; i++) {
    var f = R.flights[i];
    if (t >= f[0] && t < f[2]) {
      var a = palmAt(R, f[0]), b = palmAt(R, f[2]), gx = (a[0] + b[0]) / 2, gz = (a[2] + b[2]) / 2, y, x, z;
      if (t < f[1]) { var kd = (t - f[0]) / (f[1] - f[0]); y = a[1] - (a[1] - BALL_R) * (0.5 * kd + 0.5 * kd * kd); x = U.lerp(a[0], gx, kd); z = U.lerp(a[2], gz, kd); }
      else { var ku = (t - f[1]) / (f[2] - f[1]); y = BALL_R + (b[1] - BALL_R) * (1 - (1 - ku) * (1 - ku)); x = U.lerp(gx, b[0], ku); z = U.lerp(gz, b[2], ku); }
      return { x: x * m * s, y: y * s, z: z * s };
    }
  }
  var pp = palmAt(R, Math.max(0, t));
  return { x: pp[0] * m * s, y: pp[1] * s, z: pp[2] * s };
};
var PA = [0, 0, 0];
function palmAt(R, t) {   // base frame
  var f = U.clamp(t / R.pdt, 0, R.pn - 1), i = Math.min(R.pn - 2, Math.floor(f)), k = f - i, P = R.palm;
  PA[0] = P[i * 3] + (P[i * 3 + 3] - P[i * 3]) * k; PA[1] = P[i * 3 + 1] + (P[i * 3 + 4] - P[i * 3 + 1]) * k; PA[2] = P[i * 3 + 2] + (P[i * 3 + 5] - P[i * 3 + 2]) * k;
  return [PA[0], PA[1], PA[2]];
}
function heldAt(R, t) {
  if (t >= R.release) return false;
  for (var i = 0; i < R.flights.length; i++) if (t >= R.flights[i][0] && t < R.flights[i][2]) return false;
  return true;
}
// Forward step into the court after the serve (local +Z metres), so the landing is inside the baseline.
SK.serveDrift = function (profile, t, routine) {
  var R = internal(profile, routine);
  return R.drift * U.smoothstep(R.contact, R.contact + 0.45, t);
};

// ------------------------------------------------------------------ pose()
var OUT = {}, VB = new Float64Array(NV);
function outFor(profile) {
  var k = (profile && profile.id) || 'anon';
  return OUT[k] || (OUT[k] = { y: 0, joints: {}, ballInHand: false });
}
SK.pose = function (anim, profile) {
  if (!anim) return null;
  var name = anim.name, t = anim.t || 0, s = scaleOf(profile), hand = handOf(profile), out;
  if (name === 'stroke') {
    var tr = strokeTrack(variantKey(anim.stroke || 'fh', profile));
    evalTrack(tr, t, VB);
    out = toPose(VB, outFor(profile), hand, s); out.ballInHand = false;
    return out;
  }
  if (name === 'serve') {
    var R = getRoutine(profile, anim.serveKind, anim.bounces);
    evalTrack(R.track, t, VB);
    out = toPose(VB, outFor(profile), hand, s); out.ballInHand = heldAt(R, t);
    return out;
  }
  if (name === 'ready') {
    VB.set(readyVec());
    var w = Math.sin(t * 7.0);   // light weight shifting on the toes
    VB[0] += 0.012 * (0.5 + 0.5 * Math.sin(t * 9.0));
    VB[ix('spine', 1)] += 0.04 * w; VB[ix('hips', 1)] += 0.03 * w;
    out = toPose(VB, outFor(profile), hand, s); out.ballInHand = false;
    return out;
  }
  if (name === 'split') {
    evalTrack(splitTrack(), t, VB);
    out = toPose(VB, outFor(profile), hand, s); out.ballInHand = false;
    return out;
  }
  return null;
};

// ------------------------------------------------------------------ diagnostics (tests)
SK.diag = function () {
  SK.STROKES.forEach(function (st) { if (st !== 'serve') { strokeTrack(variantKey(st, { backhand: 'one' })); strokeTrack(variantKey(st, { backhand: 'two' })); } });
  serveLib(); splitTrack();
  return DIAG.slice();
};

SK.init = function () { /* everything is built lazily on first use */ };
// Visual mode: build every keyframe track during boot so the first serve/stroke doesn't hitch.
SK.initVisual = function () { SK.diag(); };
