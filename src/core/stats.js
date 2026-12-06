// core/stats.js — match statistics, derived percentages, session aggregates, serve-speed leaderboard.
// Writes: SC.stats
// Fed only by director events (point:end, game:won, match:new, match:end); replay events ignored.
// Definitions (used by the ?sim calibration table):
//   first serve in % = first serves in / service points
//   ace %            = aces / service points;  DF % = double faults / service points
//   rally length     = strokes in the point incl. the serve (ace = 1); double faults excluded
//   hold %           = service games won by the server / service games (tie-breaks excluded)

var STS = SC.module('stats', { headless: true, order: 0 });

function blank() {
  return { pts: 0, ptsWon: 0, svPts: 0, svWon: 0, firstIn: 0, firstWon: 0, secondPts: 0, secondWon: 0,
    aces: 0, dfs: 0, serviceWinners: 0, winners: 0, ue: 0, fe: 0,
    bpFaced: 0, bpSaved: 0, bpChances: 0, bpWon: 0, svGames: 0, svHeld: 0,
    netPts: 0, netWon: 0, rcvPts: 0, rcvWon: 0,
    fastest: 0, firstKmhSum: 0, firstKmhN: 0, secondKmhSum: 0, secondKmhN: 0, challenges: 0, overturned: 0 };
}
STS.newMatch = function (match) {
  return {
    id: match ? match.id : 'm', surface: match ? match.surface : 'grass', format: match ? match.format : 'bo3',
    players: match ? match.players.map(function (p) { return p.id; }) : ['a', 'b'],
    p: [blank(), blank()],
    points: 0, rallyShots: 0, rallyN: 0, rallyHist: [], longest: 0, tiebreaks: 0, lets: 0,
    momentum: [0], placements: [[], []], winner: null, games: 0
  };
};
STS.recordPoint = function (ms, e) {
  var r = e.result, ctx = e.context || {}, sv = r.server, rv = 1 - sv, w = r.winner;
  var S = ms.p[sv], R = ms.p[rv];
  ms.points++;
  ms.p[w].ptsWon++; S.pts++; R.pts++;
  S.svPts++; R.rcvPts++;
  if (w === sv) S.svWon++; else R.rcvWon++;
  if (r.firstServeIn) { S.firstIn++; if (w === sv) S.firstWon++; }
  else if (!r.doubleFault || r.secondServeIn === false) { S.secondPts++; if (w === sv) S.secondWon++; }
  if (r.ace) S.aces++;
  if (r.serviceWinner) S.serviceWinners++;
  if (r.doubleFault) S.dfs++;
  if (r.type === 'winner') ms.p[w].winners++;
  if (r.type === 'unforcedError') ms.p[1 - w].ue++;
  if (r.type === 'forcedError') ms.p[1 - w].fe++;
  if (ctx.breakPoint) { S.bpFaced++; R.bpChances++; if (w === sv) S.bpSaved++; else R.bpWon++; }
  [0, 1].forEach(function (k) { if (r.netApproach && r.netApproach[k]) { ms.p[k].netPts++; if (w === k) ms.p[k].netWon++; } });
  if (r.firstServeKmh) { S.firstKmhSum += r.firstServeKmh; S.firstKmhN++; S.fastest = Math.max(S.fastest, r.firstServeKmh); }
  if (r.secondServeKmh) { S.secondKmhSum += r.secondServeKmh; S.secondKmhN++; S.fastest = Math.max(S.fastest, r.secondServeKmh); }
  if (!r.doubleFault && r.shots > 0) {
    ms.rallyShots += r.shots; ms.rallyN++; ms.longest = Math.max(ms.longest, r.shots);
    ms.rallyHist[r.shots] = (ms.rallyHist[r.shots] || 0) + 1;
  }
  ms.lets += r.lets || 0;
  var m = ms.momentum[ms.momentum.length - 1] * 0.92 + (w === 0 ? 1 : -1) * (1 + (ctx.breakPoint ? 1 : 0) + (ctx.setPoint != null ? 1.5 : 0) + (ctx.matchPoint != null ? 2 : 0));
  ms.momentum.push(m);
  (r.placements || []).forEach(function (pl) { if (ms.placements[pl.by] && ms.placements[pl.by].length < 600) ms.placements[pl.by].push({ x: pl.x, z: pl.z, inCourt: pl.inCourt !== false }); });
};
STS.recordGame = function (ms, e) {
  ms.games++;
  if (e.tiebreak) { ms.tiebreaks++; return; }
  ms.p[e.server].svGames++;
  if (e.winner === e.server) ms.p[e.server].svHeld++;
};
function pct(a, b) { return b > 0 ? 100 * a / b : 0; }
STS.derive = function (ms) {
  return ms.p.map(function (s) {
    return {
      firstInPct: pct(s.firstIn, s.svPts), firstWonPct: pct(s.firstWon, s.firstIn), secondWonPct: pct(s.secondWon, s.secondPts),
      acePct: pct(s.aces, s.svPts), dfPct: pct(s.dfs, s.svPts), holdPct: pct(s.svHeld, s.svGames),
      bpSaved: s.bpSaved + '/' + s.bpFaced, bpWon: s.bpWon + '/' + s.bpChances, netPct: pct(s.netWon, s.netPts),
      avgFirstKmh: s.firstKmhN ? s.firstKmhSum / s.firstKmhN : 0, avgSecondKmh: s.secondKmhN ? s.secondKmhSum / s.secondKmhN : 0,
      raw: s
    };
  });
};
STS.meanRally = function (ms) { return ms.rallyN ? ms.rallyShots / ms.rallyN : 0; };
// Aggregate over many matches -> one summary row
STS.aggregate = function (list) {
  var a = { matches: list.length, points: 0, svPts: 0, firstIn: 0, aces: 0, dfs: 0, rallyShots: 0, rallyN: 0, svGames: 0, svHeld: 0, tiebreaks: 0, firstKmh: 0, firstKmhN: 0, lets: 0, longest: 0, games: 0 };
  list.forEach(function (ms) {
    a.points += ms.points; a.rallyShots += ms.rallyShots; a.rallyN += ms.rallyN; a.tiebreaks += ms.tiebreaks; a.lets += ms.lets; a.games += ms.games;
    a.longest = Math.max(a.longest, ms.longest);
    ms.p.forEach(function (s) {
      a.svPts += s.svPts; a.firstIn += s.firstIn; a.aces += s.aces; a.dfs += s.dfs; a.svGames += s.svGames; a.svHeld += s.svHeld;
      a.firstKmh += s.firstKmhSum; a.firstKmhN += s.firstKmhN;
    });
  });
  return {
    matches: a.matches, points: a.points, pointsPerMatch: a.matches ? a.points / a.matches : 0, gamesPerMatch: a.matches ? a.games / a.matches : 0,
    firstInPct: pct(a.firstIn, a.svPts), acePct: pct(a.aces, a.svPts), dfPct: pct(a.dfs, a.svPts),
    meanRally: a.rallyN ? a.rallyShots / a.rallyN : 0, holdPct: pct(a.svHeld, a.svGames),
    tiebreaksPerMatch: a.matches ? a.tiebreaks / a.matches : 0, avgFirstKmh: a.firstKmhN ? a.firstKmh / a.firstKmhN : 0,
    letsPerMatch: a.matches ? a.lets / a.matches : 0, longest: a.longest
  };
};

STS.current = null;       // live match stats
STS.history = [];         // completed matches this session
STS.serveBoard = [];      // [{name, code, kmh, kind, surface, serveNumber}] top 10, session-wide
STS.init = function () {
  SC.bus.on('match:new', function (e) { STS.current = STS.newMatch(e.match); });
  SC.bus.on('point:end', function (e) { if (!e.replay && STS.current) STS.recordPoint(STS.current, e); });
  SC.bus.on('game:won', function (e) { if (STS.current) STS.recordGame(STS.current, e); });
  SC.bus.on('challenge:result', function (e) { if (STS.current && STS.current.p[e.slot]) { STS.current.p[e.slot].challenges++; if (e.overturned) STS.current.p[e.slot].overturned++; } });
  SC.bus.on('match:end', function (e) {
    if (!STS.current) return;
    STS.current.winner = e.winner;
    STS.history.push(STS.current);
    if (STS.history.length > 200) STS.history.shift();
  });
  SC.bus.on('serve:struck', function (e) {
    var m = SC.state.match; if (!m || !e.speedKmh) return;
    var p = m.players[e.slot];
    STS.serveBoard.push({ name: p.first + ' ' + p.last, code: p.code, kmh: Math.round(e.speedKmh), kind: e.kind, surface: m.surface, serveNumber: e.serveNumber });
    STS.serveBoard.sort(function (a, b) { return b.kmh - a.kmh; });
    if (STS.serveBoard.length > 10) STS.serveBoard.length = 10;
  });
};
