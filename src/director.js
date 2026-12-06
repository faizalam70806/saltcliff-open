// director.js — the match director: a generator-based scene scheduler and the whole match flow
// (arrival → walk-on → coin toss → warm-up → play with changeovers, set breaks, tie-breaks,
// challenges, violations and rain delays → handshake → ceremony → done → autoplay next match).
// Writes: SC.director, SC.state.match (and its fields), SC.state.live.players[i].driver,
//         SC.state.live.ball.visible/inPlay between phases.
// Headless: init() and playMatchFast() never touch THREE/DOM or the visual modules.
//
// Scheduler (ARCHITECTURE.md §10). A scene is a function* that yields waitables:
//   DR.wait(sec)  DR.waitTask(task, timeout, {cancel})  DR.waitFor(pred(elapsed), timeout)
//   DR.waitPoint(point, timeout)  DR.all([...], timeout)  DR.tween(sec, fn(k))
// or a sub-scene `DR.sub(name, generator, limit)` (its own time limit) or a bare generator.
// A wait resumes when satisfied OR when its timeout expires (every wait has a default timeout);
// the value sent back into the scene is the waitable itself ({timedOut, result, t}).
// A watchdog force-advances a phase that makes no progress for DR.cfg.phaseLimit[phase] seconds.
// Time is simulation time (dt = 0 while paused or replaying), so scenes freeze with the match.

var DR = SC.module('director', { headless: true, order: 10 });
var U = SC.util;

// ------------------------------------------------------------------ tunables (sim seconds)
DR.cfg = {
  gap: 2.0, gapFast: 1.0,                 // between points (gapFast when speed >= 4)
  changeover: 8, setBreak: 14,            // real 90 s / 120 s, scaled down for watchability
  arrival: 10, ferryTimeout: 30, introHold: 3.2, warmup: 8, rainWarmup: 5,
  walkTimeout: 25, taskTimeout: 12, coinTimeout: 6, trueLineTimeout: 9,
  pointTimeout: 180, challengeWindow: 2.5,
  speech: 5, nextMatch: 9, nextMatchQuick: 2.5,
  rainMax: 300, rainCooldown: 90,
  timeViolationRate: 0.004,               // per service point and bounce above four
  codeViolationRate: 0.3,                 // after losing a set, scaled by (1 - mental)
  phaseLimit: { idle: 30, arrival: 90, walkon: 150, toss: 80, warmup: 60, play: 240, changeover: 90,
    setbreak: 120, rain: 600, challenge: 40, ceremony: 220 }
};

DR.phase = 'idle';
DR.running = false;
DR.point = null;            // current rally Point (visual flow) or null
DR.window = null;           // open challenge window {slot, call, until} or null
DR.scene = null;            // the match flow scene
DR.scenes = [];             // extra scenes started with DR.spawn (cancelled by newMatch)
DR.t = 0;                   // director clock (sum of sim dt it has seen)
DR.fill = 0.2;              // crowd fill we last asked for
DR.watchdogTrips = 0;
DR.matchCount = 0;

var nMatch = 0, warm = null, warmN = 0, ticking = false, deferred = [], errSeen = {};
var rainFlag = false, cineOn = false, umpireMoved = false, coinKidMoved = false;
var phaseT = 0, forces = 0, lastRecover = -1e9;
var INTRO = { idle: 1, arrival: 1, walkon: 1, toss: 1, warmup: 1 };

function logErr(where, e) {
  var k = where + '|' + (e && e.message);
  if (errSeen[k]) return;
  errSeen[k] = 1;
  console.error('[director] ' + where + ':', e);
}
function S() { return SC.settings.values; }

// ================================================================== scheduler: waitables
function mk(kind, timeout, poll) {
  return { kind: kind, t: 0, timeout: timeout == null ? 30 : timeout, poll: poll, done: false, timedOut: false, forced: false, result: null, task: null, children: null };
}
// advance a waitable by dt; true when finished (satisfied or timed out)
function advance(w, dt) {
  if (!w) return true;
  if (w.done) return true;
  w.t += dt;
  var ok = false;
  try { ok = !!w.poll(w, dt); } catch (e) { logErr('wait ' + w.kind, e); ok = true; }
  if (ok) { w.done = true; return true; }
  if (w.t >= w.timeout) { w.done = true; w.timedOut = true; if (w.onTimeout) w.onTimeout(w); return true; }
  return false;
}
function cancelWait(w) {
  if (!w || w.done) return;
  if (w.task && w.cancelOnAbort && !w.task.done && w.task.cancel) w.task.cancel();
  if (w.children) w.children.forEach(cancelWait);
  w.done = true; w.timedOut = true; w.forced = true;
}
DR.wait = function (sec) {
  sec = Math.max(0, sec || 0);
  return mk('wait', sec + 1, function (w) { return w.t >= sec; });
};
// task: a Task ({done}); null/undefined counts as already done. opts.cancel: cancel it on timeout.
DR.waitTask = function (task, timeout, opts) {
  var w = mk('task', timeout == null ? DR.cfg.taskTimeout : timeout, function (x) {
    if (!task || typeof task !== 'object' || task.done !== false) { x.result = task && task.result; return true; }
    return false;
  });
  w.task = task || null;
  w.cancelOnAbort = true;
  if (opts && opts.cancel) w.onTimeout = function () { if (task && task.cancel) task.cancel(); };
  return w;
};
DR.waitFor = function (pred, timeout) {
  return mk('for', timeout == null ? 20 : timeout, function (w) { return pred(w.t, w); });
};
DR.waitPoint = function (point, timeout) {
  return mk('point', timeout == null ? DR.cfg.pointTimeout : timeout, function (w) {
    if (!point || point.done || point.broken) { w.result = point ? point.result : null; return true; }
    return false;
  });
};
DR.all = function (list, timeout) {
  list = (list || []).filter(Boolean);
  var tmax = 0;
  list.forEach(function (x) { tmax = Math.max(tmax, x.timeout); });
  var w = mk('all', timeout == null ? tmax + 1 : timeout, function (x, dt) {
    var done = true;
    for (var i = 0; i < list.length; i++) if (!advance(list[i], dt)) done = false;
    if (done) x.result = list.map(function (c) { return c.result; });
    return done;
  });
  w.children = list;
  return w;
};
// calls fn(k) every tick with k 0..1 over sec seconds
DR.tween = function (sec, fn) {
  sec = Math.max(1e-3, sec);
  return mk('tween', sec + 1, function (w) {
    var k = U.clamp(w.t / sec, 0, 1);
    try { fn(k); } catch (e) { logErr('tween', e); }
    return k >= 1;
  });
};
DR.sub = function (name, gen, limit) { return { isSub: true, name: name, gen: gen, limit: limit }; };

// ================================================================== scheduler: scenes
function isGen(o) { return !!o && typeof o.next === 'function' && typeof o.throw === 'function'; }
function Scene(name, gen) { this.name = name; this.stack = []; this.wait = null; this.done = false; this.started = false; this.push(gen, Infinity, name); }
Scene.prototype.push = function (gen, limit, name) { this.stack.push({ gen: gen, limit: limit == null ? Infinity : limit, t: 0, name: name || 'sub' }); };
Scene.prototype.unwind = function (depth) {
  while (this.stack.length > depth) {
    var f = this.stack.pop();
    try { f.gen.return(); } catch (e) { logErr('unwind ' + f.name, e); }
  }
};
Scene.prototype.cancel = function () {
  if (this.done) return;
  cancelWait(this.wait); this.wait = null;
  this.unwind(0);
  this.done = true;
};
// watchdog: make the current wait resolve now (as timed out)
Scene.prototype.force = function () { if (this.wait) cancelWait(this.wait); };
// watchdog: abandon the innermost sub-scene (never the root)
Scene.prototype.killTop = function () {
  if (this.stack.length <= 1) { this.force(); return; }
  cancelWait(this.wait); this.wait = null;
  this.unwind(this.stack.length - 1);
  this.run({ killed: true, timedOut: true });
};
Scene.prototype.tick = function (dt) {
  if (this.done) return;
  var st = this.stack, i;
  for (i = 0; i < st.length; i++) st[i].t += dt;
  for (i = 1; i < st.length; i++) {
    if (st[i].t > st[i].limit) {
      DR.watchdogTrips++;
      cancelWait(this.wait); this.wait = null;
      this.unwind(i);
      this.run({ killed: true, timedOut: true });
      return;
    }
  }
  if (!this.started) { this.started = true; this.run(undefined); return; }
  if (!this.wait) { this.run(undefined); return; }
  if (advance(this.wait, dt)) { var w = this.wait; this.wait = null; this.run(w); }
};
Scene.prototype.run = function (value) {
  var st = this.stack;
  for (var guard = 0; guard < 400 && st.length; guard++) {
    var top = st[st.length - 1], r;
    try { r = top.gen.next(value); }
    catch (e) { logErr('scene ' + top.name, e); st.pop(); value = { error: true }; continue; }
    if (r.done) { st.pop(); value = r.value; continue; }
    var y = r.value;
    if (isGen(y)) { this.push(y, Infinity, top.name + '>'); value = undefined; continue; }
    if (y && y.isSub) { this.push(y.gen, y.limit, y.name); value = undefined; continue; }
    if (!y) { this.wait = null; return; }               // bare yield: resume next tick
    this.wait = y;
    if (advance(y, 0)) { this.wait = null; value = y; continue; }   // already satisfied
    return;
  }
  if (!st.length) this.done = true;
};
// run an extra scene alongside the match flow (cancelled by newMatch). Returns the Scene.
DR.spawn = function (gen, name) {
  var sc = new Scene(name || 'spawn', gen);
  DR.scenes.push(sc);
  return sc;
};
function control(fn) { if (ticking) deferred.push(fn); else fn(); }

// ================================================================== small helpers
var L = SC.layout;
function pid(slot) { return 'player' + slot; }
function pt(x, z) { return { x: x, y: 0, z: z }; }
function live() { return SC.state.live; }
function names(m) { return m.players.map(function (p) { return p.last; }); }
function full(p) { return p.first + ' ' + p.last; }
function titled(p) { return SC.data.title(p) + ' ' + p.last; }
function endOf(m, slot) { return SC.scoring.endOf(m.score, slot); }
function speedNow() { return S().speed || 1; }
function sim(m) { return !m || m.sim; }

function announce(who, kind, text) {
  var m = SC.state.match; if (m && m.sim) return;
  SC.bus.emit('announce', { who: who, kind: kind, text: text });
}
function caption(who, text, dur) { SC.bus.emit('caption', { who: who, text: text, dur: dur || DR.cfg.speech }); }
function flash(text, tone, slot) {
  var p = { text: text, tone: tone || 'white' };
  if (slot === 0 || slot === 1) p.slot = slot;
  SC.bus.emit('flash', p);
}
function crowd(kind, intensity, slot) {
  var p = { kind: kind, intensity: U.clamp(intensity, 0, 1) };
  if (slot === 0 || slot === 1) p.slot = slot;
  SC.bus.emit('crowd:react', p);
}
function cstep(step, slot) {
  var p = { step: step };
  if (slot === 0 || slot === 1) p.slot = slot;
  SC.bus.emit('ceremony:step', p);
}
function setPhase(m, ph) {
  DR.phase = ph;
  phaseT = 0; forces = 0;
  if (!m || m.phase === ph) return;
  var prev = m.phase;
  m.phase = ph;
  SC.bus.emit('match:phase', { phase: ph, prev: prev });
}
function progress() { phaseT = 0; forces = 0; }

// ---- visual modules (all guarded; absent/uninitialised in sim)
function PE() { return SC.people && typeof SC.people.goto === 'function' ? SC.people : null; }
function goTo(id, pos, opts) { var p = PE(); return p ? p.goto(id, pos, Object.assign({ allowCourt: true }, opts || {})) : null; }
function act(id, name, opts) { var p = PE(); return p && p.act ? p.act(id, name, opts || {}) : null; }
function place(id, pos, facing) { var p = PE(); if (p && p.place) p.place(id, pos, facing); }
function face(id, yawOrPoint) { var p = PE(); if (p && p.face) p.face(id, yawOrPoint); }
function hold(id, item) { var p = PE(); if (p && p.hold) p.hold(id, item); }
function show(id, on) { var p = PE(); if (p && p.show) p.show(id, on); }
function crowdDo(fn, arg) { var c = SC.people && SC.people.crowd; if (c && typeof c[fn] === 'function') c[fn](arg); }
function setFill(v) {
  v = U.clamp(v, 0, 1);
  if (Math.abs(v - DR.fill) < 0.01 && v !== 1 && v !== 0) return;
  DR.fill = v; crowdDo('fill', v);
}
function board(spec) { var V = SC.venue; if (V && V.board && typeof V.board.show === 'function') V.board.show(spec); }
function cine(shot) {
  if (S().camMode !== 'broadcast' || !SC.cam || typeof SC.cam.cinematic !== 'function') return;
  SC.cam.cinematic(shot); cineOn = true;
}
function endCine() {
  if (cineOn && SC.cam && typeof SC.cam.endCinematic === 'function') SC.cam.endCinematic();
  cineOn = false;
}
// hand both players to people (syncing the entity to where rally left them) or to rally
function setDriver(who) {
  var P = live().players;
  for (var i = 0; i < 2; i++) {
    var p = P[i];
    if (who === 'people' && p.driver !== 'people') {
      p.driver = 'people';
      place(pid(i), { x: p.pos.x, y: p.pos.y, z: p.pos.z }, p.facing);
    } else p.driver = who;
  }
}
function hideBall() { var b = live().ball; b.visible = false; b.inPlay = false; }
function indoor(m) { return (m && m.surface === 'carpet') || !!(SC.weather && SC.weather.indoor); }
function rainingNow(m) {
  if (indoor(m)) return false;
  var W = SC.weather;
  return !!((W && W.raining) || rainFlag);
}
function rainNeeded(m) { return !m.sim && rainingNow(m) && DR.t >= (m.rainCooldownUntil || 0); }
function gap() { return speedNow() >= 4 ? DR.cfg.gapFast : DR.cfg.gap; }

// ================================================================== match model
function chooseServe(p, r) {
  var w = { bigServer: 0.9, serveVolley: 0.92, allCourt: 0.7, shotMaker: 0.65, counterpuncher: 0.4, clayGrinder: 0.45 }[p.style];
  return r.chance(w == null ? 0.6 : w) ? 'serve' : 'receive';
}
function otherOfGender(id, r) {
  var p = SC.data.player(id), list = SC.data.roster.filter(function (q) { return q.gender === p.gender && q.id !== id; });
  return list.length ? r.pick(list).id : SC.data.roster.filter(function (q) { return q.id !== id; })[0].id;
}
DR.createMatch = function (opts) {
  opts = opts || {};
  var St = S(), ids = (opts.players || [St.playerA, St.playerB]).slice(0, 2);
  var seed = opts.seed || ('m' + (++nMatch) + ':' + SC.rng.seed);
  if (opts.seed) nMatch++;
  var rng = SC.rng.create(seed);
  if (!ids[1] || ids[1] === ids[0]) ids[1] = otherOfGender(ids[0], SC.rng.create(seed + ':pair'));
  var format = SC.scoring.FORMATS[opts.format] ? opts.format : (SC.scoring.FORMATS[St.format] ? St.format : 'bo3');
  var surface = opts.surface || St.surface;
  var noAd = opts.noAd != null ? !!opts.noAd : !!St.noAd;
  var players = ids.map(SC.data.player);
  var tossWinner = rng.int(0, 1), choice = chooseServe(players[tossWinner], rng);
  var firstServer = choice === 'serve' ? tossWinner : 1 - tossWinner;
  var params = SC.config.params || {};
  var m = {
    id: 'M' + nMatch, seed: seed, rng: rng, drng: SC.rng.create(seed + ':director'),
    format: format, noAd: noAd, surface: surface, players: players, phase: 'idle',
    score: SC.scoring.create(format, { noAd: noAd, firstServer: firstServer, north: rng.int(0, 1) }),
    challenges: [3, 3], violations: [{ time: 0, code: 0 }, { time: 0, code: 0 }],
    pointIndex: 0, delay: null, winner: null, log: [], startedAt: SC.clock.time,
    toss: { winner: tossWinner, choice: choice },
    fast: opts.fast != null ? !!opts.fast : !!(params.fast || params.skip),
    sim: false, replayN: 0, nextServe: null, pendingBreak: null, pendingCode: null, pendingPenalty: null,
    rainCooldownUntil: 0, ended: false,
    simTime: 0, time: 0          // match time (sim seconds): playMatchFast advances it per point
  };
  return m;
};
// ctx for SC.rally.createPoint (§9). extra: {serveNumber}
DR.pointCtx = function (m, fast, extra) {
  var s = m.score;
  return {
    match: m, server: s.server, receiver: 1 - s.server, serveNumber: (extra && extra.serveNumber) || 1, side: SC.scoring.side(s),
    serverEnd: SC.scoring.endOf(s, s.server), surface: m.surface, noLet: s.noLet, pressure: SC.scoring.pressure(s),
    rng: m.rng.fork('p' + m.pointIndex + (m.replayN ? 'r' + m.replayN : '')), fast: !!fast,
    advice: [SC.settings.advice(0), SC.settings.advice(1)]
  };
};

// Apply a finished point to the score and emit every score event (same order as the stub), plus
// flashes, crowd reactions, challenge bookkeeping and pending changeovers (visual only).
DR.applyResult = function (m, res) {
  var s = m.score, before = SC.scoring.clone(s), ctx = SC.scoring.context(s);
  var info = SC.scoring.award(s, res.winner);
  var nm = names(m);
  var label = SC.scoring.callText(s, info, nm);
  SC.bus.emit('point:end', { pointIndex: m.pointIndex, result: res, context: ctx, scoreBefore: before, score: s });
  SC.bus.emit('score:changed', { score: s, label: label, info: info });
  if (info.gameWon != null) SC.bus.emit('game:won', { winner: info.gameWon, server: info.gameServer, isBreak: info.isBreak, tiebreak: info.tiebreakPoint, setIndex: s.sets.length - (info.setWon != null ? 1 : 0), games: s.g.slice() });
  if (info.setWon != null) SC.bus.emit('set:won', { winner: info.setWon, setIndex: s.sets.length - 1, games: s.sets[s.sets.length - 1].g.slice(), tb: s.sets[s.sets.length - 1].tb });
  if (info.tbStarted || info.mtbStarted) SC.bus.emit('tiebreak:start', { target: s.tb.to, matchTiebreak: !!info.mtbStarted });
  if (info.changeEnds) SC.bus.emit('ends:changed', { north: s.north });
  // challenges: 3 per set, +1 in a tie-break
  if (info.setWon != null) m.challenges = [3, 3];
  if (info.tbStarted || info.mtbStarted) m.challenges = [m.challenges[0] + 1, m.challenges[1] + 1];
  m.log.push({ i: m.pointIndex, w: res.winner, type: res.type, label: label });
  m.pointIndex++;
  if (!m.sim) {
    SC.bus.emit('announce', { who: 'umpire', kind: 'score', text: label });
    reactToPoint(m, res, info, ctx);
    if (s.winner == null) {
      if (info.setWon != null) {
        m.pendingBreak = { setBreak: true, dur: DR.cfg.setBreak };
        var lo = 1 - info.setWon, mental = (m.players[lo].ratings && m.players[lo].ratings.mental) || 70;
        if (m.drng.chance(DR.cfg.codeViolationRate * 2 * (1 - mental / 100))) m.pendingCode = lo;
      } else if (info.sitDown) m.pendingBreak = { setBreak: false, dur: DR.cfg.changeover };
    }
    progress();
  }
  return info;
};
function reactToPoint(m, res, info, ctxBefore) {
  var w = res.winner, s = m.score;
  if (res.ace) flash('ACE', 'gold', res.server);
  else if (res.doubleFault) flash('DOUBLE FAULT', 'red', res.server);
  if (info.matchWon != null) flash('GAME, SET & MATCH', 'gold', w);
  else if (info.setWon != null) flash('SET ' + m.players[w].last.toUpperCase(), 'gold', w);
  else if (info.isBreak) flash('BREAK', 'blue', w);
  if (info.mtbStarted) flash('MATCH TIE-BREAK', 'white');
  else if (info.tbStarted) flash('TIE-BREAK', 'white');
  if (s.winner == null) {
    var c = SC.scoring.context(s);
    if (c.matchPoint != null) flash('MATCH POINT', 'gold', c.matchPoint);
    else if (c.setPoint != null) flash('SET POINT', 'gold', c.setPoint);
    else if (c.breakPoint) flash('BREAK POINT', 'red', 1 - s.server);
  }
  // crowd
  var kind = 'applause', k = 0.45;
  var shots = res.shots || 0;
  if (res.type === 'ace') { kind = 'applause'; k = 0.55; }
  else if (res.type === 'doubleFault') { kind = 'groan'; k = 0.45; }
  else if (res.type === 'unforcedError') { kind = shots >= 8 ? 'groan' : 'murmur'; k = 0.3 + Math.min(0.3, shots * 0.03); }
  else if (res.type === 'winner') { kind = shots >= 9 ? 'cheer' : 'applause'; k = 0.5 + Math.min(0.4, shots * 0.035); }
  else if (res.type === 'forcedError') { kind = 'applause'; k = 0.4 + Math.min(0.3, shots * 0.03); }
  if (ctxBefore.breakPoint || ctxBefore.setPoint != null) k += 0.15;
  if (info.isBreak || info.setWon != null) { kind = 'cheer'; k = Math.max(k, 0.85); }
  if (info.matchWon != null) { kind = 'cheer'; k = 1; }
  crowd(kind, k, w);
}
function fallbackResult(m, ctx) {
  var r = m.drng, w = r.chance(0.62) ? ctx.server : ctx.receiver;
  return { winner: w, server: ctx.server, serveNumber: 1, firstServeIn: true, secondServeIn: null, ace: false, serviceWinner: false,
    doubleFault: false, serveKind: 'flat', serveTarget: 'T', firstServeKmh: 0, secondServeKmh: 0, shots: 3, type: 'forcedError',
    endingStroke: 'fh', endingBy: w, error: null, netApproach: [false, false], placements: [], lets: 0, duration: 0, closeCall: null, forced: true };
}
function penaltyResult(m, offender) {
  var s = m.score;
  return { winner: 1 - offender, server: s.server, serveNumber: 1, firstServeIn: false, secondServeIn: null, ace: false, serviceWinner: false,
    doubleFault: false, serveKind: 'flat', serveTarget: 'T', firstServeKmh: 0, secondServeKmh: 0, shots: 0, type: 'penalty', penalty: true,
    endingStroke: null, endingBy: null, error: null, netApproach: [false, false], placements: [], lets: 0, duration: 0, closeCall: null };
}
function finishMatch(m) {
  if (m.ended) return;
  m.ended = true;
  m.winner = m.score.winner;
  SC.bus.emit('match:end', { match: m, winner: m.winner, stats: SC.stats.current });
}

// ---- challenges: rules shared by the visual flow and playMatchFast
function canChallenge(m, res) {
  var cc = res && res.closeCall;
  if (!cc) return -1;
  var slot = cc.challenger;
  if (slot !== 0 && slot !== 1) return -1;
  if (res.winner === slot) return -1;            // only the player who lost the point on that call
  if (!(m.challenges[slot] > 0)) return -1;
  return slot;
}
// -> {slot, overturned, outcome:'replay'|'award'|'stands', result, serveNumber}
function judge(m, res, slot) {
  var cc = res.closeCall, overturned = cc.called !== cc.truth;
  var out = { slot: slot, overturned: overturned, outcome: 'stands', result: res, serveNumber: 1 };
  if (!overturned) { m.challenges[slot] = Math.max(0, m.challenges[slot] - 1); return out; }
  var r = Object.assign({}, res, { overturned: true, closeCall: cc });
  if (cc.kind === 'serve' && cc.called === 'in') {
    // the serve was really a fault
    if (res.serveNumber !== 2) { out.outcome = 'replay'; out.serveNumber = 2; return out; }
    out.outcome = 'award';
    out.result = Object.assign(r, { winner: slot, doubleFault: true, secondServeIn: false, ace: false, serviceWinner: false, type: 'doubleFault', shots: 0, error: 'long', endingBy: cc.by });
    return out;
  }
  if (cc.reachable) { out.outcome = 'replay'; out.serveNumber = 1; return out; }
  out.outcome = 'award';
  if (slot === cc.by) {
    // the challenger's own shot was good and could not be returned
    if (cc.kind === 'serve') {
      Object.assign(r, { winner: slot, ace: true, doubleFault: false, type: 'ace', shots: 1, error: null, endingBy: slot, endingStroke: 'serve' });
      if (res.serveNumber === 2) r.secondServeIn = true; else r.firstServeIn = true;
    } else Object.assign(r, { winner: slot, type: 'winner', error: null, endingBy: slot });
  } else Object.assign(r, { winner: slot, type: 'unforcedError', error: 'long', endingBy: cc.by, ace: false, serviceWinner: false });
  out.result = r;
  return out;
}
function challengeResultEvent(m, j, cc) {
  SC.bus.emit('challenge:result', { slot: j.slot, overturned: j.overturned, called: cc.called, truth: cc.truth, margin: cc.margin,
    mark: { x: cc.pos.x, z: cc.pos.z }, remaining: m.challenges[j.slot], outcome: j.outcome });
}

// ================================================================== headless sim
DR.playMatchFast = function (opts) {
  var m = DR.createMatch(Object.assign({}, opts, { fast: true }));
  m.sim = true;
  var prev = SC.state.match;
  SC.state.match = m;
  SC.bus.emit('match:new', { match: m });
  var guard = 0;
  while (m.score.winner == null && guard++ < 3000) {
    var c = DR.pointCtx(m, true, { serveNumber: m.nextServe || 1 });
    m.nextServe = null;
    SC.bus.emit('point:start', { server: c.server, receiver: c.receiver, serveNumber: c.serveNumber, side: c.side, pointIndex: m.pointIndex });
    var p = SC.rally.createPoint(c), g2 = 0;
    while (!p.done && g2++ < 20000) p.step(1 / 60);
    var res = p.done && p.result && (p.result.winner === 0 || p.result.winner === 1) ? p.result : fallbackResult(m, c);
    var slot = canChallenge(m, res);
    if (slot >= 0 && SC.rally.wantsChallenge && SC.rally.wantsChallenge(res.closeCall, slot, m)) {
      SC.bus.emit('challenge:request', { slot: slot, byUser: false });
      var j = judge(m, res, slot);
      challengeResultEvent(m, j, res.closeCall);
      if (j.outcome === 'replay') { m.replayN++; m.nextServe = j.serveNumber; continue; }
      res = j.result;
    }
    m.replayN = 0;
    DR.applyResult(m, res);
    m.simTime += (res.duration || 0) + 25; m.time = m.simTime;
  }
  if (m.score.winner == null) m.score.winner = m.score.setsWon[0] >= m.score.setsWon[1] ? 0 : 1;
  m.phase = 'done';
  finishMatch(m);
  var stats = SC.stats.current;
  SC.state.match = prev;
  return { match: m, stats: stats };
};

// ================================================================== scenes
function* flowScene(m, from) {
  if (from !== 'play') {
    yield DR.sub('arrival', arrivalScene(m), 90);
    yield DR.sub('walkon', walkonScene(m), 150);
    yield DR.sub('toss', tossScene(m), 80);
    yield DR.sub('warmup', warmupScene(m, DR.cfg.warmup, true), DR.cfg.warmup + 40);
  }
  quickStart(m);
  if (m.score.winner == null) yield DR.sub('play', playScene(m), Infinity);
  yield* endFlow(m);
}
function* endFlow(m) {
  finishMatch(m);
  if (!S().skipCeremony && !m.fast && !m.ceremonyDone) yield DR.sub('ceremony', ceremonyScene(m), 220);
  m.ceremonyDone = true;
  setPhase(m, 'done');
  DR.running = false;
  var quick = S().skipCeremony || m.fast, f0 = DR.fill;
  yield DR.tween(quick ? DR.cfg.nextMatchQuick : DR.cfg.nextMatch, function (k) { if (!quick) setFill(U.lerp(f0, 0.55, k)); });
  while (!S().autoplay) yield DR.wait(0.5);
  deferred.push(function () { if (SC.state.match === m) DR.newMatch(DR.nextOpts(m)); });
  yield DR.wait(5);
}

// everything a match needs to be playable, whatever ran (or didn't) before
function quickStart(m) {
  stopWarm(); endCine();
  setDriver('people');
  for (var s = 0; s < 2; s++) {
    var e = endOf(m, s);
    var p = live().players[s];
    if (!m.introDone) place(pid(s), pt(s ? 0.8 : -0.8, e * 12.6), L.netYaw(e));
    else place(pid(s), { x: p.pos.x, y: p.pos.y, z: p.pos.z }, p.facing);
    show(pid(s), true); hold(pid(s), null);
  }
  if (umpireMoved) { place('umpire', pt(L.UMPIRE.x, L.UMPIRE.z), L.UMPIRE.yaw); act('umpire', 'sit', { loop: true }); umpireMoved = false; }
  if (coinKidMoved) { show('coinKid', false); hold('coinKid', null); coinKidMoved = false; }
  if (!m.introDone) setFill(Math.max(DR.fill, 0.95));
  m.introDone = true;
  if (!m.tossShown) {
    m.tossShown = true;
    SC.bus.emit('toss:result', { winner: m.toss.winner, choice: m.toss.choice });
    announce('umpire', 'toss', m.players[m.toss.winner].last + ' won the toss and elected to ' + m.toss.choice + '.');
  }
}

function* arrivalScene(m) {
  setPhase(m, 'arrival');
  setDriver('people'); hideBall();
  var door = L.TUNNEL.clubDoor;
  for (var s = 0; s < 2; s++) { place(pid(s), pt(door.x, door.z), Math.PI / 2); show(pid(s), false); hold(pid(s), null); }
  var ev = SC.data.event, V = SC.venue;
  var ferry = V && typeof V.ferryArrive === 'function' ? V.ferryArrive() : null;
  announce('announcer', 'info', 'The ' + SC.data.brands.ferry + ' is coming alongside - fans for the ' + ev.name + ' ' + ev.round.toLowerCase() + ' are on their way up the cliff.');
  var f0 = Math.min(DR.fill, 0.6);
  yield DR.all([DR.waitTask(ferry, DR.cfg.ferryTimeout), DR.tween(Math.min(4, DR.cfg.arrival * 0.4), function (k) { setFill(U.lerp(DR.fill, Math.max(f0, 0.3), k)); })]);
  crowd('murmur', 0.3);
  var f1 = DR.fill;
  yield DR.tween(DR.cfg.arrival, function (k) { setFill(U.lerp(f1, 0.96, U.ease(k))); });
}

function introText(p) {
  var nat = SC.data.nations[p.nation];
  return 'From ' + (nat ? nat.name : p.nation) + ', ranked number ' + p.rank + ' in the world, with ' + p.titles + ' career title' + (p.titles === 1 ? '' : 's') +
    ' - the ' + String(p.styleLabel || p.style).toLowerCase() + ' - ' + full(p) + '!';
}
function* walkonScene(m) {
  setPhase(m, 'walkon');
  var mouth = L.TUNNEL.mouth, ev = SC.data.event;
  try {
    cine({ target: { x: mouth.x + 2, y: 1, z: mouth.z }, yaw: 35, elev: 22, zoom: 13 });
    announce('announcer', 'intro', 'Ladies and gentlemen, welcome to ' + ev.court + ' for the ' + ev.year + ' ' + ev.name + ' ' + ev.round + '!');
    crowd('applause', 0.5);
    // the lower-ranked player walks out first, the favourite last
    var order = m.players[0].rank > m.players[1].rank ? [0, 1] : [1, 0];
    var start = pt(-22, mouth.z), tasks = [], benchT = [];
    for (var i = 0; i < 2; i++) { var s0 = order[i]; place(pid(s0), pt(start.x - i * 2.5, start.z), Math.PI / 2); show(pid(s0), true); hold(pid(s0), 'racketBag'); }
    yield DR.wait(1.5);
    tasks[0] = goTo(pid(order[0]), pt(mouth.x + 0.5, mouth.z));
    yield DR.wait(2.5);
    tasks[1] = goTo(pid(order[1]), pt(mouth.x + 0.5, mouth.z + 0.8));
    for (i = 0; i < 2; i++) {
      var s = order[i], p = m.players[s];
      yield DR.waitTask(tasks[i], DR.cfg.walkTimeout);
      announce('announcer', 'intro', introText(p));
      caption('announcer', introText(p), DR.cfg.introHold);
      crowd('cheer', 0.75 + 0.1 * i, s);
      act(pid(s), 'wave', { dur: 1.5 });
      yield DR.wait(DR.cfg.introHold);
      var b = L.BENCHES[s];
      benchT[i] = goTo(pid(s), pt(b.x + 0.7, b.z));
    }
    yield DR.all([DR.waitTask(benchT[0], DR.cfg.walkTimeout), DR.waitTask(benchT[1], DR.cfg.walkTimeout)]);
    for (i = 0; i < 2; i++) { face(pid(i), L.BENCHES[i].yaw); hold(pid(i), null); }
    yield DR.wait(1);
  } finally { endCine(); }
}

function* tossScene(m) {
  setPhase(m, 'toss');
  var C = L.COIN_TOSS, nm = names(m);
  try {
    cine({ target: { x: C.x, y: 1, z: C.z }, yaw: 20, elev: 26, zoom: 7 });
    umpireMoved = true; coinKidMoved = true;
    show('coinKid', true);
    var ts = [goTo('umpire', pt(C.x - 1.4, C.z + 0.3)), goTo('coinKid', pt(C.x - 0.7, C.z + 0.7))];
    for (var s = 0; s < 2; s++) ts.push(goTo(pid(s), pt(C.x, endOf(m, s) * 1.0)));
    yield DR.all(ts.map(function (t) { return DR.waitTask(t, DR.cfg.walkTimeout); }));
    for (s = 0; s < 2; s++) face(pid(s), pt(C.x, 0));
    face('umpire', pt(C.x, 0)); face('coinKid', pt(C.x, 0));
    // the lower-ranked player calls
    var caller = m.players[0].rank > m.players[1].rank ? 0 : 1;
    var call = m.drng.chance(0.5) ? 'heads' : 'tails';
    announce('umpire', 'toss', 'Players, the coin toss. ' + nm[caller] + ', your call.');
    yield DR.wait(1.2);
    announce('umpire', 'toss', nm[caller] + ' calls ' + call + '.');
    hold('coinKid', 'coin');
    act('coinKid', 'coin', { dur: 1.5 });
    var W = SC.weather;
    var coin = W && W.fx && typeof W.fx.coin === 'function' ? W.fx.coin({ x: C.x - 0.7, y: 1.3, z: C.z + 0.7 }) : null;
    var cw = yield DR.waitTask(coin, DR.cfg.coinTimeout);
    hold('coinKid', null);
    var face0 = cw && (cw.result === 'heads' || cw.result === 'tails') ? cw.result : null;
    if (!face0) face0 = m.toss.winner === caller ? call : (call === 'heads' ? 'tails' : 'heads');
    var winner = face0 === call ? caller : 1 - caller;
    var choice = winner === m.toss.winner ? m.toss.choice : chooseServe(m.players[winner], m.drng);
    m.toss = { winner: winner, choice: choice, call: call, result: face0 };
    if (m.score.points === 0) m.score.server = choice === 'serve' ? winner : 1 - winner;
    m.tossShown = true;
    announce('umpire', 'toss', 'It is ' + face0 + '. ' + nm[winner] + ' wins the toss and elects to ' + choice + '.');
    SC.bus.emit('toss:result', { winner: winner, choice: choice });
    crowd('applause', 0.35, winner);
    yield DR.wait(1.2);
    var sh = [act(pid(0), 'shake', { dur: 1.4 }), act(pid(1), 'shake', { dur: 1.4 })];
    yield DR.all(sh.map(function (t) { return DR.waitTask(t, 3); }));
    // officials back to their posts
    var ut = goTo('umpire', pt(L.UMPIRE.x + 0.6, L.UMPIRE.z));
    var kt = goTo('coinKid', pt(L.TUNNEL.mouth.x, L.TUNNEL.mouth.z));
    yield DR.wait(1.5);
    endCine();
    yield DR.waitTask(ut, DR.cfg.walkTimeout);
    face('umpire', L.UMPIRE.yaw);
    yield DR.waitTask(act('umpire', 'climb', { dur: 1.2 }), 3);
    place('umpire', pt(L.UMPIRE.x, L.UMPIRE.z), L.UMPIRE.yaw);
    act('umpire', 'sit', { loop: true });
    umpireMoved = false;
    yield DR.waitTask(kt, 6);
    show('coinKid', false); coinKidMoved = false;
  } finally { endCine(); }
}

function stopWarm() {
  if (warm) { try { if (typeof warm.stop === 'function') warm.stop(); } catch (e) { logErr('warmup.stop', e); } }
  warm = null;
}
function startWarm(m) {
  stopWarm();
  if (!SC.rally || typeof SC.rally.warmup !== 'function') return;
  setDriver('rally');
  var ctx = DR.pointCtx(m, false);
  ctx.rng = m.rng.fork('warm' + (warmN++));
  ctx.warmup = true;
  try { warm = SC.rally.warmup(ctx); } catch (e) { logErr('rally.warmup', e); warm = null; }
}
function* warmupScene(m, dur, full0) {
  setPhase(m, 'warmup');
  announce('umpire', 'time', full0 ? 'Two minutes.' : 'Players, a short warm-up please.');
  try {
    startWarm(m);
    yield DR.waitFor(function (t) {
      if (warm && (warm.done || warm.broken) && t < dur - 1.5) startWarm(m);   // a Point-like warm-up that ended early
      return false;
    }, dur);
  } finally { stopWarm(); }
  announce('umpire', 'time', 'Time.');
  hideBall();
}

function* playScene(m) {
  setPhase(m, 'play');
  var first = true;
  while (m.score.winner == null) {
    if (rainNeeded(m)) { yield DR.sub('rain', rainScene(m), DR.cfg.rainMax + 200); setPhase(m, 'play'); first = true; continue; }
    if (m.pendingBreak) {
      var br = m.pendingBreak; m.pendingBreak = null;
      yield DR.sub('changeover', changeoverScene(m, br), br.dur + 60);
      setPhase(m, 'play'); first = true;
      continue;
    }
    if (m.pendingPenalty != null) {
      var off = m.pendingPenalty; m.pendingPenalty = null;
      DR.applyResult(m, penaltyResult(m, off));
      continue;
    }
    if (!first) yield DR.wait(gap());
    first = false;
    if (rainNeeded(m)) continue;
    var ctx = DR.pointCtx(m, false, { serveNumber: m.nextServe || 1 });
    m.nextServe = null;
    timeViolation(m, ctx);
    if (ctx.pressure >= 0.75) crowd('hush', 0.6);
    setDriver('rally');
    SC.bus.emit('point:start', { server: ctx.server, receiver: ctx.receiver, serveNumber: ctx.serveNumber, side: ctx.side, pointIndex: m.pointIndex });
    var point = null;
    try { point = DR.point = SC.rally.createPoint(ctx); } catch (e) { logErr('rally.createPoint', e); DR.point = null; }
    yield DR.waitPoint(point, DR.cfg.pointTimeout);
    var res = point && point.done && point.result && (point.result.winner === 0 || point.result.winner === 1) ? point.result : fallbackResult(m, ctx);
    DR.point = null;
    var j = yield* challengeFlow(m, res);
    if (j && j.outcome === 'replay') {
      m.replayN++; m.nextServe = j.serveNumber;
      announce('umpire', 'let', 'Replay the point' + (j.serveNumber === 2 ? ', second serve.' : ', first serve.'));
      progress();
      continue;
    }
    if (j) res = j.result;
    m.replayN = 0;
    DR.applyResult(m, res);
  }
}

function* challengeFlow(m, res) {
  var slot = canChallenge(m, res);
  if (slot < 0) return null;
  var cc = res.closeCall, dur = DR.cfg.challengeWindow;
  var user = S().adviseSide === slot;
  var ai = !user && !!(SC.rally.wantsChallenge && SC.rally.wantsChallenge(cc, slot, m));
  var win = DR.window = { slot: slot, call: cc.called, until: SC.clock.time + dur, req: null, aiAt: ai ? m.drng.float(0.5, 1.6) : null };
  SC.bus.emit('challenge:open', { slot: slot, call: cc.called, until: win.until });
  yield DR.waitFor(function (t) {
    if (!win.req && win.aiAt != null && t >= win.aiAt) win.req = { byUser: false };
    return !!win.req;
  }, dur);
  if (DR.window === win) DR.window = null;
  if (!win.req) return null;
  var p = m.players[slot];
  SC.bus.emit('challenge:request', { slot: slot, byUser: !!win.req.byUser });
  flash('CHALLENGE', 'white', slot);
  setPhase(m, 'challenge');
  announce('umpire', 'challenge', titled(p) + ' is challenging the call. The ball was called ' + cc.called + '.');
  crowd('murmur', 0.55);
  var j = judge(m, res, slot);
  var B = SC.ball, task = null;
  try {
    task = B && B.trueLine && typeof B.trueLine.show === 'function' ? B.trueLine.show(cc) : null;
    yield DR.waitTask(task, DR.cfg.trueLineTimeout, { cancel: true });
    yield DR.wait(0.4);
  } finally { if (B && B.trueLine && typeof B.trueLine.hide === 'function') B.trueLine.hide(); }
  challengeResultEvent(m, j, cc);
  var truthTxt = 'The ball was ' + cc.truth + '.';
  if (j.outcome === 'stands') {
    announce('umpire', 'challenge', truthTxt + ' The call stands. ' + p.last + ' has ' + m.challenges[slot] + ' challenge' + (m.challenges[slot] === 1 ? '' : 's') + ' remaining.');
    crowd('groan', 0.4, slot);
  } else {
    flash('OVERTURNED', 'gold', slot);
    announce('umpire', 'challenge', truthTxt + (j.outcome === 'replay' ? ' The call is overturned.' : ' Point, ' + p.last + '.'));
    crowd('cheer', 0.6, slot);
  }
  yield DR.wait(0.8);
  setPhase(m, 'play');
  return j;
}

function timeViolation(m, ctx) {
  var p = m.players[ctx.server], b = (p.serve && p.serve.bounces) || 3;
  if (b < 5) return;
  if (!m.drng.chance(DR.cfg.timeViolationRate * (b - 4) * (1 + ctx.pressure))) return;
  var v = m.violations[ctx.server];
  v.time++;
  var penalty = v.time === 1 ? 'warning' : 'first serve';
  SC.bus.emit('violation', { slot: ctx.server, kind: 'time', offence: 'time violation', penalty: penalty });
  flash('TIME VIOLATION', 'red', ctx.server);
  if (penalty === 'warning') announce('umpire', 'violation', 'Time violation, warning, ' + titled(p) + '.');
  else { announce('umpire', 'violation', 'Time violation, fault, ' + titled(p) + '. Second serve.'); ctx.serveNumber = 2; }
}
function codeViolation(m, slot) {
  var p = m.players[slot], v = m.violations[slot];
  v.code++;
  var penalty = v.code === 1 ? 'warning' : 'point';
  SC.bus.emit('violation', { slot: slot, kind: 'code', offence: 'racket abuse', penalty: penalty });
  flash('CODE VIOLATION', 'red', slot);
  announce('umpire', 'violation', 'Code violation, racket abuse, ' + (penalty === 'warning' ? 'warning' : 'point penalty') + ', ' + titled(p) + '.');
  crowd('murmur', 0.5, slot);
  if (penalty === 'point') m.pendingPenalty = slot;
}

function* changeoverScene(m, br) {
  setPhase(m, br.setBreak ? 'setbreak' : 'changeover');
  var t0 = DR.t, dur = br.dur;
  SC.bus.emit('changeover:start', { duration: dur, setBreak: !!br.setBreak });
  setDriver('people'); hideBall();
  board({ kind: 'score' });
  if (m.pendingCode != null) {
    var off = m.pendingCode; m.pendingCode = null;
    yield DR.waitTask(act(pid(off), 'dejected', { dur: 1.2 }), 2.5);
    codeViolation(m, off);
  }
  var tw = [0, 1].map(function (s) { var b = L.BENCHES[s]; return DR.waitTask(goTo(pid(s), pt(b.x + 0.55, b.z)), DR.cfg.walkTimeout); });
  yield DR.all(tw, Math.max(3, dur * 0.6));
  for (var s = 0; s < 2; s++) { face(pid(s), L.BENCHES[s].yaw); act(pid(s), 'sit', { loop: true }); }
  var order = m.drng.chance(0.5) ? ['towel', 'bottle'] : ['bottle', 'towel'];
  var left = function () { return dur - (DR.t - t0); };
  for (var k = 0; k < 2 && left() > 2.6; k++) {
    var acts = [];
    for (s = 0; s < 2; s++) {
      var item = order[(k + s) % 2];
      hold(pid(s), item);
      acts.push(DR.waitTask(act(pid(s), item === 'towel' ? 'towel' : 'drink', { dur: 2 }), 3));
    }
    yield DR.all(acts, Math.min(3, left() - 0.5));
    hold(pid(0), null); hold(pid(1), null);
    for (s = 0; s < 2; s++) act(pid(s), 'sit', { loop: true });
  }
  if (left() > 1.2) yield DR.wait(left() - 1.2);
  announce('umpire', 'time', 'Time.');
  yield DR.all([DR.waitTask(act(pid(0), 'stand', { dur: 0.8 }), 1.5), DR.waitTask(act(pid(1), 'stand', { dur: 0.8 }), 1.5)]);
  SC.bus.emit('changeover:end', {});
}

function* rainScene(m) {
  setPhase(m, 'rain');
  var W = SC.weather;
  m.delay = { start: SC.clock.time, elapsed: 0 };
  SC.bus.emit('rain:delay', { state: 'start', elapsed: 0 });
  flash('RAIN DELAY', 'blue');
  announce('umpire', 'info', 'Play is suspended due to rain. Covers on, please.');
  crowd('groan', 0.5);
  try {
    setDriver('people'); hideBall();
    crowdDo('umbrellas', true);
    board({ kind: 'text', text: 'RAIN DELAY' });
    var cov = W && typeof W.pullCovers === 'function' ? W.pullCovers(true) : null;
    var mouth = L.TUNNEL.mouth;
    var tw = [0, 1].map(function (s) { var b = L.BENCHES[s]; return goTo(pid(s), pt(b.x + 0.55, b.z)); });
    yield DR.all([DR.waitTask(tw[0], DR.cfg.walkTimeout), DR.waitTask(tw[1], DR.cfg.walkTimeout)], 12);
    hold(pid(0), 'racketBag'); hold(pid(1), 'racketBag');
    var off = [0, 1].map(function (s) { return goTo(pid(s), pt(mouth.x - 1.5 - s * 1.2, mouth.z + (s ? 0.6 : -0.6))); });
    yield DR.all([DR.waitTask(cov, 40), DR.waitTask(off[0], DR.cfg.walkTimeout), DR.waitTask(off[1], DR.cfg.walkTimeout)]);
    var w = yield DR.waitFor(function () { return !rainingNow(m); }, DR.cfg.rainMax);
    if (w.timedOut) m.rainCooldownUntil = DR.t + DR.cfg.rainCooldown;
    announce('umpire', 'info', indoor(m) ? 'The roof is closed - play will resume shortly.' : 'The rain has stopped. Covers off, please.');
    var covOff = W && typeof W.pullCovers === 'function' ? W.pullCovers(false) : null;
    crowdDo('umbrellas', false);
    var back = [0, 1].map(function (s) { var b = L.BENCHES[s]; return goTo(pid(s), pt(b.x + 0.55, b.z)); });
    yield DR.all([DR.waitTask(covOff, 40), DR.waitTask(back[0], DR.cfg.walkTimeout), DR.waitTask(back[1], DR.cfg.walkTimeout)]);
    hold(pid(0), null); hold(pid(1), null);
    board({ kind: 'score' });
  } finally {
    crowdDo('umbrellas', false);
    var el = m.delay ? m.delay.elapsed : 0;
    m.delay = null;
    SC.bus.emit('rain:delay', { state: 'end', elapsed: el });
  }
  crowd('applause', 0.5);
  yield* warmupScene(m, DR.cfg.rainWarmup, false);
}

function speechRunnerUp(p, w) {
  return 'Congratulations, ' + w.first + ' - you were too good today. Thank you to my team, to the ball kids, and to all of you here in ' + SC.data.event.town + '. I will be back next year!';
}
function speechWinner(p, l) {
  var nat = SC.data.nations[p.nation], st = SC.data.staff;
  return 'Thank you, ' + l.first + ', for an incredible final. Thank you to ' + st.umpire.title + ' ' + st.umpire.last + ' in the chair, the ball kids, the ground staff and everyone at ' +
    SC.data.event.venue + '. This one is for ' + (nat ? nat.name : 'home') + '!';
}
function speechSponsor(w, l) {
  var st = SC.data.staff.sponsorRep, sp = SC.data.sponsors[0];
  return 'On behalf of ' + sp.name + ' ' + sp.tag + ', congratulations to ' + full(w) + ' and ' + full(l) + ' on a magnificent final. See you next year in ' + SC.data.event.town + '. (' + full(st) + ')';
}
function* ceremonyScene(m) {
  var w = m.winner, l = 1 - w, pw = m.players[w], pl = m.players[l], cd = SC.data.staff, ev = SC.data.event;
  var ST = L.CEREMONY.stage, TT = L.CEREMONY.trophyTable, wait = DR.cfg.walkTimeout;
  setPhase(m, 'ceremony');
  try {
    setDriver('people'); hideBall();
    crowdDo('stand', true);
    act(pid(w), 'celebrate', { dur: 2 });
    act(pid(l), 'dejected', { dur: 2 });
    yield DR.wait(2);
    // handshake at the net
    cstep('handshake');
    cine({ target: { x: 0, y: 1, z: 0 }, yaw: 15, elev: 24, zoom: 8 });
    var h = [0, 1].map(function (s) { return DR.waitTask(goTo(pid(s), pt(0.3, endOf(m, s) * 0.55)), wait); });
    yield DR.all(h);
    face(pid(0), pt(0.3, endOf(m, 1))); face(pid(1), pt(0.3, endOf(m, 0)));
    yield DR.all([DR.waitTask(act(pid(0), 'shake', { dur: 1.8 }), 3), DR.waitTask(act(pid(1), 'shake', { dur: 1.8 }), 3)]);
    crowd('applause', 0.8);
    // thank the umpire
    cstep('umpire');
    umpireMoved = true;
    var U0 = L.UMPIRE;
    var um = [goTo('umpire', pt(U0.x + 0.9, U0.z))].concat([0, 1].map(function (s) { return goTo(pid(s), pt(U0.x + 1.8, endOf(m, s) * 0.6)); }));
    yield DR.all(um.map(function (t) { return DR.waitTask(t, wait); }));
    face('umpire', pt(U0.x + 1.8, 0)); face(pid(0), pt(U0.x + 0.9, U0.z)); face(pid(1), pt(U0.x + 0.9, U0.z));
    yield DR.all([DR.waitTask(act(pid(w), 'shake', { dur: 1.2 }), 2.5), DR.waitTask(act('umpire', 'shake', { dur: 2.4 }), 3.5)]);
    yield DR.waitTask(act(pid(l), 'shake', { dur: 1.2 }), 2.5);
    // the stage
    cstep('stage');
    cine({ target: { x: ST.x, y: 1.2, z: ST.z }, yaw: 0, elev: 16, zoom: 9 });
    board({ kind: 'text', text: 'CHAMPION ' + pw.last.toUpperCase() });
    var stg = [goTo(pid(w), pt(ST.x - 0.6, ST.z)), goTo(pid(l), pt(ST.x - 2.4, ST.z)), goTo('sponsorRep', pt(ST.x + 1.4, ST.z)),
      goTo('tournamentDirector', pt(TT.x, TT.z + 0.6)), goTo('announcer', pt(ST.x - 4, ST.z - 0.5))];
    show('sponsorRep', true); show('tournamentDirector', true); show('announcer', true);
    yield DR.all(stg.map(function (t) { return DR.waitTask(t, wait); }));
    ['player0', 'player1', 'sponsorRep', 'tournamentDirector', 'announcer'].forEach(function (id) { face(id, L.CEREMONY.yaw); });
    hold('announcer', 'mic');
    announce('announcer', 'info', 'Ladies and gentlemen, the presentation of the ' + ev.year + ' ' + ev.name + ' trophies, presented by ' + full(cd.sponsorRep) + ' of ' + SC.data.sponsors[0].name + '.');
    yield DR.wait(3);
    // runner-up plate
    cstep('runnerup', l);
    hold('sponsorRep', 'plate');
    yield DR.waitTask(goTo('sponsorRep', pt(ST.x - 2.4, ST.z + 0.8)), 8);
    hold('sponsorRep', null); hold(pid(l), 'plate');
    act(pid(l), 'plate', { dur: 2.5 });
    announce('announcer', 'info', 'Your runner-up: ' + full(pl) + '!');
    crowd('applause', 0.8, l);
    yield DR.wait(2.5);
    cstep('speech', l);
    caption(full(pl), speechRunnerUp(pl, pw), DR.cfg.speech);
    act(pid(l), 'speech', { dur: DR.cfg.speech });
    yield DR.wait(DR.cfg.speech);
    crowd('applause', 0.6, l);
    // trophy
    cstep('trophy', w);
    hold('tournamentDirector', 'trophy');
    yield DR.waitTask(goTo('tournamentDirector', pt(ST.x - 0.6, ST.z + 0.8)), 8);
    hold('tournamentDirector', null); hold(pid(w), 'trophy');
    announce('announcer', 'info', 'Your ' + ev.year + ' ' + ev.name + ' champion: ' + full(pw) + '!');
    act(pid(w), 'trophy', { dur: 3 });
    crowd('cheer', 1, w);
    flash('CHAMPION', 'gold', w);
    cstep('streamers');
    var W = SC.weather;
    if (W && W.fx) {
      if (typeof W.fx.streamers === 'function') W.fx.streamers({ x: ST.x, y: 2, z: ST.z });
      if (typeof W.fx.confetti === 'function') W.fx.confetti();
    }
    yield DR.wait(3);
    cstep('speech', w);
    caption(full(pw), speechWinner(pw, pl), DR.cfg.speech);
    act(pid(w), 'speech', { dur: DR.cfg.speech });
    yield DR.wait(DR.cfg.speech);
    crowd('cheer', 0.8, w);
    cstep('speech');
    caption(full(cd.sponsorRep), speechSponsor(pw, pl), DR.cfg.speech);
    act('sponsorRep', 'speech', { dur: DR.cfg.speech });
    yield DR.wait(DR.cfg.speech);
    crowd('applause', 0.7);
    act(pid(w), 'trophy', { dur: 2 });
    yield DR.wait(2);
    cstep('done');
  } finally {
    endCine();
    crowdDo('stand', false);
    hold('announcer', null);
  }
}

// ================================================================== control API
function stopAll() {
  if (DR.scene) DR.scene.cancel();
  DR.scenes.forEach(function (sc) { sc.cancel(); });
  DR.scenes = [];
  DR.scene = null;
  stopWarm();
  DR.point = null;
  DR.window = null;
  endCine();
  var B = SC.ball;
  if (B && B.trueLine && typeof B.trueLine.hide === 'function') { try { B.trueLine.hide(); } catch (e) { logErr('trueLine.hide', e); } }
}
// next autoplay match: a new random pair of one gender, keeping the surface/format settings
DR.nextOpts = function (prevMatch) {
  var r = SC.rng.stream('director'), St = S();
  var genders = ['M', 'W'], g = r.pick(genders);
  var pool = SC.data.roster.filter(function (p) { return p.gender === g; });
  if (pool.length < 2) pool = SC.data.roster.slice();
  var prevIds = prevMatch ? prevMatch.players.map(function (p) { return p.id; }).sort().join() : '';
  var pair = null;
  for (var k = 0; k < 8; k++) {
    var sh = r.shuffle(pool.slice()), cand = [sh[0].id, sh[1].id];
    pair = cand;
    if (cand.slice().sort().join() !== prevIds) break;
  }
  return { format: St.format, surface: St.surface, noAd: St.noAd, players: pair };
};
DR.newMatch = function (opts) {
  if (ticking) { deferred.push(function () { DR.newMatch(opts); }); return null; }
  stopAll();
  var m = DR.createMatch(opts || {});
  SC.state.match = m;
  DR.matchCount++;
  rainFlag = false;
  var St = SC.settings;
  // keep the drawer in step with what is being played (equal values do not re-emit)
  if (St.get('surface') !== m.surface) St.set('surface', m.surface);
  if (St.get('format') !== m.format) St.set('format', m.format);
  if (St.get('playerA') !== m.players[0].id) St.set('playerA', m.players[0].id);
  if (St.get('playerB') !== m.players[1].id) St.set('playerB', m.players[1].id);
  DR.phase = 'idle'; phaseT = 0; forces = 0;
  DR.running = true;
  var P = live().players;
  P[0].driver = 'people'; P[1].driver = 'people';
  hideBall();
  [0, 1].forEach(function (s) { hold(pid(s), null); });
  SC.bus.emit('match:new', { match: m });
  var skip = m.fast || !!S().skipIntro;
  DR.scene = new Scene('match', flowScene(m, skip ? 'play' : 'intro'));
  return m;
};
DR.skip = function (what) {
  if (ticking) { deferred.push(function () { DR.skip(what); }); return true; }
  var m = SC.state.match;
  if (!m || m.sim) return false;
  if (what === 'intro' && INTRO[m.phase] && m.score.winner == null) {
    stopAll();
    DR.scene = new Scene('match', flowScene(m, 'play'));
    return true;
  }
  if (what === 'ceremony' && (m.phase === 'ceremony' || m.phase === 'done')) {
    DR.newMatch(DR.nextOpts(m));
    return true;
  }
  return false;
};
// user challenge (UI). Allowed only for the advised slot, inside its open window, with challenges left.
DR.challenge = function (slot) {
  var w = DR.window, m = SC.state.match;
  if (!w || !m || w.slot !== slot || w.req) return false;
  if (!(m.challenges[slot] > 0)) return false;
  if (S().adviseSide !== slot) return false;
  w.req = { byUser: true };
  return true;
};
DR.canChallenge = function (slot) {
  var w = DR.window, m = SC.state.match;
  return !!(w && m && w.slot === slot && !w.req && m.challenges[slot] > 0 && S().adviseSide === slot);
};

// ================================================================== lifecycle
DR.init = function () {
  SC.bus.on('ui:newMatch', function (e) { control(function () { DR.newMatch(e && e.opts); }); });
  SC.bus.on('ui:skip', function (e) { if (e && e.what) DR.skip(e.what); });
  SC.bus.on('ui:challenge', function (e) { if (e) DR.challenge(e.slot); });
  SC.bus.on('rain:start', function () { rainFlag = true; });
  SC.bus.on('rain:stop', function () { rainFlag = false; });
  SC.bus.on('point:let', function (e) {
    var m = SC.state.match;
    if (!m || m.sim || !DR.point || e.replay) return;
    announce('umpire', 'let', 'Let. ' + (live().point.serveNumber === 2 ? 'Second' : 'First') + ' serve.');
  });
  SC.bus.on('call', function (e) {
    var m = SC.state.match;
    if (!m || m.sim || !DR.point || e.replay) return;
    if (e.kind === 'fault' || e.kind === 'footfault') {
      var second = live().point.serveNumber === 2;
      announce('umpire', 'fault', e.kind === 'footfault' ? 'Foot fault.' : (second ? 'Double fault.' : 'Fault.'));
    }
  });
  SC.bus.on('setting:changed', function (e) {
    var m = SC.state.match;
    if (!m || m.sim) return;
    if (e.key === 'surface' && e.value) m.surface = e.value;           // takes effect from the next point
    if (e.key === 'camMode' && e.value !== 'broadcast') endCine();
    if (e.key === 'skipIntro' && e.value && INTRO[m.phase]) DR.skip('intro');
    if (e.key === 'skipCeremony' && e.value && m.phase === 'ceremony') DR.skip('ceremony');
  });
};
DR.initVisual = function () { DR.newMatch(); };

function stepPlayable(p, dt, what) {
  if (!p || p.done || p.broken) return;
  try { p.step(dt); } catch (e) { logErr(what + '.step', e); p.broken = true; }
}
DR.update = function (dt) {
  if (!(dt > 0)) return;
  DR.t += dt;
  var m = SC.state.match;
  if (!m || m.sim) return;
  m.simTime += dt; m.time = m.simTime;
  if (m.delay) m.delay.elapsed += dt;
  stepPlayable(DR.point, dt, 'point');
  stepPlayable(warm, dt, 'warmup');
  // watchdog: a phase that makes no progress for too long is forced on
  phaseT += dt;
  var lim = m.phase === 'rain' ? DR.cfg.rainMax + 300 : DR.cfg.phaseLimit[m.phase];
  if (lim && phaseT > lim && DR.scene && !DR.scene.done) {
    DR.watchdogTrips++;
    phaseT = 0; forces++;
    if (forces >= 3) { forces = 0; ticking = true; try { DR.scene.killTop(); } finally { ticking = false; } }
    else DR.scene.force();
  }
  ticking = true;
  try {
    if (DR.scene) DR.scene.tick(dt);
    for (var i = 0; i < DR.scenes.length; i++) DR.scenes[i].tick(dt);
    DR.scenes = DR.scenes.filter(function (sc) { return !sc.done; });
  } catch (e) { logErr('tick', e); }
  finally { ticking = false; }
  // recovery: the flow scene died (error) before the match was over
  if (SC.state.match === m && (!DR.scene || DR.scene.done) && !deferred.length && DR.t - lastRecover > 2) {
    lastRecover = DR.t;
    DR.scene = new Scene('match', m.score.winner == null ? flowScene(m, 'play') : endFlow(m));
  }
  var q = deferred; deferred = [];
  for (var k = 0; k < q.length; k++) { try { q[k](); } catch (e2) { logErr('deferred', e2); } }
};
