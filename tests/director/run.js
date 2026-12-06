#!/usr/bin/env node
// tests/director/run.js — director checks: scheduler timeouts, determinism, skip/newMatch mid-scene,
// challenges, rain delay, ceremony + autoplay. Run after `npm run build`, under the heavy lock:
//   flock <heavy.lock> node tests/director/run.js
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('../../tools/headless-env');
const bundle = fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8');
let fails = 0;
const check = (c, msg) => { if (!c) { fails++; console.log('FAIL: ' + msg); } else console.log('ok   ' + msg); };
const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: 'dirtest' } });
env.run(bundle, 'bundle.js'); env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC, DR = SC.director;
const frame = (n, dt) => { for (let i = 0; i < n; i++) SC.main.frame(dt || 1 / 30); };
const ev = {}; SC.bus.on('*', (n) => { ev[n] = (ev[n] || 0) + 1; });

// 1. scheduler: a task that never finishes times out; all() resolves; a sub-scene over its limit is killed
const log = [];
DR.spawn((function* () {
  const never = SC.util.task('never');
  const w = yield DR.waitTask(never, 1);
  log.push('task:' + w.timedOut);
  const a = yield DR.all([DR.wait(0.5), DR.waitFor(() => false, 0.8)]);
  log.push('all:' + a.done);
  const k = yield DR.sub('stuck', (function* () { while (true) yield DR.wait(0.1); })(), 1);
  log.push('killed:' + !!(k && k.killed));
})(), 'test');
SC.settings.set('speed', 1); frame(200);
check(log.join() === 'task:true,all:true,killed:true', 'scheduler timeouts/all/sub limit (' + log.join() + ')');

// 2. playMatchFast deterministic per seed, advances match.time
// (the stub rally's fast mode serves from the leftover live player pos/facing, so reset them first)
const fastRun = () => { SC.state.resetLive(); return DR.playMatchFast({ format: 'bo3', surface: 'clay', players: ['kask', 'halloran'], seed: 'det1' }); };
const a = fastRun(), b = fastRun();
check(SC.scoring.setLine(a.match.score) === SC.scoring.setLine(b.match.score) && a.match.winner === b.match.winner, 'playMatchFast deterministic (' + SC.scoring.setLine(a.match.score) + ')');
check(a.match.time > 1000, 'match.time advances in sim (' + Math.round(a.match.time) + ' s)');

// 3. newMatch mid-intro, then skip intro
SC.settings.set('speed', 8);
SC.bus.emit('ui:newMatch', { opts: { format: 'fast4', surface: 'grass' } });
frame(60);
SC.bus.emit('ui:newMatch', { opts: { format: 'fast4', surface: 'hard', players: ['tamsin', 'brennick'] } });
frame(10);
check(SC.state.match.phase === 'arrival' || SC.state.match.phase === 'walkon', 'restart mid-intro (' + SC.state.match.phase + ')');
SC.bus.emit('ui:skip', { what: 'intro' });
frame(3);
check(SC.state.match.phase === 'play', 'skip intro -> play');

// 4. challenge: inject a wrong 'in' call that the challenger could not have returned
const orig = SC.rally.createPoint;
let forced = 0;
SC.rally.createPoint = function (ctx) {
  const p = orig(ctx), st = p.step.bind(p);
  p.step = function (dt) {
    st(dt);
    if (p.done && p.result && !p.result.closeCall && forced < 1) {
      forced++;
      const r = p.result;
      r.closeCall = { by: r.winner, pos: { x: 1, z: 11.8 }, margin: -0.01, called: 'in', truth: 'out', kind: 'rally', challenger: 1 - r.winner, reachable: false };
    }
  };
  return p;
};
SC.settings.set('adviseSide', null);
const wc = SC.rally.wantsChallenge; SC.rally.wantsChallenge = () => true;
let res = null; SC.bus.once('challenge:result', (e) => { res = e; });
for (let i = 0; i < 3000 && !res; i++) frame(1);
check(res && res.overturned && res.outcome === 'award', 'AI challenge overturned -> award');
SC.rally.createPoint = orig; SC.rally.wantsChallenge = wc;

// 5. rain delay starts and ends
const delay = []; SC.bus.on('rain:delay', (e) => delay.push(e.state));
SC.weather.raining = true; SC.bus.emit('rain:start', { intensity: 1 });
for (let i = 0; i < 2000 && SC.state.match.phase !== 'rain'; i++) frame(1);
check(SC.state.match.phase === 'rain' && !!SC.state.match.delay, 'rain delay phase');
frame(100);
SC.weather.raining = false; SC.bus.emit('rain:stop', {});
for (let i = 0; i < 2000 && SC.state.match.phase !== 'play'; i++) frame(1);
check(delay.join() === 'start,end' && SC.state.match.phase === 'play', 'rain delay resumes (' + delay.join() + ')');

// 6. finish the match: ceremony runs, autoplay starts the next one
const seed = SC.state.match.seed;
for (let i = 0; i < 40000 && SC.state.match.seed === seed; i++) frame(1);
check(SC.state.match.seed !== seed, 'autoplay next match');
check(ev['ceremony:step'] > 5 && ev['changeover:start'] > 0 && ev['flash'] > 0, 'ceremony/changeover/flash events');
check(env.errors.length === 0, 'no console errors' + (env.errors.length ? ': ' + env.errors[0] : ''));
console.log(fails ? 'DIRECTOR TESTS FAIL (' + fails + ')' : 'DIRECTOR TESTS PASS');
process.exit(fails ? 1 : 0);
