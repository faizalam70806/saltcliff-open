// rally.js — SC.rally: the point / rally AI (headless, order 20). ARCHITECTURE.md §9.
// Writes: SC.rally; SC.state.live.players[*] / .point while driver === 'rally', SC.state.live.ball
// (through SC.ball physics). Never touches the score.
//
// A Point is a small state machine stepped in real physics time:
//   setup (walk to the spots, short pause) -> routine (serve routine, ball in hand) -> flight (serve
//   and rally, ball physics from SC.ball.step) -> between (fault / let: pause, then routine again)
//   -> dead (~1 s of dead ball) -> done.
// Fast mode (ctx.fast, the sim) skips walking, routines and dead time; ball physics stays exact.
//
// Shots: every shot is aimed with SC.ball.solve from the real contact point, then an execution
// error (launch elevation / azimuth / speed scatter) is applied, scaled by the shot's difficulty
// (incoming pace/spin/height, running, stretch, pressure, ratings, chosen pace). Faults, nets, longs
// and wides therefore come from physics, not from dice on outcomes.
// Movement: the receiver predicts the flight with SC.ball.simulate, picks a contact point it can
// reach (acceleration/top speed from the movement rating, reaction after the split step) and is
// struck there when the ball crosses that contact plane; out of reach -> winner / ace.
// Every calibration constant lives in SC.rally.tune.

var RA = SC.module('rally', { headless: true, order: 20 });
var U = SC.util, L = SC.layout, CT = L.COURT;

RA.tune = {
  // integration / pacing (visual mode only for the walking & pauses)
  subStep: 1 / 240, subStepFast: 1 / 120,
  walkSpeed: 1.6, jogSpeed: 3.4, jogBeyond: 5, setupPause: 0.7, setupMax: 14, betweenServes: 1.7, letPause: 1.5, deadTime: 1.1,
  // movement (m/s, m/s²): vmax/acc = base + rating * movement/100; brake = acc * brakeMul
  vmaxBase: 4.0, vmaxRating: 2.0, accBase: 5, accRating: 4, brakeMul: 2.2,
  reactBase: 0.3, reactRating: 0.1,        // reaction after the opponent's contact (s)
  returnReactBase: 0.14, retReactPace: 0.2, retReactSurf: 0.04, retReactKmh: 150, returnReactRating: 0.08,
  setTime: 0.04,                             // time to be set before contact (planning)
  snap: 0.32,                                // residual (m) absorbed without stretching
  lungeExtra: 0.3,                           // beyond strokes.reach().lateral = miss
  leaveMargin: 0.12,                         // predicted out by more than this -> leave it
  minContactZ: 1.0,                          // never strike closer than this to the net
  idealH: 0.95, wBack: 0.9, wEarly: 0.35, wRun: 0.12, volleyBonus: 2.5, fhBiasBase: 0.15, fhBias: 0.5,
  highExtra: 0.4, volLow: 0.25, volHigh: 2.05, smashY: 2.05,
  netZone: 6.5, netZ: 2.9, netModeZ: 7.5, svSplitZ: 6.6,
  bisect: 0.38, rcvXScale: 1.0, rcvDepthPace: 0.5,                              // recovery x = target x * bisect
  // serve
  serveSpeedJitter: 0.02, kickSpeed: 0.8, sliceSpeed: 0.9, secondSpeedLo: 0.78, secondSpeedHi: 0.86,
  serveTop: { flat: 45, slice: 120, kick: 330 }, serveSide: { flat: 0, slice: 100, kick: -60 },
  serveDepth1: [0.65, 0.35], serveDepth2: [1.35, 1.0],   // inside the service line [safe, aggressive]
  serveWidth1: [0.6, 0.35], serveWidth2: [1.0, 0.75],    // inside the side / centre line
  sErrEl: 0.0122, sErrAz: 0.022, sErrSpd: 0.02, sSkillA: 1.75, sSkillB: 0.9, sPow: 1.2, secondNerves: 1.62,
  servePlaceA: 1.4, servePlaceB: 0.6, footFault: 0.0015, maxLets: 5,
  svChance: 1.0, svSecond: 0.45,             // serve-and-volley chance = netRush² * svChance (second: * svSecond)
  // rally shot choice
  paceBase: 25, pacePower: 14,               // max groundstroke pace m/s = base + power * rating
  topBase: 110, topSpin: 260, sliceSpin: 130,
  deepSafe: 2.8, deepAggr: 1.3, sideSafe: 1.5, sideAggr: 0.55,
  shortZ: 9.2, defStretch: 0.55, blockVin: 34, lobVsNet: 1.4, dropMul: 1.0, approachMul: 0.75,
  adviceAggr: 0.6, adviceNet: 0.6, adviceDrop: 0.25, adviceLob: 0.25,
  paceAggr: 0.16, paceNet: 0.1,             // surface pace (−1 slow .. +1 fast) tactical shifts
  // execution error (radians / fraction)
  errEl: 0.011, errAz: 0.02, errSpd: 0.025, skillA: 1.6, skillB: 0.8,
  dVin: 0.35, vinRef: 18, dSpin: 0.25, dLow: 0.5, dHigh: 0.3, dStretch: 1.4, dRun: 0.3, dServe: 2.3, serveRef: 30, dPace: 0.6,
  catD: { drive: 0, attack: 0.15, pass: 0.25, slice: 0.05, block: 0.05, lob: 0.15, drop: 0.5, volley: 0.1, smash: 0.1 },
  pressureErr: 0.4, windErr: 0.15, mishit: 0.04,
  forcedD: 0.5, backMul: 1.6,                              // external difficulty above which an error is "forced"
  refineIters: 3, refineItersFast: 3, fastAim: false, refineTol: 0.12,
  // line calls
  callNoise: 0.003, closeMargin: 0.1,
  // crowd
  oohEvery: 4, oohFrom: 9
};

RA.aim = [null, null];
RA.dbg = {};   // debug counters (tests only)
RA.setAim = function (slot, pt) { RA.aim[slot] = pt ? { x: +pt.x || 0, z: +pt.z || 0 } : null; };

// Challenge heuristic: players challenge close calls that cost them the point, more on big points,
// fewer when few challenges are left. Deterministic per match point (no shared RNG consumed).
RA.wantsChallenge = function (cc, slot, match) {
  if (!cc || cc.challenger !== slot) return false;
  var left = match && match.challenges ? match.challenges[slot] : 1;
  if (left <= 0) return false;
  var am = Math.abs(cc.margin);
  if (am > 0.12 && cc.called === cc.truth) return false;
  var p = cc.called !== cc.truth ? 0.8 : 0.45 * Math.exp(-am / 0.025);
  var pr = 0.15;
  try { if (match && match.score) pr = SC.scoring.pressure(match.score); } catch (e) { pr = 0.15; }
  p *= 0.7 + 0.8 * pr;
  if (left === 1 && pr < 0.5) p *= 0.5;
  var R = SC.rng.create((match ? match.seed + ':' + match.pointIndex : 'x') + ':ch' + slot + ':' + Math.round(cc.margin * 1e4));
  return R.chance(Math.min(0.95, p));
};

RA.createPoint = function (ctx) { return new Point(ctx || {}); };
RA.warmup = function (ctx) {
  var c = Object.assign({}, ctx || {}, { warmup: true });
  var p = new Point(c);
  p.stop = function () { p.finish(); };
  return p;
};

// ------------------------------------------------------------------ helpers
function r01(v) { return (v == null ? 70 : v) / 100; }
function sgn(v) { return v < 0 ? -1 : 1; }
function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
function hyp(x, z) { return Math.sqrt(x * x + z * z); }
function surfacePace(surface) {
  var sp = SC.ball.surfaceParams && SC.ball.surfaceParams[surface];
  if (!sp) return 0;
  return U.clamp((100 * (1 - sp.mu) + 150 * (0.81 - sp.e) - 40) / 20, -1, 1);   // grass ≈ +0.9, clay ≈ −0.8
}
var STYLE = {
  bigServer:      { top: 0.85, base: 0.9, ret: 1.1, flat: 0.6 },
  counterpuncher: { top: 1.1, base: 1.6, ret: 1.8, flat: 0 },
  shotMaker:      { top: 0.95, base: 0.8, ret: 1.0, flat: 0 },
  clayGrinder:    { top: 1.25, base: 1.8, ret: 2.0, flat: -0.2 },
  serveVolley:    { top: 0.8, base: 0.8, ret: 0.9, flat: 0 },
  allCourt:       { top: 1.0, base: 1.1, ret: 1.3, flat: 0 }
};
function playerParams(prof, adv, pace) {
  var K = RA.tune, R = prof.ratings || {}, T = prof.tactics || {}, S = STYLE[prof.style] || STYLE.allCourt;
  adv = adv || {};
  var mv = r01(R.movement);
  return {
    prof: prof, style: S,
    vmax: K.vmaxBase + K.vmaxRating * mv, acc: K.accBase + K.accRating * mv,
    react: K.reactBase - K.reactRating * mv,
    retReact: K.returnReactBase - K.returnReactRating * r01(R.return),
    aggr: U.clamp(num(T.aggression, 0.5) + (num(adv.aggression, 0.5) - 0.5) * K.adviceAggr + K.paceAggr * pace, 0.05, 0.95),
    serveAggr: U.clamp(num(T.aggression, 0.5) + (num(adv.aggression, 0.5) - 0.5) * K.adviceAggr, 0.05, 0.95),
    netRush: U.clamp(num(T.netRush, 0.2) + num(adv.rushNet, 0) * K.adviceNet + K.paceNet * pace, 0, 0.95),
    drop: U.clamp(num(T.dropShot, 0.08) + num(adv.dropShot, 0) * K.adviceDrop, 0, 0.6),
    lob: U.clamp(num(T.lob, 0.06) + num(adv.lob, 0) * K.adviceLob, 0, 0.6),
    slice: num(T.slice, 0.15),
    top: (K.topBase + K.topSpin * r01(R.spin)) * S.top,
    power: r01(R.power), touch: r01(R.touch), mental: r01(R.mental),
    baseDepth: S.base - 0.3 * pace - 0.4 * (num(T.aggression, 0.5) - 0.5),
    serveTarget: adv.serveTarget || 'auto'
  };
}
// time to cover d metres from rest (accelerate, cruise); planning estimate
function moveTime(d, pp) {
  if (d <= 0) return 0;
  var a = pp.acc, v = pp.vmax, dAcc = v * v / (2 * a);
  return d < dAcc ? Math.sqrt(2 * d / a) : v / (2 * a) + d / v;
}
// rotate a launch velocity by elevation / azimuth errors and scale its speed
function perturb(v, del, daz, ds) {
  var h = hyp(v.x, v.z), sp = U.vlen(v) * (1 + ds);
  var el = Math.atan2(v.y, h) + del, az = Math.atan2(v.x, v.z) + daz, ce = Math.cos(el);
  return { x: sp * ce * Math.sin(az), y: sp * Math.sin(el), z: sp * ce * Math.cos(az) };
}
function halfRect(end) {   // singles half at `end` (the receiver's half), net edge open
  var hw = CT.halfWS;
  return end < 0 ? { x0: -hw, x1: hw, z0: -CT.halfL, z1: 0, netSide: 'z1' } : { x0: -hw, x1: hw, z0: 0, z1: CT.halfL, netSide: 'z0' };
}
function errKind(pos, rect) {
  var dx = Math.max(rect.x0 - pos.x, pos.x - rect.x1, 0);
  var dz = Math.max(rect.netSide === 'z0' ? 0 : rect.z0 - pos.z, rect.netSide === 'z1' ? 0 : pos.z - rect.z1, 0);
  return dz >= dx ? 'long' : 'wide';
}
var GROUND = { drive: 1, attack: 1, pass: 1, slice: 1, block: 1 };

// ------------------------------------------------------------------ Point
function Point(ctx) {
  var self = this, K = RA.tune;
  this.ctx = ctx; this.warm = !!ctx.warmup; this.fast = !!ctx.fast;
  var m = ctx.match || SC.state.match;
  this.match = m;
  this.rng = ctx.rng || (m && m.rng ? m.rng.fork(this.warm ? 'warmup' : 'p' + (m.pointIndex || 0)) : SC.rng.create('rally'));
  this.surface = ctx.surface || (m && m.surface) || 'hard';
  this.env = { surface: this.surface, wind: { x: 0, y: 0, z: 0 } };
  this.live = SC.state.live; this.ball = this.live.ball; this.lp = this.live.point;
  this.sv = ctx.server != null ? ctx.server : 0; this.rv = 1 - this.sv;
  var sEnd = ctx.serverEnd;
  if (sEnd == null) sEnd = m && m.score ? SC.scoring.endOf(m.score, this.sv) : -1;
  this.ends = []; this.ends[this.sv] = sEnd; this.ends[this.rv] = -sEnd;
  this.side = ctx.side || 'deuce';
  this.pressure = num(ctx.pressure, 0.15);
  this.noLet = !!ctx.noLet;
  var pace = surfacePace(this.surface), adv = ctx.advice || [];
  this.pace = pace;
  var profs = m && m.players ? m.players : [SC.data.roster[0], SC.data.roster[1]];
  this.pp = [0, 1].map(function (s) { return playerParams(profs[s], adv[s], pace); });
  this.serveNumber = ctx.serveNumber || 1;
  this.done = false; this.ended = false; this.t = 0; this.phase = 'setup';
  this.st = null; this.shot = null; this.shotIndex = 0; this.plan = null; this.lets = 0;
  this.ai = [0, 1].map(function () { return { goal: null, moveAt: 0, urgency: 1, net: false, approach: false, pending: null, lockUntil: -1, runDist: 0, faceYaw: null, walk: false }; });
  // contact offsets (world, facing the net) and reach for every stroke, per slot
  this.offs = [{}, {}]; this.reach = [{}, {}];
  [0, 1].forEach(function (s) {
    var yaw = L.netYaw(self.ends[s]);
    SC.strokes.STROKES.forEach(function (k) {
      if (k === 'serve') return;
      self.offs[s][k] = U.rotYaw(SC.strokes.contact(k, self.pp[s].prof), yaw);
      self.reach[s][k] = SC.strokes.reach(k, self.pp[s].prof);
    });
  });
  this.result = {
    winner: null, server: this.sv, serveNumber: this.serveNumber, firstServeIn: false, secondServeIn: null,
    ace: false, serviceWinner: false, doubleFault: false, serveKind: 'flat', serveTarget: 'T', firstServeKmh: 0, secondServeKmh: 0,
    shots: 0, type: null, endingStroke: null, endingBy: null, error: null, netApproach: [false, false], placements: [],
    lets: 0, duration: 0, closeCall: null
  };
  if (this.warm) this.result = null;
  var P = this.live.players;
  P.forEach(function (p) { p.driver = 'rally'; p.visible = true; if (!p.vel) p.vel = U.v3(); p.vel.x = p.vel.y = p.vel.z = 0; p.pos.y = 0; });
  var lp = this.lp;
  lp.active = true; lp.server = this.sv; lp.receiver = this.rv; lp.serveNumber = this.serveNumber; lp.shotIndex = 0;
  this.ball.inPlay = false; this.ball.held = null; this.ball.shotIndex = 0;
  if (this.warm) { this.feeder = this.sv; this.spots = this.warmSpots(); }
  else this.spots = this.serveSpots();
  if (this.fast) {
    [0, 1].forEach(function (s) { self.place(s, self.spots[s]); });
    if (this.warm) this.setPhase('feed'); else this.startServe();
  } else this.beginSetup(K.setupPause, K.setupMax);
}
RA.Point = Point;
var PP = Point.prototype;

PP.prof = function (s) { return this.pp[s].prof; };
PP.emit = function (n, p) { SC.bus.emit(n, p); };
PP.setPhase = function (ph) { this.phase = ph; this.phaseT = 0; this.lp.phase = ph; };
PP.place = function (s, spot) {
  var p = this.live.players[s];
  p.pos.x = spot.x; p.pos.z = spot.z; p.pos.y = 0; p.vel.x = p.vel.z = 0;
  p.facing = L.netYaw(this.ends[s]); this.anim(s, 'ready');
};
PP.anim = function (s, name, extra) {
  var p = this.live.players[s];
  if (p.anim && p.anim.name === name && !(extra && extra.force)) {
    if (extra) for (var k in extra) if (k !== 'force') p.anim[k] = extra[k];
    return;
  }
  var a = { name: name, t: 0 };
  if (extra) for (var k2 in extra) if (k2 !== 'force') a[k2] = extra[k2];
  p.anim = a;
};
PP.rcvDepth = function (first) {
  var pp = this.pp[this.rv], sp = this.pp[this.sv].prof.serve || {};
  var d = pp.style.ret + (num(sp.flatKmh, 190) - 190) / 40 * 0.7 - (first ? 0 : 0.9) - RA.tune.rcvDepthPace * this.pace;
  return U.clamp(d, 0.3, 3.5);
};
PP.serveSpots = function () {
  var s = [];
  s[this.sv] = L.serveSpot(this.ends[this.sv], this.side);
  s[this.rv] = L.receiveSpot(this.ends[this.rv], this.side, this.rcvDepth(this.serveNumber === 1));
  s[this.rv].x *= RA.tune.rcvXScale;   // shade toward the alley vs. the wide serve
  return s;
};
PP.warmSpots = function () {
  var s = [], self = this;
  [0, 1].forEach(function (k) { s[k] = { x: 0, y: 0, z: self.ends[k] * (CT.halfL + 0.8) }; });
  return s;
};

// ------------------------------------------------------------------ stepping
PP.step = function (dt) {
  if (this.done || !(dt > 0)) return;
  var K = RA.tune, sub = this.fast ? K.subStepFast : K.subStep;
  var n = Math.max(1, Math.ceil(dt / sub - 1e-9)), h = dt / n;
  for (var i = 0; i < n && !this.done; i++) this.tick(h);
};
PP.tick = function (h) {
  this.t += h; this.phaseT += h;
  var P = this.live.players;
  for (var s = 0; s < 2; s++) if (P[s].anim && typeof P[s].anim.t === 'number') P[s].anim.t += h;
  switch (this.phase) {
    case 'setup': this.tickSetup(h); break;
    case 'routine': this.tickRoutine(h); break;
    case 'flight': this.tickFlight(h); break;
    case 'between': this.tickBetween(h); break;
    case 'feed': this.tickFeed(h); break;
    case 'dead': this.tickDead(h); break;
    case 'between-warm': this.deadBall(h); this.movePlayers(h); if (this.phaseT > (this.fast ? 0 : 1.4)) this.setPhase('feed'); break;
  }
};

// ---- setup: walk to the spots (detour round the net post if changing ends), then a short pause
PP.beginSetup = function (pause, maxT) {
  var self = this, P = this.live.players;
  this.setPhase('setup'); this.setupPause = pause; this.setupMax = maxT; this.arrivedAt = -1;
  this.routes = [0, 1].map(function (s) {
    var from = P[s].pos, to = self.spots[s], r = [];
    if (from.z * to.z < 0 && Math.abs(from.z) > 0.3) { var x = 7.2; r.push({ x: x, z: sgn(from.z) * 1.0 }); r.push({ x: x, z: sgn(to.z) * 1.0 }); }
    r.push({ x: to.x, z: to.z });
    return r;
  });
};
PP.tickSetup = function (h) {
  var K = RA.tune, P = this.live.players, all = true;
  for (var s = 0; s < 2; s++) {
    var p = P[s], r = this.routes[s];
    if (!r.length) continue;
    var wp = r[0], dx = wp.x - p.pos.x, dz = wp.z - p.pos.z, d = hyp(dx, dz);
    var rest = d; for (var i = 1; i < r.length; i++) rest += U.dist2d(r[i - 1], r[i]);
    var spd = rest > K.jogBeyond ? K.jogSpeed : K.walkSpeed;
    if (this.phaseT > this.setupMax * 0.6) spd *= 2.5;
    var mv = Math.min(d, spd * h);
    if (d > 1e-4) {
      p.pos.x += dx / d * mv; p.pos.z += dz / d * mv; p.vel.x = dx / d * spd; p.vel.z = dz / d * spd;
      p.facing = U.dampAngle(p.facing, Math.atan2(dx, dz), 10, h);
      if (spd > K.walkSpeed + 0.1) this.anim(s, 'run', { speed: spd }); else this.anim(s, 'walk');
    }
    if (d - mv < 1e-3) { r.shift(); if (!r.length) { p.vel.x = p.vel.z = 0; this.anim(s, 'ready'); } }
    if (r.length) all = false;
  }
  for (var k = 0; k < 2; k++) if (!this.routes[k].length) P[k].facing = U.dampAngle(P[k].facing, this.faceYaw(k), 8, h);
  if (all && this.arrivedAt < 0) this.arrivedAt = this.phaseT;
  if ((all && this.phaseT - this.arrivedAt >= this.setupPause) || this.phaseT > this.setupMax) {
    for (var q = 0; q < 2; q++) { if (this.routes[q].length) this.place(q, this.spots[q]); P[q].facing = this.faceYaw(q); }
    if (this.warm) this.setPhase('feed'); else this.startServe();
  }
};
PP.faceYaw = function (s) {
  if (!this.warm && s === this.sv && this.phase !== 'flight') {
    var box = L.serviceBox(this.ends[this.rv], this.side), p = this.live.players[s].pos;
    var y = U.yawTo(p, { x: (box.x0 + box.x1) / 2, z: (box.z0 + box.z1) / 2 }), n = L.netYaw(this.ends[s]);
    return n + U.clamp(U.wrapAngle(y - n), -0.35, 0.35);
  }
  return L.netYaw(this.ends[s]);
};

// ------------------------------------------------------------------ serve
PP.decideServe = function () {
  var K = RA.tune, rng = this.rng, pp = this.pp[this.sv], prof = pp.prof, sp = prof.serve || {}, first = this.serveNumber === 1;
  var lefty = prof.hand === 'L', kickT = num(sp.kick, 0.4), aggr = pp.serveAggr, big = this.pressure >= 0.5;
  var kind = first
    ? rng.weighted(['flat', 'slice', 'kick'], [0.5 + 0.5 * aggr - 0.3 * kickT + pp.style.flat, 0.3 + (lefty ? 0.25 : 0) + pp.slice, 0.08 + 0.35 * kickT])
    : rng.weighted(['flat', 'slice', 'kick'], [0.05 + 0.1 * aggr, 0.3 + (lefty ? 0.2 : 0), 0.35 + kickT]);
  var target, st = pp.serveTarget, rcvRight = true;
  var user = RA.aim[this.sv];
  var box = L.serviceBox(this.ends[this.rv], this.side), bs = box.x0 >= 0 ? 1 : -1;
  if (st && st !== 'auto' && rng.chance(0.85)) target = st;
  else {
    var wT = 0.42, wW = 0.36, wB = first ? 0.22 : 0.4;
    if (kind === 'slice') wW += 0.25;
    if (kind === 'kick' && !first) wW += 0.1;
    if (lefty && this.side === 'ad') wW += 0.25;
    if (prof.style === 'bigServer' && first) { wT += 0.3; wB *= 0.4; }
    if (big) { wB *= 0.8; }
    target = rng.weighted(['T', 'wide', 'body'], [wT, wW, wB]);
  }
  void rcvRight;
  var dm = U.lerp(first ? K.serveDepth1[0] : K.serveDepth2[0], first ? K.serveDepth1[1] : K.serveDepth2[1], aggr);
  var wm = U.lerp(first ? K.serveWidth1[0] : K.serveWidth2[0], first ? K.serveWidth1[1] : K.serveWidth2[1], aggr);
  wm *= K.servePlaceA - K.servePlaceB * r01(prof.ratings.serve);   // great servers paint the lines
  var tz = this.ends[this.rv] * (CT.serviceZ - dm), tx;
  if (target === 'T') tx = bs * wm;
  else if (target === 'wide') tx = bs * (CT.halfWS - wm);
  else tx = bs * 2.1;
  if (user && user.x >= box.x0 - 0.2 && user.x <= box.x1 + 0.2 && user.z >= box.z0 - 0.2 && user.z <= box.z1 + 0.2) {
    tx = U.clamp(user.x, box.x0 + 0.1, box.x1 - 0.1); tz = U.clamp(user.z, box.z0 + 0.1, box.z1 - 0.1);
    target = Math.abs(tx) < 1.4 ? 'T' : Math.abs(tx) > 2.8 ? 'wide' : 'body';
    RA.aim[this.sv] = null;
  }
  var vmax = num(sp.flatKmh, 185) / 3.6;
  var kf = kind === 'kick' ? K.kickSpeed : kind === 'slice' ? K.sliceSpeed : 1;
  var speed = vmax * kf * (first ? 1 : rng.float(K.secondSpeedLo, K.secondSpeedHi)) * (1 + 0.05 * (aggr - 0.5)) * (1 + rng.normal(0, K.serveSpeedJitter));
  if (!first && big) speed *= 0.97;
  var spinR = r01(prof.ratings.spin);
  var top = K.serveTop[kind] * (kind === 'kick' ? 0.7 + 0.6 * kickT : 0.8 + 0.4 * spinR);
  var side = K.serveSide[kind] * (lefty ? -1 : 1) * (0.8 + 0.4 * spinR);
  return { kind: kind, target: target, tx: tx, tz: tz, speed: speed, top: top, side: side, box: box, vmax: vmax,
    sv: !this.warm && rng.chance(pp.netRush * pp.netRush * K.svChance * (first ? 1 : K.svSecond)) };
};
PP.startServe = function () {
  var self = this, P = this.live.players, s = this.sv;
  this.sd = this.decideServe();
  this.routine = SC.strokes.serveRoutine(this.prof(s), this.sd.kind);
  this.rt = 0; this.bn = 0; this.tossed = false; this.trophy = false;
  this.plan = null; this.shot = null; this.shotIndex = 0; this.lp.shotIndex = 0;
  this.ai.forEach(function (a) { a.goal = null; a.pending = null; a.net = false; a.approach = false; a.lockUntil = -1; a.runDist = 0; });
  P[s].facing = this.faceYaw(s);
  P[this.rv].facing = this.faceYaw(this.rv);
  this.anim(this.rv, 'ready', { force: true });
  this.ball.held = s; this.ball.visible = true; this.ball.inPlay = false;
  this.lp.serveNumber = this.serveNumber;
  if (this.fast) { this.strike(); return; }
  this.setPhase('routine');
  this.anim(s, 'serve', { force: true, serveKind: this.sd.kind, bounces: this.routine.bounces.length });
  void self;
};
PP.tickRoutine = function (h) {
  var r = this.routine, s = this.sv, p = this.live.players[s], prof = this.prof(s);
  this.rt += h;
  p.anim.t = this.rt;
  while (this.bn < r.bounces.length && this.rt >= r.bounces[this.bn]) this.emit('serve:routine', { slot: s, phase: 'bounce', n: ++this.bn });
  if (!this.tossed && this.rt >= r.tossStart) { this.tossed = true; this.ball.held = null; this.emit('serve:routine', { slot: s, phase: 'toss', n: 1 }); }
  if (!this.trophy && this.rt >= r.trophy) { this.trophy = true; this.emit('serve:routine', { slot: s, phase: 'trophy', n: 1 }); }
  var off = this.rt < r.contact ? SC.strokes.tossBall(prof, this.rt, r) : null;
  if (off) {
    var w = U.rotYaw(off, p.facing);
    this.ball.pos.x = p.pos.x + w.x; this.ball.pos.y = off.y; this.ball.pos.z = p.pos.z + w.z;
    this.ball.vel.x = this.ball.vel.y = this.ball.vel.z = 0;
  }
  // receiver: ready, split step just before contact
  if (this.rt >= r.contact - 0.12 && this.live.players[this.rv].anim.name !== 'split') this.anim(this.rv, 'split');
  if (this.rt >= r.contact) this.strike();
};
PP.strike = function () {
  var K = RA.tune, rng = this.rng, s = this.sv, p = this.live.players[s], pp = this.pp[s], prof = pp.prof, d = this.sd;
  var first = this.serveNumber === 1;
  p.facing = this.faceYaw(s);
  var c = U.rotYaw(SC.strokes.contact('serve', prof, d.kind), p.facing);
  var from = { x: p.pos.x + c.x, y: c.y, z: p.pos.z + c.z };
  this.env.wind = this.windAt(from);
  var vel = this.aim(from, { x: d.tx, z: d.tz }, d.speed, d.top, d.side, { clear: first ? 0.25 : 0.6 });
  // execution error
  var wind = this.windSpeed();
  var m = (K.sSkillA - K.sSkillB * r01(prof.ratings.serve)) * Math.pow(Math.min(1.1, d.speed / d.vmax), K.sPow) *
    (1 + K.pressureErr * this.pressure * (1 - pp.mental) * 2) * (first ? 1 : K.secondNerves) * (1 + K.windErr * wind / 10);
  vel = perturb(vel, rng.normal(0, K.sErrEl * m), rng.normal(0, K.sErrAz * m), rng.normal(0, K.sErrSpd * m));
  var ff = !this.warm && rng.chance(K.footFault * (1 + this.pressure));
  this.launch(s, from, vel, d.top, d.side, { stroke: 'serve', kind: 'serve', isServe: true, rect: d.box, footFault: ff, Dext: 0, cat: 'serve' });
  var kmh = Math.round(U.vlen(vel) * 3.6);
  var r = this.result;
  if (first) r.firstServeKmh = kmh; else r.secondServeKmh = kmh;
  r.serveKind = d.kind; r.serveTarget = d.target; r.serveNumber = this.serveNumber;
  this.anim(s, 'serve', { force: true, serveKind: d.kind, bounces: this.routine.bounces.length });
  p.anim.t = this.routine.contact;
  this.driftYaw = p.facing; this.driftLast = this.drift(this.routine.contact);
  this.ai[s].lockUntil = this.t + Math.max(0.2, this.routine.end - this.routine.contact);
  this.emit('serve:struck', { slot: s, kind: d.kind, speedKmh: kmh, target: d.target, serveNumber: this.serveNumber });
  if (ff) this.emit('call', { kind: 'footfault', pos: { x: p.pos.x, y: 0, z: p.pos.z }, margin: 0, slot: s });
  // server: recover to the baseline or serve-and-volley
  var a = this.ai[s];
  a.moveAt = this.t + 0.15;
  if (d.sv && !ff) { a.net = true; a.approach = true; a.goal = { x: d.tx * 0.35, z: this.ends[s] * K.svSplitZ }; this.result.netApproach[s] = true; }
  else a.goal = { x: d.tx * K.bisect * 0.6, z: this.ends[s] * (CT.halfL + pp.baseDepth) };
  // receiver
  var ar = this.ai[this.rv];
  // faster serves are harder to read: the return reaction grows with pace
  ar.moveAt = this.t + this.pp[this.rv].retReact + K.retReactPace * Math.max(0, kmh - K.retReactKmh) / 40 + K.retReactSurf * Math.max(0, this.pace + 1.4); ar.runDist = 0;
  if (!ff) this.planFor(this.rv); else this.plan = null;
};
// Aim refinement: SC.ball.solve gets the trajectory close; a couple of Newton steps on launch
// elevation / azimuth, simulated with the same step as the live flight, put the landing on target
// (also compensates side-spin curve and wind). Returns the corrected launch velocity.
PP.landAt = function (from, vel, top, side) {
  var sim = SC.ball.simulate({ pos: U.vclone(from), vel: U.vclone(vel), spin: SC.ball.spinVector(vel, top, side) },
    { env: this.env, bounces: 1, maxT: 4, dt: this.fast ? RA.tune.subStepFast : RA.tune.subStep });
  if (sim.net && !sim.net.over) return null;
  return sim.bounces[0] ? sim.bounces[0].pos : null;
};
PP.refine = function (from, vel, top, side, target) {
  var K = RA.tune, dx = target.x - from.x, dz = target.z - from.z, d = hyp(dx, dz) || 1, hx = dx / d, hz = dz / d;
  var sp = U.vlen(vel), el = Math.atan2(vel.y, hyp(vel.x, vel.z)), az = Math.atan2(vel.x, vel.z);
  var prev = null, best = null, bestE = 1e9, iters = this.fast ? K.refineItersFast : K.refineIters;
  function mk(e, a) { var c = Math.cos(e); return { x: sp * c * Math.sin(a), y: sp * Math.sin(e), z: sp * c * Math.cos(a) }; }
  for (var it = 0; it < iters; it++) {
    var v = mk(el, az), b = this.landAt(from, v, top, side);
    if (!b) { el += 0.02; prev = null; continue; }
    var ex = b.x - target.x, ez = b.z - target.z, along = ex * hx + ez * hz, lat = ex * hz - ez * hx;
    var err = Math.abs(along) + Math.abs(lat);
    if (err < bestE) { bestE = err; best = v; }
    if (Math.abs(along) < 0.03 && Math.abs(lat) < 0.03) break;
    var range = hyp(b.x - from.x, b.z - from.z) || d;
    az -= Math.atan2(lat, range);
    var slope = prev && Math.abs(el - prev.el) > 1e-5 ? (along - prev.along) / (el - prev.el) : 0;
    prev = { el: el, along: along };
    if (Math.abs(slope) < 0.5) { el += along > 0 ? -0.01 : 0.01; continue; }
    el += U.clamp(-along / slope, -0.08, 0.08);
  }
  return best || vel;
};
// launch velocity that lands at target with the given pace/spin. Visual: SC.ball.solve + refine;
// fast (sim): ballistic guess + refine (same physics via SC.ball.simulate, ~4x cheaper than solve)
PP.aim = function (from, target, speed, top, side, opts) {
  var K = RA.tune, vel;
  opts = opts || {};
  if (!this.fast || !K.fastAim) {
    var sol = SC.ball.solve(from, target, { speed: speed, top: top, side: side, env: this.env, lob: !!opts.lob, clearance: opts.clear,
      dt: this.fast ? K.subStepFast : K.subStep });
    vel = sol.vel;
    if (typeof sol.err === 'number' && sol.err < K.refineTol && sol.ok !== false) return vel;
  } else {
    var dx = target.x - from.x, dz = target.z - from.z, d = hyp(dx, dz) || 1;
    // drag-free-ish guess, inflated for drag; lobs take the high branch
    var vh = speed * 0.72, tf = d / vh, el = Math.atan2(-from.y + 0.5 * 9.81 * tf * tf * (1 + top / 900), d);
    if (opts.lob) el = Math.max(el, 0.5);
    el = U.clamp(el, -0.4, 1.2);
    var c = Math.cos(el);
    vel = { x: speed * c * dx / d, y: speed * Math.sin(el), z: speed * c * dz / d };
  }
  return this.refine(from, vel, top, side, target);
};
// server's forward step into the court after contact (strokes.serveDrift; optional API)
PP.drift = function (t) {
  if (!SC.strokes.serveDrift || !this.routine) return null;
  var r = SC.strokes.serveDrift(this.prof(this.sv), t, this.routine);
  if (r == null) return null;
  var loc = typeof r === 'number' ? { x: 0, y: 0, z: r } : { x: num(r.x, 0), y: 0, z: num(r.z, 0) };
  var w = U.rotYaw(loc, this.driftYaw || 0);
  return { x: w.x, z: w.z };
};
PP.windSpeed = function () { var w = SC.weather && SC.weather.windNow; return w ? num(w.speed, 0) : 0; };

// ------------------------------------------------------------------ launch a shot (serve or stroke)
PP.launch = function (slot, from, vel, top, side, info) {
  this.st = { pos: U.vclone(from), vel: U.vclone(vel), spin: SC.ball.spinVector(vel, top, side) };
  this.shotIndex++;
  this.shot = {
    by: slot, index: this.shotIndex, stroke: info.stroke, kind: info.kind, cat: info.cat, isServe: !!info.isServe, rect: info.rect,
    footFault: !!info.footFault, Dext: info.Dext || 0, bounces: 0, netCord: false, t0: this.t, top: top, side: side,
    st0: { pos: U.vclone(from), vel: U.vclone(vel), spin: U.vclone(this.st.spin) }, first: null, speed: U.vlen(vel)
  };
  var b = this.ball;
  b.held = null; b.visible = true; b.inPlay = true; b.shotIndex = this.shotIndex; b.lastHitBy = slot;
  U.vcopy(b.pos, from); U.vcopy(b.vel, vel); U.vcopy(b.spin, this.st.spin); b.speedKmh = U.vlen(vel) * 3.6;
  this.lp.shotIndex = this.shotIndex;
  this.emit('ball:hit', { slot: slot, stroke: info.stroke, kind: info.kind, speed: U.vlen(vel), spin: { top: top, side: side }, pos: U.vclone(from), shotIndex: this.shotIndex });
  this.setPhase('flight');
  if (!this.warm && !this.ended && this.shotIndex >= RA.tune.oohFrom && (this.shotIndex - RA.tune.oohFrom) % RA.tune.oohEvery === 0) {
    this.emit('crowd:react', { kind: 'ooh', intensity: U.clamp(0.3 + 0.04 * this.shotIndex, 0, 1) });
  }
};

// ------------------------------------------------------------------ reception planning
PP.planFor = function (slot) {
  var K = RA.tune, a = this.ai[slot], e = this.ends[slot], pp = this.pp[slot], P = this.live.players[slot];
  this.env.wind = this.windAt(this.st.pos);
  var sim = SC.ball.simulate(this.st, { env: this.env, bounces: 2, maxT: 5 });
  var path = sim.path, b1 = sim.bounces[0] || null, b2 = sim.bounces[1] || null;
  var plan = { slot: slot, none: false, leave: false, reachable: false, tC: 0, P: null, Q: null, side: 'fh', kind: 'ground', bounces: 1, slack: -9, predMargin: -1 };
  this.plan = plan;
  if (sim.net && !sim.net.over) { plan.none = true; return plan; }
  if (b1) plan.predMargin = SC.ball.lineCall(b1.pos, this.shot.rect, { speed: U.vlen(b1.vel), vel: b1.velIn || b1.vel }).margin;
  var leaveOut = plan.predMargin < -K.leaveMargin;
  var tb1 = b1 ? b1.t : 1e9, tEnd = b2 ? b2.t : (path.length ? path[path.length - 1].t + 0.01 : 0);
  var react = Math.max(0, a.moveAt - this.t), px = P.pos.x, pz = P.pos.z, net = a.net;
  var off = this.offs[slot], rG = this.reach[slot].fh, rS = this.reach[slot].smash;
  var best = null, bestCost = 1e9, desp = null, despSlack = -1e9;
  var bhPen = Math.max(0, (pp.prof.ratings.forehand - pp.prof.ratings.backhand) / 20);
  var ret = this.shot.isServe;
  var stride = path.length > 400 ? 2 : 1;
  for (var i = 0; i < path.length; i += stride) {
    var pt = path[i];
    if (pt.t >= tEnd) break;
    if (pt.z * e < K.minContactZ) continue;
    var pre = pt.t < tb1, y = pt.y, kind;
    if (pre) {
      if (!net || leaveOut) continue;
      if (y >= K.smashY && y <= rS.high) kind = 'smash';
      else if (y >= K.volLow && y <= K.volHigh) kind = 'volley';
      else continue;
    } else {
      if (y < rG.low || y > rG.high + K.highExtra) continue;
      kind = 'ground';
    }
    var oF = kind === 'volley' ? off.fhVolley : kind === 'smash' ? off.smash : off.fh;
    var oB = kind === 'volley' ? off.bhVolley : kind === 'smash' ? off.smash : off.bh;
    var qFx = pt.x - oF.x, qFz = pt.z - oF.z, qBx = pt.x - oB.x, qBz = pt.z - oB.z;
    var dF = hyp(qFx - px, qFz - pz), dB = hyp(qBx - px, qBz - pz);
    var useF = dF <= dB + K.fhBiasBase + K.fhBias * pp.aggr;
    var qx = useF ? qFx : qBx, qz = useF ? qFz : qBz, d = useF ? dF : dB;
    if (Math.abs(qx) > CT.runX - 0.3 || qz * e > CT.runZ - 0.3 || qz * e < 0.3) continue;
    var dEff = d + Math.max(0, (qz - pz) * e) * (K.backMul - 1);   // backpedalling is slower
    var slack = pt.t - (react + moveTime(Math.max(0, dEff - K.snap), pp) + K.setTime);
    if (slack >= 0) {
      var yI = kind === 'smash' ? 2.5 : kind === 'volley' ? 1.1 : K.idealH + 0.2 * pp.aggr;
      var hc = (y - yI) / 0.45, cost = hc * hc;
      var back = qz * e - (CT.halfL + pp.baseDepth);
      if (back > 0) cost += back * K.wBack;
      cost += pt.t * K.wEarly * pp.aggr + d * K.wRun;
      if (pre) cost -= K.volleyBonus;
      if (!useF && kind === 'ground') cost += 0.2 * bhPen;
      if (cost < bestCost) { bestCost = cost; best = { pt: pt, qx: qx, qz: qz, useF: useF, kind: kind, pre: pre, slack: slack, d: d }; }
    } else if (slack > despSlack) { despSlack = slack; desp = { pt: pt, qx: qx, qz: qz, useF: useF, kind: kind, pre: pre, slack: slack, d: d }; }
  }
  var c = best || desp;
  if (!c) { plan.none = true; return plan; }
  plan.reachable = !!best;
  plan.tC = this.t + c.pt.t; plan.P = { x: c.pt.x, y: c.pt.y, z: c.pt.z }; plan.Q = { x: c.qx, z: c.qz };
  plan.side = c.useF ? 'fh' : 'bh'; plan.kind = c.kind; plan.bounces = c.pre ? 0 : 1; plan.slack = c.slack;
  if (leaveOut && !c.pre) plan.leave = true;
  if (b1 && !c.pre) plan.leave = plan.leave || false;
  a.goal = plan.leave ? null : { x: c.qx, z: c.qz };
  a.pending = null;
  return plan;
};
// wind time: SC.clock.time does not advance in the headless sim, so use a point-local clock there
PP.windT = function () {
  var m = this.match;
  if (!this.fast) return SC.clock.time;
  var base = m && typeof m.time === 'number' ? m.time : (m && m.pointIndex ? m.pointIndex * 30 : 0);
  return base + this.t;
};
PP.windAt = function (pos) {
  if (!SC.weather || !SC.weather.wind) return { x: 0, y: 0, z: 0 };
  var w = SC.weather.wind(pos, this.windT());
  return w ? { x: num(w.x, 0), y: num(w.y, 0), z: num(w.z, 0) } : { x: 0, y: 0, z: 0 };
};

// ------------------------------------------------------------------ flight
PP.tickFlight = function (h) {
  var st = this.st;
  this.env.wind = this.windAt(st.pos);
  var ev = SC.ball.step(st, h, this.env);
  var b = this.ball;
  U.vcopy(b.pos, st.pos); U.vcopy(b.vel, st.vel); U.vcopy(b.spin, st.spin); b.speedKmh = U.vlen(st.vel) * 3.6;
  for (var i = 0; i < ev.length && this.phase === 'flight'; i++) {
    if (ev[i].type === 'net') this.onNet(ev[i]);
    else if (ev[i].type === 'bounce') this.onBounce(ev[i]);
  }
  if (this.phase !== 'flight') { this.movePlayers(h); return; }
  // out of the arena / stuck
  if (Math.abs(st.pos.x) > CT.runX + 1 || Math.abs(st.pos.z) > CT.runZ + 1 || this.t - this.shot.t0 > 6) {
    this.onPassed(); this.movePlayers(h); return;
  }
  // receiver: windup and contact
  var pl = this.plan;
  if (pl && !pl.none && !pl.leave) {
    var r = pl.slot, a = this.ai[r];
    if (!a.pending && this.t >= pl.tC - this.windup(pl)) this.prepare(r);
    if ((st.pos.z - pl.P.z) * this.ends[r] >= 0 && (this.shot.bounces >= pl.bounces || pl.bounces === 0) && !(this.shot.bounces === 0 && pl.bounces === 1)) {
      this.contact(r);
    }
  }
  this.movePlayers(h);
};
PP.windup = function (pl) { return SC.strokes.timing(pl.kind === 'volley' ? 'fhVolley' : pl.kind === 'smash' ? 'smash' : 'fh').windup; };
PP.onNet = function (e) {
  var st = this.st, sp = U.vlen(st.vel);
  this.emit('ball:net', { pos: U.vclone(e.pos || st.pos), cord: !!e.cord, over: !!e.over, speed: sp });
  if (e.cord && !this.warm) this.emit('crowd:react', { kind: 'gasp', intensity: e.over ? 0.6 : 0.4 });
  var sh = this.shot;
  if (e.over) {
    sh.netCord = sh.netCord || !!e.cord;
    if (this.plan && !this.plan.none) { var s = this.plan.slot; this.planFor(s); }
    return;
  }
  // into the net
  this.plan = null;
  if (this.warm) { this.warmReset(); return; }
  if (sh.isServe) {
    if (!sh.footFault) this.emit('call', { kind: 'fault', pos: U.vclone(e.pos || st.pos), margin: -Math.max(0, L.netHeight(st.pos.x) - st.pos.y), slot: sh.by });
    this.fault(sh.footFault ? null : 'net', null);
    return;
  }
  this.rallyError('net', null);
};
PP.onBounce = function (e) {
  var sh = this.shot, K = RA.tune, pos = e.pos || this.st.pos, vel = e.vel || this.st.vel;
  sh.bounces++;
  var sp = U.vlen(vel);
  if (sh.bounces > 1 || this.warm || sh.footFault) {
    this.emit('ball:bounce', { pos: U.vclone(pos), vel: U.vclone(vel), speed: sp, surface: this.surface, shotIndex: sh.index, call: null, margin: 0 });
    if (this.warm) { if (sh.bounces > 1 || !this.inRect(pos, sh.rect)) this.warmReset(); return; }
    if (sh.footFault) { this.fault(null, null); return; }
    this.onPassed();
    return;
  }
  // first bounce of the shot: TrueLine call (true margin + small measurement noise)
  var truth = SC.ball.lineCall(pos, sh.rect, { speed: e.speedIn || sp, vel: e.velIn || vel });
  var meas = truth.margin + this.rng.normal(0, K.callNoise);
  var calledIn = meas >= 0;
  sh.first = { pos: U.vclone(pos), vel: U.vclone(e.velIn || vel), fp: truth.footprint || null, margin: truth.margin, trueIn: truth.margin >= 0, calledIn: calledIn };
  this.result.placements.push({ by: sh.by, x: pos.x, z: pos.z, stroke: sh.stroke, inCourt: calledIn });
  this.emit('ball:bounce', { pos: U.vclone(pos), vel: U.vclone(vel), speed: sp, surface: this.surface, shotIndex: sh.index, call: calledIn ? 'in' : 'out', margin: meas });
  if (!calledIn) {
    this.emit('call', { kind: sh.isServe ? 'fault' : 'out', pos: U.vclone(pos), margin: meas, slot: sh.by });
    var ek = errKind(pos, sh.rect);
    if (sh.isServe) {
      if (this.serveNumber === 2) this.closeCall(sh, false);
      this.fault(ek, sh);
    } else { this.closeCall(sh, false); this.rallyError(ek, sh); }
    return;
  }
  if (sh.isServe) {
    if (sh.netCord && !this.noLet && this.lets < K.maxLets) { this.serveLet(pos); return; }
    if (this.serveNumber === 1) this.result.firstServeIn = true; else this.result.secondServeIn = true;
  }
};
// the ball got past the receiver (second bounce in, or left the arena)
PP.onPassed = function () {
  var sh = this.shot;
  if (this.warm) { this.warmReset(); return; }
  if (!sh.first) {   // never bounced: flew out
    this.emit('call', { kind: sh.isServe ? 'fault' : 'out', pos: U.vclone(this.st.pos), margin: -1, slot: sh.by });
    if (sh.isServe) this.fault('long', null); else this.rallyError(errKind(this.st.pos, sh.rect), null);
    return;
  }
  this.closeCall(sh, true);
  if (sh.isServe) this.end(sh.by, 'ace', null);
  else this.end(sh.by, 'winner', null);
};
PP.inRect = function (pos, r) { return pos.x >= r.x0 && pos.x <= r.x1 && pos.z >= r.z0 && pos.z <= r.z1; };
PP.rallyError = function (kind, sh) {
  sh = sh || this.shot;
  var K = RA.tune, by = sh.by, w = 1 - by;
  if (sh.index === 2 && !sh.isServe) {
    if (sh.Dext >= K.forcedD) { this.end(w, 'serviceWinner', kind); return; }
    this.end(w, 'unforcedError', kind); return;
  }
  this.end(w, sh.Dext >= K.forcedD ? 'forcedError' : 'unforcedError', kind);
};
PP.closeCall = function (sh, calledIn) {
  var K = RA.tune, f = sh.first;
  if (!f || this.warm) return;
  if (Math.abs(f.margin) >= K.closeMargin && f.trueIn === f.calledIn) return;
  var opp = 1 - sh.by, pl = this.plan, path = [];
  try {
    var sim = SC.ball.simulate(sh.st0, { env: this.env, bounces: 1, maxT: 4 });
    var pts = sim.path, tEnd = pts.length ? pts[pts.length - 1].t : 0;
    for (var i = 0; i < pts.length; i++) if (pts[i].t >= tEnd - 1.0 && (i % 2 === 0 || i === pts.length - 1)) path.push({ x: pts[i].x, y: pts[i].y, z: pts[i].z });
  } catch (e) { path = []; }
  path.push({ x: f.pos.x, y: f.pos.y, z: f.pos.z });
  var vh = hyp(f.vel.x, f.vel.z);
  this.result.closeCall = {
    by: sh.by, pos: { x: f.pos.x, z: f.pos.z }, margin: f.margin, called: f.calledIn ? 'in' : 'out', truth: f.trueIn ? 'in' : 'out',
    kind: sh.isServe ? 'serve' : 'rally', challenger: calledIn ? opp : sh.by,
    reachable: !!(pl && pl.slot === opp && pl.reachable), path: path,
    footprint: f.fp && f.fp.rx != null ? { rx: f.fp.rx, rz: f.fp.rz } : { rx: SC.ball.R + 0.004 + 0.0006 * Math.abs(f.vel.y), rz: SC.ball.R + 0.004 + 0.0016 * vh }
  };
};
PP.serveLet = function (pos) {
  var K = RA.tune;
  this.lets++; this.result.lets = this.lets;
  this.emit('call', { kind: 'let', pos: U.vclone(pos), margin: 0, slot: this.sv });
  this.emit('point:let', { slot: this.sv });
  this.plan = null;
  this.ball.inPlay = false;
  if (this.fast) { this.startServe(); return; }
  this.toBetween(K.letPause);
};
PP.fault = function (why) {
  var K = RA.tune;
  this.plan = null; this.ball.inPlay = false;
  if (this.serveNumber === 1) {
    this.serveNumber = 2; this.result.serveNumber = 2; this.lp.serveNumber = 2;
    this.result.firstServeIn = false;
    if (this.fast) { this.spots = this.serveSpots(); this.place(this.rv, this.spots[this.rv]); this.place(this.sv, this.spots[this.sv]); this.startServe(); return; }
    this.toBetween(K.betweenServes);
    return;
  }
  this.result.doubleFault = true; this.result.secondServeIn = false;
  this.end(this.rv, 'doubleFault', why || null);
};
PP.toBetween = function (pause) {
  this.spots = this.serveSpots();
  this.setPhase('between'); this.betweenPause = pause;
  var self = this;
  this.ai.forEach(function (a, s) { a.goal = { x: self.spots[s].x, z: self.spots[s].z }; a.moveAt = self.t + 0.4; a.urgency = 0.45; a.net = false; a.pending = null; });
};
PP.tickBetween = function (h) {
  // dead ball keeps rolling while the players walk back
  this.deadBall(h);
  this.movePlayers(h);
  if (this.phaseT >= this.betweenPause) {
    var self = this;
    this.ai.forEach(function (a) { a.urgency = 1; });
    var far = [0, 1].some(function (s) { return U.dist2d(self.live.players[s].pos, self.spots[s]) > 0.25; });
    if (far && this.phaseT < this.betweenPause + 6) return;
    this.beginSetup(0.25, 6);
  }
};

// ------------------------------------------------------------------ strokes
// decide the shot at the start of the windup (so the stroke animation is right from the start)
PP.prepare = function (slot) {
  var pl = this.plan, a = this.ai[slot], p = this.live.players[slot];
  var dRem = U.dist2d(p.pos, pl.Q), tRem = Math.max(0, pl.tC - this.t);
  var predRes = Math.max(0, dRem - this.pp[slot].vmax * tRem * 0.8);
  var reach = this.reach[slot][pl.side];
  var stretch = U.clamp((predRes - RA.tune.snap) / Math.max(0.2, reach.lateral), 0, 1);
  a.pending = this.decide(slot, { pos: pl.P, vin: U.vlen(this.st.vel), side: pl.side, kind: pl.kind, stretch: stretch });
  var tm = SC.strokes.timing(a.pending.stroke);
  this.anim(slot, 'stroke', { force: true, stroke: a.pending.stroke, t: this.t - pl.tC });
  a.lockUntil = pl.tC + tm.follow;
  a.faceYaw = L.netYaw(this.ends[slot]);
};
PP.contact = function (slot) {
  var K = RA.tune, rng = this.rng, pl = this.plan, a = this.ai[slot], p = this.live.players[slot], pp = this.pp[slot], st = this.st;
  if (!a.pending) this.prepare(slot);
  var dec = a.pending;
  a.pending = null; this.plan = null;
  var sh0 = this.shot, yaw = L.netYaw(this.ends[slot]), off = this.offs[slot][dec.stroke], reach = this.reach[slot][dec.stroke];
  var qx = st.pos.x - off.x, qz = st.pos.z - off.z, res = hyp(qx - p.pos.x, qz - p.pos.z);
  var y = st.pos.y;
  // body displacement we can still cover with a lunge: arm reach beyond the nominal contact offset
  var lim = Math.max(K.snap, reach.lateral - hyp(off.x, off.z)) + K.lungeExtra;
  if (res > lim || y < reach.low * 0.6 || y > reach.high + K.highExtra + 0.15) {
    var dk = (sh0.isServe ? 'ret_' : 'rally_') + (res > lim ? 'far' : y < reach.low * 0.6 ? 'low' : 'high') + '_' + this.surface;
    RA.dbg[dk] = (RA.dbg[dk] || 0) + 1;
    // can't get a racket on it: swing and miss, the ball goes by
    this.anim(slot, 'stroke', { force: true, stroke: dec.stroke, t: 0 });
    a.goal = null; a.lockUntil = this.t + 0.4;
    return;
  }
  var stretch = U.clamp((res - K.snap) / Math.max(0.2, lim - K.snap), 0, 1);
  // strike exactly at the contact point (lunge closes the residual)
  p.pos.x = qx; p.pos.z = qz; p.facing = yaw;
  this.anim(slot, 'stroke', { force: true, stroke: dec.stroke, t: 0 });
  var tm = SC.strokes.timing(dec.stroke);
  a.lockUntil = this.t + tm.follow;
  // execution: difficulty from the incoming ball and the running
  var vin = U.vlen(st.vel), sh = this.shot, R = pp.prof.ratings;
  var topIn = Math.abs(sh.top || 0);
  var Dext = 0;
  if (!this.warm) {
    Dext = K.dVin * Math.max(0, vin - K.vinRef) / 15 + K.dSpin * topIn / 400 + K.dStretch * stretch * stretch + K.dRun * Math.min(1, a.runDist / 10);
    if (dec.cat !== 'smash' && dec.cat !== 'volley') { if (y < 0.5) Dext += K.dLow * (0.5 - y) / 0.3; if (y > 1.5) Dext += K.dHigh * (y - 1.5) / 0.5; }
    if (sh.isServe) Dext += K.dServe * Math.max(0, sh.speed - K.serveRef) / 20;
  }
  var m = (K.skillA - K.skillB * dec.skill) * (1 + Dext + dec.Dself) *
    (1 + K.pressureErr * this.pressure * (1 - pp.mental) * 2) * (1 + K.windErr * this.windSpeed() / 10);
  if (this.warm) m *= 0.5;
  if (rng.chance(K.mishit * Dext * Dext)) m *= 3;
  var from = U.vclone(st.pos);
  this.env.wind = this.windAt(from);
  var tgt = { x: dec.tx, z: dec.tz };
  var speed = dec.speed * (1 - 0.3 * stretch);
  var vel0 = this.aim(from, tgt, speed, dec.top, 0, dec);
  if (!this.landAt(from, vel0, dec.top, 0)) {   // can't clear the net at this pace: more arc, less pace
    speed *= 0.8; dec.top = dec.top < 0 ? dec.top * 0.5 : dec.top * 1.2;
    vel0 = this.aim(from, tgt, speed, dec.top, 0, dec);
  }
  void R;
  var vel = perturb(vel0, rng.normal(0, K.errEl * m), rng.normal(0, K.errAz * m), rng.normal(0, K.errSpd * m));
  var eo = this.ends[1 - slot];
  this.launch(slot, from, vel, dec.top, 0, { stroke: dec.stroke, kind: sh.isServe ? 'return' : dec.kind, cat: dec.cat, rect: halfRect(eo), Dext: Dext });
  // hitter: net mode / approach, recovery
  var z = Math.abs(from.z);
  a.net = dec.approach || (z < K.netModeZ && (dec.cat === 'volley' || dec.cat === 'smash' || z < 5));
  if (a.net && !this.warm) this.result.netApproach[slot] = true;
  a.runDist = 0;
  a.moveAt = this.t + tm.follow * 0.35;
  a.goal = this.base(slot, tgt);
  // opponent: split step, read, react
  var o = 1 - slot, ao = this.ai[o];
  ao.moveAt = this.t + this.pp[o].react; ao.runDist = 0; ao.pending = null;
  if (this.live.players[o].anim.name !== 'stroke' || this.t > ao.lockUntil) this.anim(o, 'split', { force: true });
  this.planFor(o);
};
PP.base = function (slot, tgt) {
  var K = RA.tune, e = this.ends[slot], a = this.ai[slot];
  if (a.net) return { x: U.clamp(tgt.x * 0.55, -3, 3), z: e * K.netZ };
  return { x: U.clamp(tgt.x * K.bisect, -2.2, 2.2), z: e * (CT.halfL + this.pp[slot].baseDepth) };
};
// shot selection: category, stroke, target, pace, spin
PP.decide = function (slot, info) {
  var K = RA.tune, rng = this.rng, pp = this.pp[slot], R = pp.prof.ratings;
  var e = this.ends[slot], eo = -e, opp = this.live.players[1 - slot], oa = this.ai[1 - slot];
  var hw = CT.halfWS, depth = Math.abs(info.pos.z), y = info.pos.y, side = info.side, st = info.stretch;
  var ret = this.shot && this.shot.isServe;
  var oppNet = oa.net || Math.abs(opp.pos.z) < K.netZone;
  var oppDeep = Math.abs(opp.pos.z) - CT.halfL;
  var aggr = pp.aggr, cat;
  if (this.warm) cat = info.kind === 'volley' ? 'volley' : 'drive';
  else if (info.kind === 'smash') cat = 'smash';
  else if (info.kind === 'volley') cat = 'volley';
  else if (ret) cat = (st > 0.45 || info.vin > K.blockVin) ? 'block' : (rng.chance(pp.slice * (side === 'bh' ? 1.2 : 0.3)) ? 'slice' : 'drive');
  else if (st > K.defStretch) cat = rng.chance(oppNet ? 0.35 + pp.lob : pp.lob * 2) ? 'lob' : 'slice';
  else if (oppNet) cat = rng.chance(pp.lob * K.lobVsNet) ? 'lob' : 'pass';
  else if (depth < K.shortZ && y > 0.55) cat = rng.chance(pp.drop * K.dropMul * (oppDeep > 1 ? 1.6 : 0.5)) ? 'drop' : 'attack';
  else cat = rng.chance(pp.slice * (side === 'bh' ? 1.0 : 0.25)) ? 'slice' : 'drive';
  var stroke = cat === 'smash' ? 'smash' : side + ({ drive: '', attack: '', pass: '', slice: 'Slice', block: 'Block', lob: 'Lob', drop: 'Drop', volley: 'Volley' })[cat];
  var kind = ({ smash: 'smash', volley: 'volley', drop: 'drop', lob: 'lob' })[cat] || 'ground';
  // target
  var cross = Math.abs(info.pos.x) < 0.4 ? rng.sign() : -sgn(info.pos.x);
  var open = Math.abs(opp.pos.x) > 0.6 ? -sgn(opp.pos.x) : cross;
  var sm = U.lerp(K.sideSafe, K.sideAggr, aggr), dm = U.lerp(K.deepSafe, K.deepAggr, aggr), dir = 'cross', tz = null;
  switch (cat) {
    case 'drive': dir = rng.weighted(['cross', 'mid', 'line'], [0.45, 0.32 - 0.15 * aggr, 0.23 + 0.15 * aggr]); dm += rng.normal(0, 0.4); break;
    case 'attack': dir = rng.chance(0.7) ? 'open' : 'cross'; dm = U.lerp(2.0, 1.0, aggr); sm -= 0.1; break;
    case 'pass': dir = rng.chance(0.5) ? 'line' : 'cross'; dm = rng.float(2.8, 5.0); sm = Math.max(0.5, sm - 0.1); break;
    case 'slice': dir = rng.chance(0.6) ? 'cross' : 'mid'; dm = 2.4 + rng.float(-0.4, 0.6); break;
    case 'block': dir = rng.chance(0.6) ? 'mid' : 'cross'; dm = 3.2; break;
    case 'lob': dir = rng.chance(0.5) ? 'mid' : 'cross'; dm = 1.8; sm = Math.max(sm, 1.2); break;
    case 'drop': dir = 'cross'; tz = eo * rng.float(1.3, 3.0); sm = 1.4; break;
    case 'volley':
      if (rng.chance(0.3 + 0.3 * pp.touch)) { dir = 'open'; dm = 7.2; sm = 0.8; } else { dir = 'open'; dm = 2.2; sm = 1.0; }
      break;
    case 'smash': dir = 'open'; dm = 3.0; sm = 1.0; break;
  }
  if (this.warm) { dir = 'mid'; dm = 2.8; }
  dm = U.clamp(dm, 0.6, 9);
  var tx = dir === 'cross' ? cross * (hw - sm) : dir === 'line' ? -cross * (hw - sm) : dir === 'open' ? open * (hw - sm) : rng.float(-1.2, 1.2);
  if (tz == null) tz = eo * (CT.halfL - dm);
  var user = this.warm ? null : RA.aim[slot];
  if (user && cat !== 'smash') {
    var uz = Math.abs(user.z);
    tx = U.clamp(user.x, -hw - 0.5, hw + 0.5); tz = eo * U.clamp(uz, 0.8, CT.halfL + 0.5);
    RA.aim[slot] = null;
  }
  // pace & spin
  var maxV = K.paceBase + K.pacePower * pp.power, speed, top, lob = false, clear = 0.6;
  switch (cat) {
    case 'drive': speed = maxV * U.lerp(0.7, 0.88, aggr); top = pp.top; break;
    case 'attack': speed = maxV * U.lerp(0.86, 0.98, aggr); top = pp.top * 0.8; clear = 0.4; break;
    case 'pass': speed = maxV * 0.9; top = pp.top * 1.1; clear = 0.3; break;
    case 'slice': speed = maxV * 0.62; top = -K.sliceSpin * (0.8 + 0.4 * pp.touch); clear = 0.4; break;
    case 'block': speed = U.clamp(info.vin * 0.5, 14, maxV * 0.72); top = 30; break;
    case 'lob': speed = rng.float(14, 17); top = st > 0.6 ? -60 : pp.top * 0.9; lob = true; clear = 2.5; break;
    case 'drop': speed = rng.float(10.5, 12.5); top = -(150 + 120 * pp.touch); clear = 0.25; break;
    case 'volley': speed = dm > 5 ? 14 : 17 + 8 * pp.power; top = -50; clear = 0.2; break;
    case 'smash': speed = 32 + 12 * pp.power; top = 30; clear = 0.5; break;
  }
  if (ret && cat === 'drive') speed *= 0.92;
  if (this.warm) speed = maxV * 0.62;
  if (y < 0.45 && GROUND[cat]) speed *= 0.88;
  // skill and self-imposed difficulty
  var sideR = side === 'fh' ? R.forehand : R.backhand, sk;
  if (cat === 'volley') sk = R.volley; else if (cat === 'smash') sk = (R.volley + R.power) / 2;
  else if (cat === 'block' || ret) sk = (R.return + sideR) / 2; else if (cat === 'lob' || cat === 'drop') sk = (R.touch + sideR) / 2;
  else sk = sideR;
  var skill = (0.6 * num(sk, 70) + 0.4 * num(R.consistency, 70)) / 100;
  var Dself = this.warm ? 0 : K.dPace * Math.pow(speed / maxV, 2) + (K.catD[cat] || 0);
  var approach = !this.warm && ((cat === 'attack' && rng.chance(pp.netRush * K.approachMul + 0.05)) || (cat === 'volley' || cat === 'smash'));
  return { cat: cat, stroke: stroke, kind: kind, tx: tx, tz: tz, speed: speed, top: top, lob: lob, clear: clear, skill: skill, Dself: Dself, approach: approach };
};

// ------------------------------------------------------------------ player movement
PP.movePlayers = function (h) {
  var K = RA.tune, P = this.live.players, b = this.ball;
  for (var s = 0; s < 2; s++) {
    var p = P[s], a = this.ai[s], pp = this.pp[s];
    var gx = p.pos.x, gz = p.pos.z, moving = a.goal && this.t >= a.moveAt;
    if (moving) { gx = a.goal.x; gz = a.goal.z; }
    var dx = gx - p.pos.x, dz = gz - p.pos.z, d = hyp(dx, dz);
    var vmax = pp.vmax * a.urgency, acc = pp.acc, brake = acc * K.brakeMul;
    var want = moving ? Math.min(vmax, Math.sqrt(2 * brake * Math.max(0, d - 0.02))) : 0;
    var wx = d > 1e-4 ? dx / d * want : 0, wz = d > 1e-4 ? dz / d * want : 0;
    var ux = wx - p.vel.x, uz = wz - p.vel.z, du = hyp(ux, uz);
    var lim = (want < hyp(p.vel.x, p.vel.z) ? brake : acc) * h;
    if (du > lim) { ux *= lim / du; uz *= lim / du; }
    p.vel.x += ux; p.vel.z += uz;
    p.pos.x += p.vel.x * h; p.pos.z += p.vel.z * h;
    if (s === this.sv && p.anim.name === 'serve' && this.driftLast && this.phase !== 'routine') {
      var dv = this.drift(p.anim.t);
      if (dv) { p.pos.x += dv.x - this.driftLast.x; p.pos.z += dv.z - this.driftLast.z; this.driftLast = dv; }
    }
    var sp = hyp(p.vel.x, p.vel.z);
    a.runDist += sp * h;
    // stay on our own side, inside the run-off
    var e = this.ends[s];
    if (p.pos.z * e < 0.4) { p.pos.z = e * 0.4; p.vel.z = 0; }
    p.pos.x = U.clamp(p.pos.x, -CT.runX, CT.runX); p.pos.z = U.clamp(p.pos.z, -CT.runZ, CT.runZ);
    // facing
    var locked = this.t < a.lockUntil;
    if (locked && a.faceYaw != null && p.anim.name === 'stroke') p.facing = U.dampAngle(p.facing, a.faceYaw, 14, h);
    else if (sp > 3.4 && d > 1.5 && p.anim.name !== 'serve') p.facing = U.dampAngle(p.facing, Math.atan2(p.vel.x, p.vel.z), 10, h);
    else {
      var ny = L.netYaw(e), by = b.visible ? U.yawTo(p.pos, b.pos) : ny;
      p.facing = U.dampAngle(p.facing, ny + U.clamp(U.wrapAngle(by - ny), -0.8, 0.8), 8, h);
    }
    // animation
    if (locked || this.phase === 'routine') continue;
    if (p.anim.name === 'celebrate' || p.anim.name === 'dejected') continue;
    if (p.anim.name === 'split' && p.anim.t < 0.3) continue;
    if (sp > 2.8) this.anim(s, 'run', { speed: sp });
    else if (sp > 0.35) {
      var fw = U.forward(p.facing), along = Math.abs(fw.x * p.vel.x + fw.z * p.vel.z) / sp;
      if (this.phase === 'between' || this.phase === 'setup') this.anim(s, 'walk');
      else this.anim(s, along < 0.6 ? 'shuffle' : 'run', { speed: sp });
    } else this.anim(s, this.phase === 'dead' ? 'idle' : 'ready');
  }
};

// ------------------------------------------------------------------ dead ball / end of point
PP.deadBall = function (h) {
  var st = this.st, b = this.ball;
  if (!st) return;
  if (st.pos.y > SC.ball.R + 0.002 || Math.abs(st.vel.y) > 0.3 || hyp(st.vel.x, st.vel.z) > 0.2) {
    var ev = SC.ball.step(st, h, this.env);
    for (var i = 0; i < ev.length; i++) {
      var sp = U.vlen(ev[i].vel || st.vel);
      if (ev[i].type === 'bounce' && sp > 1.5) this.emit('ball:bounce', { pos: U.vclone(ev[i].pos || st.pos), vel: U.vclone(ev[i].vel || st.vel), speed: sp, surface: this.surface, shotIndex: this.shotIndex, call: null, margin: 0 });
    }
    if (st.pos.y < SC.ball.R) st.pos.y = SC.ball.R;
    if (Math.abs(st.pos.x) > CT.runX + 0.5 || Math.abs(st.pos.z) > CT.runZ + 0.5) {
      st.pos.x = U.clamp(st.pos.x, -CT.runX - 0.5, CT.runX + 0.5); st.pos.z = U.clamp(st.pos.z, -CT.runZ - 0.5, CT.runZ + 0.5);
      st.vel.x = st.vel.z = 0;
    }
    st.vel.x *= 0.995; st.vel.z *= 0.995;
  }
  U.vcopy(b.pos, st.pos); U.vcopy(b.vel, st.vel); b.speedKmh = U.vlen(st.vel) * 3.6;
};
PP.end = function (winner, type, error) {
  if (this.ended) return;
  this.ended = true;
  var r = this.result, sh = this.shot;
  r.winner = winner; r.type = type; r.error = error || null;
  r.ace = type === 'ace'; r.serviceWinner = type === 'serviceWinner';
  r.shots = r.doubleFault ? 0 : this.shotIndex;
  r.endingBy = sh ? sh.by : this.sv; r.endingStroke = sh ? sh.stroke : 'serve';
  r.lets = this.lets; r.duration = this.t;
  if (r.firstServeIn) r.secondServeIn = null;
  this.plan = null;
  this.ball.inPlay = false;
  // crowd
  var pr = this.pressure;
  if (type === 'ace' || type === 'winner' || type === 'serviceWinner') {
    this.emit('crowd:react', { kind: 'applause', intensity: U.clamp(0.35 + r.shots / 25 + 0.3 * pr + (type === 'ace' ? 0.1 : 0), 0, 1), slot: winner });
  } else if (type === 'doubleFault') {
    this.emit('crowd:react', { kind: 'groan', intensity: U.clamp(0.3 + 0.4 * pr, 0, 1), slot: this.sv });
  } else if (r.shots >= 9) {
    this.emit('crowd:react', { kind: 'applause', intensity: U.clamp(0.3 + r.shots / 30 + 0.2 * pr, 0, 1), slot: winner });
  }
  this.anim(winner, 'celebrate', { force: true }); this.anim(1 - winner, 'dejected', { force: true });
  var self = this;
  this.ai.forEach(function (a, s) { a.goal = null; a.pending = null; a.lockUntil = self.t + 1.2; void s; });
  if (this.fast) { this.finish(); return; }
  this.setPhase('dead');
};
PP.tickDead = function (h) {
  this.deadBall(h);
  this.movePlayers(h);
  if (this.phaseT >= RA.tune.deadTime) this.finish();
};
PP.finish = function () {
  if (this.done) return;
  this.done = true;
  if (this.result) this.result.duration = this.t;
  this.lp.active = false; this.lp.phase = 'idle';
  this.ball.inPlay = false; this.ball.held = null;
  this.plan = null;
};

// ------------------------------------------------------------------ warm-up (cooperative baseline rally)
PP.tickFeed = function (h) {
  var f = this.feeder, p = this.live.players[f], b = this.ball;
  this.movePlayers(h);
  var c = U.rotYaw(SC.strokes.contact('fh', this.prof(f)), L.netYaw(this.ends[f]));
  b.visible = true; b.inPlay = false; b.held = f;
  b.pos.x = p.pos.x + c.x; b.pos.y = c.y; b.pos.z = p.pos.z + c.z;
  if (this.phaseT < (this.fast ? 0 : 0.9)) return;
  // drop-hit feed
  var tgt = { x: this.rng.float(-1, 1), z: this.ends[1 - f] * (CT.halfL - 2.8) };
  var from = U.vclone(b.pos), pp = this.pp[f];
  this.env.wind = this.windAt(from);
  var wv = this.aim(from, tgt, (RA.tune.paceBase + RA.tune.pacePower * pp.power) * 0.55, pp.top * 0.8, 0, {});
  this.shotIndex = 0;
  this.anim(f, 'stroke', { force: true, stroke: 'fh', t: 0 });
  this.ai[f].lockUntil = this.t + 0.5;
  this.shot = null;
  this.launch(f, from, wv, pp.top * 0.8, 0, { stroke: 'fh', kind: 'ground', cat: 'drive', rect: halfRect(this.ends[1 - f]), Dext: 0 });
  var o = 1 - f;
  this.ai[o].moveAt = this.t + this.pp[o].react;
  this.ai[f].goal = { x: 0, z: this.ends[f] * (CT.halfL + 0.8) }; this.ai[f].moveAt = this.t + 0.3;
  this.planFor(o);
};
PP.warmReset = function () {
  var sh = this.shot;
  this.plan = null;
  this.feeder = sh ? 1 - sh.by : this.feeder;
  var self = this;
  this.ai.forEach(function (a, s) { a.goal = { x: 0, z: self.ends[s] * (CT.halfL + 0.8) }; a.moveAt = self.t + 0.5; a.net = false; a.pending = null; });
  this.ball.inPlay = false;
  this.setPhase('between-warm');
};
