// stubs/rally.js — crude stand-in for src/rally.js: plays complete points with the ball physics,
// emits every rally event and fills point.result per ARCHITECTURE.md §9. Not calibrated.
var RA = SC.module('rally', { headless: true, order: 20 });
var U = SC.util, L = SC.layout;
RA.aim = [null, null];
RA.setAim = function (slot, pt) { RA.aim[slot] = pt ? { x: pt.x, z: pt.z } : null; };
RA.wantsChallenge = function (cc) { return Math.abs(cc.margin) < 0.035; };

RA.createPoint = function (ctx) { return new Point(ctx); };
RA.warmup = function (ctx) { var p = new Point(Object.assign({}, ctx, { warmup: true })); return p; };

function Point(ctx) {
  this.ctx = ctx; this.rng = ctx.rng; this.done = false; this.t = 0;
  this.live = SC.state.live; this.ball = this.live.ball;
  this.sv = ctx.server; this.rv = 1 - ctx.server;
  this.serveNumber = ctx.serveNumber || 1;
  this.result = { winner: null, server: ctx.server, serveNumber: this.serveNumber, firstServeIn: false, secondServeIn: null, ace: false, serviceWinner: false, doubleFault: false,
    serveKind: 'flat', serveTarget: 'T', firstServeKmh: 0, secondServeKmh: 0, shots: 0, type: null, endingStroke: null, endingBy: null, error: null,
    netApproach: [false, false], placements: [], lets: 0, duration: 0, closeCall: null };
  var P = this.live.players;
  P[0].driver = 'rally'; P[1].driver = 'rally';
  this.phase = ctx.fast ? 'serve' : 'setup';
  this.setupFrom = [U.vclone(P[0].pos), U.vclone(P[1].pos)];
  this.serveEnd = ctx.serverEnd; this.side = ctx.side;
  this.spots = [];
  this.spots[this.sv] = L.serveSpot(this.serveEnd, this.side);
  this.spots[this.rv] = L.receiveSpot(-this.serveEnd, this.side, 1.0);
  this.routine = SC.strokes.serveRoutine(ctx.match.players[this.sv], 'flat');
  this.lp = this.live.point;
  this.lp.active = true; this.lp.server = this.sv; this.lp.receiver = this.rv; this.lp.serveNumber = this.serveNumber; this.lp.shotIndex = 0; this.lp.phase = this.phase;
  this.state = null;
  this.shotIndex = 0; this.lastHitter = null; this.bounces = 0; this.pending = null; this.deadT = 0;
}
Point.prototype.prof = function (slot) { return this.ctx.match.players[slot]; };
Point.prototype.endOf = function (slot) { return slot === this.sv ? this.serveEnd : -this.serveEnd; };
Point.prototype.emit = function (n, p) { SC.bus.emit(n, p); };
Point.prototype.step = function (dt) {
  if (this.done) return;
  var sub = this.ctx.fast ? 1 / 120 : 1 / 240, n = Math.max(1, Math.ceil(dt / sub)), h = dt / n;
  for (var i = 0; i < n && !this.done; i++) this.tick(h);
};
Point.prototype.tick = function (h) {
  this.t += h; this.result.duration = this.t;
  var P = this.live.players, self = this;
  P.forEach(function (p) { if (p.anim.t != null) p.anim.t += h; });
  if (this.phase === 'setup') {
    var k = U.clamp(this.t / 1.4, 0, 1);
    [0, 1].forEach(function (s) {
      var a = self.setupFrom[s], b = self.spots[s];
      P[s].pos.x = U.lerp(a.x, b.x, k); P[s].pos.z = U.lerp(a.z, b.z, k);
      P[s].facing = L.netYaw(self.endOf(s)); P[s].anim = { name: k < 1 ? 'walk' : 'ready', t: 0 };
    });
    if (k >= 1) { this.phase = 'routine'; this.rt = 0; this.bn = 0; }
    return;
  }
  if (this.phase === 'routine') {
    this.rt += h;
    var ps = P[this.sv], r = this.routine;
    ps.anim = { name: 'serve', t: this.rt, serveKind: 'flat', bounces: r.bounces.length };
    var off = SC.strokes.tossBall(this.prof(this.sv), this.rt, r);
    if (this.bn < r.bounces.length && this.rt >= r.bounces[this.bn]) { this.emit('serve:routine', { slot: this.sv, phase: 'bounce', n: ++this.bn }); }
    if (off) {
      var w = U.rotYaw(off, ps.facing);
      this.ball.pos = { x: ps.pos.x + w.x, y: off.y, z: ps.pos.z + w.z }; this.ball.visible = true; this.ball.inPlay = false;
    }
    if (this.rt >= r.contact) this.phase = 'serve';
    return;
  }
  if (this.phase === 'serve') { this.serve(); return; }
  if (this.phase === 'flight') { this.flight(h); return; }
  if (this.phase === 'dead') {
    this.deadT += h;
    if (this.ball.pos.y > 0.04) SC.ball.step(this.state, h, { surface: this.ctx.surface });
    U.vcopy(this.ball.pos, this.state.pos);
    if (this.deadT > (this.ctx.fast ? 0 : 1.0)) { this.done = true; this.lp.active = false; this.ball.inPlay = false; }
  }
};
Point.prototype.serve = function () {
  var ps = this.live.players[this.sv], prof = this.prof(this.sv), first = this.serveNumber === 1;
  var rcvEnd = -this.serveEnd, box = L.serviceBox(rcvEnd, this.side);
  var pIn = first ? 0.62 : 0.92, good = this.rng.chance(pIn);
  var tx = U.lerp(box.x0, box.x1, this.rng.float(0.15, 0.85)), tz = rcvEnd * (good ? this.rng.float(5.0, 6.15) : this.rng.float(6.6, 7.4));
  var c = U.rotYaw(SC.strokes.contact('serve', prof), ps.facing);
  var from = { x: ps.pos.x + c.x, y: c.y, z: ps.pos.z + c.z };
  var speed = (first ? prof.serve.flatKmh : prof.serve.flatKmh * 0.78) / 3.6 * this.rng.float(0.92, 1.02);
  var sol = SC.ball.solve(from, { x: tx, z: tz }, { speed: speed, top: first ? 80 : 280, env: { surface: this.ctx.surface } });
  this.state = { pos: U.vclone(from), vel: U.vclone(sol.vel), spin: U.vclone(sol.spin) };
  U.vcopy(this.ball.pos, from); this.ball.visible = true; this.ball.inPlay = true;
  this.shotIndex = 1; this.lastHitter = this.sv; this.bounces = 0; this.isServe = true; this.box = box;
  var kmh = Math.round(SC.ball.speedKmh(sol.vel));
  if (first) this.result.firstServeKmh = kmh; else this.result.secondServeKmh = kmh;
  ps.anim = { name: 'serve', t: this.routine.contact, serveKind: 'flat', bounces: this.routine.bounces.length };
  this.emit('serve:struck', { slot: this.sv, kind: 'flat', speedKmh: kmh, target: 'T', serveNumber: this.serveNumber });
  this.emit('ball:hit', { slot: this.sv, stroke: 'serve', kind: 'serve', speed: U.vlen(sol.vel), spin: { top: 80, side: 0 }, pos: U.vclone(from), shotIndex: 1 });
  this.phase = 'flight'; this.lp.phase = 'flight';
  this.plan = { returnable: this.rng.chance(0.9) };
  this.planReturn();
};
Point.prototype.planReturn = function () {
  var hitter = this.lastHitter === null ? this.sv : 1 - this.lastHitter;
  var sim = SC.ball.simulate(this.state, { env: { surface: this.ctx.surface }, bounces: 2 });
  var b = sim.bounces[0];
  this.target = null;
  if (!b) return;
  // contact roughly 0.4 s after the first bounce
  var i = 0; while (i < sim.path.length - 1 && sim.path[i].t < b.t + 0.42) i++;
  var c = sim.path[i];
  this.target = { slot: hitter, t: c.t, x: c.x, y: c.y, z: c.z, elapsed: 0 };
};
Point.prototype.flight = function (h) {
  var ev = SC.ball.step(this.state, h, { surface: this.ctx.surface, wind: SC.weather.wind(this.state.pos, SC.clock.time) });
  U.vcopy(this.ball.pos, this.state.pos); U.vcopy(this.ball.vel, this.state.vel); U.vcopy(this.ball.spin, this.state.spin);
  this.ball.speedKmh = SC.ball.speedKmh(this.state.vel);
  var P = this.live.players, self = this;
  if (this.target) {
    this.target.elapsed += h;
    var p = P[this.target.slot], c = U.rotYaw(SC.strokes.contact('fh', this.prof(this.target.slot)), p.facing);
    var gx = this.target.x - c.x, gz = this.target.z - c.z, dx = gx - p.pos.x, dz = gz - p.pos.z, d = Math.sqrt(dx * dx + dz * dz), mv = Math.min(d, 6.5 * h);
    if (d > 1e-3) { p.pos.x += dx / d * mv; p.pos.z += dz / d * mv; }
    if (p.anim.name !== 'stroke') p.anim = { name: d > 0.3 ? 'run' : 'ready', t: 0 };
    var other = P[1 - this.target.slot], home = { x: 0, z: this.endOf(1 - this.target.slot) * (L.COURT.halfL + 0.8) };
    var ox = home.x - other.pos.x, oz = home.z - other.pos.z, od = Math.sqrt(ox * ox + oz * oz);
    if (od > 0.05) { var om = Math.min(od, 4 * h); other.pos.x += ox / od * om; other.pos.z += oz / od * om; }
  }
  for (var i = 0; i < ev.length; i++) {
    var e = ev[i];
    if (e.type === 'net') this.emit('ball:net', { pos: e.pos, cord: e.cord, over: e.over, speed: U.vlen(this.state.vel) });
    if (e.type === 'net' && !e.over) {
      if (this.isServe) { this.fault('net'); return; }
      this.end(1 - this.lastHitter, 'unforcedError', 'net'); return;
    }
    if (e.type === 'bounce') {
      this.bounces++;
      if (this.bounces === 1) {
        var rect = this.isServe ? this.box : (function () { var s = L.singles; return { x0: s.x0, x1: s.x1, z0: self.endOf(self.lastHitter) > 0 ? s.z0 : 0, z1: self.endOf(self.lastHitter) > 0 ? 0 : s.z1 }; })();
        var call = SC.ball.lineCall(e.pos, rect);
        this.result.placements.push({ by: this.lastHitter, x: e.pos.x, z: e.pos.z, stroke: this.isServe ? 'serve' : 'fh', inCourt: call.in });
        this.emit('ball:bounce', { pos: e.pos, vel: e.vel, speed: U.vlen(e.vel), surface: this.ctx.surface, shotIndex: this.shotIndex, call: call.in ? 'in' : 'out', margin: call.margin });
        if (Math.abs(call.margin) < 0.06) this.result.closeCall = { by: this.lastHitter, pos: { x: e.pos.x, z: e.pos.z }, margin: call.margin, called: call.in ? 'in' : 'out', truth: call.in ? 'in' : 'out', kind: this.isServe ? 'serve' : 'rally', challenger: call.in ? 1 - this.lastHitter : this.lastHitter, reachable: true, footprint: { rx: 0.03, rz: 0.05 } };
        if (!call.in) {
          this.emit('call', { kind: this.isServe ? 'fault' : 'out', pos: e.pos, margin: call.margin, slot: this.lastHitter });
          if (this.isServe) { this.fault(e.pos.z * this.serveEnd < 0 ? 'long' : 'wide'); return; }
          this.end(1 - this.lastHitter, 'unforcedError', 'long'); return;
        }
        if (this.isServe) { if (this.serveNumber === 1) this.result.firstServeIn = true; else this.result.secondServeIn = true; }
        if (this.isServe && !this.plan.returnable) { this.result.ace = true; this.end(this.sv, 'ace', null); return; }
      } else {
        this.end(this.lastHitter, this.shotIndex === 1 ? 'serviceWinner' : 'winner', null); return;
      }
    }
  }
  if (this.target && this.bounces === 1 && this.target.elapsed >= this.target.t) this.hit(this.target.slot);
};
Point.prototype.fault = function (why) {
  if (this.serveNumber === 1) {
    this.serveNumber = 2; this.result.serveNumber = 2; this.lp.serveNumber = 2;
    this.phase = 'routine'; this.rt = this.routine.tossStart - 0.2; this.bn = this.routine.bounces.length; this.ball.inPlay = false;
    if (this.ctx.fast) this.phase = 'serve';
    return;
  }
  this.result.doubleFault = true; this.result.secondServeIn = false;
  this.end(this.rv, 'doubleFault', why);
};
Point.prototype.hit = function (slot) {
  var p = this.live.players[slot], prof = this.prof(slot), opp = -this.endOf(slot);
  var roll = this.rng.next(), err = roll < 0.12, win = !err && roll < 0.2;
  var tx = this.rng.float(-3.6, 3.6), tz = opp * this.rng.float(4, 10.8);
  if (err) { if (this.rng.chance(0.5)) tx = this.rng.sign() * this.rng.float(4.3, 5); else tz = opp * this.rng.float(12.1, 13); }
  var aim = RA.aim[slot]; if (aim && !err) { tx = aim.x; tz = aim.z; RA.aim[slot] = null; }
  var from = U.vclone(this.state.pos);
  var sol = SC.ball.solve(from, { x: tx, z: tz }, { speed: this.rng.float(22, 34), top: 260, env: { surface: this.ctx.surface } });
  this.state = { pos: from, vel: sol.vel, spin: sol.spin };
  this.shotIndex++; this.lastHitter = slot; this.bounces = 0; this.isServe = false; this.lp.shotIndex = this.shotIndex;
  p.anim = { name: 'stroke', stroke: 'fh', t: 0 };
  this.emit('ball:hit', { slot: slot, stroke: 'fh', kind: this.shotIndex === 2 ? 'return' : 'ground', speed: U.vlen(sol.vel), spin: { top: 260, side: 0 }, pos: from, shotIndex: this.shotIndex });
  this.target = null;
  if (!win) this.planReturn();
};
Point.prototype.end = function (winner, type, error) {
  var r = this.result;
  r.winner = winner; r.type = type; r.error = error; r.shots = this.result.doubleFault ? 0 : this.shotIndex; r.endingBy = this.lastHitter; r.endingStroke = this.isServe ? 'serve' : 'fh';
  if (type === 'serviceWinner') r.serviceWinner = true;
  this.phase = 'dead'; this.lp.phase = 'dead'; this.deadT = 0; this.target = null;
  var P = this.live.players;
  P[winner].anim = { name: 'celebrate', t: 0 }; P[1 - winner].anim = { name: 'dejected', t: 0 };
};
