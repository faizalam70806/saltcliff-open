#!/usr/bin/env node
// tests/ball/visual.test.js — boots the page in node (three.js + fake DOM, smoke mode) and exercises the
// ball visuals and the TrueLine replay: task finishes after ~4 s of real time, early hide() finishes it,
// the cinematic camera is released, headless show() returns a done task.
// Usage: npm run build && node tests/ball/visual.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('../../tools/headless-env');
const bundle = fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8');
let fails = 0;
function check(name, cond, info) { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '  ' + info : '')); if (!cond) fails++; }

const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: 'ballvis' } });
env.run(bundle, 'bundle.js');
env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC, B = SC.ball;
SC.settings.set('autoplay', false);

// ball, shadow and trail follow the live ball
const b = SC.state.live.ball;
b.visible = true; b.inPlay = true;
const st = { pos: { x: 0, y: 1, z: -11 }, vel: { x: 1, y: 4, z: 26 }, spin: B.spinVector({ x: 1, y: 4, z: 26 }, 250, 0) };
for (let i = 0; i < 40; i++) {
  B.step(st, 1 / 60, { surface: 'hard' });
  b.pos.x = st.pos.x; b.pos.y = st.pos.y; b.pos.z = st.pos.z; b.speedKmh = B.speedKmh(st.vel);
  SC.main.frame(1 / 60);
}
check('ball mesh visible and placed', B.mesh.visible && Math.abs(B.mesh.position.z - st.pos.z) < 1e-6);
let finite = true;
const posArr = B.mesh.parent.children.find(o => o.geometry && o.geometry.attributes.color && o.geometry.index && o.geometry.attributes.position.count === 20);
if (posArr) for (const v of posArr.geometry.attributes.position.array) if (!isFinite(v)) finite = false;
check('trail ribbon exists with finite vertices', !!posArr && posArr.visible && finite);
b.visible = false; SC.main.frame(1 / 60);
check('hidden when !visible', !B.mesh.visible);

// TrueLine: full run
const sim = B.simulate(st, { env: { surface: 'hard' }, bounces: 1, dt: 1 / 120 });
const bounce = sim.bounces[0];
const cc = { by: 0, pos: { x: 4.13, z: bounce.pos.z }, margin: 0.004, called: 'out', truth: 'in', kind: 'rally', challenger: 1, reachable: true,
  path: sim.path.slice(-120).map(p => ({ x: p.x + (4.13 - bounce.pos.x), y: p.y, z: p.z })), footprint: B.footprint(bounce.velIn) };
const task = B.trueLine.show(cc);
check('show returns a pending task', task && !task.done);
check('camera in cinematic', SC.cam.inCinematic());
let frames = 0;
while (!task.done && frames < 600) { SC.main.frame(1 / 60); frames++; }
check('task finishes after ~4 s real time', task.done && frames >= 220 && frames <= 260, frames + ' frames');
check('cinematic released and replay hidden', !SC.cam.inCinematic() && !B.trueLine.active);

// pause must not stall it (real time drives it)
SC.settings.set('paused', true);
const t2 = B.trueLine.show(Object.assign({}, cc, { path: null, margin: -0.012, truth: 'out', pos: { x: 1.0, z: 11.9 } }));
frames = 0;
while (!t2.done && frames < 600) { SC.main.frame(1 / 60); frames++; }
check('runs while paused, synthetic path when none given', t2.done && frames < 300, frames + ' frames');
SC.settings.set('paused', false);

// early hide
const t3 = B.trueLine.show(cc);
for (let i = 0; i < 30; i++) SC.main.frame(1 / 60);
B.trueLine.hide();
check('early hide finishes the task', t3.done && !SC.cam.inCinematic());
// show while showing replaces the previous one
const t4 = B.trueLine.show(cc), t5 = B.trueLine.show(cc);
check('second show finishes the first', t4.done && !t5.done);
B.trueLine.hide();
check('no module update errors', !Object.keys(SC.main.errors).length, JSON.stringify(SC.main.errors));
if (env.errors.length) { console.log(env.errors.slice(0, 4).join('\n')); fails++; }

// headless: done task
const henv = makeContext({ three: false, dom: false, boot: { headless: 1 } });
henv.run(bundle, 'bundle.js');
henv.run('SC.main.boot();', 'boot');
const ht = henv.ctx.SC.ball.trueLine.show(cc);
check('headless show -> done task', ht && ht.done);

console.log(fails ? fails + ' FAILED' : 'ALL PASS');
process.exit(fails ? 1 : 0);
