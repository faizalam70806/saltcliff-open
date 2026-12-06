#!/usr/bin/env node
// tests/venue/venue.test.js — boots the bundle headless, checks venue geometry budget and API behaviour.
'use strict';
const fs = require('fs'), path = require('path');
const { makeContext } = require('../../tools/headless-env');
const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: 'venue-test' } });
env.run(fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8'), 'bundle.js');
env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC, VE = SC.venue;
let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.log('FAIL ' + m); } else console.log('ok   ' + m); };
// geometry budget (meshes whose name starts with venue- plus attached cut-away objects)
let calls = 0, tris = 0, bad = 0;
SC.render.scene.traverse(o => {
  if (!o.isMesh) return;
  let p = o, ours = false;
  while (p) { if (p.name && p.name.indexOf('venue') === 0) ours = true; p = p.parent; }
  if (!ours) return;
  calls++;
  const g = o.geometry, n = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
  tris += n * (o.isInstancedMesh ? 1 : 1) * (o.isInstancedMesh ? o.count : 1);
  const a = g.attributes.position.array; for (let i = 0; i < a.length; i++) if (!isFinite(a[i])) { bad++; break; }
});
console.log('venue named meshes: ' + calls + ' draw calls, ' + Math.round(tris) + ' triangles');
check(bad === 0, 'no NaN positions');
check(tris < 250000, 'triangles under budget');
const frame = (dt) => SC.main.frame(dt);
// ferry: arrives while paused (timeout) and at 8x
let docked = 0; SC.bus.on('ferry:docked', e => { docked++; check(e.fans > 0 && e.pos && SC.walk.zoneAt(e.pos.x, e.pos.z) === SC.walk.ZONES.pier, 'docked payload pos on the pier'); });
SC.settings.set('speed', 8);
let t = VE.ferryArrive(); let f = 0;
while (!t.done && f++ < 2000) frame(1 / 30);
check(t.done && VE.ferry.state === 'docked', 'ferry docks at 8x (' + f + ' frames)');
check(Math.abs(VE.ferry.pos.x - 46.5) < 0.01, 'ferry at berth');
check(VE.ferryDepart(), 'ferry departs'); for (let i = 0; i < 300; i++) frame(1 / 30);
SC.settings.set('paused', true);
t = VE.ferryArrive(); f = 0;
while (!t.done && f++ < 3000) frame(1 / 30);
check(t.done, 'ferry task finishes while paused (' + f + ' frames)');
check(docked === 2, 'ferry:docked emitted per request');
SC.settings.set('paused', false);
// roof
SC.settings.set('surface', 'carpet');
check(VE.roof.closed && !SC.cutaway.roofClosed, 'roof closing, not yet marked closed');
for (let i = 0; i < 400; i++) frame(1 / 30);
check(VE.roof.progress === 1 && SC.cutaway.roofClosed, 'roof closed');
SC.settings.set('surface', 'grass');
check(!SC.cutaway.roofClosed, 'roof opening clears roofClosed');
// board + clock
VE.board.show({ kind: 'text', text: 'BREAK POINT', tone: 'red' }); frame(1 / 30);
check(VE.board.kind === 'text', 'board shows text');
for (let i = 0; i < 120; i++) frame(1 / 30);
check(VE.board.kind === 'score' || VE.board.kind === 'idle', 'board returns to score');
SC.settings.set('tod', 'night'); frame(1 / 30);
check(VE.clock.h === 21 && VE.clock.m >= 45, 'night clock ' + VE.clock.text);
check(env.errors.length === 0, 'no console errors ' + env.errors.slice(0, 2).join(' | '));
process.exit(fail ? 1 : 0);
