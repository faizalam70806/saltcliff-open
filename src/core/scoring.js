// core/scoring.js — pure tennis scoring: points, deuce/ad or No-Ad, games, sets, 7-point tie-break,
// Fast4 (first to 4 games, 5-point sudden-death tie-break at 3-3), 10-point match tie-break.
// Writes: SC.scoring
// Score objects are plain JSON (cloneable). award() mutates the score and returns an info object.

var S = SC.module('scoring', { headless: true, order: 0 });

S.FORMATS = {
  fast4:  { id: 'fast4',  setsToWin: 1, games: 4, tbAt: 3, tbTo: 5, tbSudden: true, tbSwap: 4, noAd: true, noLet: true },
  oneset: { id: 'oneset', setsToWin: 1, games: 6, tbAt: 6, tbTo: 7, tbSwap: 6 },
  bo3:    { id: 'bo3',    setsToWin: 2, games: 6, tbAt: 6, tbTo: 7, tbSwap: 6 },
  bo3mtb: { id: 'bo3mtb', setsToWin: 2, games: 6, tbAt: 6, tbTo: 7, tbSwap: 6, matchTB: 10 }
};

// opts: { noAd, firstServer (0|1), north (slot at the north end, z<0) }
S.create = function (formatId, opts) {
  opts = opts || {};
  var f = S.FORMATS[formatId] || S.FORMATS.bo3;
  return {
    fmt: f.id, noAd: !!(f.noAd || opts.noAd), noLet: !!f.noLet,
    sets: [],            // completed: { g:[a,b], tb:[a,b]|null, winner, mtb:bool }
    g: [0, 0],           // games in the current set
    p: [0, 0],           // points in the current game, or tie-break points when tb != null
    tb: null,            // { to, sudden, first, swap, mtb }
    server: opts.firstServer || 0,
    north: opts.north == null ? 0 : opts.north,
    setsWon: [0, 0],
    winner: null,
    decidingSide: 'deuce',   // No-Ad deciding point: side chosen by the receiver
    points: 0, games: 0
  };
};
S.clone = function (s) { return JSON.parse(JSON.stringify(s)); };
S.format = function (s) { return S.FORMATS[s.fmt]; };
S.receiver = function (s) { return 1 - s.server; };
// -1 if the slot is at the north end (z<0), +1 if south
S.endOf = function (s, slot) { return slot === s.north ? -1 : 1; };
S.inTiebreak = function (s) { return !!s.tb; };
S.setIndex = function (s) { return s.sets.length; };

function tbServer(first, k) {   // k = index of the tie-break point about to be played
  if (k === 0) return first;
  return (Math.floor((k - 1) / 2) % 2 === 0) ? 1 - first : first;
}
// 'deuce' | 'ad' for the point about to be played
S.side = function (s) {
  var k = s.p[0] + s.p[1];
  if (s.tb) return k % 2 === 0 ? 'deuce' : 'ad';
  if (s.noAd && s.p[0] === 3 && s.p[1] === 3) return s.decidingSide || 'deuce';
  return k % 2 === 0 ? 'deuce' : 'ad';
};
S.isDecidingPoint = function (s) { return !s.tb && s.noAd && s.p[0] === 3 && s.p[1] === 3; };

function swapEnds(s, info) { s.north = 1 - s.north; info.changeEnds = true; }

// Award the point to slot w. Returns info:
// { pointWinner, gameWon, setWon, matchWon, isBreak, tbStarted, mtbStarted, changeEnds, sitDown, setBreak, serverBefore, tiebreakPoint }
S.award = function (s, w) {
  var f = S.FORMATS[s.fmt], l = 1 - w;
  var info = { pointWinner: w, gameWon: null, setWon: null, matchWon: null, isBreak: false, tbStarted: false, mtbStarted: false,
    changeEnds: false, sitDown: false, setBreak: false, serverBefore: s.server, tiebreakPoint: !!s.tb, gameServer: s.server };
  if (s.winner != null) return info;
  s.points++;
  s.p[w]++;
  if (s.tb) {
    var tot = s.p[0] + s.p[1], tb = s.tb;
    var won = s.p[w] >= tb.to && (tb.sudden || s.p[w] - s.p[l] >= 2);
    if (won) {
      info.gameWon = w; info.gameServer = tb.first;
      var tbPts = s.p.slice();
      if (tb.mtb) { s.g = [0, 0]; s.g[w] = 1; } else { s.g[w]++; }
      s.games++;
      swapEnds(s, info);                       // change ends after every tie-break
      var nextServer = 1 - tb.first;
      endSet(s, w, info, tbPts, !!tb.mtb);
      if (s.winner == null) s.server = nextServer;
    } else {
      s.server = tbServer(tb.first, tot);
      if (tot % tb.swap === 0) swapEnds(s, info);
    }
    return info;
  }
  var gameWon = s.noAd ? s.p[w] >= 4 : (s.p[w] >= 4 && s.p[w] - s.p[l] >= 2);
  if (!gameWon) return info;
  info.gameWon = w;
  info.isBreak = w !== s.server;
  s.g[w]++; s.games++; s.p = [0, 0];
  var gl = s.g[0] + s.g[1];
  var setWon = (f.tbAt === f.games - 1) ? s.g[w] >= f.games : (s.g[w] >= f.games && s.g[w] - s.g[l] >= 2);
  if (setWon) {
    if (gl % 2 === 1) swapEnds(s, info);
    var lastServer = s.server;
    endSet(s, w, info, null, false);
    if (s.winner == null) {
      s.server = 1 - lastServer;
      maybeMatchTB(s, f, info);
    }
    return info;
  }
  s.server = 1 - s.server;
  if (gl % 2 === 1) { swapEnds(s, info); info.sitDown = gl > 1; }
  if (s.g[0] === f.tbAt && s.g[1] === f.tbAt) {
    s.tb = { to: f.tbTo, sudden: !!f.tbSudden, first: s.server, swap: f.tbSwap, mtb: false };
    info.tbStarted = true;
  }
  return info;
};
function endSet(s, w, info, tbPts, mtb) {
  s.sets.push({ g: s.g.slice(), tb: tbPts, winner: w, mtb: mtb });
  s.setsWon[w]++;
  info.setWon = w; info.setBreak = true;
  s.tb = null; s.p = [0, 0];
  if (s.setsWon[w] >= S.FORMATS[s.fmt].setsToWin) { s.winner = w; info.matchWon = w; return; }
  s.g = [0, 0];
}
function maybeMatchTB(s, f, info) {
  if (f.matchTB && s.setsWon[0] === f.setsToWin - 1 && s.setsWon[1] === f.setsToWin - 1) {
    s.tb = { to: f.matchTB, sudden: false, first: s.server, swap: 6, mtb: true };
    info.mtbStarted = true;
  }
}

// What happens if slot wins the next point (pure)
S.preview = function (s, slot) { return S.award(S.clone(s), slot); };
// Pressure context for the point about to be played
S.context = function (s) {
  var rcv = 1 - s.server, ctx = { breakPoint: false, gamePoint: null, setPoint: null, matchPoint: null, tiebreak: !!s.tb, deciding: S.isDecidingPoint(s) };
  if (s.winner != null) return ctx;
  for (var slot = 0; slot < 2; slot++) {
    var i = S.preview(s, slot);
    if (i.matchWon === slot) ctx.matchPoint = slot;
    else if (i.setWon === slot) ctx.setPoint = slot;
    if (i.gameWon === slot && !s.tb) { ctx.gamePoint = slot; if (slot === rcv) ctx.breakPoint = true; }
  }
  return ctx;
};
// importance 0..1 used by AI for nerves
S.pressure = function (s) {
  var c = S.context(s);
  var p = 0.15;
  if (c.breakPoint) p = 0.55;
  if (c.tiebreak) p = Math.max(p, 0.5);
  if (c.setPoint != null) p = Math.max(p, 0.75);
  if (c.matchPoint != null) p = 1;
  return p;
};

var CALL = ['love', 'fifteen', 'thirty', 'forty'];
var NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
function cap(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
// Score bug strings for the current game: ['15','40'] / ['AD',''] / tie-break numbers
S.display = function (s) {
  var a = s.p[0], b = s.p[1];
  if (s.tb) return [String(a), String(b)];
  if (a >= 3 && b >= 3 && !s.noAd) {
    if (a === b) return ['40', '40'];
    return a > b ? ['AD', '40'] : ['40', 'AD'];
  }
  var m = ['0', '15', '30', '40'];
  return [m[Math.min(a, 3)], m[Math.min(b, 3)]];
};
// Set strings like "6-4 3-2" (current set last). names[] = surnames
S.setLine = function (s) {
  var parts = s.sets.map(function (st) {
    if (st.mtb) return '[' + st.tb[0] + '-' + st.tb[1] + ']';
    return st.g[0] + '-' + st.g[1] + (st.tb ? '(' + Math.min(st.tb[0], st.tb[1]) + ')' : '');
  });
  if (s.winner == null) parts.push(s.tb && s.tb.mtb ? '[' + s.p[0] + '-' + s.p[1] + ']' : s.g[0] + '-' + s.g[1]);
  return parts.join(' ');
};
// Chair umpire's call after a point. info = award() result, names = [surnameA, surnameB]
S.callText = function (s, info, names) {
  var w = info.pointWinner;
  if (info.matchWon != null) {
    var sets = s.sets.map(function (st) { var a = st.g[w], b = st.g[1 - w]; return st.mtb ? (st.tb[w] + '-' + st.tb[1 - w]) : (a + '-' + b); });
    return 'Game, set and match, ' + names[w] + '. ' + sets.join(', ') + '.';
  }
  if (info.setWon != null) {
    var last = s.sets[s.sets.length - 1];
    var sc = last.mtb ? '' : ' ' + cap(NUM[last.g[w]] || String(last.g[w])) + ' games to ' + (NUM[last.g[1 - w]] || last.g[1 - w]) + '.';
    var txt = 'Game and ' + SC.util.ordinal(s.sets.length - 1) + ' set, ' + names[w] + '.' + sc;
    if (info.mtbStarted) txt += ' Match tie-break.';
    return txt;
  }
  if (info.gameWon != null) {
    var g = s.g, t = 'Game, ' + names[w] + '.';
    if (info.tbStarted) return t + ' ' + cap(NUM[g[0]] || String(g[0])) + ' games all. Tie-break.';
    if (g[0] === g[1]) t += ' ' + cap(NUM[g[0]] || String(g[0])) + ' games all.';
    else { var lead = g[0] > g[1] ? 0 : 1; t += ' ' + names[lead] + ' leads ' + (NUM[g[lead]] || g[lead]) + ' games to ' + (NUM[g[1 - lead]] || g[1 - lead]) + '.'; }
    return t;
  }
  if (s.tb) {
    var a = s.p[0], b = s.p[1];
    if (a === b) return cap(NUM[a] || String(a)) + ' all.';
    var ld = a > b ? 0 : 1;
    return cap(NUM[Math.max(a, b)] || String(Math.max(a, b))) + '-' + (NUM[Math.min(a, b)] || Math.min(a, b)) + ', ' + names[ld] + '.';
  }
  var sv = s.server, ps = s.p[sv], pr = s.p[1 - sv];
  if (ps >= 3 && pr >= 3) {
    if (s.noAd && ps === 3 && pr === 3) return 'Deuce. Deciding point.';
    if (ps === pr) return 'Deuce.';
    return 'Advantage, ' + names[ps > pr ? sv : 1 - sv] + '.';
  }
  if (ps === pr) return cap(CALL[ps]) + ' all.';
  return cap(CALL[ps]) + '-' + CALL[pr] + '.';
};
