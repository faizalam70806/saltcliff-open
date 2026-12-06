#!/usr/bin/env node
// tests/weather/weather.test.js — checks src/weather.js against ARCHITECTURE.md §13.
// Run after a build: node tools/build.js && node tests/weather/weather.test.js [--stats]
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('../../tools/headless-env');
const bundle = fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8');
const showStats = process.argv.includes('--stats');
let fails = 0;
function check(cond, msg) { if (!cond) { fails++; console.log('FAIL: ' + msg); } else console.log('ok   ' + msg); }

// ---------------------------------------------------------------- headless (sim) context
function headless(seed, weather) {
  const env = makeContext({ three: false, dom: false, boot: { headless: 1, seed: seed, weather: weather } });
  env.run(bundle, 'bundle.js');
  env.run('SC.main.boot();', 'boot');
  return env;
}
{
  const env = headless('wx-a', 'breezy'), SC = env.ctx.SC, W = SC.weather;
  check(typeof W.wind === 'function' && typeof W.pullCovers === 'function' && typeof W.set === 'function', 'API present');
  check(W.mode === 'breezy', 'mode read from settings');
  const a = W.wind({ x: 1, y: 1, z: 2 }, 123.4), b = W.wind({ x: 1, y: 1, z: 2 }, 123.4);
  check(a.x === b.x && a.y === b.y && a.z === b.z, 'wind deterministic for same t');
  const env2 = headless('wx-a', 'breezy'), c = env2.ctx.SC.weather.wind({ x: 1, y: 1, z: 2 }, 123.4);
  check(a.x === c.x && a.z === c.z, 'wind deterministic across sessions with the same seed');
  const env3 = headless('wx-b', 'breezy'), d = env3.ctx.SC.weather.wind({ x: 1, y: 1, z: 2 }, 123.4);
  check(a.x !== d.x, 'different seed, different wind');
  // statistics per mode: open air (high above the court) vs court level
  function stats(mode) {
    W.set(mode);
    let sum = 0, max = 0, sumC = 0, sx = 0, sz = 0, n = 0, beach = 0;
    for (let t = 1000; t < 1000 + 3600; t += 0.5) {
      const o = W.wind({ x: 0, y: 20, z: 0 }, t), s = Math.hypot(o.x, o.z);
      const cw = W.wind({ x: 0, y: 1, z: 0 }, t), bw = W.wind({ x: 0, y: -19, z: 66 }, t);
      sum += s; max = Math.max(max, s); sumC += Math.hypot(cw.x, cw.z); beach += Math.hypot(bw.x, bw.z); sx += o.x; sz += o.z; n++;
    }
    return { mean: sum / n, max: max, court: sumC / n, beach: beach / n, dirx: sx / n, dirz: sz / n };
  }
  const st = { clear: stats('clear'), breezy: stats('breezy'), showers: stats('showers') };
  if (showStats) console.log(JSON.stringify(st, null, 1));
  check(st.clear.mean > 0.6 && st.clear.mean < 1.4, 'clear mean ~1 m/s (' + st.clear.mean.toFixed(2) + ')');
  check(st.breezy.mean > 3.8 && st.breezy.mean < 5.2, 'breezy mean 4-5 m/s (' + st.breezy.mean.toFixed(2) + ')');
  check(st.breezy.max > 7.5 && st.breezy.max < 10.5, 'breezy gusts to ~8-9 m/s (' + st.breezy.max.toFixed(2) + ')');
  check(st.showers.mean > 2.4 && st.showers.mean < 3.6, 'showers mean ~3 m/s (' + st.showers.mean.toFixed(2) + ')');
  check(st.breezy.court < st.breezy.mean * 0.8, 'court sheltered (' + st.breezy.court.toFixed(2) + ')');
  check(st.breezy.beach > st.breezy.mean, 'beach exposed (' + st.breezy.beach.toFixed(2) + ')');
  check(st.breezy.dirz < 0 && st.breezy.dirx > 0, 'onshore from SSW (toward -Z)');
  // smoothness: no big jumps between 1/60 s samples
  W.set('breezy');
  let jump = 0, prev = W.wind({ x: 0, y: 1, z: 5 }, 50);
  for (let t = 50; t < 400; t += 1 / 60) { const o = W.wind({ x: 0, y: 1, z: 5 }, t); jump = Math.max(jump, Math.hypot(o.x - prev.x, o.z - prev.z)); prev = o; }
  check(jump < 0.3, 'wind is smooth in time (max step ' + jump.toFixed(3) + ' m/s)');
  // events
  const ev = [];
  SC.bus.on('weather:changed', e => ev.push(e.mode));
  SC.settings.set('weather', 'showers');
  check(W.mode === 'showers' && ev.join() === 'showers', 'setting:changed -> set() -> weather:changed once');
  W.set('clear');
  check(SC.settings.get('weather') === 'clear' && ev.join() === 'showers,clear', 'set() keeps settings in sync, emits once');
  // sim never rains
  W.set('showers');
  const rains = [];
  SC.bus.on('rain:start', e => rains.push(e));
  for (let t = 0; t < 3000; t += 0.5) W.step(0.5, 5000 + t);
  check(rains.length === 0 && !W.raining && W.rain === 0, 'no rain in sim/headless');
  check(W.shower(true) === false, 'shower() refused in sim');
  // indoor
  SC.settings.set('surface', 'carpet');
  const iw = W.wind({ x: 0, y: 1, z: 0 }, 77);
  check(W.indoor && iw.x === 0 && iw.y === 0 && iw.z === 0, 'indoor: no wind');
  SC.settings.set('surface', 'grass');
  check(!W.indoor, 'outdoor again');
  // covers + fx headless
  const cev = [];
  SC.bus.on('covers', e => cev.push(e.state));
  const t1 = W.pullCovers(true);
  check(t1.done && W.covers.progress === 1 && cev[cev.length - 1] === 'on', 'headless pullCovers(true) instant');
  const t2 = W.pullCovers(false);
  check(t2.done && W.covers.progress === 0 && cev[cev.length - 1] === 'off', 'headless pullCovers(false) instant');
  let threw = null;
  try { ['chalk', 'puff', 'splash', 'streamers', 'confetti', 'sparkle', 'divot'].forEach(k => W.fx[k]({ x: 0, y: 0, z: 0 }, 'clay')); } catch (e) { threw = e; }
  check(!threw, 'fx are no-ops headless');
  const coin = W.fx.coin({ x: 0, y: 1, z: 0 });
  check(coin.done && (coin.result === 'heads' || coin.result === 'tails'), 'headless coin task done with result ' + coin.result);
  // gust events through step()
  W.set('breezy');
  const gusts = [];
  SC.bus.on('wind:gust', e => gusts.push(e));
  for (let t = 0; t < 1200; t += 1 / 30) W.step(1 / 30, 20000 + t);
  const gaps = gusts.slice(1).map((g, i) => g);
  check(gusts.length >= 3 && gusts.length < 130, 'wind:gust events, rate-limited (' + gusts.length + ' in 20 min)');
  check(gusts.every(g => g.speed >= 6), 'gust events above threshold');
  check(W.windNow.speed > 0 && typeof W.windNow.dir === 'number' && W.windNow.court < W.windNow.speed * 1.2, 'windNow updated');
  check(env.errors.length === 0, 'no console.error (headless)' + (env.errors.length ? ': ' + env.errors[0] : ''));
}

// ---------------------------------------------------------------- visual (smoke) context
{
  const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: 'wx-vis', weather: 'showers' } });
  env.run(bundle, 'bundle.js');
  env.run('SC.main.boot();', 'boot');
  const SC = env.ctx.SC, W = SC.weather;
  const frame = (dt) => SC.main.frame(dt);
  const log = [];
  ['rain:start', 'rain:stop', 'covers', 'weather:changed'].forEach(n => SC.bus.on(n, e => log.push(n + (e.state ? ':' + e.state : ''))));
  SC.settings.set('tod', 'morning');
  SC.settings.set('speed', 4);
  let i = 0;
  while (!W.raining && i < 30 * 200) { frame(1 / 30); i++; }
  check(W.raining && log.indexOf('rain:start') >= 0, 'showers: a shower starts by itself (after ' + (SC.clock.time | 0) + ' s sim)');
  for (let k = 0; k < 120; k++) frame(1 / 30);
  check(W.rain > 0.3, 'rain ramps up (' + W.rain.toFixed(2) + ')');
  check(SC.lighting.overcast > 0.2 || W.overcast > 0.6, 'overcast while raining (' + W.overcast.toFixed(2) + ')');
  // covers: animated over ~7 s
  SC.settings.set('speed', 1);
  const task = W.pullCovers(true);
  check(!task.done && W.covers.moving, 'visual covers task pending while moving');
  let f = 0;
  while (!task.done && f < 600) { frame(1 / 60); f++; }
  check(task.done && W.covers.progress === 1 && f > 360 && f < 500, 'covers on after ' + (f / 60).toFixed(1) + ' s');
  const back = W.pullCovers(false);
  for (let k = 0; k < 120; k++) frame(1 / 60);
  const mid = W.covers.progress;
  const again = W.pullCovers(true);
  check(back.done && back.result === 'interrupted' && !again.done && mid > 0 && mid < 1, 'covers reverse mid-way (interrupted at ' + mid.toFixed(2) + ')');
  f = 0; while (!again.done && f < 900) { frame(1 / 60); f++; }
  check(again.done, 'covers finish after reversal');
  // fx + coin
  let threw = null;
  try {
    W.fx.chalk({ x: 4.1, y: 0, z: 11.8 }); W.fx.puff({ x: 0, y: 0, z: 5 }, 'clay'); W.fx.puff({ x: 0, y: 0, z: 5 }, 'grass');
    W.fx.splash({ x: 1, y: 0, z: 1 }); W.fx.streamers({ x: -4, y: 0.5, z: 10 }); W.fx.confetti(); W.fx.sparkle({ x: 2.2, y: 1.4, z: 7.2 }); W.fx.divot({ x: 0, y: 0, z: -11 });
    SC.bus.emit('ball:bounce', { pos: { x: 4.1, y: 0.03, z: 3 }, vel: { x: 0, y: -5, z: 20 }, speed: 20, surface: 'grass', shotIndex: 2, call: 'in', margin: 0.02 });
    SC.bus.emit('ball:bounce', { pos: { x: 1, y: 0.03, z: 3 }, vel: { x: 0, y: -5, z: 20 }, speed: 20, surface: 'clay', shotIndex: 2, call: null, margin: 0.5, replay: true });
  } catch (e) { threw = e; }
  check(!threw, 'visual fx calls do not throw' + (threw ? ': ' + threw : ''));
  const coin = W.fx.coin({ x: -1.2, y: 1.3, z: 0 });
  f = 0; while (!coin.done && f < 400) { frame(1 / 60); f++; }
  check(coin.done && (coin.result === 'heads' || coin.result === 'tails') && f > 60 && f < 200, 'coin lands after ' + (f / 60).toFixed(2) + ' s: ' + coin.result);
  for (let k = 0; k < 600; k++) frame(1 / 60);
  // switching away stops rain
  if (!W.raining) W.shower(true, { intensity: 0.8, duration: 60 });
  check(W.raining, 'raining before switch');
  SC.settings.set('weather', 'clear');
  check(!W.raining && log[log.length - 1] === 'weather:changed' && log.indexOf('rain:stop') >= 0, 'switching to clear stops rain');
  for (let k = 0; k < 900; k++) frame(1 / 30);
  check(W.rain === 0, 'rain ramps out');
  // indoor
  SC.settings.set('weather', 'showers');
  SC.settings.set('surface', 'carpet');
  for (let k = 0; k < 30 * 400; k++) frame(1 / 30);
  check(!W.raining && W.windNow.speed === 0, 'indoor: no rain, no wind');
  const mods = SC.main.errors;
  check(Object.keys(mods).length === 0, 'no module update errors ' + JSON.stringify(mods));
  check(env.errors.length === 0, 'no console.error (visual)' + (env.errors.length ? ': ' + env.errors[0] : ''));
  console.log('fx draw objects: points=' + !!SC.render.scene.children.find(o => o.isPoints) + ' lines=' + !!SC.render.scene.children.find(o => o.isLineSegments));
}
console.log(fails ? 'WEATHER TESTS FAIL (' + fails + ')' : 'WEATHER TESTS PASS');
process.exit(fails ? 1 : 0);
