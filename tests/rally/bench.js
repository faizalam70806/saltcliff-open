#!/usr/bin/env node
// tests/rally/bench.js — rally calibration detail: N fast matches per surface, per-surface and
// per-player stats (serve %, aces, DFs, rally length, point endings, CPU per match), plus a
// warm-up and a visual-mode point sanity check. Run under the heavy lock:
//   node tools/build.js && flock <lock> node tests/rally/bench.js [N=6] [--surface=clay]
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const { makeContext } = require(path.join(root, 'tools/headless-env'));
const args = process.argv.slice(2);
const n = parseInt(args.find(a => /^\d+$/.test(a)) || '6', 10);
const so = args.find(a => a.startsWith('--surface='));
const surfaces = so ? [so.split('=')[1]] : ['grass', 'clay', 'hard', 'carpet'];
const env = makeContext({ three: false, dom: false, boot: { headless: 1, sync: 1, seed: 'bench' } });
env.run(fs.readFileSync(path.join(root, 'dist/bundle.js'), 'utf8'), 'bundle.js');
env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC;
const ids = SC.data.roster.map(p => p.id);
let fail = false;
function blank() { return { sv: 0, fin: 0, ace: 0, df: 0, shots: 0, rn: 0, types: {}, errs: {}, sw: 0, won: 0, pts: 0, cc: 0, lets: 0, net: 0 }; }
const RS = { ret: [], rally: [] };
const oc = SC.rally.Point.prototype.contact;
SC.rally.Point.prototype.contact = function (slot) {
  const pl = this.plan, p = this.live.players[slot];
  if (pl && pl.Q) (this.shot.isServe ? RS.ret : RS.rally).push({ res: Math.hypot(pl.Q.x - p.pos.x, pl.Q.z - p.pos.z), slack: pl.slack, reach: pl.reachable, y: this.st.pos.y, v: Math.hypot(this.st.vel.x, this.st.vel.y, this.st.vel.z) });
  return oc.call(this, slot);
};
function q(a, k) { const v = a.map(o => o[k]).sort((x, y) => x - y); return [0.1, 0.5, 0.9].map(f => (v[Math.floor(f * (v.length - 1))] || 0).toFixed(2)).join('/'); }
const PAIRS = []; ids.forEach((x, i) => ids.forEach((y, j) => { if (i < j) PAIRS.push([x, y]); })); let gi = 0;
const per = {}; ids.forEach(i => { per[i] = blank(); });
let cur = null;
SC.bus.on('point:end', e => {
  if (!cur) return;
  const r = e.result, m = cur;
  const k = [m.surf, m.ids[r.server]];
  [per[m.ids[r.server]], m.S].forEach(o => {
    o.sv++; if (r.firstServeIn) o.fin++; if (r.ace) o.ace++; if (r.doubleFault) o.df++;
    if (!r.doubleFault) { o.shots += r.shots; o.rn++; }
    o.types[r.type] = (o.types[r.type] || 0) + 1; if (r.error) o.errs[r.error] = (o.errs[r.error] || 0) + 1;
    if (r.winner === r.server) o.won++;
    if (r.closeCall) o.cc++; o.lets += r.lets; if (r.netApproach[0] || r.netApproach[1]) o.net++;
  });
  void k;
  { const kk = 'k_' + m.surf + '_' + r.serveKind + '_' + r.serveTarget, D = SC.rally.dbg; D[kk] = D[kk] || [0, 0]; D[kk][0]++; if (r.ace) D[kk][1]++; }
  if (r.winner !== 0 && r.winner !== 1) { fail = true; console.log('bad winner', JSON.stringify(r)); }
  if (r.shots > 120) { fail = true; console.log('runaway rally', r.shots); }
});
surfaces.forEach(surf => {
  const S = blank(); let cpu = 0;
  for (let i = 0; i < n; i++) {
    const pr = PAIRS[(gi++) % PAIRS.length], a = pr[0], b = pr[1];
    cur = { surf, ids: [a, b], S };
    const t0 = process.cpuUsage();
    SC.director.playMatchFast({ format: 'bo3', surface: surf, players: [a, b], seed: 'b-' + surf + '-' + i });
    const d = process.cpuUsage(t0); cpu += (d.user + d.system) / 1e6;
  }
  const f = (x, y) => (100 * x / Math.max(1, y)).toFixed(1);
  console.log(surf.padEnd(7), '1st', f(S.fin, S.sv), 'ace', f(S.ace, S.sv), 'df', f(S.df, S.sv), 'rally', (S.shots / S.rn).toFixed(2), 'svWon', f(S.won, S.sv),
    'cpu/match', (cpu / n).toFixed(2) + 's', JSON.stringify(S.types), JSON.stringify(S.errs), 'cc', S.cc, 'lets', S.lets, 'netPts', f(S.net, S.sv));
});
['ret', 'rally'].forEach(k => console.log(k, 'n', RS[k].length, 'res p10/50/90', q(RS[k], 'res'), 'slack', q(RS[k], 'slack'), 'y', q(RS[k], 'y'), 'v', q(RS[k], 'v'), 'reachable', (RS[k].filter(o => o.reach).length / Math.max(1, RS[k].length)).toFixed(2)));
console.log('\nper player (server view):');
ids.forEach(i => { const o = per[i]; if (!o.sv) return; console.log(i.padEnd(11), 'sv', o.sv, '1st', (100 * o.fin / o.sv).toFixed(1), 'ace', (100 * o.ace / o.sv).toFixed(1), 'df', (100 * o.df / o.sv).toFixed(1), 'rally', (o.shots / o.rn).toFixed(2), 'svWon', (100 * o.won / o.sv).toFixed(1)); });
// visual-mode point + warmup sanity
const m = SC.director.createMatch({ format: 'bo3', surface: 'grass', players: ['vellacourt', 'tamsin'] });
SC.state.match = m;
const ev = {};
SC.bus.on('*', name => { ev[name] = (ev[name] || 0) + 1; });
for (let k = 0; k < 6; k++) {
  const p = SC.rally.createPoint(SC.director.pointCtx(m, false)); let g = 0;
  while (!p.done && g++ < 60 * 120) p.step(1 / 60);
  if (!p.done) { fail = true; console.log('visual point did not finish'); }
  SC.director.applyResult(m, p.result);
}
const w = SC.rally.warmup({ match: m, server: 0, rng: SC.rng.create('w') });
for (let k = 0; k < 60 * 30; k++) w.step(1 / 60);
w.stop();
if (!w.done) { fail = true; console.log('warmup did not stop'); }
console.log('\nvisual events:', JSON.stringify(ev));
if (env.errors.length) { fail = true; console.log('errors:', env.errors.slice(0, 5).join('\n')); }
console.log('dbg', JSON.stringify(SC.rally.dbg));
console.log(fail ? 'BENCH FAIL' : 'BENCH OK');
process.exit(fail ? 1 : 0);
