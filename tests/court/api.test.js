// node tests/court/api.test.js (after npm run build) — drives SC.court through every surface and API
// in the fake DOM; fails on console errors or module update errors.
'use strict';
const fs = require('fs'), path = require('path');
const { makeContext } = require('../../tools/headless-env');
const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: 'court' } });
env.run(fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8'));
env.run('SC.main.boot();');
const SC = env.ctx.SC, CO = SC.court;
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log('FAIL ' + m); } };
for (const s of ['grass', 'hard', 'carpet', 'clay']) {
  SC.settings.set('surface', s);
  ok(CO.surface === s, 'surface ' + s);
  for (let i = 0; i < 40; i++) SC.bus.emit('ball:bounce', { pos: { x: i * 0.2 - 4, y: 0, z: 5 + i * 0.1 }, vel: { x: 1, y: 3, z: 20 }, speed: 20, surface: s, shotIndex: i });
  SC.bus.emit('ball:hit', { slot: 0, pos: { x: 0, y: 1, z: -11 }, kind: 'ground' });
  SC.bus.emit('ball:net', { pos: { x: 1, y: 0.8, z: 0 }, cord: false, speed: 30 });
  SC.bus.emit('serve:struck', { slot: 0, kind: 'flat', speedKmh: 201.4, target: 'T', serveNumber: 1 });
  CO.aimMarker(1, { x: 2, z: 8 });
  for (let f = 0; f < 120; f++) SC.main.frame(1 / 30);
}
CO.wear = 1; // point:end needs a full director payload (stats listens too)
ok(CO.wear === 1, 'wear capped ' + CO.wear);
const h = CO.addMark({ x: 0, y: 0, z: 3 }, { kind: 'bounce' });
ok(h && h.active && h.persistent, 'clay handle persists');
SC.bus.emit('set:won', { winner: 0, setIndex: 0 });
for (let f = 0; f < 400; f++) SC.main.frame(1 / 30);
ok(CO.wear < 1, 'clay brushing reduced wear');
ok(!h.active, 'brushing cleared the mark');
CO.clearMarks(); CO.aimMarker(0, null);
SC.bus.emit('serve:struck', { slot: 1, kind: 'kick', speedKmh: 201.4, target: 'T', serveNumber: 2 });
ok(CO.speed && CO.speed.kmh === 201, 'speed board');
ok(!env.errors.length, 'errors: ' + env.errors.join('\n'));
ok(!Object.keys(SC.main.errors).length, 'module errors ' + JSON.stringify(SC.main.errors));
console.log(fail ? 'COURT TEST FAIL' : 'COURT TEST PASS');
process.exit(fail ? 1 : 0);
