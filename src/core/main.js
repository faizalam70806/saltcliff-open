// core/main.js — boot, frame loop, and the headless calibration sim (?sim=N or #sim-N).
// Writes: SC.main   (also SC.clock fields each frame)
// Boot order: every module's init() in load order (headless modules only in sim mode), then
// initVisual() (visual mode), then the frame loop calls update(dt, info) sorted by module.order.

var M = SC.module('main', { headless: true, order: 1000 });
M.fps = 60; M.frameMs = 16.7; M.errors = {};
var updaters = [], last = 0;

function bootError(e) {
  console.error('[boot]', e);
  if (typeof document === 'undefined') return;
  var el = document.getElementById('sc-boot');
  if (el) { el.style.display = 'block'; el.textContent = 'Saltcliff Open failed to start: ' + (e && e.message ? e.message : e); }
}

M.boot = function () {
  try {
    var C = SC.config, headless = C.headless;
    SC.modules.forEach(function (m) { if (m.init && (!headless || m.headless)) m.init(); });
    if (headless) { if (C.sim) M.runSim(C.sim, { sync: C.sync }); return; }
    SC.modules.forEach(function (m) { if (m.initVisual) m.initVisual(); });
    updaters = SC.modules.filter(function (m) { return typeof m.update === 'function'; }).sort(function (a, b) { return a.order - b.order; });
    if (typeof document !== 'undefined') { var bootEl = document.getElementById('sc-boot'); if (bootEl) bootEl.style.display = 'none'; }
    SC.bus.emit('boot:ready', {});
    if (C.smoke) return;   // node smoke test drives M.frame() itself
    last = performance.now();
    requestAnimationFrame(loop);
  } catch (e) { bootError(e); }
};

function loop(now) {
  requestAnimationFrame(loop);
  var realDt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  var t0 = performance.now();
  M.frame(realDt);
  var ms = performance.now() - t0;
  M.frameMs = M.frameMs * 0.95 + ms * 0.05;
  if (realDt > 0) M.fps = M.fps * 0.95 + (1 / realDt) * 0.05;
}

// One frame: advance clocks, update modules in order, render
M.frame = function (realDt) {
  var S = SC.settings.values, K = SC.clock;
  var replay = SC.replay && SC.replay.active;
  var simDt = (S.paused || replay) ? 0 : realDt * S.speed;
  K.realDt = realDt; K.dt = simDt; K.realTime += realDt; K.time += simDt; K.frame++;
  var info = { realDt: realDt, simDt: simDt, t: K.time, rt: K.realTime, replay: !!replay, frame: K.frame };
  for (var i = 0; i < updaters.length; i++) {
    var m = updaters[i];
    try { m.update(simDt, info); }
    catch (e) {
      M.errors[m.name] = (M.errors[m.name] || 0) + 1;
      if (M.errors[m.name] === 1) console.error('[' + m.name + '.update]', e);
    }
  }
  if (SC.render.render) SC.render.render();
};

// ------------------------------------------------------------------ headless calibration sim
M.TARGETS = {
  firstInPct: [58, 66], acePct: [3, 10], dfPct: [2, 4], holdPct: [65, 85],
  meanRally: { grass: [3.5, 5], carpet: [3.5, 5], clay: [5, 7], hard: [4, 6] }
};
M.checkRow = function (surface, a) {
  var T = M.TARGETS, res = {};
  function inR(v, r) { return v >= r[0] && v <= r[1]; }
  res.firstInPct = inR(a.firstInPct, T.firstInPct);
  res.acePct = inR(a.acePct, T.acePct);
  res.dfPct = inR(a.dfPct, T.dfPct);
  res.holdPct = inR(a.holdPct, T.holdPct);
  res.meanRally = inR(a.meanRally, T.meanRally[surface] || [3.5, 7]);
  return res;
};
M.formatSim = function (rows) {
  function f(v, d) { return v.toFixed(d == null ? 1 : d); }
  var lines = [];
  lines.push('Saltcliff Open — headless calibration (' + rows[0].agg.matches + ' matches per surface, best of 3)');
  lines.push('');
  lines.push('surface  matches  pts/m  1st-in%  ace%   DF%   rally  hold%  1st-kmh  TB/m   checks');
  var all = true;
  rows.forEach(function (r) {
    var a = r.agg, c = M.checkRow(r.surface, a), ok = Object.keys(c).every(function (k) { return c[k]; });
    all = all && ok;
    var bad = Object.keys(c).filter(function (k) { return !c[k]; });
    lines.push(
      (r.surface + '        ').slice(0, 8) + ' ' + ('   ' + a.matches).slice(-7) + '  ' + ('     ' + f(a.pointsPerMatch, 0)).slice(-5) +
      '  ' + ('     ' + f(a.firstInPct)).slice(-7) + '  ' + ('    ' + f(a.acePct)).slice(-5) + ' ' + ('    ' + f(a.dfPct)).slice(-5) +
      '  ' + ('    ' + f(a.meanRally, 2)).slice(-5) + '  ' + ('    ' + f(a.holdPct)).slice(-5) + '  ' + ('      ' + f(a.avgFirstKmh, 0)).slice(-7) +
      '  ' + ('    ' + f(a.tiebreaksPerMatch, 2)).slice(-5) + '  ' + (ok ? 'PASS' : 'FAIL: ' + bad.join(','))
    );
  });
  var g = rows.filter(function (r) { return r.surface === 'grass'; })[0], cl = rows.filter(function (r) { return r.surface === 'clay'; })[0];
  if (g && cl) {
    var acesHighestOnGrass = rows.every(function (r) { return r.agg.acePct <= g.agg.acePct + 1e-9; });
    var holdsFast = g.agg.holdPct > cl.agg.holdPct;
    lines.push('');
    lines.push('aces highest on grass: ' + (acesHighestOnGrass ? 'PASS' : 'FAIL') + '   holds higher on fast courts (grass > clay): ' + (holdsFast ? 'PASS' : 'FAIL'));
    all = all && acesHighestOnGrass && holdsFast;
  }
  lines.push('targets: 1st-in 58-66%, aces 3-10%, DF 2-4%, rally 3.5-5 (grass/carpet) 5-7 (clay) 4-6 (hard), holds 65-85%');
  lines.push('OVERALL: ' + (all ? 'PASS' : 'FAIL'));
  return { text: lines.join('\n'), pass: all };
};
// n matches per surface. opts: { sync, format, surfaces, onProgress }
M.runSim = function (n, opts) {
  opts = opts || {};
  var surfaces = opts.surfaces || SC.data.surfaceIds, format = opts.format || 'bo3';
  var rng = SC.rng.create('sim:' + SC.rng.seed);
  var ids = SC.data.roster.map(function (p) { return p.id; });
  var jobs = [];
  surfaces.forEach(function (s) { for (var i = 0; i < n; i++) jobs.push({ surface: s, i: i }); });
  var bySurface = {}; surfaces.forEach(function (s) { bySurface[s] = []; });
  var out = null, t0 = Date.now();
  if (typeof document !== 'undefined' && document.body) {
    out = document.createElement('pre');
    out.id = 'sc-sim';
    out.style.cssText = 'position:fixed;inset:0;margin:0;padding:24px;overflow:auto;background:#0d0b14;color:#f2f0ea;font:14px/1.5 ui-monospace,Menlo,Consolas,monospace;z-index:9';
    document.body.appendChild(out);
    var bootEl = document.getElementById('sc-boot'); if (bootEl) bootEl.style.display = 'none';
  }
  function runJob(j) {
    var a = rng.pick(ids), b = rng.pick(ids.filter(function (x) { return x !== a; }));
    var res = SC.director.playMatchFast({ format: format, surface: j.surface, players: [a, b], seed: 'sim-' + j.surface + '-' + j.i + '-' + SC.rng.seed });
    bySurface[j.surface].push(res.stats);
  }
  function finish() {
    var rows = surfaces.map(function (s) { return { surface: s, agg: SC.stats.aggregate(bySurface[s]) }; });
    var rep = M.formatSim(rows);
    rep.text += '\n(' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)';
    M.simResult = { rows: rows, pass: rep.pass, text: rep.text };
    console.log(rep.text);
    if (out) out.textContent = rep.text;
    if (opts.onDone) opts.onDone(M.simResult);
    return M.simResult;
  }
  if (opts.sync || typeof setTimeout === 'undefined') {
    jobs.forEach(runJob);
    return finish();
  }
  var k = 0;
  (function step() {
    var until = Date.now() + 30;
    while (k < jobs.length && Date.now() < until) runJob(jobs[k++]);
    if (out) out.textContent = 'Running headless sim… ' + k + ' / ' + jobs.length + ' matches';
    if (opts.onProgress) opts.onProgress(k, jobs.length);
    if (k < jobs.length) setTimeout(step, 0); else finish();
  })();
  return null;
};
