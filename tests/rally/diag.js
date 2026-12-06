#!/usr/bin/env node
// tests/rally/diag.js — aiming diagnostics: with execution error switched off, where do serves and
// rally shots land relative to their targets? (systematic aiming bias shows up here)
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const { makeContext } = require(path.join(root, 'tools/headless-env'));
const env = makeContext({ three: false, dom: false, boot: { headless: 1, sync: 1, seed: 'diag' } });
env.run(fs.readFileSync(path.join(root, 'dist/bundle.js'), 'utf8'), 'bundle.js');
env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC, K = SC.rally.tune;
const noErr = process.argv.includes('--err') ? false : true;
if (noErr) { K.sErrEl = K.sErrAz = K.sErrSpd = 0; K.errEl = K.errAz = K.errSpd = 0; K.footFault = 0; }
const ids = SC.data.roster.map(p => p.id);
const land = [];
SC.bus.on('ball:bounce', e => { if (e.call) land.push(e); });
let shotT = null;
const origLaunch = SC.rally.Point.prototype.launch;
const rows = [];
SC.rally.Point.prototype.launch = function (slot, from, vel, top, side, info) {
  origLaunch.call(this, slot, from, vel, top, side, info);
  this._tgt = info.isServe ? { x: this.sd.tx, z: this.sd.tz, kind: this.sd.kind } : null;
  shotT = this;
};
['grass', 'clay'].forEach(surf => {
  ids.forEach(id => {
    const m = SC.director.createMatch({ format: 'bo3', surface: surf, players: [id, ids[(ids.indexOf(id) + 1) % ids.length]] });
    m.score.server = 0;
    let n = 0, inn = 0, dx = 0, dz = 0, net = 0;
    for (let k = 0; k < 40; k++) {
      m.pointIndex = k;
      const c = SC.director.pointCtx(m, true); c.side = k % 2 ? 'ad' : 'deuce';
      land.length = 0; let nets = 0; const off = SC.bus.on('ball:net', e => { if (!e.over) nets++; });
      const p = SC.rally.createPoint(c);
      const t = p._tgt; let g = 0;
      while (!p.done && !land.length && !nets && g++ < 600) p.step(1 / 120);
      off();
      // first bounce of the first serve
      const b = land[0];
      n++;
      if (nets && !b) { net++; continue; }
      if (b && t) { dx += b.pos.x - t.x; dz += Math.abs(b.pos.z) - Math.abs(t.z); if (b.call === 'in') inn++; }
      void p;
    }
    rows.push(surf + ' ' + id.padEnd(11) + ' in ' + inn + '/' + n + ' net ' + net + ' mean dx ' + (dx / n).toFixed(2) + ' dz ' + (dz / n).toFixed(2));
  });
});
console.log(rows.join('\n'));
