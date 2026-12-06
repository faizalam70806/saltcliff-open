// stubs/director.js — minimal stand-in for src/director.js: creates matches, loops points with
// scoring, emits the match events, and provides playMatchFast() for the headless sim.
var DR = SC.module('director', { headless: true, order: 10 });
var nMatch = 0;

DR.createMatch = function (opts) {
  opts = opts || {};
  var S = SC.settings.values, ids = opts.players || [S.playerA, S.playerB];
  var seed = opts.seed || ('m' + (++nMatch) + ':' + SC.rng.seed);
  var rng = SC.rng.create(seed);
  var format = opts.format || S.format, surface = opts.surface || S.surface;
  var firstServer = rng.int(0, 1);
  var m = {
    id: 'M' + nMatch, seed: seed, rng: rng, format: format, noAd: opts.noAd != null ? opts.noAd : S.noAd, surface: surface,
    players: ids.map(SC.data.player), phase: 'idle', fast: !!opts.fast,
    score: SC.scoring.create(format, { noAd: opts.noAd != null ? opts.noAd : S.noAd, firstServer: firstServer, north: rng.int(0, 1) }),
    challenges: [3, 3], violations: [{ time: 0, code: 0 }, { time: 0, code: 0 }],
    pointIndex: 0, delay: null, winner: null, log: [], startedAt: SC.clock.time, toss: { winner: firstServer, choice: 'serve' }
  };
  return m;
};
DR.pointCtx = function (m, fast) {
  var s = m.score;
  return {
    match: m, server: s.server, receiver: 1 - s.server, serveNumber: 1, side: SC.scoring.side(s),
    serverEnd: SC.scoring.endOf(s, s.server), surface: m.surface, noLet: s.noLet, pressure: SC.scoring.pressure(s),
    rng: m.rng.fork('p' + m.pointIndex), fast: !!fast,
    advice: [SC.settings.advice(0), SC.settings.advice(1)]
  };
};
DR.applyResult = function (m, res) {
  var s = m.score, before = SC.scoring.clone(s), ctx = SC.scoring.context(s);
  var info = SC.scoring.award(s, res.winner);
  var names = m.players.map(function (p) { return p.last; });
  var label = SC.scoring.callText(s, info, names);
  SC.bus.emit('point:end', { pointIndex: m.pointIndex, result: res, context: ctx, scoreBefore: before, score: s });
  SC.bus.emit('score:changed', { score: s, label: label, info: info });
  if (info.gameWon != null) SC.bus.emit('game:won', { winner: info.gameWon, server: info.gameServer, isBreak: info.isBreak, tiebreak: info.tiebreakPoint, setIndex: s.sets.length - (info.setWon != null ? 1 : 0), games: s.g.slice() });
  if (info.setWon != null) SC.bus.emit('set:won', { winner: info.setWon, setIndex: s.sets.length - 1, games: s.sets[s.sets.length - 1].g.slice(), tb: s.sets[s.sets.length - 1].tb });
  if (info.tbStarted || info.mtbStarted) SC.bus.emit('tiebreak:start', { target: s.tb.to, matchTiebreak: !!info.mtbStarted });
  if (info.changeEnds) SC.bus.emit('ends:changed', { north: s.north });
  if (!m.fast) SC.bus.emit('announce', { who: 'umpire', kind: 'score', text: label });
  m.pointIndex++;
  return info;
};
DR.playMatchFast = function (opts) {
  var m = DR.createMatch(Object.assign({}, opts, { fast: true }));
  var prev = SC.state.match;
  SC.state.match = m;
  SC.bus.emit('match:new', { match: m });
  var guard = 0;
  while (m.score.winner == null && guard++ < 2000) {
    var c = DR.pointCtx(m, true);
    SC.bus.emit('point:start', { server: c.server, receiver: c.receiver, serveNumber: 1, side: c.side, pointIndex: m.pointIndex });
    var p = SC.rally.createPoint(c), g2 = 0;
    while (!p.done && g2++ < 20000) p.step(1 / 60);
    DR.applyResult(m, p.result);
  }
  m.winner = m.score.winner;
  var stats = SC.stats.current;
  SC.bus.emit('match:end', { match: m, winner: m.winner, stats: stats });
  SC.state.match = prev;
  return { match: m, stats: stats };
};
DR.newMatch = function (opts) {
  var m = DR.createMatch(opts);
  SC.state.match = m;
  DR.point = null; DR.wait = 0.5;
  SC.bus.emit('match:new', { match: m });
  setPhase(m, 'play');
  return m;
};
function setPhase(m, ph) { var prev = m.phase; m.phase = ph; SC.bus.emit('match:phase', { phase: ph, prev: prev }); }
DR.challenge = function () { return false; };
DR.skip = function () {};
DR.init = function () {
  SC.bus.on('ui:newMatch', function (e) { DR.newMatch(e && e.opts); });
};
DR.initVisual = function () { DR.newMatch(); };
DR.update = function (dt) {
  var m = SC.state.match;
  if (!m || dt <= 0) return;
  if (m.phase === 'done') { DR.wait -= dt; if (DR.wait <= 0 && SC.settings.get('autoplay')) DR.newMatch(); return; }
  if (!DR.point) {
    DR.wait -= dt;
    if (DR.wait > 0) return;
    var c = DR.pointCtx(m, false);
    SC.bus.emit('point:start', { server: c.server, receiver: c.receiver, serveNumber: 1, side: c.side, pointIndex: m.pointIndex });
    DR.point = SC.rally.createPoint(c);
  }
  DR.point.step(dt);
  if (DR.point.done) {
    DR.applyResult(m, DR.point.result);
    DR.point = null; DR.wait = 0.6;
    if (m.score.winner != null) { m.winner = m.score.winner; setPhase(m, 'done'); DR.wait = 6; SC.bus.emit('match:end', { match: m, winner: m.winner, stats: SC.stats.current }); }
  }
};
