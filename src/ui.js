// ui.js — everything DOM: broadcast score bug, speed gun, flashes, captions, challenge / rain /
// pause banners, toasts, the control drawer (right panel; a bottom sheet at <= 640 px) with match,
// venue, player-box, camera, display, stats and commentary sections, keyboard shortcuts, and the
// two-voice commentary generator (emits `commentary`).
// Writes: SC.ui   (plus SC.settings.set(...) and SC.cutaway.enabled)
//
// Bus listeners are attached in init() (so the first match:new is seen); the DOM is built in
// initVisual(). Event handlers only record state and set dirty flags; the DOM is touched in a
// 10 Hz tick from update(), and only where something changed. Canvases redraw only when visible.

var UI = SC.module('ui', { order: 80 });
var U = SC.util;

var SPEEDS = [0.5, 1, 2, 4, 8];
var FORMAT_LABELS = { fast4: 'Fast4 set', oneset: 'One set', bo3: 'Best of 3', bo3mtb: 'Best of 3 + match tie-break' };
var TONES = { gold: '#f2c14e', red: '#ff6f91', blue: '#6ec1ee', white: '#f2f0ea' };
var SLOT_COLORS = ['#34d1bf', '#ff9f1c'];
var PHASE_LABELS = { idle: 'Standby', arrival: 'Fans arriving', walkon: 'Walk-on', toss: 'Coin toss', warmup: 'Warm-up', play: 'Live',
  changeover: 'Changeover', setbreak: 'Set break', rain: 'Rain delay', challenge: 'TrueLine review', ceremony: 'Ceremony', done: 'Final' };
var SURF_NOTES = {
  grass: 'Grass rewards the first strike. Watch those first-serve percentages.',
  clay: 'On this red clay you have to win every point twice.',
  hard: 'Acrylic hard court, true bounce. There is nowhere to hide today.',
  carpet: 'Roof closed, carpet quick. This one will be decided on serve.'
};
var RATING_KEYS = ['serve', 'return', 'forehand', 'backhand', 'volley', 'movement', 'consistency', 'power', 'spin', 'touch', 'net', 'mental', 'stamina'];

// ------------------------------------------------------------------ commentary templates
// pbp = play-by-play (Gil Farrow), color = analyst (Petra Lund). {placeholders} are filled per event.
var TPL = {
  welcome: ['Good {tod}, and welcome to Centre Court for the final of the Saltcliff Open: {a} against {b} on {surface}.',
    'We are live from the Saltcliff Lawn & Racquet Club, where {a} meets {b} for the title.',
    'It is {a} versus {b}, and the Saltcliff Open trophy is on the line.'],
  welcomeC: ['{surfNote}', 'I fancy this one to go the distance, Gil.', 'Two very different games. This should be fascinating.'],
  intro: ['Here comes {full} of {nation}, world number {rank}, {titles} career titles.',
    'Walking out now, {full}: {style}, {age} years old, from {nation}.',
    '{full} emerges from the tunnel to a big Saltcliff welcome.'],
  introC: ['Keep an eye on the signature: {sig}.', '{bio}', 'What I love about {name}: {sig}.'],
  toss: ['{name} wins the toss and elects to {choice}.', 'The coin toss goes to {name}, who will {choice}.'],
  ace: ['Ace! {name} at {kmh} km/h.', '{kmh} km/h, untouched. Ace for {name}.', 'Straight past {opp}. Another ace for {name}.', 'Ace down the {target}! {name}.'],
  aceC: ['{opp} did not even move for that one.', 'That is {n} aces today for {name}.', 'When the serve is working like that, the games get very short.'],
  df: ['Double fault from {name}.', 'Oh, two faults. {name} gives the point away.', 'Double fault. {name} will not like that.'],
  dfBig: ['A double fault on a big point. That is nerves, pure and simple.', 'You just cannot do that at this stage, and {name} knows it.'],
  rally: ['What a rally! {shots} shots and {name} finally wins it.', 'An exchange of {shots} shots, and it goes to {name}!', 'Incredible patience. {name} takes the {shots}-shot rally.'],
  rallyC: ['The legs will feel that one tomorrow.', 'Both players emptying the tank there.', 'That is the kind of point that turns a match.'],
  winner: ['Winner from {name}!', '{name} paints the line. Clean winner.', 'Too good. {name} with the winner.', 'Clean as you like from {name}.'],
  ueBig: ['An unforced error at the worst moment for {loser}.', '{loser} will want that one back.', 'Tight arm there from {loser}.'],
  bpSaved: ['Break point saved by {name}!', '{name} digs out of trouble. Break point saved.', 'Saved! {name} holds firm on break point.'],
  bpUp: ['Break point, {name}.', '{name} has a look at a break here.', 'Break point opportunity for {name}.'],
  spUp: ['Set point, {name}.', '{name} is one point from the set.'],
  mpUp: ['Match point, {name}!', 'Championship point for {name}!', '{name} is one point from the Saltcliff Open title.'],
  spSaved: ['Set point saved by {name}!', '{name} refuses to give up the set.'],
  mpSaved: ['Match point saved! {name} is still alive!', 'Saved! {name} will not go quietly.'],
  brk: ['{name} breaks! {gw}-{gl} in the {set} set.', 'Break of serve. {name} now leads {gw}-{gl}.', 'And that is the break for {name}, {gw}-{gl}.'],
  brkBack: ['{name} breaks straight back! {gw}-{gl}.', 'The immediate response: {name} breaks back.'],
  brkC: ['That was coming. {opp} has been under pressure all set.', 'The return game has been the difference.', 'Huge moment. Now {name} has to consolidate.'],
  hold: ['Comfortable hold for {name}.', '{name} holds for {gw}-{gl}.', 'Service game safely banked by {name}.'],
  love: ['Hold to love for {name}.', '{name} holds without dropping a point.'],
  ptStreak: ['{name} has won {n} points in a row.', '{n} straight points now for {name}. This is a surge.', 'Momentum is all {name}: {n} points on the bounce.'],
  gameStreak: ['That is {n} games in a row for {name}.', '{name} has reeled off {n} straight games.', '{opp} needs to stop the rot. {n} games running for {name}.'],
  set: ['{name} takes the {set} set, {games}.', 'Set, {name}! {games}.', 'The {set} set goes to {name}, {games}.'],
  setC: ['{name} landed {fpct}% of first serves so far. That is the story.', '{wins} winners from {name} so far. Relentless.', '{opp} has some thinking to do at the set break.'],
  tb: ['We are into a tie-break!', 'Tie-break time here at Saltcliff.', 'Games level. It is a tie-break.'],
  mtb: ['A match tie-break to decide it, first to ten.', 'One set all, and it comes down to a ten-point match tie-break.'],
  netcord: ['Off the net cord!', 'Clips the tape... and over!', 'Net cord, and it dribbles over!'],
  netcordNo: ['Into the top of the tape.', 'Clips the tape and stays on that side.'],
  challenge: ['{name} is challenging the call.', '{name} wants a look at that one. TrueLine review.', 'Challenge from {name}.'],
  overturned: ['Overturned! The ball was {truth} by {mm} millimetres.', 'TrueLine says {truth}, by {mm} mm. The call is overturned.'],
  stands: ['The call stands: {truth} by {mm} mm.', 'Good call from the line. {truth} by {mm} millimetres.'],
  challengeC: ['{remaining} challenges left for {name}.', 'Brave challenge, that.', 'That is exactly why we have TrueLine.'],
  violTime: ['Time violation, {name}: {penalty}.', 'The umpire has had enough. Time violation on {name}, {penalty}.'],
  violCode: ['Code violation for {name}, {offence}: {penalty}.', '{name} picks up a code violation for {offence}. That is a {penalty}.'],
  rainStart: ['The rain has arrived. Players off, covers on.', 'Here comes the rain. We are in a delay at Saltcliff.'],
  rainStartC: ['The ground staff here are quick. We will be back soon.', 'Not ideal for momentum, this.'],
  rainEnd: ['The covers are off and we resume after a {time} delay.', 'The sun is back. Play resumes after {time}.'],
  changeC: ['{name} is winning {fwon}% of first-serve points.', 'Average rally so far: {rally} shots.', '{name} has {ue} unforced errors. Needs to tidy that up.', 'Fastest serve today: {fast} km/h from {fastName}.'],
  matchEnd: ['Game, set and match, {name}! The Saltcliff Open champion, {score}.', '{full} wins the Saltcliff Open! {score}.', 'It is over. {name} takes the title, {score}.'],
  matchC: ['{aces} aces, {wins} winners. A champion\'s performance.', 'Hard luck for {opp}, but {name} was the better player today.', 'What a final. {points} points of brilliant tennis.'],
  trophy: ['{name} lifts the Saltcliff Open trophy!', 'There it is: the trophy raised high above the Saltcliff cliffs.'],
  trophyC: ['{opp} can be proud of this week.', 'A deserved champion, and what a setting for it.']
};

// ------------------------------------------------------------------ state
var st = {
  built: false, open: false, acc: 0, fpsAcc: 0,
  dirty: { bug: true, controls: true, stats: true, board: true, momentum: true, heat: true, card: true, feed: false, banners: true, caps: true, names: true },
  flashQ: [], flashShown: 0,
  gun: null,
  caps: [],
  chal: null,
  rain: null,
  toastQ: [], toasts: [],
  replay: false,
  aim: null,
  statsTab: 'table', momMode: 'diff', heatSlot: 2, cardId: null,
  track: null,
  streak: { slot: null, n: 0 }, gstreak: { slot: null, n: 0 }, gamePts: [0, 0], lastBreak: null,
  lastNetCordPoint: -1
};
var CM = { q: [], last: -10, lastIdx: {}, rng: null, log: [] };
var dom = {};          // element refs
var syncers = [];      // control -> state sync functions
var feedEls = [];

function newTrack() { return { diff: [0], sets: [], who: [] }; }
st.track = newTrack();

function now() { return SC.clock.realTime; }
function mark() { for (var i = 0; i < arguments.length; i++) st.dirty[arguments[i]] = true; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'; }); }
function match() { return SC.state.match; }
function players() { var m = match(); return m && m.players ? m.players : [SC.data.player(SC.settings.get('playerA')), SC.data.player(SC.settings.get('playerB'))]; }
function nationOf(p) { var n = SC.data.nations[p.nation]; return n ? n.name : p.nation; }
function flagCss(p) {
  var n = SC.data.nations[p.nation], c = n ? n.colors : [0x918e9c, 0x2f2c3f];
  return 'background:linear-gradient(180deg,' + U.hex(c[0]) + ' 50%,' + U.hex(c[1]) + ' 50%)';
}
function pctTxt(v) { return Math.round(v || 0) + '%'; }
function kmhTxt(v) { return v ? Math.round(v) + '' : '-'; }

// ------------------------------------------------------------------ public API
// toast(text, tone?) — a short message at the top of the stage. tone: gold|red|blue|white
UI.toast = function (text, tone) {
  st.toastQ.push({ text: String(text), tone: TONES[tone] ? tone : 'white' });
  if (st.toastQ.length > 6) st.toastQ.shift();
};
UI.setDrawer = function (open) { setDrawer(open); };
UI.isDrawerOpen = function () { return st.open; };
UI.feed = CM.log;                         // recent commentary lines [{voice, text}], newest last
UI.handleKey = function (e) { return onKey(e); };   // exposed for tests
UI.debug = { st: st, dom: dom, queue: CM.q, tick: function () { tick(); } };   // test hooks

// ------------------------------------------------------------------ commentary engine
function crng() { return CM.rng || (CM.rng = SC.rng.stream('ui:commentary')); }
function chance(p) { return crng().chance(p); }
function fill(t, v) { return t.replace(/\{(\w+)\}/g, function (m, k) { return v[k] != null ? String(v[k]) : m; }); }
function pickTpl(key) {
  var arr = TPL[key]; if (!arr || !arr.length) return null;
  var i = crng().int(0, arr.length - 1);
  if (arr.length > 1 && i === CM.lastIdx[key]) i = (i + 1) % arr.length;
  CM.lastIdx[key] = i;
  return arr[i];
}
// say(voice, key, vars, prio): queue a line. prio >= 3 never expires; lower ones go stale.
function say(voice, key, vars, prio) {
  var t = pickTpl(key); if (!t) return;
  var text = fill(t, vars || {});
  if (/\{\w+\}/.test(text)) return;       // missing data: skip rather than show a placeholder
  CM.q.push({ voice: voice, text: text, prio: prio || 1, t: now() });
}
function drainCommentary() {
  var t = now(), q = CM.q;
  if (!q.length) return;
  // drop stale low-priority lines, then trim a backlog to the most important three (order kept)
  for (var i = q.length - 1; i >= 0; i--) if (q[i].prio < 3 && t - q[i].t > 7) q.splice(i, 1);
  while (q.length > 3) {
    var lo = 0;
    for (var j = 1; j < q.length; j++) if (q[j].prio < q[lo].prio) lo = j;
    q.splice(lo, 1);
  }
  var gap = q.length > 2 ? 1.3 : 2.0;
  if (!q.length || t - CM.last < gap) return;
  var it = q.shift();
  CM.last = t;
  CM.log.push({ voice: it.voice, text: it.text });
  if (CM.log.length > 60) CM.log.shift();
  SC.bus.emit('commentary', { voice: it.voice, text: it.text });
  addFeed(it.voice, it.text);
}
function pvars(slot) {
  var P = players(), p = P[slot], o = P[1 - slot];
  return { name: p.last, full: p.first + ' ' + p.last, opp: o.last, nation: nationOf(p), rank: p.rank, titles: p.titles, style: (p.styleLabel || '').toLowerCase(),
    age: p.age, sig: p.signature, bio: p.bio };
}
function statsFor(slot) {
  var ms = SC.stats.current; if (!ms) return null;
  var d = SC.stats.derive(ms)[slot];
  return { d: d, r: d.raw, ms: ms };
}
function scoreFrom(s, w) {
  return s.sets.map(function (x) { return x.mtb && x.tb ? x.tb[w] + '-' + x.tb[1 - w] : x.g[w] + '-' + x.g[1 - w] + (x.tb ? '(' + Math.min(x.tb[0], x.tb[1]) + ')' : ''); }).join(', ');
}

// ------------------------------------------------------------------ event handlers (state only)
function onMatchNew(e) {
  var m = e.match;
  st.track = newTrack(); st.streak = { slot: null, n: 0 }; st.gstreak = { slot: null, n: 0 }; st.gamePts = [0, 0]; st.lastBreak = null;
  st.flashQ.length = 0; st.gun = null; st.chal = null; st.rain = null; st.caps.length = 0;
  CM.q.length = 0;
  clearAim();
  st.cardId = null;
  mark('bug', 'stats', 'momentum', 'heat', 'card', 'names', 'controls', 'banners', 'caps');
  if (!m || !m.players) return;
  var tod = SC.settings.get('tod');
  var surf = SC.data.surfaces[m.surface];
  say('pbp', 'welcome', { a: SC.data.fullName(m.players[0]), b: SC.data.fullName(m.players[1]), surface: surf ? surf.label.toLowerCase() : 'court', tod: tod === 'night' ? 'evening' : (tod === 'golden' ? 'evening' : 'morning') }, 3);
  say('color', 'welcomeC', { surfNote: SURF_NOTES[m.surface] || SURF_NOTES.grass }, 2);
}
function onPhase(e) {
  mark('bug', 'banners');
  var m = match(); if (!m) return;
  if (e.phase === 'walkon') {
    [0, 1].forEach(function (s) { say('pbp', 'intro', pvars(s), 3); say('color', 'introC', pvars(s), 2); });
  } else if (e.phase === 'changeover' && chance(0.45)) {
    var slot = crng().int(0, 1), x = statsFor(slot), v = pvars(slot);
    if (x && x.ms.points > 4) {
      var best = SC.stats.serveBoard[0];
      v.fwon = Math.round(x.d.firstWonPct); v.rally = SC.stats.meanRally(x.ms).toFixed(1); v.ue = x.r.ue;
      if (best) { v.fast = best.kmh; v.fastName = best.name.split(' ').slice(-1)[0]; }
      say('color', 'changeC', v, 1);
    }
  }
}
function onPointEnd(e) {
  if (e.replay) return;
  var m = match(); if (!m) return;
  var r = e.result || {}, ctx = e.context || {}, w = r.winner;
  if (w !== 0 && w !== 1) return;
  var T = st.track;
  T.diff.push(T.diff[T.diff.length - 1] + (w === 0 ? 1 : -1)); T.who.push(w);
  st.gamePts[w]++;
  if (st.streak.slot === w) st.streak.n++; else st.streak = { slot: w, n: 1 };
  mark('bug', 'stats', 'momentum', 'heat', 'controls');

  var v = pvars(w), sv = r.server, lv = pvars(1 - w);
  v.loser = lv.name;
  var big = ctx.breakPoint || ctx.setPoint != null || ctx.matchPoint != null;
  if (r.ace) {
    v.kmh = r.serveNumber === 2 ? r.secondServeKmh : r.firstServeKmh; v.target = r.serveTarget === 'wide' ? 'line' : (r.serveTarget === 'body' ? 'middle' : 'T');
    if (!v.kmh) v.kmh = r.firstServeKmh || r.secondServeKmh;
    say('pbp', 'ace', v, 2);
    var x = statsFor(w); if (x && chance(0.35)) { v.n = x.r.aces; say('color', 'aceC', v, 1); }
  } else if (r.doubleFault) {
    var dv = pvars(sv);
    say('pbp', 'df', dv, 2);
    if (big) say('color', 'dfBig', dv, 2.5);
  } else if (r.shots >= 9) {
    v.shots = r.shots; say('pbp', 'rally', v, 2.2);
    if (chance(0.5)) say('color', 'rallyC', v, 1.5);
  } else if (r.type === 'winner' && chance(0.3)) {
    say('pbp', 'winner', v, 1);
  } else if (r.type === 'unforcedError' && big) {
    say('color', 'ueBig', v, 1.8);
  }
  if (ctx.matchPoint != null && w !== ctx.matchPoint) say('pbp', 'mpSaved', v, 3.5);
  else if (ctx.setPoint != null && w !== ctx.setPoint) say('pbp', 'spSaved', v, 3);
  else if (ctx.breakPoint && w === sv) say('pbp', 'bpSaved', v, 2.6);
  var n = st.streak.n;
  if (n >= 4 && (n === 4 || n === 6 || n === 8)) { v.n = n; say('color', 'ptStreak', v, 1.5); }
  // what is at stake on the next point
  var s = e.score;
  if (s && s.winner == null) {
    var c2 = SC.scoring.context(s);
    if (c2.matchPoint != null) say('pbp', 'mpUp', pvars(c2.matchPoint), 3);
    else if (c2.setPoint != null) say('pbp', 'spUp', pvars(c2.setPoint), 2.5);
    else if (c2.breakPoint && chance(0.6)) say('pbp', 'bpUp', pvars(1 - s.server), 2);
  }
}
function onGameWon(e) {
  var w = e.winner, l = 1 - w;
  if (st.gstreak.slot === w) st.gstreak.n++; else st.gstreak = { slot: w, n: 1 };
  var v = pvars(w), g = e.games || [0, 0];
  v.gw = g[w]; v.gl = g[l]; v.set = U.ordinal(e.setIndex || 0);
  var lost = st.gamePts[l];
  st.gamePts = [0, 0];
  mark('bug');
  if (e.tiebreak) return;
  if (e.isBreak) {
    say('pbp', st.lastBreak === l ? 'brkBack' : 'brk', v, 3);
    if (chance(0.45)) say('color', 'brkC', v, 1.6);
    st.lastBreak = w;
  } else if (lost === 0 && chance(0.6)) say('pbp', 'love', v, 1.2);
  else if (chance(0.12)) say('pbp', 'hold', v, 1);
  if (st.gstreak.n >= 3) { v.n = st.gstreak.n; say('color', 'gameStreak', v, 2); }
}
function onSetWon(e) {
  var w = e.winner, g = e.games || [0, 0], tb = e.tb;
  var games = (tb && g[0] + g[1] <= 1) ? tb[w] + '-' + tb[1 - w] : g[w] + '-' + g[1 - w] + (tb ? ' (' + Math.min(tb[0], tb[1]) + ')' : '');
  st.track.sets.push(st.track.diff.length - 1);
  var v = pvars(w); v.games = games; v.set = U.ordinal(e.setIndex || 0);
  mark('bug', 'momentum');
  var m = match();
  if (m && m.score && m.score.winner != null) return;   // match:end covers the last set
  say('pbp', 'set', v, 4);
  var x = statsFor(w);
  if (x) { v.fpct = Math.round(x.d.firstInPct); v.wins = x.r.winners; say('color', 'setC', v, 3); }
}
function onMatchEnd(e) {
  var m = e.match || match(); if (!m) return;
  var w = e.winner; if (w !== 0 && w !== 1) return;
  var v = pvars(w); v.score = scoreFrom(m.score, w);
  var x = statsFor(w);
  say('pbp', 'matchEnd', v, 5);
  if (x) { v.aces = x.r.aces; v.wins = x.r.winners; v.points = x.ms.points; say('color', 'matchC', v, 4.5); }
  mark('bug', 'stats', 'controls');
}
function onFlash(e) {
  if (!e || !e.text) return;
  st.flashQ.push({ text: String(e.text).toUpperCase(), tone: TONES[e.tone] ? e.tone : 'white', slot: e.slot });
  if (st.flashQ.length > 3) st.flashQ.shift();
}
function capLabel(who) {
  var S = SC.data.staff, P = players();
  if (who === 'umpire') return 'Chair umpire';
  if (who === 'announcer') return 'Announcer · ' + S.announcer.first + ' ' + S.announcer.last;
  if (who === 'pbp' || who === 'color') return S[who].first + ' ' + S[who].last;
  if (who === 'director' || who === 'tournamentDirector') return S.director.first + ' ' + S.director.last;
  if (who === 'sponsorRep') return S.sponsorRep.first + ' ' + S.sponsorRep.last;
  var mm = /^player([01])$/.exec(String(who));
  if (mm) return P[+mm[1]].first + ' ' + P[+mm[1]].last;
  if (who === 0 || who === 1) return P[who].first + ' ' + P[who].last;
  return who ? String(who) : '';
}
function addCaption(who, text, dur) {
  if (!text) return;
  var key = String(who || '');
  for (var i = st.caps.length - 1; i >= 0; i--) if (st.caps[i].key === key) st.caps.splice(i, 1);
  st.caps.push({ key: key, label: capLabel(who), text: String(text), until: now() + U.clamp(dur || 4, 2, 9) });
  if (st.caps.length > 3) st.caps.shift();
  mark('caps');
}
function onChallengeOpen(e) {
  st.chal = { mode: 'open', slot: e.slot, call: e.call, until: e.until, t0: now(), simT0: SC.clock.time, hideAt: now() + 12 };
  mark('banners', 'controls');
}
function onChallengeRequest(e) {
  var m = match();
  st.chal = { mode: 'review', slot: e.slot, t0: now(), hideAt: now() + 15 };
  mark('banners', 'controls');
  if (m) say('pbp', 'challenge', pvars(e.slot), 3);
}
function onChallengeResult(e) {
  var mm = Math.max(1, Math.round(Math.abs(e.margin || 0) * 1000));
  var truth = String(e.truth || (e.margin >= 0 ? 'in' : 'out')).toUpperCase();
  st.chal = { mode: 'result', slot: e.slot, overturned: !!e.overturned, mm: mm, truth: truth, remaining: e.remaining, t0: now(), hideAt: now() + 4.5 };
  mark('banners', 'controls', 'stats');
  if (!match()) return;
  var v = pvars(e.slot); v.mm = mm; v.truth = truth.toLowerCase(); v.remaining = e.remaining == null ? '?' : e.remaining;
  say('pbp', e.overturned ? 'overturned' : 'stands', v, 3);
  if (chance(0.4)) say('color', 'challengeC', v, 1.5);
}
function onRainDelay(e) {
  if (e.state === 'start') { st.rain = { simT0: SC.clock.time }; say('pbp', 'rainStart', {}, 3); if (chance(0.6)) say('color', 'rainStartC', {}, 2); }
  else {
    var secs = e.elapsed != null ? e.elapsed : (st.rain ? SC.clock.time - st.rain.simT0 : 0);
    st.rain = null;
    UI.toast('Play resumes after a ' + U.fmtClock(secs) + ' rain delay', 'blue');
    say('pbp', 'rainEnd', { time: U.fmtClock(secs) }, 3);
  }
  mark('banners', 'bug');
}
function onViolation(e) {
  if (!match()) return;
  var v = pvars(e.slot); v.penalty = e.penalty || 'warning'; v.offence = e.offence || 'unsportsmanlike conduct';
  say('pbp', e.kind === 'code' ? 'violCode' : 'violTime', v, 2.5);
}
function onBallNet(e) {
  if (e.replay || !e.cord || !match()) return;
  var pi = match().pointIndex;
  if (st.lastNetCordPoint === pi) return;
  st.lastNetCordPoint = pi;
  if (chance(0.75)) say('pbp', e.over ? 'netcord' : 'netcordNo', {}, 1.2);
}
function onServe(e) {
  if (e.replay || !e.speedKmh) return;
  st.gun = { slot: e.slot, kmh: Math.round(e.speedKmh), kind: e.kind, target: e.target, n: e.serveNumber, until: now() + 3.5, shown: false };
  mark('banners');
}
function onCamClick(e) {
  var slot = SC.settings.get('adviseSide');
  if (slot !== 0 && slot !== 1) return;
  var g = e.ground, m = match();
  if (!g || !m || !m.score) return;
  var C = SC.layout.COURT;
  if (Math.abs(g.x) > C.runX || Math.abs(g.z) > C.runZ) return;
  var myEnd = SC.scoring.endOf(m.score, slot);
  if (g.z * myEnd > -0.3) { UI.toast('Tap the opponent\'s half to aim ' + m.players[slot].last + '\'s next shot', 'white'); return; }
  setAim(slot, { x: g.x, z: g.z });
}
function setAim(slot, pt) {
  if (SC.rally && SC.rally.setAim) SC.rally.setAim(slot, pt);
  if (SC.court && typeof SC.court.aimMarker === 'function') SC.court.aimMarker(slot, pt);
  st.aim = pt ? { slot: slot, x: pt.x, z: pt.z } : null;
  mark('controls');
}
function clearAim() { if (st.aim) setAim(st.aim.slot, null); }

function bindBus() {
  SC.bus.on('match:new', onMatchNew);
  SC.bus.on('match:phase', onPhase);
  SC.bus.on('match:end', onMatchEnd);
  SC.bus.on('point:start', function (e) {
    if (e.replay) return;
    if (st.chal && st.chal.mode === 'open') { st.chal = null; mark('banners'); }
    mark('bug', 'controls');
  });
  SC.bus.on('point:end', onPointEnd);
  SC.bus.on('score:changed', function () { mark('bug'); });
  SC.bus.on('game:won', onGameWon);
  SC.bus.on('set:won', onSetWon);
  SC.bus.on('tiebreak:start', function (e) { mark('bug'); say('pbp', e.matchTiebreak ? 'mtb' : 'tb', {}, 3); });
  SC.bus.on('ends:changed', function () { mark('heat'); });
  SC.bus.on('flash', onFlash);
  SC.bus.on('announce', function (e) { addCaption(e.who || 'umpire', e.text, e.kind === 'intro' ? 6 : 3.5); });
  SC.bus.on('caption', function (e) { addCaption(e.who, e.text, e.dur); });
  SC.bus.on('toss:result', function (e) {
    if (!match()) return;
    var v = pvars(e.winner); v.choice = e.choice === 'receive' ? 'receive' : 'serve';
    say('pbp', 'toss', v, 2);
  });
  SC.bus.on('challenge:open', onChallengeOpen);
  SC.bus.on('challenge:request', onChallengeRequest);
  SC.bus.on('challenge:result', onChallengeResult);
  SC.bus.on('rain:delay', onRainDelay);
  SC.bus.on('violation', onViolation);
  SC.bus.on('ball:net', onBallNet);
  SC.bus.on('serve:struck', onServe);
  SC.bus.on('ball:hit', function (e) {
    if (e.replay) return;
    if (st.aim && e.slot === st.aim.slot) clearAim();
  });
  SC.bus.on('ceremony:step', function (e) {
    var m = match(); if (!m || e.step !== 'trophy') return;
    var w = m.winner != null ? m.winner : (e.slot != null ? e.slot : null);
    if (w == null) return;
    say('pbp', 'trophy', pvars(w), 3); say('color', 'trophyC', pvars(w), 2);
  });
  SC.bus.on('cam:click', onCamClick);
  SC.bus.on('cam:mode', function () { mark('controls'); });
  SC.bus.on('replay:start', function () { st.replay = true; mark('banners', 'controls'); });
  SC.bus.on('replay:end', function () { st.replay = false; mark('banners', 'controls'); });
  SC.bus.on('audio:toggle', function (e) { mark('controls'); UI.toast(e.on ? 'Sound on' : 'Sound off', 'blue'); });
  SC.bus.on('setting:changed', function (e) {
    mark('controls');
    if (e.key === 'paused') mark('banners');
    if (e.key === 'adviseSide') {
      if (st.aim && st.aim.slot !== e.value) clearAim();
    }
    if (e.key === 'surface') mark('heat');
    if (e.key === 'playerA' || e.key === 'playerB') mark('names');
  });
}

UI.init = function () { bindBus(); };

// ------------------------------------------------------------------ DOM helpers
function h(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function listen(e, ev, fn, opt) { e.addEventListener(ev, fn, opt); }
function btn(label, fn, cls, title) {
  var b = h('button', 'scui-btn' + (cls ? ' ' + cls : ''), label);
  b.type = 'button';
  if (title) b.title = title;
  listen(b, 'click', function (ev) { fn(ev); mark('controls'); });
  return b;
}
function pressed(b, v) {
  v = !!v;
  if (b._scp === v) return;
  b._scp = v;
  b.setAttribute('aria-pressed', v ? 'true' : 'false');
  b.classList.toggle('scui-on', v);
}
function disable(b, v) { v = !!v; if (b._scd !== v) { b._scd = v; b.disabled = v; } }
function setText(e, t) { t = String(t); if (e._sct !== t) { e._sct = t; e.textContent = t; } }
function setHTML(e, t) { if (e._sch !== t) { e._sch = t; e.innerHTML = t; } }
function show(e, v) { v = !!v; if (e._scv !== v) { e._scv = v; e.style.display = v ? '' : 'none'; } }
function field(label, ctrl, hint) {
  var f = h('div', 'scui-f');
  f.appendChild(h('div', 'scui-lab', label));
  f.appendChild(ctrl);
  if (hint) f.appendChild(h('div', 'scui-hint', hint));
  return f;
}
// segmented choice; opts [{v, label, title}]
function seg(opts, get, set) {
  var wrap = h('div', 'scui-seg');
  var bs = opts.map(function (o) {
    var b = btn(o.label, function () { set(o.v); }, null, o.title);
    wrap.appendChild(b);
    return b;
  });
  syncers.push(function () { var v = get(); bs.forEach(function (b, i) { pressed(b, opts[i].v === v); }); });
  wrap._buttons = bs;
  return wrap;
}
function tog(label, get, set, title) {
  var b = btn(label, function () { set(!get()); }, 'scui-tog', title);
  syncers.push(function () { pressed(b, !!get()); });
  return b;
}
function slider(label, min, max, step, get, set, fmt) {
  var row = h('label', 'scui-sl');
  var inp = h('input', 'scui-range');
  inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step);
  var out = h('span', 'scui-sl-v');
  row.appendChild(h('span', 'scui-lab', label)); row.appendChild(inp); row.appendChild(out);
  listen(inp, 'input', function () { var v = parseFloat(inp.value); if (!isNaN(v)) { set(v); setText(out, fmt(v)); } });
  syncers.push(function () {
    var v = get();
    if (document.activeElement !== inp && parseFloat(inp.value) !== v) inp.value = String(v);
    setText(out, fmt(v));
  });
  row._input = inp;
  return row;
}
function select(opts, get, set) {
  var s = h('select', 'scui-sel');
  opts.forEach(function (o) { var op = h('option', null, o.label); op.value = String(o.v); s.appendChild(op); });
  listen(s, 'change', function () { set(s.value); mark('controls'); });
  syncers.push(function () { var v = String(get()); if (s.value !== v && document.activeElement !== s) s.value = v; });
  return s;
}
function pixCanvas(text, color, scale) {
  var F = SC.font, c = h('canvas', 'scui-pix');
  var w = F.width(text, 1) + 4, hh = F.H + 4;
  c.width = w; c.height = hh;
  c.style.width = (w * scale) + 'px'; c.style.height = (hh * scale) + 'px';
  var g = c.getContext ? c.getContext('2d') : null;
  if (g) { F.draw(g, text, 2, 2, { color: color, shadow: '#0d0b14' }); }
  return c;
}
function canvas(w, hh) {
  var c = h('canvas', 'scui-cv');
  c.width = w; c.height = hh;
  var g = c.getContext ? c.getContext('2d') : null;
  if (g) g.imageSmoothingEnabled = false;
  return { el: c, g: g, w: w, h: hh };
}

// ------------------------------------------------------------------ settings shortcuts
var S = function (k) { return SC.settings.get(k); };
var SET = function (k, v) { SC.settings.set(k, v); };
function adviseSlot() { var a = S('adviseSide'); return a === 0 || a === 1 ? a : null; }
function advice(key) { var s = adviseSlot(); return s == null ? SC.settings.defaultAdvice()[key] : SC.settings.advice(s)[key]; }
function setAdvice(key, v) { var s = adviseSlot(); if (s != null) SC.settings.setAdvice(s, key, v); }
function nearestSpeed(v) { var best = 0; SPEEDS.forEach(function (x, i) { if (Math.abs(x - v) < Math.abs(SPEEDS[best] - v)) best = i; }); return best; }
function stepSpeed(d) { var i = U.clamp(nearestSpeed(S('speed')) + d, 0, SPEEDS.length - 1); SET('speed', SPEEDS[i]); UI.toast('Speed ' + SPEEDS[i] + '×', 'white'); }
function togglePause() { SET('paused', !S('paused')); }
function newMatch() {
  var opts = { format: S('format'), players: [S('playerA'), S('playerB')], surface: S('surface'), noAd: !!S('noAd') };
  SC.bus.emit('ui:newMatch', { opts: opts });
  UI.toast('New match: ' + SC.data.player(opts.players[0]).last + ' v ' + SC.data.player(opts.players[1]).last, 'gold');
}
function requestChallenge() {
  var s = adviseSlot(); if (s == null) return;
  if (!challengeOpenFor(s)) { UI.toast('No challenge available right now', 'white'); return; }
  SC.bus.emit('ui:challenge', { slot: s });
}
function challengeOpenFor(slot) {
  var c = st.chal, m = match();
  if (!c || c.mode !== 'open' || c.slot !== slot || !m) return false;
  if (m.challenges && m.challenges[slot] <= 0) return false;
  return chalRemaining(c) !== 0;
}
// seconds left in the challenge window, null if unknown, 0 if closed
function chalRemaining(c) {
  if (c.until != null && isFinite(c.until)) {
    var left = c.until - SC.clock.time;
    if (left > 0 && left <= 60) return left;
    if (left <= 0 && left > -60) return 0;
  }
  return now() < c.hideAt ? null : 0;
}
function setDrawer(open) {
  st.open = !!open;
  if (!dom.root) return;
  dom.root.classList.toggle('scui-open', st.open);
  if (dom.toggle) dom.toggle.setAttribute('aria-expanded', st.open ? 'true' : 'false');
  if (dom.close) dom.close.setAttribute('aria-expanded', st.open ? 'true' : 'false');
  mark('stats', 'board', 'momentum', 'heat', 'card', 'controls');
}

// ------------------------------------------------------------------ CSS
var CSS = [
  '#sc-ui{position:fixed;inset:0;pointer-events:none;z-index:10;font:12px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono","DejaVu Sans Mono",monospace;color:#f2f0ea;-webkit-text-size-adjust:100%}',
  '#sc-ui *{box-sizing:border-box}',
  '#sc-ui canvas{image-rendering:crisp-edges;image-rendering:pixelated}',
  '#sc-ui button,#sc-ui select,#sc-ui input{font:inherit;color:inherit}',
  '.scui-tl{position:absolute;left:12px;top:12px;display:flex;flex-direction:column;align-items:flex-start;gap:6px}',
  '.scui-bug{background:#0d0b14;border:2px solid #f2f0ea;box-shadow:4px 4px 0 rgba(13,11,20,.6);min-width:236px}',
  '.scui-bug-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:3px 6px;background:#142a5c;border-bottom:2px solid #f2f0ea;font-size:10px;letter-spacing:.08em;text-transform:uppercase;white-space:nowrap}',
  '.scui-bug-hd .scui-pix{display:block}',
  '.scui-row{display:flex;align-items:stretch;height:26px;border-top:1px solid #2f2c3f}',
  '.scui-row:first-child{border-top:0}',
  '.scui-srv{width:14px;display:flex;align-items:center;justify-content:center;color:#d9f04a;font-size:9px}',
  '.scui-flag{width:10px;margin:7px 6px 7px 0;border:1px solid #f2f0ea;flex:none}',
  '.scui-code{font-weight:700;width:34px;align-self:center;letter-spacing:.04em}',
  '.scui-name{flex:1;align-self:center;min-width:70px;padding-right:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
  '.scui-nat{align-self:center;font-size:10px;color:#918e9c;padding-right:8px}',
  '.scui-set{width:22px;display:flex;align-items:center;justify-content:center;color:#918e9c;border-left:1px solid #2f2c3f;font-weight:700;flex:none}',
  '.scui-set.scui-cur{color:#f2f0ea;background:#1d1a2b}',
  '.scui-set.scui-sw{color:#f2f0ea}',
  '.scui-set sup{font-size:8px;line-height:1;margin:-8px 0 0 1px;color:#bdbac4}',
  '.scui-pts{width:34px;display:flex;align-items:center;justify-content:center;background:#f2c14e;color:#0d0b14;font-weight:800;font-size:14px;flex:none}',
  '.scui-pts.scui-tbp{background:#6ec1ee}',
  '.scui-row.scui-won .scui-code,.scui-row.scui-won .scui-name{color:#f2c14e}',
  '.scui-row.scui-won .scui-pts{background:#34d1bf}',
  '.scui-gun{background:#0d0b14;border:2px solid #d9f04a;padding:2px 8px;display:flex;gap:8px;align-items:baseline;box-shadow:3px 3px 0 rgba(13,11,20,.6);animation:scui-in .2s steps(3) both}',
  '.scui-gun b{font-size:18px;color:#d9f04a;letter-spacing:.02em}',
  '.scui-gun span{font-size:10px;color:#bdbac4;text-transform:uppercase;letter-spacing:.06em}',
  '.scui-flash{background:#0d0b14;border:2px solid currentColor;padding:3px 5px;box-shadow:3px 3px 0 rgba(13,11,20,.6);animation:scui-flash 1.7s steps(12) both}',
  '.scui-flash .scui-pix{display:block}',
  '.scui-flash small{display:block;font-size:10px;letter-spacing:.08em;color:#f2f0ea;margin-top:1px}',
  '@keyframes scui-flash{0%{opacity:0;transform:translateX(-24px)}12%{opacity:1;transform:none}85%{opacity:1}100%{opacity:0}}',
  '@keyframes scui-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}',
  '.scui-tc{position:absolute;top:12px;left:50%;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:6px;max-width:calc(100% - 24px)}',
  '.scui-ban{background:#0d0b14;border:2px solid #f2f0ea;padding:5px 12px;text-align:center;box-shadow:3px 3px 0 rgba(13,11,20,.6);animation:scui-in .2s steps(3) both}',
  '.scui-ban b{display:block;font-size:15px;letter-spacing:.1em}',
  '.scui-ban span{display:block;font-size:11px;color:#bdbac4}',
  '.scui-ban .scui-btn{margin-top:6px;pointer-events:auto}',
  '.scui-badge{background:#f2c14e;color:#0d0b14;font-weight:800;letter-spacing:.14em;padding:2px 10px;border:2px solid #0d0b14}',
  '.scui-toast{background:#0d0b14;border:2px solid currentColor;padding:4px 10px;animation:scui-in .2s steps(3) both;max-width:100%}',
  '.scui-caps{position:absolute;left:50%;bottom:20px;transform:translateX(-50%);width:min(720px,calc(100% - 24px));display:flex;flex-direction:column;align-items:center;gap:4px}',
  '.scui-cap{background:rgba(13,11,20,.9);border:2px solid #f2f0ea;padding:4px 10px;max-width:100%;text-align:center;animation:scui-in .2s steps(3) both}',
  '.scui-cap b{color:#f2c14e;margin-right:8px;font-size:10px;letter-spacing:.1em;text-transform:uppercase}',
  '.scui-fps{position:absolute;right:12px;bottom:12px;background:#0d0b14;border:2px solid #4a4759;padding:2px 6px;font-size:10px;color:#9bd15a}',
  '.scui-toggle{position:absolute;top:12px;right:12px;pointer-events:auto}',
  '#sc-ui.scui-open .scui-toggle{display:none}',
  '.scui-drawer{position:absolute;top:0;right:0;bottom:0;width:360px;max-width:92vw;display:flex;flex-direction:column;background:#0d0b14;border-left:2px solid #f2f0ea;pointer-events:auto;transform:translateX(104%);transition:transform .18s steps(6);box-shadow:-4px 0 0 rgba(13,11,20,.5)}',
  '#sc-ui.scui-open .scui-drawer{transform:none}',
  '.scui-dhd{position:relative;display:flex;align-items:center;gap:8px;padding:8px 10px;background:#142a5c;border-bottom:2px solid #f2f0ea;user-select:none;-webkit-user-select:none;flex:none}',
  '.scui-dhd .scui-pix{flex:none}',
  '.scui-dhd .scui-sp{flex:1}',
  '.scui-grip{display:none}',
  '.scui-dbody{flex:1;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 8px 18px}',
  '.scui-sec{border:2px solid #2f2c3f;margin:6px 0;background:#13111d}',
  '.scui-sum{list-style:none;cursor:pointer;padding:6px 10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;background:#1d1a2b;display:flex;justify-content:space-between;align-items:center;min-height:38px}',
  '.scui-sum::-webkit-details-marker{display:none}',
  '.scui-sum::after{content:"+";color:#f2c14e;font-size:14px}',
  'details[open]>.scui-sum::after{content:"-"}',
  '.scui-body{padding:8px 10px 10px;display:flex;flex-direction:column;gap:10px}',
  '.scui-f{display:flex;flex-direction:column;gap:4px}',
  '.scui-lab{font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#918e9c}',
  '.scui-hint{font-size:10px;color:#918e9c}',
  '.scui-btn{min-height:34px;padding:4px 9px;background:#2f2c3f;border:2px solid #4a4759;color:#f2f0ea;cursor:pointer;box-shadow:2px 2px 0 #000;text-transform:uppercase;letter-spacing:.04em;font-size:11px;border-radius:0;touch-action:manipulation}',
  '.scui-btn:hover{background:#4a4759}',
  '.scui-btn:active{transform:translate(1px,1px);box-shadow:1px 1px 0 #000}',
  '#sc-ui .scui-btn.scui-on{background:#f2c14e;border-color:#fff3b0;color:#0d0b14;font-weight:700}','#sc-ui .scui-btn.scui-on:hover{background:#ffd166}',
  '.scui-btn:disabled{opacity:.4;cursor:default;transform:none}',
  '.scui-btn.scui-go{background:#2a6e5b;border-color:#3f9e7a}',
  '.scui-btn.scui-warn{background:#9b2335;border-color:#d8413b}',
  '#sc-ui .scui-btn:focus-visible,#sc-ui .scui-sel:focus-visible,#sc-ui .scui-range:focus-visible,#sc-ui .scui-sum:focus-visible{outline:2px solid #34d1bf;outline-offset:1px}',
  '.scui-seg{display:flex;flex-wrap:wrap;gap:4px}',
  '.scui-seg .scui-btn{flex:1 1 auto}',
  '.scui-rowc{display:flex;flex-wrap:wrap;gap:4px}',
  '.scui-rowc .scui-btn{flex:1 1 auto}',
  '.scui-sel{width:100%;min-height:36px;background:#1d1a2b;border:2px solid #4a4759;padding:4px;border-radius:0}',
  '.scui-two{display:grid;grid-template-columns:1fr 1fr;gap:6px}',
  '.scui-sl{display:grid;grid-template-columns:96px 1fr 42px;align-items:center;gap:8px}',
  '.scui-sl-v{text-align:right;color:#f2c14e}',
  '.scui-range{width:100%;height:28px;accent-color:#f2c14e;margin:0}',
  '.scui-dis{opacity:.45;pointer-events:none}',
  '.scui-note{font-size:11px;color:#bdbac4;border-left:3px solid #34d1bf;padding:2px 6px}',
  '.scui-tbl{width:100%;border-collapse:collapse;font-size:11px}',
  '.scui-tbl th,.scui-tbl td{padding:3px 4px;border-bottom:1px solid #2f2c3f}',
  '.scui-tbl th{font-size:10px;letter-spacing:.08em;color:#918e9c;text-align:left}',
  '.scui-tbl td.scui-a,.scui-tbl td.scui-b,.scui-tbl th.scui-a,.scui-tbl th.scui-b{text-align:center;width:27%;font-weight:700}',
  '.scui-tbl td.scui-m{text-align:center;color:#bdbac4}',
  '.scui-tbl td.scui-hi{color:#f2c14e}',
  '.scui-cv{width:100%;height:auto;display:block;border:2px solid #2f2c3f;background:#0d0b14}',
  '.scui-card{border:2px solid #4a4759;padding:8px;background:#1d1a2b;display:flex;flex-direction:column;gap:6px}',
  '.scui-card h4{margin:0;font-size:14px;display:flex;align-items:center;gap:6px}',
  '.scui-card h4 .scui-flag{margin:0;height:12px}',
  '.scui-card p{margin:0;color:#bdbac4}',
  '.scui-kv{display:grid;grid-template-columns:auto 1fr;gap:1px 10px;font-size:11px}',
  '.scui-kv span:nth-child(odd){color:#918e9c}',
  '.scui-bars{display:grid;grid-template-columns:82px 1fr 24px;gap:2px 6px;font-size:10px;align-items:center}',
  '.scui-bar{height:8px;background:#2f2c3f}',
  '.scui-bar i{display:block;height:100%;background:#f2c14e}',
  '.scui-feed{display:flex;flex-direction:column;gap:6px;max-height:300px;overflow-y:auto}',
  '.scui-fi{border-left:3px solid #f2c14e;padding:2px 6px;background:#1d1a2b;animation:scui-in .2s steps(3) both}',
  '.scui-fi b{display:block;font-size:9px;letter-spacing:.1em;color:#f2c14e;text-transform:uppercase}',
  '.scui-fi.scui-color{border-color:#34d1bf}',
  '.scui-fi.scui-color b{color:#34d1bf}',
  '.scui-empty{color:#918e9c;font-size:11px}',
  '@media (pointer:coarse){.scui-btn{min-height:42px}.scui-sel{min-height:42px}.scui-sum{min-height:44px}.scui-range{height:36px}}',
  '@media (max-width:640px){',
  ' .scui-drawer{top:auto;left:0;right:0;bottom:0;width:auto;max-width:none;max-height:60vh;border-left:0;border-top:2px solid #f2f0ea;transform:translateY(calc(100% - 48px));box-shadow:0 -4px 0 rgba(13,11,20,.5)}',
  ' .scui-dhd{min-height:48px;padding-top:12px;cursor:grab;touch-action:none}',
  ' .scui-grip{display:block;position:absolute;left:50%;top:4px;width:44px;height:4px;margin-left:-22px;background:#918e9c}',
  ' .scui-toggle{display:none}',
  ' .scui-caps{bottom:58px}',
  ' .scui-name,.scui-nat{display:none}',
  ' .scui-bug{min-width:0}',
  ' .scui-code{flex:1;width:auto;min-width:34px}',
  ' .scui-tl{left:6px;top:6px}',
  ' .scui-tc{left:auto;right:6px;top:6px;transform:none;align-items:flex-end;max-width:calc(100% - 190px)}',
  ' .scui-ban b{font-size:12px}',
  ' .scui-fps{bottom:56px;right:6px}',
  ' .scui-sl{grid-template-columns:84px 1fr 38px}',
  '}',
  '@media (min-width:641px){#sc-ui.scui-open .scui-caps{left:calc((100% - 360px) / 2)}#sc-ui.scui-open .scui-tc{left:calc((100% - 360px) / 2)}#sc-ui.scui-open .scui-fps{right:374px}}',
  '@media (prefers-reduced-motion:reduce){#sc-ui *{animation:none!important;transition:none!important}}'
].join('\n');

// ------------------------------------------------------------------ build
UI.initVisual = function () {
  if (typeof document === 'undefined') return;
  var style = h('style');
  style.id = 'sc-ui-style';
  style.textContent = CSS;
  (document.head || document.body).appendChild(style);
  var root = dom.root = document.getElementById('sc-ui') || document.body.appendChild(h('div'));
  root.setAttribute('aria-live', 'off');

  buildStage(root);
  buildDrawer(root);
  st.built = true;
  var wide = (window.innerWidth || 1280) >= 1100;
  setDrawer(wide);
  if (window.addEventListener) window.addEventListener('keydown', onKey);
  mark('bug', 'controls', 'names', 'banners', 'caps');
  tick();
};

function buildStage(root) {
  // top-left: score bug, speed gun, flash
  var tl = h('div', 'scui-tl');
  var bug = dom.bug = h('div', 'scui-bug');
  bug.setAttribute('role', 'status');
  var hd = h('div', 'scui-bug-hd');
  hd.appendChild(pixCanvas('SALTCLIFF OPEN', '#f2f0ea', 1));
  dom.bugStatus = h('span', null, '');
  hd.appendChild(dom.bugStatus);
  bug.appendChild(hd);
  dom.bugRows = h('div');
  bug.appendChild(dom.bugRows);
  tl.appendChild(bug);
  dom.gun = h('div', 'scui-gun'); show(dom.gun, false); tl.appendChild(dom.gun);
  dom.flashBox = h('div'); tl.appendChild(dom.flashBox);
  root.appendChild(tl);
  // top-centre: banners + toasts
  var tc = dom.tc = h('div', 'scui-tc');
  dom.badge = h('div', 'scui-badge'); show(dom.badge, false); tc.appendChild(dom.badge);
  dom.rainBan = h('div', 'scui-ban'); show(dom.rainBan, false); tc.appendChild(dom.rainBan);
  dom.chalBan = h('div', 'scui-ban'); show(dom.chalBan, false);
  dom.chalTitle = h('b'); dom.chalSub = h('span');
  dom.chalBtn = btn('Challenge', function () { requestChallenge(); }, 'scui-warn', 'Challenge the call (C)');
  dom.chalBan.appendChild(dom.chalTitle); dom.chalBan.appendChild(dom.chalSub); dom.chalBan.appendChild(dom.chalBtn);
  tc.appendChild(dom.chalBan);
  dom.toastBox = h('div', 'scui-tc-t'); tc.appendChild(dom.toastBox);
  root.appendChild(tc);
  // bottom-centre captions
  dom.caps = h('div', 'scui-caps'); dom.caps.setAttribute('aria-live', 'polite');
  root.appendChild(dom.caps);
  dom.fps = h('div', 'scui-fps'); show(dom.fps, false); root.appendChild(dom.fps);
}

function buildDrawer(root) {
  var tg = dom.toggle = btn('☰ Controls', function () { setDrawer(!st.open); }, null, 'Show the control drawer (H)');
  tg.className = 'scui-btn scui-toggle';
  tg.setAttribute('aria-controls', 'sc-ui-drawer');
  root.appendChild(tg);

  var dr = dom.drawer = h('aside', 'scui-drawer');
  dr.id = 'sc-ui-drawer';
  dr.setAttribute('aria-label', 'Saltcliff Open controls');
  var hd = h('div', 'scui-dhd');
  hd.appendChild(h('div', 'scui-grip'));
  hd.appendChild(pixCanvas('CONTROLS', '#f2c14e', 2));
  hd.appendChild(h('div', 'scui-sp'));
  dom.close = btn('Hide', function () { setDrawer(!st.open); }, null, 'Show / hide the controls (H)');
  dom.close.setAttribute('aria-controls', 'sc-ui-drawer');
  hd.appendChild(dom.close);
  dr.appendChild(hd);
  bindSheetDrag(hd);
  var body = dom.dbody = h('div', 'scui-dbody');
  dr.appendChild(body);
  root.appendChild(dr);

  dom.sec = {};
  buildMatch(section(body, 'match', 'Match', true));
  buildVenue(section(body, 'venue', 'Venue', false));
  buildAdvice(section(body, 'advice', 'Player box', false));
  buildCamera(section(body, 'camera', 'Camera', false));
  buildDisplay(section(body, 'display', 'Display & sound', false));
  buildStats(section(body, 'stats', 'Stats', false));
  buildFeed(section(body, 'feed', 'Commentary', true));
  syncers.push(function () { setText(dom.close, st.open ? 'Hide' : 'Show'); });
}
function section(parent, key, title, open) {
  var d = h('details', 'scui-sec');
  d.open = !!open;
  var s = h('summary', 'scui-sum', title);
  d.appendChild(s);
  var b = h('div', 'scui-body');
  d.appendChild(b);
  listen(d, 'toggle', function () { mark('stats', 'board', 'momentum', 'heat', 'card', 'controls'); });
  parent.appendChild(d);
  dom.sec[key] = d;
  return b;
}
function visible(key) { return st.open && dom.sec && dom.sec[key] && !!dom.sec[key].open; }
function bindSheetDrag(hd) {
  var y0 = null, moved = false;
  function narrow() { return (window.innerWidth || 1280) <= 640; }
  listen(hd, 'pointerdown', function (e) {
    if (!narrow() || e.target === dom.close) return;
    y0 = e.clientY; moved = false;
    if (hd.setPointerCapture && e.pointerId != null) { try { hd.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } }
  });
  listen(hd, 'pointermove', function (e) { if (y0 != null && Math.abs(e.clientY - y0) > 8) moved = true; });
  listen(hd, 'pointerup', function (e) {
    if (y0 == null) return;
    var dy = e.clientY - y0; y0 = null;
    if (!moved) setDrawer(!st.open);
    else if (dy < -24) setDrawer(true);
    else if (dy > 24) setDrawer(false);
  });
  listen(hd, 'pointercancel', function () { y0 = null; });
}

// ---- Match
function buildMatch(b) {
  b.appendChild(field('Format', select(SC.data.formatIds.map(function (k) { return { v: k, label: FORMAT_LABELS[k] || SC.data.formats[k].label }; }),
    function () { return S('format'); }, function (v) { SET('format', v); }), 'Format, players and No-Ad apply when a new match starts.'));
  var two = h('div', 'scui-two');
  var ros = SC.data.roster.map(function (p) { return { v: p.id, label: p.first + ' ' + p.last + ' (' + p.nation + ')' }; });
  function pickPlayer(key, other) {
    return function (v) {
      if (v === S(other)) SET(other, S(key));
      SET(key, v);
    };
  }
  two.appendChild(field('Player A', select(ros, function () { return S('playerA'); }, pickPlayer('playerA', 'playerB'))));
  two.appendChild(field('Player B', select(ros, function () { return S('playerB'); }, pickPlayer('playerB', 'playerA'))));
  b.appendChild(two);
  var r1 = h('div', 'scui-rowc');
  r1.appendChild(tog('No-Ad', function () { return !!S('noAd'); }, function (v) { SET('noAd', v); }, 'Deciding point at deuce'));
  r1.appendChild(btn('▶ New match', newMatch, 'scui-go', 'Start a new match with these settings'));
  b.appendChild(r1);
  var r2 = h('div', 'scui-rowc');
  r2.appendChild(btn('Skip intro', function () { SC.bus.emit('ui:skip', { what: 'intro' }); }, null, 'Jump straight to play'));
  r2.appendChild(btn('Skip ceremony', function () { SC.bus.emit('ui:skip', { what: 'ceremony' }); }, null, 'Jump to the next match'));
  b.appendChild(r2);
  var r3 = h('div', 'scui-rowc');
  r3.appendChild(tog('Always skip intro', function () { return !!S('skipIntro'); }, function (v) { SET('skipIntro', v); }));
  r3.appendChild(tog('Always skip ceremony', function () { return !!S('skipCeremony'); }, function (v) { SET('skipCeremony', v); }));
  r3.appendChild(tog('Auto-play next', function () { return !!S('autoplay'); }, function (v) { SET('autoplay', v); }));
  b.appendChild(r3);
  var r4 = h('div', 'scui-rowc');
  var pb = btn('Pause', togglePause, null, 'Pause / resume (Space)');
  syncers.push(function () { var p = !!S('paused'); pressed(pb, p); setText(pb, p ? '▶ Resume' : '❚❚ Pause'); });
  r4.appendChild(pb);
  b.appendChild(r4);
  b.appendChild(field('Speed  (+ / -)', seg(SPEEDS.map(function (x) { return { v: x, label: x + '×' }; }), function () { return SPEEDS[nearestSpeed(S('speed'))]; }, function (v) { SET('speed', v); })));
  dom.phase = h('div', 'scui-note', '');
  b.appendChild(dom.phase);
  syncers.push(function () {
    var m = match();
    if (!m) { setText(dom.phase, 'No match yet.'); return; }
    var p = m.players;
    setText(dom.phase, p[0].last + ' v ' + p[1].last + ' · ' + (FORMAT_LABELS[m.format] || m.format) + (m.noAd ? ', No-Ad' : '') + ' · ' + (PHASE_LABELS[m.phase] || m.phase || ''));
  });
}
// ---- Venue
function buildVenue(b) {
  var D = SC.data;
  b.appendChild(field('Surface', seg(D.surfaceIds.map(function (k) { return { v: k, label: D.surfaces[k].label, title: D.surfaces[k].pace + ' court' }; }), function () { return S('surface'); }, function (v) { SET('surface', v); })));
  b.appendChild(field('Time of day', seg(D.todIds.map(function (k) { return { v: k, label: D.todLabels[k] }; }), function () { return S('tod'); }, function (v) { SET('tod', v); })));
  b.appendChild(field('Weather', seg(D.weatherIds.map(function (k) { return { v: k, label: D.weatherLabels[k] }; }), function () { return S('weather'); }, function (v) { SET('weather', v); })));
}
// ---- Player box (advice)
function buildAdvice(b) {
  var advSeg = seg([{ v: null, label: 'Off' }, { v: 0, label: 'A' }, { v: 1, label: 'B' }], function () { return adviseSlot(); }, function (v) { SET('adviseSide', v); });
  dom.advButtons = advSeg._buttons;
  b.appendChild(field('Advise', advSeg, 'Coach one player: tactics apply from the next point.'));
  var box = dom.advBox = h('div', 'scui-body');
  box.style.padding = '0';
  box.appendChild(slider('Aggression', 0, 1, 0.05, function () { return advice('aggression'); }, function (v) { setAdvice('aggression', v); }, function (v) { return Math.round(v * 100) + '%'; }));
  var r = h('div', 'scui-rowc');
  r.appendChild(tog('Rush net', function () { return advice('rushNet') > 0; }, function (v) { setAdvice('rushNet', v ? 1 : 0); }));
  r.appendChild(tog('Drop shots', function () { return advice('dropShot') > 0; }, function (v) { setAdvice('dropShot', v ? 1 : 0); }));
  r.appendChild(tog('Lobs', function () { return advice('lob') > 0; }, function (v) { setAdvice('lob', v ? 1 : 0); }));
  box.appendChild(r);
  box.appendChild(field('Serve target', seg([{ v: 'T', label: 'T' }, { v: 'body', label: 'Body' }, { v: 'wide', label: 'Wide' }, { v: 'auto', label: 'Auto' }],
    function () { return advice('serveTarget'); }, function (v) { setAdvice('serveTarget', v); })));
  dom.aimNote = h('div', 'scui-note', '');
  box.appendChild(dom.aimNote);
  var r2 = h('div', 'scui-rowc');
  dom.aimClear = btn('Clear aim', function () { clearAim(); });
  r2.appendChild(dom.aimClear);
  dom.chalDrawerBtn = btn('Challenge', function () { requestChallenge(); }, 'scui-warn', 'Challenge the last call (C)');
  r2.appendChild(dom.chalDrawerBtn);
  box.appendChild(r2);
  b.appendChild(box);
  syncers.push(function () {
    var s = adviseSlot(), m = match(), P = players();
    setText(dom.advButtons[1], 'A · ' + P[0].code); setText(dom.advButtons[2], 'B · ' + P[1].code);
    box.classList.toggle('scui-dis', s == null);
    if (s == null) setText(dom.aimNote, 'Pick a player to advise.');
    else if (st.aim && st.aim.slot === s) setText(dom.aimNote, 'Aim set: ' + describeAim(st.aim, m) + '. Clears after ' + P[s].last + '\'s next shot.');
    else setText(dom.aimNote, 'Click the court to aim ' + P[s].last + '\'s next shot.');
    disable(dom.aimClear, !st.aim);
    var left = s != null && m && m.challenges ? m.challenges[s] : null;
    setText(dom.chalDrawerBtn, 'Challenge' + (left != null ? ' (' + left + ' left)' : ''));
    disable(dom.chalDrawerBtn, s == null || !challengeOpenFor(s));
  });
}
function describeAim(a, m) {
  if (!m || !m.score) return a.x.toFixed(1) + ', ' + a.z.toFixed(1);
  // from the hitter's point of view: hitter faces the opponent end (sign of -endOf)
  var face = -SC.scoring.endOf(m.score, a.slot);   // +1 = looking south (+z)
  var lat = a.x * -face;                            // >0 = to the hitter's right... facing +z, right is -x
  var depth = Math.abs(a.z);
  var side = Math.abs(lat) < 1 ? 'centre' : (lat > 0 ? 'right' : 'left');
  var d = depth > 9 ? 'deep' : (depth > 6.4 ? 'mid-court' : 'short');
  return d + ' ' + side;
}
// ---- Camera
function buildCamera(b) {
  var D = SC.data;
  b.appendChild(field('View  (1-5)', seg(D.cameraIds.map(function (k, i) { return { v: k, label: (i + 1) + ' ' + D.cameraLabels[k] }; }),
    function () { return SC.cam ? SC.cam.mode : S('camMode'); }, function (v) { if (SC.cam && SC.cam.setMode) SC.cam.setMode(v); else SET('camMode', v); })));
  var r = h('div', 'scui-rowc');
  r.appendChild(btn('⟲ Q', function () { if (SC.cam) SC.cam.rotate(-1); }, null, 'Rotate 90° counter-clockwise (Q)'));
  r.appendChild(btn('⟳ E', function () { if (SC.cam) SC.cam.rotate(1); }, null, 'Rotate 90° clockwise (E)'));
  r.appendChild(btn('Reset view', function () { if (SC.cam) SC.cam.reset(); }));
  b.appendChild(r);
  var r2 = h('div', 'scui-rowc');
  r2.appendChild(tog('Follow (F)', function () { return SC.cam ? !!SC.cam.follow : !!S('follow'); }, function (v) { if (SC.cam) SC.cam.setFollow(v); else SET('follow', v); }, 'Track the ball'));
  var rp = dom.replayBtn = btn('Replay (R)', function () { if (SC.replay && !SC.replay.play()) UI.toast('No point to replay yet', 'white'); }, null, 'Slow-motion replay of the last point');
  syncers.push(function () { disable(rp, !(SC.replay && SC.replay.available())); pressed(rp, st.replay); });
  r2.appendChild(rp);
  b.appendChild(r2);
  b.appendChild(h('div', 'scui-hint', 'Drag to orbit, right-drag to pan, wheel or pinch to zoom.'));
}
// ---- Display & sound
function buildDisplay(b) {
  b.appendChild(slider('Pixel size', 1, 8, 1, function () { return S('pixelSize'); }, function (v) { SET('pixelSize', Math.round(v)); }, function (v) { return v + 'px'; }));
  b.appendChild(slider('Dither', 0, 1, 0.05, function () { return S('dither'); }, function (v) { SET('dither', v); }, function (v) { return Math.round(v * 100) + '%'; }));
  var r = h('div', 'scui-rowc');
  r.appendChild(tog('Outlines', function () { return !!S('outlines'); }, function (v) { SET('outlines', v); }));
  r.appendChild(tog('Palette', function () { return !!S('palette'); }, function (v) { SET('palette', v); }, '64-colour palette quantisation'));
  r.appendChild(tog('Cut-away', function () { return !SC.cutaway || SC.cutaway.enabled !== false; }, function (v) { if (SC.cutaway) SC.cutaway.enabled = !!v; }, 'Dissolve stands between the camera and the court'));
  b.appendChild(r);
  var r2 = h('div', 'scui-rowc');
  r2.appendChild(tog('FPS on screen', function () { return !!S('showFps'); }, function (v) { SET('showFps', v); }));
  var snd = btn('Sound', function () { if (SC.audio && SC.audio.enable) SC.audio.enable(!SC.audio.enabled); }, null, 'Synthesised sound (needs a click to start)');
  syncers.push(function () { var on = !!(SC.audio && SC.audio.enabled); pressed(snd, on); setText(snd, on ? '♪ Sound on' : '♪ Sound off'); });
  r2.appendChild(snd);
  b.appendChild(r2);
  b.appendChild(slider('Volume', 0, 1, 0.05, function () { return S('volume'); }, function (v) { SET('volume', v); }, function (v) { return Math.round(v * 100) + '%'; }));
  dom.fpsLine = h('div', 'scui-note', '');
  b.appendChild(dom.fpsLine);
}
// ---- Stats
function buildStats(b) {
  var tabs = [{ v: 'table', label: 'Match' }, { v: 'speed', label: 'Serve speed' }, { v: 'momentum', label: 'Momentum' }, { v: 'heat', label: 'Placement' }, { v: 'players', label: 'Players' }];
  b.appendChild(seg(tabs, function () { return st.statsTab; }, function (v) { st.statsTab = v; mark('stats', 'board', 'momentum', 'heat', 'card'); }));
  dom.tab = {};
  // match table
  var t = dom.tab.table = h('div');
  dom.statTable = h('div'); t.appendChild(dom.statTable);
  dom.statFoot = h('div', 'scui-note', ''); t.appendChild(dom.statFoot);
  b.appendChild(t);
  // serve speed board
  var sp = dom.tab.speed = h('div');
  dom.board = h('div'); sp.appendChild(dom.board);
  b.appendChild(sp);
  // momentum
  var mo = dom.tab.momentum = h('div', 'scui-body'); mo.style.padding = '0';
  mo.appendChild(seg([{ v: 'diff', label: 'Point difference' }, { v: 'press', label: 'Pressure-weighted' }], function () { return st.momMode; }, function (v) { st.momMode = v; mark('momentum'); }));
  dom.mom = canvas(300, 120); mo.appendChild(dom.mom.el);
  mo.appendChild(h('div', 'scui-hint', 'Above the line: player A ahead. Dashed lines mark the end of each set.'));
  b.appendChild(mo);
  // heatmap
  var hm = dom.tab.heat = h('div', 'scui-body'); hm.style.padding = '0';
  var hs = seg([{ v: 0, label: 'A' }, { v: 1, label: 'B' }, { v: 2, label: 'Both' }], function () { return st.heatSlot; }, function (v) { st.heatSlot = v; mark('heat'); });
  dom.heatButtons = hs._buttons;
  hm.appendChild(hs);
  dom.heat = canvas(280, 150); hm.appendChild(dom.heat.el);
  hm.appendChild(h('div', 'scui-hint', 'Where each shot landed, seen with the hitter on the left. Red marks are outs.'));
  b.appendChild(hm);
  // player cards
  var pl = dom.tab.players = h('div', 'scui-body'); pl.style.padding = '0';
  var chips = seg(SC.data.roster.map(function (p) { return { v: p.id, label: p.code, title: p.first + ' ' + p.last }; }), function () { return cardId(); }, function (v) { st.cardId = v; mark('card'); });
  pl.appendChild(chips);
  dom.card = h('div'); pl.appendChild(dom.card);
  b.appendChild(pl);
  syncers.push(function () {
    Object.keys(dom.tab).forEach(function (k) { show(dom.tab[k], (k === 'heat' ? 'heat' : k) === st.statsTab); });
    var P = players();
    setText(dom.heatButtons[0], P[0].code); setText(dom.heatButtons[1], P[1].code);
  });
}
function cardId() { return st.cardId || players()[0].id; }
// ---- Commentary
function buildFeed(b) {
  var S2 = SC.data.staff;
  b.appendChild(h('div', 'scui-hint', S2.pbp.first + ' ' + S2.pbp.last + ' (play-by-play) and ' + S2.color.first + ' ' + S2.color.last + ' (analyst)'));
  dom.feed = h('div', 'scui-feed');
  dom.feed.setAttribute('aria-live', 'polite');
  dom.feedEmpty = h('div', 'scui-empty', 'Commentary will appear here.');
  dom.feed.appendChild(dom.feedEmpty);
  b.appendChild(dom.feed);
  // anything said before the DOM existed
  CM.log.forEach(function (l) { addFeed(l.voice, l.text); });
}
function addFeed(voice, text) {
  if (!dom.feed) return;
  if (dom.feedEmpty) { show(dom.feedEmpty, false); }
  var S2 = SC.data.staff, who = voice === 'color' ? S2.color : S2.pbp;
  var it = h('div', 'scui-fi' + (voice === 'color' ? ' scui-color' : ''));
  it.appendChild(h('b', null, who.first + ' ' + who.last));
  it.appendChild(document.createTextNode(text));
  var first = feedEls.length ? feedEls[feedEls.length - 1] : null;
  if (first && dom.feed.insertBefore) dom.feed.insertBefore(it, first); else dom.feed.appendChild(it);
  feedEls.push(it);
  if (feedEls.length > 40) {
    var old = feedEls.shift();
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }
}

// ------------------------------------------------------------------ keyboard
function onKey(e) {
  if (!e || e.ctrlKey || e.metaKey || e.altKey) return false;
  var t = e.target, tag = (t && t.tagName) || '';
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag) || (t && t.isContentEditable)) return false;
  var k = e.key || '';
  if ((k === ' ' || k === 'Enter') && /^(BUTTON|SUMMARY|A)$/.test(tag)) return false;
  var handled = true;
  if (k === ' ' || k === 'Spacebar') togglePause();
  else if (k >= '1' && k <= '5' && k.length === 1) { var mode = SC.data.cameraIds[+k - 1]; if (SC.cam && SC.cam.setMode) SC.cam.setMode(mode); }
  else if (k === 'h' || k === 'H') setDrawer(!st.open);
  else if (k === '+' || k === '=') stepSpeed(1);
  else if (k === '-' || k === '_') stepSpeed(-1);
  else if (k === 'c' || k === 'C') requestChallenge();
  else handled = false;
  if (handled) { if (e.preventDefault) e.preventDefault(); mark('controls'); }
  return handled;
}

// ------------------------------------------------------------------ per-frame
UI.update = function (dt, info) {
  if (!st.built) return;
  var rdt = Math.min((info && info.realDt) || 0, 0.25);
  st.acc += rdt; st.fpsAcc += rdt;
  if (st.acc < 0.1) return;
  st.acc = 0;
  tick();
};
function tick() {
  drainCommentary();
  var D = st.dirty;
  if (D.bug || D.names) { D.bug = false; D.names = false; renderBug(); }
  renderFlash();
  renderGun();
  renderBanners();
  renderToasts();
  renderCaps();
  if (D.controls) { D.controls = false; for (var i = 0; i < syncers.length; i++) syncers[i](); }
  if (st.fpsAcc >= 0.5) { st.fpsAcc = 0; renderFps(); }
  if (visible('stats')) {
    if (st.statsTab === 'table' && D.stats) { D.stats = false; renderStatsTable(); }
    if (st.statsTab === 'speed' && (D.board || D.stats)) { D.board = false; renderBoard(); }
    if (st.statsTab === 'momentum' && D.momentum) { D.momentum = false; drawMomentum(); }
    if (st.statsTab === 'heat' && D.heat) { D.heat = false; drawHeat(); }
    if (st.statsTab === 'players' && D.card) { D.card = false; renderCard(); }
  }
}

// ---- score bug
function renderBug() {
  var m = match();
  if (!m || !m.score || !m.players) { show(dom.bug, false); return; }
  show(dom.bug, true);
  var s = m.score, d = SC.scoring.display(s), over = s.winner != null, P = m.players;
  var status;
  if (over) status = 'Match won';
  else if (st.rain || m.phase === 'rain') status = 'Rain delay';
  else if (s.tb) status = s.tb.mtb ? 'Match tie-break' : 'Tie-break';
  else if (m.phase && m.phase !== 'play') status = PHASE_LABELS[m.phase] || m.phase;
  else status = 'Set ' + (s.sets.length + 1) + ' · ' + (SC.data.surfaces[m.surface] ? SC.data.surfaces[m.surface].label : '');
  setText(dom.bugStatus, status);
  var html = '';
  for (var slot = 0; slot < 2; slot++) {
    var p = P[slot];
    html += '<div class="scui-row' + (over && s.winner === slot ? ' scui-won' : '') + '">';
    html += '<span class="scui-srv">' + (!over && s.server === slot ? '●' : '') + '</span>';
    html += '<span class="scui-flag" style="' + flagCss(p) + '"></span>';
    html += '<span class="scui-code">' + esc(p.code) + '</span><span class="scui-name">' + esc(p.last) + '</span><span class="scui-nat">' + esc(p.nation) + '</span>';
    for (var i = 0; i < s.sets.length; i++) {
      var x = s.sets[i];
      if (x.mtb && x.tb) html += '<span class="scui-set' + (x.winner === slot ? ' scui-sw' : '') + '">' + x.tb[slot] + '</span>';
      else html += '<span class="scui-set' + (x.winner === slot ? ' scui-sw' : '') + '">' + x.g[slot] + (x.tb && x.winner !== slot ? '<sup>' + x.tb[slot] + '</sup>' : '') + '</span>';
    }
    if (!over && !(s.tb && s.tb.mtb)) html += '<span class="scui-set scui-cur">' + s.g[slot] + '</span>';
    if (!over) html += '<span class="scui-pts' + (s.tb ? ' scui-tbp' : '') + '">' + esc(d[slot]) + '</span>';
    else html += '<span class="scui-pts">' + (s.winner === slot ? '✓' : '') + '</span>';
    html += '</div>';
  }
  setHTML(dom.bugRows, html);
}
// ---- flashes (one at a time, ~1.7 s each)
function renderFlash() {
  var t = now();
  if (st.flashQ.length && t - st.flashShown > (dom.flashBox._scBusy ? 1.5 : 0)) {
    var f = st.flashQ.shift();
    var col = TONES[f.tone];
    var box = h('div', 'scui-flash');
    box.style.color = col;
    box.appendChild(pixCanvas(f.text, col, 3));
    var P = players();
    if (f.slot === 0 || f.slot === 1) box.appendChild(h('small', null, P[f.slot].first + ' ' + P[f.slot].last));
    if (dom.flashBox.replaceChildren) dom.flashBox.replaceChildren(box); else { dom.flashBox.innerHTML = ''; dom.flashBox.appendChild(box); }
    dom.flashBox._scBusy = true;
    st.flashShown = t;
    show(dom.flashBox, true);
  } else if (dom.flashBox._scBusy && t - st.flashShown > 1.75) {
    dom.flashBox._scBusy = false;
    show(dom.flashBox, false);
  }
}
// ---- speed gun
function renderGun() {
  var g = st.gun;
  if (!g) { show(dom.gun, false); return; }
  if (now() > g.until) { st.gun = null; show(dom.gun, false); return; }
  if (g.shown) return;
  g.shown = true;
  var P = players(), kind = g.kind ? g.kind.charAt(0).toUpperCase() + g.kind.slice(1) : '';
  setHTML(dom.gun, '<b>' + g.kmh + ' km/h</b><span>' + esc((P[g.slot] ? P[g.slot].code + ' · ' : '') + (g.n === 2 ? '2nd' : '1st') + ' serve · ' + kind +
    (g.target ? ' · ' + (g.target === 'T' ? 'T' : g.target) : '') + ' · ' + Math.round(U.mph(g.kmh / 3.6)) + ' mph') + '</span>');
  show(dom.gun, true);
}
// ---- banners: pause/replay badge, rain counter, challenge
function renderBanners() {
  var badge = st.replay ? 'REPLAY' : (S('paused') ? 'PAUSED' : '');
  setText(dom.badge, badge); show(dom.badge, !!badge);
  var m = match();
  if (st.rain || (m && m.phase === 'rain')) {
    var el = m && m.delay && m.delay.elapsed != null ? m.delay.elapsed : (st.rain ? SC.clock.time - st.rain.simT0 : 0);
    setHTML(dom.rainBan, '<b style="color:#6ec1ee">RAIN DELAY</b><span>' + U.fmtClock(el) + ' · covers on</span>');
    show(dom.rainBan, true);
  } else show(dom.rainBan, false);
  var c = st.chal;
  if (c && now() > c.hideAt) { st.chal = c = null; mark('controls'); }
  if (!c || !m) { show(dom.chalBan, false); return; }
  var P = m.players, who = P[c.slot] ? P[c.slot].last : '';
  if (c.mode === 'open') {
    var left = chalRemaining(c);
    if (left === 0) { st.chal = null; show(dom.chalBan, false); mark('controls'); return; }
    var mine = adviseSlot() === c.slot;
    dom.chalTitle.style.color = '#f2c14e';
    setText(dom.chalTitle, 'CHALLENGE?');
    setText(dom.chalSub, who + ' · call: ' + String(c.call || '').toUpperCase() + (left != null ? ' · ' + Math.ceil(left) + 's' : ''));
    var nleft = m.challenges ? m.challenges[c.slot] : null;
    setText(dom.chalBtn, 'Challenge (C)' + (nleft != null ? ' · ' + nleft + ' left' : ''));
    show(dom.chalBtn, mine);
    disable(dom.chalBtn, !challengeOpenFor(c.slot));
  } else if (c.mode === 'review') {
    dom.chalTitle.style.color = '#6ec1ee';
    setText(dom.chalTitle, 'TRUELINE REVIEW');
    setText(dom.chalSub, who + ' challenges the call');
    show(dom.chalBtn, false);
  } else {
    dom.chalTitle.style.color = c.overturned ? '#f2c14e' : '#ff6f91';
    setText(dom.chalTitle, c.overturned ? 'OVERTURNED' : 'CALL STANDS');
    setText(dom.chalSub, 'Ball ' + c.truth + ' by ' + c.mm + ' mm' + (c.remaining != null ? ' · ' + who + ': ' + c.remaining + ' left' : ''));
    show(dom.chalBtn, false);
  }
  show(dom.chalBan, true);
}
function renderToasts() {
  var t = now(), changed = false;
  while (st.toastQ.length) {
    var q = st.toastQ.shift();
    var el = h('div', 'scui-toast', q.text);
    el.style.color = TONES[q.tone];
    dom.toastBox.appendChild(el);
    st.toasts.push({ el: el, until: t + 3 });
    changed = true;
  }
  while (st.toasts.length > 3 || (st.toasts.length && st.toasts[0].until < t)) {
    var o = st.toasts.shift();
    if (o.el.parentNode) o.el.parentNode.removeChild(o.el);
    changed = true;
  }
  return changed;
}
function renderCaps() {
  var t = now();
  for (var i = st.caps.length - 1; i >= 0; i--) if (st.caps[i].until < t) { st.caps.splice(i, 1); st.dirty.caps = true; }
  if (!st.dirty.caps) return;
  st.dirty.caps = false;
  setHTML(dom.caps, st.caps.map(function (c) { return '<div class="scui-cap">' + (c.label ? '<b>' + esc(c.label) + '</b>' : '') + esc(c.text) + '</div>'; }).join(''));
}
function renderFps() {
  var M = SC.main, R = SC.render;
  var txt = Math.round(M.fps) + ' fps · ' + (M.frameMs || 0).toFixed(1) + ' ms' + (R && R.stats ? ' · ' + R.stats.calls + ' calls · ' + Math.round(R.stats.tris / 1000) + 'k tris' : '');
  var on = !!S('showFps');
  show(dom.fps, on);
  if (on) setText(dom.fps, txt);
  if (visible('display')) setText(dom.fpsLine, txt + (R ? ' · ' + R.lowW + '×' + R.lowH + ' px' : ''));
}

// ---- stats table
var STAT_ROWS = [
  ['Aces', function (d, r) { return r.aces; }, 1],
  ['Double faults', function (d, r) { return r.dfs; }, -1],
  ['1st serve in', function (d, r) { return pctTxt(d.firstInPct); }, 1, function (d) { return d.firstInPct; }],
  ['1st serve pts won', function (d, r) { return pctTxt(d.firstWonPct); }, 1, function (d) { return d.firstWonPct; }],
  ['2nd serve pts won', function (d, r) { return pctTxt(d.secondWonPct); }, 1, function (d) { return d.secondWonPct; }],
  ['Winners', function (d, r) { return r.winners; }, 1],
  ['Unforced errors', function (d, r) { return r.ue; }, -1],
  ['Break points won', function (d) { return d.bpWon; }, 0],
  ['Break points saved', function (d) { return d.bpSaved; }, 0],
  ['Net points won', function (d, r) { return r.netWon + '/' + r.netPts; }, 0],
  ['Fastest serve', function (d, r) { return kmhTxt(r.fastest); }, 1, function (d, r) { return r.fastest; }],
  ['Avg 1st serve', function (d) { return kmhTxt(d.avgFirstKmh); }, 1, function (d) { return d.avgFirstKmh; }],
  ['Avg 2nd serve', function (d) { return kmhTxt(d.avgSecondKmh); }, 1, function (d) { return d.avgSecondKmh; }],
  ['Total points won', function (d, r) { return r.ptsWon; }, 1],
  ['Challenges won', function (d, r) { return r.overturned + '/' + r.challenges; }, 0]
];
function renderStatsTable() {
  var ms = SC.stats.current, P = players();
  if (!ms) { setHTML(dom.statTable, '<div class="scui-empty">No match stats yet.</div>'); setText(dom.statFoot, ''); return; }
  var D = SC.stats.derive(ms);
  var html = '<table class="scui-tbl"><thead><tr><th class="scui-a" style="color:' + SLOT_COLORS[0] + '">' + esc(P[0].code) + '</th><th></th><th class="scui-b" style="color:' + SLOT_COLORS[1] + '">' + esc(P[1].code) + '</th></tr></thead><tbody>';
  STAT_ROWS.forEach(function (row) {
    var a = row[1](D[0], D[0].raw), b = row[1](D[1], D[1].raw), hiA = false, hiB = false;
    if (row[2]) {
      var na = row[3] ? row[3](D[0], D[0].raw) : +a, nb = row[3] ? row[3](D[1], D[1].raw) : +b;
      if (na !== nb && !isNaN(na) && !isNaN(nb)) { if ((na > nb) === (row[2] > 0)) hiA = true; else hiB = true; }
    }
    html += '<tr><td class="scui-a' + (hiA ? ' scui-hi' : '') + '">' + esc(a) + '</td><td class="scui-m">' + row[0] + '</td><td class="scui-b' + (hiB ? ' scui-hi' : '') + '">' + esc(b) + '</td></tr>';
  });
  html += '</tbody></table>';
  setHTML(dom.statTable, html);
  setText(dom.statFoot, 'Avg rally ' + SC.stats.meanRally(ms).toFixed(1) + ' shots · longest ' + ms.longest + ' · ' + ms.points + ' points · ' + ms.games + ' games');
}
function renderBoard() {
  var B = SC.stats.serveBoard || [];
  if (!B.length) { setHTML(dom.board, '<div class="scui-empty">No serves timed yet this session.</div>'); return; }
  var html = '<table class="scui-tbl"><thead><tr><th>#</th><th>Player</th><th>km/h</th><th>Serve</th><th>Court</th></tr></thead><tbody>';
  B.forEach(function (r, i) {
    var surf = SC.data.surfaces[r.surface];
    html += '<tr><td>' + (i + 1) + '</td><td>' + esc(r.code) + ' ' + esc(r.name.split(' ').slice(-1)[0]) + '</td><td style="color:#d9f04a;font-weight:700">' + r.kmh + '</td><td>' +
      (r.serveNumber === 2 ? '2nd ' : '1st ') + esc(r.kind || '') + '</td><td>' + esc(surf ? surf.label : r.surface) + '</td></tr>';
  });
  setHTML(dom.board, html + '</tbody></table>');
}
// ---- momentum graph (canvas)
function drawMomentum() {
  var c = dom.mom, g = c && c.g; if (!g) return;
  var W = c.w, H = c.h, F = SC.font, P = players();
  g.fillStyle = '#0d0b14'; g.fillRect(0, 0, W, H);
  var ms = SC.stats.current;
  var data = st.momMode === 'diff' ? st.track.diff : (ms && ms.momentum ? ms.momentum : [0]);
  var n = data.length;
  var x0 = 2, x1 = W - 2, top = 11, bot = H - 11, mid = Math.round((top + bot) / 2), half = Math.floor((bot - top) / 2), pw = x1 - x0;
  g.fillStyle = '#2f2c3f'; g.fillRect(x0, mid, pw, 1);
  F.draw(g, P[0].code, 3, 2, { color: SLOT_COLORS[0] });
  F.draw(g, P[1].code, 3, H - 9, { color: SLOT_COLORS[1] });
  var label = st.momMode === 'diff' ? 'POINT DIFF' : 'MOMENTUM';
  F.draw(g, label, W - 3, 2, { color: '#4a4759', align: 'right' });
  if (n < 2) { F.draw(g, 'NO POINTS YET', W / 2, mid - 10, { color: '#6b6878', align: 'center' }); return; }
  var maxAbs = 3;
  for (var i = 0; i < n; i++) maxAbs = Math.max(maxAbs, Math.abs(data[i]));
  var lastIdx = -1;
  for (var px = 0; px < pw; px++) {
    var idx = Math.min(n - 1, Math.floor(px * (n - 1) / pw) + 1);
    var v = data[idx], hh = Math.round(Math.abs(v) / maxAbs * half);
    if (hh > 0) {
      g.fillStyle = v > 0 ? SLOT_COLORS[0] : SLOT_COLORS[1];
      if (v > 0) g.fillRect(x0 + px, mid - hh, 1, hh); else g.fillRect(x0 + px, mid + 1, 1, hh);
    }
    // a lighter cap where a new point starts
    if (idx !== lastIdx && pw / (n - 1) >= 3) { g.fillStyle = '#0d0b14'; g.fillRect(x0 + px, top, 1, bot - top); }
    lastIdx = idx;
  }
  g.fillStyle = '#4a4759'; g.fillRect(x0, mid, pw, 1);
  // set boundaries
  st.track.sets.forEach(function (b, k) {
    var bx = x0 + Math.round(b * pw / (n - 1));
    g.fillStyle = '#f2f0ea';
    for (var y = top; y < bot; y += 4) g.fillRect(Math.min(bx, x1 - 1), y, 1, 2);
    F.draw(g, 'S' + (k + 1), Math.min(bx + 2, W - 12), top, { color: '#f2f0ea' });
  });
  F.draw(g, (st.momMode === 'diff' ? '+' : '') + Math.round(maxAbs), W - 3, top + 1, { color: '#6b6878', align: 'right' });
}
// ---- shot placement heatmap (canvas, top-down, hitter on the left)
function drawHeat() {
  var c = dom.heat, g = c && c.g; if (!g) return;
  var W = c.w, H = c.h, C = SC.layout.COURT, F = SC.font, m = match();
  var surf = SC.data.surfaces[(m && m.surface) || S('surface')] || SC.data.surfaces.grass;
  var k = 10;   // px per metre: canvas x <- world z (-14..14), canvas y <- world x (-7.5..7.5)
  function X(z) { return Math.round(W / 2 + z * k); }
  function Y(x) { return Math.round(H / 2 + x * k); }
  g.fillStyle = U.hex(surf.outer); g.fillRect(0, 0, W, H);
  g.fillStyle = U.hex(surf.inner); g.fillRect(X(-C.halfL), Y(-C.halfWD), X(C.halfL) - X(-C.halfL), Y(C.halfWD) - Y(-C.halfWD));
  g.fillStyle = '#fffdf6';
  function hl(z0, z1, x) { g.fillRect(X(z0), Y(x), X(z1) - X(z0) + 1, 1); }
  function vl(z, x0, x1) { g.fillRect(X(z), Y(x0), 1, Y(x1) - Y(x0) + 1); }
  hl(-C.halfL, C.halfL, -C.halfWD); hl(-C.halfL, C.halfL, C.halfWD); hl(-C.halfL, C.halfL, -C.halfWS); hl(-C.halfL, C.halfL, C.halfWS);
  vl(-C.halfL, -C.halfWD, C.halfWD); vl(C.halfL, -C.halfWD, C.halfWD);
  vl(-C.serviceZ, -C.halfWS, C.halfWS); vl(C.serviceZ, -C.halfWS, C.halfWS); hl(-C.serviceZ, C.serviceZ, 0);
  g.fillStyle = '#c0c8d0'; g.fillRect(X(0), Y(-6.4), 1, Y(6.4) - Y(-6.4));
  var ms = SC.stats.current, slots = st.heatSlot === 2 ? [0, 1] : [st.heatSlot], P = players();
  var cell = 5, cols = Math.ceil(W / cell), rows = Math.ceil(H / cell), grid = new Float32Array(cols * rows), outs = [], max = 0, total = 0;
  if (ms && ms.placements) slots.forEach(function (s) {
    (ms.placements[s] || []).forEach(function (p) {
      var x = p.x, z = p.z;
      if (z < 0) { x = -x; z = -z; }          // rotate 180° so every shot travels left -> right
      var cx = X(z), cy = Y(x);
      if (cx < 0 || cy < 0 || cx >= W || cy >= H) return;
      total++;
      if (!p.inCourt) { outs.push([cx, cy]); return; }
      var gi = Math.floor(cy / cell) * cols + Math.floor(cx / cell);
      grid[gi] += 1; if (grid[gi] > max) max = grid[gi];
    });
  });
  var RAMP = ['#f2c14e', '#ff9f1c', '#f07c4a', '#d8413b', '#9b2335'];
  for (var i = 0; i < grid.length; i++) {
    if (!grid[i]) continue;
    var q = Math.min(RAMP.length - 1, Math.floor(grid[i] / Math.max(1, max) * RAMP.length - 0.001));
    g.fillStyle = RAMP[Math.max(0, q)];
    var gx = (i % cols) * cell, gy = Math.floor(i / cols) * cell;
    if (grid[i] === 1 && max > 2) g.fillRect(gx + 1, gy + 1, cell - 2, cell - 2); else g.fillRect(gx, gy, cell, cell);
  }
  g.fillStyle = '#ff6f91';
  outs.forEach(function (o) { g.fillRect(o[0] - 1, o[1], 3, 1); g.fillRect(o[0], o[1] - 1, 1, 3); });
  var who = st.heatSlot === 2 ? 'BOTH' : P[st.heatSlot].code;
  F.draw(g, who + ' >', 3, 3, { color: '#f2f0ea', shadow: '#0d0b14' });
  F.draw(g, total + ' SHOTS', W - 3, H - 10, { color: '#f2f0ea', shadow: '#0d0b14', align: 'right' });
}
// ---- player card
function renderCard() {
  var p = SC.data.player(cardId());
  var html = '<div class="scui-card"><h4><span class="scui-flag" style="' + flagCss(p) + '"></span>' + esc(p.first + ' ' + p.last) + ' <small style="color:#918e9c">' + esc(p.code) + '</small></h4>';
  html += '<div class="scui-kv">' +
    kv('Nation', nationOf(p) + ' (' + p.nation + ')') + kv('Ranking', 'No. ' + p.rank + ' · ' + p.titles + ' titles') + kv('Age', p.age + ' · pro since ' + p.turnedPro) +
    kv('Height', p.height.toFixed(2) + ' m') + kv('Plays', (p.hand === 'L' ? 'Left' : 'Right') + '-handed, ' + (p.backhand === 'one' ? 'one' : 'two') + '-handed backhand') +
    kv('Style', p.styleLabel) + kv('Serve', p.serve.flatKmh + ' km/h flat · ' + p.serve.quirk) + '</div>';
  html += '<div class="scui-bars">';
  RATING_KEYS.forEach(function (k) {
    var v = p.ratings[k] || 0;
    html += '<span>' + k.charAt(0).toUpperCase() + k.slice(1) + '</span><span class="scui-bar"><i style="width:' + v + '%"></i></span><span>' + v + '</span>';
  });
  html += '</div><p><b style="color:#f2c14e">Signature:</b> ' + esc(p.signature) + '</p><p>' + esc(p.bio) + '</p></div>';
  setHTML(dom.card, html);
}
function kv(k, v) { return '<span>' + esc(k) + '</span><span>' + esc(v) + '</span>'; }
