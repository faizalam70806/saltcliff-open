#!/usr/bin/env node
// tests/people/check.js — people module checks in the headless page (run after `npm run build`):
// rig bones == SC.rig.fk, task API always finishes, scenes (chair, ball kids, arrival, covers, rain), crowd API.
'use strict';
const fs = require('fs'), path = require('path');
const { makeContext } = require('../../tools/headless-env');
const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: 'people-test' } });
env.run(fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8'));
env.run('SC.main.boot();');
const SC = env.ctx.SC, THREE = env.ctx.THREE, PE = SC.people;
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL: ' + m); } else console.log('ok   ' + m); };
const frames = (n, dt) => { for (let i = 0; i < n; i++) SC.main.frame(dt || 1 / 30); };
frames(10);
// 1) rig == fk (both hands): pose player rigs with a random pose via procedural copy
[0].forEach(() => {
  const e = PE.get('player0');
  const pose = SC.rig.pose(); const r = SC.rng.create('fk');
  SC.rig.ORDER.forEach(n => { pose.joints[n] = [r.float(-1, 1), r.float(-1, 1), r.float(-1, 1)]; });
  pose.y = 0.1;
  const s = e.rig.s;
  // rebuild racket parent for the test by checking against the rig's own hand
  const realHand = e.spec.hand;
  SC.rig.ORDER.forEach((n, k) => e.rig.bones[k].rotation.set(pose.joints[n][0], pose.joints[n][1], pose.joints[n][2]));
  e.rig.bones[0].position.y = 0.98 * s + pose.y;
  e.rig.root.position.set(0, 0, 0); e.rig.root.rotation.y = 0; e.rig.root.scale.setScalar(1);
  e.rig.root.updateMatrixWorld(true);
  const fk = SC.rig.fk(pose, { hand: realHand, height: e.spec.height });
  let maxErr = 0; const v = new THREE.Vector3();
  SC.rig.ORDER.forEach((n, k) => { v.setFromMatrixPosition(e.rig.bones[k].matrixWorld); const j = fk.joints[n]; maxErr = Math.max(maxErr, Math.abs(v.x - j.x), Math.abs(v.y - j.y), Math.abs(v.z - j.z)); });
  const sw = new THREE.Vector3(0, -0.5 * s, 0).applyMatrix4(e.rig.bones[SC.rig.ORDER.indexOf('racket')].matrixWorld);
  maxErr = Math.max(maxErr, Math.abs(sw.x - fk.racketSweet.x), Math.abs(sw.y - fk.racketSweet.y), Math.abs(sw.z - fk.racketSweet.z));
  ok(maxErr < 1e-5, 'rig matches SC.rig.fk (' + realHand + '-handed player, err ' + maxErr.toExponential(1) + ')');
});
// also a left-handed roster player
SC.bus.emit('ui:newMatch', { opts: { players: ['brennick', 'tamsin'], format: 'fast4' } }); frames(5);
ok(PE.get('player0').rig.hand === 'L' && PE.get('player1').rig.hand === 'R', 'rigs rebuilt on new match (L vs R)');
{ const e = PE.get('player1'), pose = SC.rig.pose(), r = SC.rng.create('fk2'), s = e.rig.s, v = new THREE.Vector3(); let me = 0;
  SC.rig.ORDER.forEach((n, k) => { pose.joints[n] = [r.float(-1, 1), r.float(-1, 1), r.float(-1, 1)]; e.rig.bones[k].rotation.set(...pose.joints[n]); });
  e.rig.bones[0].position.y = 0.98 * s; e.rig.root.position.set(0, 0, 0); e.rig.root.rotation.y = 0; e.rig.root.updateMatrixWorld(true);
  const fk = SC.rig.fk(pose, { hand: 'R', height: e.spec.height });
  SC.rig.ORDER.forEach((n, k) => { v.setFromMatrixPosition(e.rig.bones[k].matrixWorld); const j = fk.joints[n]; me = Math.max(me, Math.abs(v.x - j.x), Math.abs(v.y - j.y), Math.abs(v.z - j.z)); });
  ok(me < 1e-5, 'rig matches SC.rig.fk (R-handed player, err ' + me.toExponential(1) + ')'); }
// 2) task API
const live = SC.state.live;
live.players[0].driver = 'people';
const t1 = PE.goto('player0', { x: 3, z: -8 }, { run: true });
const t2 = PE.act('announcer', 'wave', { dur: 1 });
const t3 = PE.act('sponsorRep', 'clap', { loop: true });
ok(t3.done, 'looping act finishes immediately');
const t4 = PE.goto('tournamentDirector', { x: 0, z: 8.5 }, {});
const t5 = PE.umpireToChair();
PE.hold('sponsorRep', 'trophy'); PE.hold('announcer', 'mic'); PE.show('coinKid', false);
const prevDir = SC.director.update; SC.director.update = function () {};      // keep the stub director from taking over
frames(900);
ok(t1.done && t2.done && t4.done && t5.done, 'goto/act/chair tasks finish (' + [t1.result, t2.result, t4.result, t5.result].join(',') + ')');
ok(Math.abs(live.players[0].pos.x - 3) < 0.05 && Math.abs(live.players[0].pos.z + 8) < 0.05, 'people-driven player writes live state');
const u = PE.get('umpire'); ok(u.pos.y > 1.5 && u.anim.name === 'sit', 'umpire seated in the chair');
const t6 = PE.goto('umpire', { x: -9, z: 4 }); frames(400); ok(t6.done && u.pos.y < 0.1, 'umpire climbs down and walks');
// 3) ball kids react to point events
live.ball.pos = { x: 3, y: 0.03, z: 15 };
SC.bus.emit('point:end', { pointIndex: 0, result: {}, context: {}, scoreBefore: SC.state.match.score, score: SC.state.match.score });
frames(4);
const busy = [0, 1, 2, 3, 4, 5].filter(k => PE.get('ballkid' + k).seq).length;
ok(busy >= 1, 'ball kids start fetching/feeding (' + busy + ' busy)');
frames(300);
ok([0, 1, 2, 3, 4, 5].every(k => !PE.get('ballkid' + k).seq), 'ball kids back home');
// 4) arrival stream
SC.bus.emit('match:phase', { phase: 'arrival', prev: 'idle' });
ok(PE.crowd.level < 0.2, 'arrival empties the stands (level ' + PE.crowd.level + ')');
frames(1800, 1 / 10);
ok(PE.crowd.level > 0.3, 'arrivals fill seats (level ' + PE.crowd.level.toFixed(2) + ')');
SC.bus.emit('match:phase', { phase: 'walkon', prev: 'arrival' }); frames(200, 1 / 10);
ok(PE.crowd.level === 1, 'fill reaches 1 after arrival');
PE.crowd.fill(0.5); ok(PE.crowd.level === 0.5, 'crowd.level follows crowd.fill()');
PE.crowd.fill(1);
// 5) covers + rain + crowd API
SC.weather.pullCovers(true); frames(60);
const g = PE.get('ground3'); ok(g.anim.name === 'pull' || g.anim.name === 'run', 'ground crew pull the covers (' + g.anim.name + ')');
frames(400); ok(!SC.weather.covers.moving, 'covers settle');
SC.weather.pullCovers(false); frames(500);
SC.bus.emit('rain:start', { intensity: 0.6 }); frames(60); ok(PE.crowd.state().umbrellas, 'umbrellas up on rain');
SC.bus.emit('rain:stop', {}); frames(60); ok(!PE.crowd.state().umbrellas, 'umbrellas down');
['applause', 'cheer', 'ooh', 'gasp', 'murmur', 'hush', 'laugh', 'groan'].forEach(k => { PE.crowd.react(k, 0.9, 0); frames(20); });
PE.crowd.stand(true); frames(30); PE.crowd.stand(false);
PE.ANIMS.forEach(a => { PE.act('announcer', a, { dur: 0.3 }); frames(6); });
SC.director.update = prevDir;
ok(Object.keys(SC.main.errors).length === 0, 'no module update errors ' + JSON.stringify(SC.main.errors));
// the synthetic point:end above has no real result, so SC.stats may complain about it — ignore only that
const errs = env.errors.filter(x => x.indexOf('recordPoint') < 0);
ok(errs.length === 0, 'no console errors' + (errs.length ? ': ' + errs[0] : ''));
console.log(fails ? 'PEOPLE CHECK FAIL (' + fails + ')' : 'PEOPLE CHECK PASS');
process.exit(fails ? 1 : 0);
