#!/usr/bin/env node
// tools/smoke.js — boots the WHOLE page in node (three.js + a permissive fake DOM, no WebGL), then
// drives frames: plays matches start to finish at 8x across surfaces, times of day, weather,
// camera modes and quarter turns, and fails on any console.error / exception / stalled match.
// Usage: node tools/smoke.js [--format=fast4] [--matches=2] [--frames=40000] [--quick]
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('./headless-env');
const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find(x => x.startsWith('--' + k + '=')); return a ? a.split('=')[1] : d; };
const quick = args.includes('--quick');
const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: opt('seed', 'smoke') } });
const bundle = fs.readFileSync(path.join(__dirname, '..', 'dist/bundle.js'), 'utf8');
const t0 = Date.now();
let ok = true;
function fail(msg) { ok = false; console.log('FAIL: ' + msg); }
try {
  env.run(bundle, 'bundle.js');
  env.run('SC.main.boot();', 'boot');
} catch (e) { fail('boot threw: ' + (e && e.stack || e)); }
const SC = env.ctx.SC;
if (ok) {
  const frame = (dt) => SC.main.frame(dt);
  const set = (k, v) => SC.settings.set(k, v);
  const ends = [];
  SC.bus.on('match:end', (e) => ends.push(e.winner));
  const phases = new Set();
  SC.bus.on('match:phase', (e) => phases.add(e.phase));
  let fCount = 0;
  const cams = ['broadcast', 'baseline', 'overhead', 'club', 'free'];
  const surfaces = ['grass', 'clay', 'hard', 'carpet'];
  const tods = ['morning', 'golden', 'night'];
  const weathers = ['clear', 'breezy', 'showers'];
  // 1) a few seconds at 1x with every camera mode and quarter turn
  for (let i = 0; i < cams.length; i++) {
    set('camMode', cams[i]);
    for (let q = 0; q < 4; q++) { SC.cam.rotate(1); for (let k = 0; k < 20; k++) { frame(1 / 60); fCount++; } }
  }
  // 2) complete matches at 8x, changing venue settings as we go
  const matches = parseInt(opt('matches', quick ? '1' : '2'), 10), maxFrames = parseInt(opt('frames', quick ? '15000' : '60000'), 10);
  const fmt = opt('format', 'fast4');
  set('speed', 8);
  SC.bus.emit('ui:newMatch', { opts: { format: fmt, surface: 'grass' } });
  let lastPoint = 0, lastPointFrame = 0, pts = 0;
  SC.bus.on('point:end', () => { pts++; lastPointFrame = fCount; });
  let i = 0;
  while (ends.length < matches && i < maxFrames) {
    frame(1 / 30); fCount++; i++;
    if (i % 900 === 0) {
      const k = i / 900;
      set('surface', surfaces[k % 4]); set('tod', tods[k % 3]); set('weather', weathers[k % 3]);
      set('camMode', cams[k % 5]); if (k % 2) SC.cam.rotate(-1);
      if (k % 7 === 3 && SC.replay.available()) SC.replay.play();
      if (k % 5 === 2) set('follow', !SC.settings.get('follow'));
    }
    if (fCount - lastPointFrame > 9000 && SC.state.match && SC.state.match.phase === 'play') { fail('no point finished for 9000 frames (stall?) phase=' + SC.state.match.phase); break; }
  }
  if (ends.length < matches) fail('only ' + ends.length + '/' + matches + ' matches finished in ' + i + ' frames (phase ' + (SC.state.match && SC.state.match.phase) + ')');
  console.log('frames ' + fCount + ', points ' + pts + ', matches finished ' + ends.length + ', phases seen: ' + Array.from(phases).join(' '));
  const modErr = SC.main.errors; if (Object.keys(modErr).length) fail('module update errors: ' + JSON.stringify(modErr));
}
if (env.errors.length) { fail(env.errors.length + ' console.error(s):\n' + env.errors.slice(0, 6).join('\n---\n')); }
if (env.warns.length) console.log('console.warn x' + env.warns.length + ': ' + env.warns.slice(0, 3).join(' | ').slice(0, 400));
console.log((ok ? 'SMOKE PASS' : 'SMOKE FAIL') + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
process.exit(ok ? 0 : 1);
