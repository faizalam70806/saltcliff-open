#!/usr/bin/env node
// tests/rally/determinism.js — a seed replays the same fast match whatever ran before it, and a
// best-of-3 fast match stays well under 1 s of CPU.
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const { makeContext } = require(path.join(root, 'tools/headless-env'));
const env = makeContext({ three: false, dom: false, boot: { headless: 1, sync: 1, seed: 'det' } });
env.run(fs.readFileSync(path.join(root, 'dist/bundle.js'), 'utf8'), 'bundle.js');
env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC;
function play(seed, surface) {
  const log = [];
  const off = SC.bus.on('point:end', e => { const r = e.result; log.push([r.winner, r.type, r.shots, r.firstServeKmh, r.error].join(',')); });
  const t0 = process.cpuUsage();
  SC.director.playMatchFast({ format: 'bo3', surface, players: ['vellacourt', 'kask'], seed });
  const d = process.cpuUsage(t0);
  off();
  return { sig: log.join(';'), cpu: (d.user + d.system) / 1e6, n: log.length };
}
let ok = true;
const a = play('det-1', 'grass');
play('other', 'clay');
SC.state.live.players[0].pos.x = 7; SC.state.live.players[1].pos.z = -3;   // leftovers must not matter
const b = play('det-1', 'grass');
if (a.sig !== b.sig) { ok = false; console.log('FAIL: same seed gave a different match'); }
console.log('points', a.n, 'cpu', a.cpu.toFixed(2) + 's', b.cpu.toFixed(2) + 's');
if (Math.max(a.cpu, b.cpu) > 1.0) { ok = false; console.log('FAIL: fast match over 1 s CPU'); }
if (env.errors.length) { ok = false; console.log(env.errors.slice(0, 3).join('\n')); }
console.log(ok ? 'DETERMINISM OK' : 'DETERMINISM FAIL');
process.exit(ok ? 0 : 1);
