#!/usr/bin/env node
// tests/ball/physics.test.js — sanity tests + solve benchmark for src/ball.js (headless bundle).
// Usage: npm run build && node tests/ball/physics.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('../../tools/headless-env');
const env = makeContext({ three: false, dom: false, boot: { headless: 1, seed: 'balltest' } });
env.run(fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8'), 'bundle.js');
env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC, B = SC.ball, R = B.R;
let fails = 0;
function check(name, cond, info) { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '  ' + info : '')); if (!cond) fails++; }
const f2 = (v) => v.toFixed(2), f3 = (v) => v.toFixed(3);
const st = (p, v, w) => ({ pos: Object.assign({}, p), vel: Object.assign({}, v), spin: Object.assign({ x: 0, y: 0, z: 0 }, w || {}) });

// 1) drop from 2.54 m (ball bottom) -> rebound height of the ball bottom
const reb = {};
for (const s of ['grass', 'carpet', 'hard', 'clay']) {
  const b = st({ x: 0, y: 2.54 + R, z: 5 }, { x: 0, y: 0, z: 0 });
  let bounced = false, top = 0;
  for (let i = 0; i < 2400; i++) {
    const ev = B.step(b, 1 / 240, { surface: s });
    if (ev.some(e => e.type === 'bounce')) { if (bounced) break; bounced = true; }
    if (bounced) top = Math.max(top, b.pos.y - R);
  }
  reb[s] = top;
}
console.log('drop 2.54 m rebound (m): ' + Object.keys(reb).map(k => k + ' ' + f3(reb[k])).join(', '));
check('hard rebound 1.35-1.47', reb.hard >= 1.35 && reb.hard <= 1.47, f3(reb.hard));
check('clay > hard > carpet > grass', reb.clay > reb.hard && reb.hard > reb.carpet && reb.carpet > reb.grass);
check('grass rebound plausible 1.0-1.3', reb.grass > 1.0 && reb.grass < 1.3, f3(reb.grass));
console.log('  pace ratings: ' + ['grass', 'carpet', 'hard', 'clay'].map(s => s + ' ' + B.paceRating(s).toFixed(1)).join(', '));

// 2) 200 km/h flat serve from 2.9 m into the deuce box (north server, receiver south)
const box = SC.layout.serviceBox(1, 'deuce');
const from = { x: 0.6, y: 2.9, z: -11.6 };
const tgt = { x: 0.35, z: 6.0 };
const sv = B.solve(from, tgt, { speed: 200 / 3.6, top: 60, env: { surface: 'hard' }, clearance: 0.05 });
const svSim = B.simulate({ pos: from, vel: sv.vel, spin: sv.spin }, { env: { surface: 'hard' }, bounces: 1, dt: 1 / 240 });
const sb = svSim.bounces[0];
const call = B.lineCall(sb.pos, box, { vel: sb.velIn });
const vinS = Math.hypot(sb.velIn.x, sb.velIn.y, sb.velIn.z) * 3.6;
console.log('serve: ok ' + sv.ok + ' ' + f2(sv.speed * 3.6) + ' km/h, el ' + f2(sv.elevation * 57.3) + ' deg, flight ' + f3(sv.flightTime) + ' s, net clear ' + f3(sv.clearance) + ' m, err ' + f3(sv.err) + ', ' + f2(vinS) + ' km/h at the bounce, ' + f2(sb.speed * 3.6) + ' after');
check('serve solve ok at 200 km/h', sv.ok && Math.abs(sv.speed * 3.6 - 200) < 1);
check('serve in the box', call.in, 'margin ' + f3(call.margin));
check('serve flight 0.38-0.55 s', sv.flightTime > 0.38 && sv.flightTime < 0.55, f3(sv.flightTime));
const dLand = Math.hypot(sb.pos.x - tgt.x, sb.pos.z - tgt.z);
check('fine-dt sim lands within 0.15 m of the solve target', dLand < 0.15, f3(dLand));

// 3) topspin vs flat vs slice forehands, same speed and target
function shot(top, label, surface, speed) {
  const fr = { x: -1, y: 0.95, z: -12 }, to = { x: 1, z: 9.5 };
  const s = B.solve(fr, to, { speed: speed || 29, top, env: { surface }, clearance: 0.3 });
  const sim = B.simulate({ pos: fr, vel: s.vel, spin: s.spin }, { env: { surface }, bounces: 2, dt: 1 / 240 });
  const b1 = sim.bounces[0];
  let apex = 0, reboundTop = 0;
  for (const p of sim.path) {
    if (p.t < b1.t) apex = Math.max(apex, p.y); else if (!sim.bounces[1] || p.t < sim.bounces[1].t) reboundTop = Math.max(reboundTop, p.y);
  }
  const vin = b1.velIn, inAng = Math.atan2(-vin.y, Math.hypot(vin.x, vin.z)) * 57.3, outAng = Math.atan2(b1.vel.y, Math.hypot(b1.vel.x, b1.vel.z)) * 57.3;
  const r = { ok: s.ok, el: s.elevation * 57.3, apex, inAng, outAng, reboundTop, outH: Math.hypot(b1.vel.x, b1.vel.z), grip: b1.grip, t: s.flightTime, clear: s.clearance };
  console.log('  ' + label + ' ' + surface + ': ok ' + r.ok + ' v ' + f2(s.speed) + ' el ' + f2(r.el) + ' apex ' + f2(apex) + ' clear ' + f2(r.clear) + ' in ' + f2(inAng) + ' out ' + f2(outAng) + ' vh_out ' + f2(r.outH) + ' rebound ' + f2(reboundTop) + ' grip ' + r.grip + ' t ' + f3(r.t));
  return r;
}
console.log('groundstrokes 29 m/s baseline to deep (x=1, z=9.5), clearance 0.3 m:');
for (const surface of ['hard', 'grass', 'clay']) {
  const top = shot(330, 'topspin', surface), flat = shot(30, 'flat   ', surface), sl = shot(-220, 'slice  ', surface, 22), flat22 = shot(30, 'flat22 ', surface, 22);
  check(surface + ': all solved', top.ok && flat.ok && sl.ok && flat22.ok);
  check(surface + ': topspin launched higher (dips)', top.el > flat.el + 2);
  check(surface + ': topspin comes in steeper', top.inAng > flat.inAng);
  check(surface + ': topspin kicks up higher than flat', top.reboundTop > flat.reboundTop);
  check(surface + ': slice stays lower than flat', sl.reboundTop < flat22.reboundTop * 0.8 && sl.outH < flat22.outH);
}

// 4) wind 6 m/s on a ~1.2 s lob
const lf = { x: 0, y: 1.0, z: -10 };
const lv = { x: 0, y: 7.0, z: 13.0 };
const lob = (wind) => B.simulate({ pos: lf, vel: lv, spin: B.spinVector(lv, 150, 0) }, { env: { surface: 'hard', wind }, bounces: 1 });
const calm = lob(null), windy = lob({ x: 6, y: 0, z: 0 }), head = lob({ x: 0, y: 0, z: -6 });
const shift = windy.bounces[0].pos.x - calm.bounces[0].pos.x, shorten = calm.bounces[0].pos.z - head.bounces[0].pos.z;
console.log('lob: flight ' + f3(calm.bounces[0].t) + ' s, crosswind 6 m/s shift ' + f2(shift) + ' m, headwind 6 m/s shortens ' + f2(shorten) + ' m');
check('lob ~1.2 s', calm.bounces[0].t > 1.0 && calm.bounces[0].t < 1.5);
check('crosswind shift plausible (0.4-2 m)', shift > 0.4 && shift < 2.0, f2(shift));
check('headwind shortens (0.5-4 m)', shorten > 0.5 && shorten < 4, f2(shorten));
const ws = B.solve(lf, { x: 1, z: 9 }, { speed: 18, top: 150, lob: true, env: { surface: 'hard', wind: { x: 6, y: 0, z: 0 } } });
check('lob solve with crosswind ok', ws.ok, 'err ' + f3(ws.err) + ' az ' + f2(ws.azimuth * 57.3) + ' deg');
const sd = B.simulate({ pos: lf, vel: { x: 0, y: 3, z: 25 }, spin: { x: 0, y: 200, z: 0 } }, { bounces: 1 });
check('positive sidespin curves to +x (hitter left) moving +z', sd.bounces[0].pos.x > 0.3, f2(sd.bounces[0].pos.x));
const sideSolve = B.solve(lf, { x: -2, z: 8 }, { speed: 25, top: 100, side: 150, env: { surface: 'hard' } });
check('solve with sidespin ok', sideSolve.ok, 'err ' + f3(sideSolve.err));

// 5) net and net cord
const net = B.simulate({ pos: { x: 0, y: 0.5, z: -5 }, vel: { x: 0, y: 0.5, z: 20 } }, { bounces: 1 });
check('low ball into the net -> net, not over', net.net && !net.net.cord && !net.net.over && net.end.pos.z < 0);
let cords = 0, over = 0, back = 0;
for (let i = 0; i < 200; i++) {
  const y0 = 0.914 + R + (i / 200 - 0.5) * 0.08;
  const r = B.simulate({ pos: { x: 0.01 * i - 1, y: y0, z: -3 }, vel: { x: 0, y: 1.2, z: 18 }, spin: { x: 200, y: 0, z: 0 } }, { bounces: 1 });
  if (r.net && r.net.cord) { cords++; if (r.net.over) over++; else back++; }
}
console.log('net cords: ' + cords + '/200 (over ' + over + ', back ' + back + ')');
check('net cords both trickle over and drop back', over > 0 && back > 0);
const det = () => JSON.stringify(B.simulate({ pos: { x: 0.3, y: 0.95, z: -3 }, vel: { x: 0, y: 1.2, z: 18 } }, { bounces: 1 }).bounces);
check('net cord deterministic', det() === det());

// 6) line calls
const half = B.halfCourt(1);
const lc1 = B.lineCall({ x: 4.13, z: 5 }, half, { speed: 25 });
const lc2 = B.lineCall({ x: 4.20, z: 5 }, half, { speed: 25 });
const lc3 = B.lineCall({ x: 0, z: 0.5 }, half, { speed: 25 });
const slow = B.footprint(null, 8), fast = B.footprint(null, 50);
console.log('footprint half-extents: slow ' + f3(slow.rx) + ' x ' + f3(slow.rz) + ', fast ' + f3(fast.rx) + ' x ' + f3(fast.rz));
check('1.5 cm outside the sideline still touches (in)', lc1.in && lc1.margin > 0, f3(lc1.margin));
check('8.5 cm outside is out', !lc2.in, f3(lc2.margin));
check('net edge ignored', lc3.in && lc3.margin > 3);
check('footprint grows with speed', fast.rz > slow.rz && fast.rz <= 0.04);
const deuceS = SC.layout.serviceBox(1, 'deuce');   // x0 = 0 (centre line edge)
const cb = B.lineCall({ x: -0.03, z: 3 }, deuceS, { speed: 20 });
check('centre service line shared by both boxes', cb.in, f3(cb.margin));
check('nearest line', B.nearestLine({ x: 4.1, z: 8 }).line.id === 'E sideline');

// 7) rolling: no bounce spam, ball comes to rest; dt independence
const rb = st({ x: 0, y: 0.5, z: 2 }, { x: 0, y: 0, z: 6 });
let nb = 0;
for (let i = 0; i < 240 * 8; i++) nb += B.step(rb, 1 / 120, { surface: 'clay' }).filter(e => e.type === 'bounce').length;
check('bounces stop, ball rolls to rest', nb < 15 && rb.rolling && Math.hypot(rb.vel.x, rb.vel.z) < 0.06, 'bounces ' + nb + ' z ' + f2(rb.pos.z));
const a1 = st({ x: 0, y: 1, z: -11 }, { x: 0.5, y: 4, z: 25 }, { x: 250, y: 0, z: 0 }), a2 = JSON.parse(JSON.stringify(a1));
for (let i = 0; i < 120; i++) B.step(a1, 1 / 120, {});
for (let i = 0; i < 480; i++) B.step(a2, 1 / 480, {});
const dd = Math.hypot(a1.pos.x - a2.pos.x, a1.pos.z - a2.pos.z);
check('integration consistent across dt (< 3 cm after 1 s incl. bounce)', dd < 0.03, f3(dd));

// 8) robustness + benchmark
const rng = SC.rng.create('bench');
let okN = 0, worst = 0, badClear = 0;
const N = 2000, cases = [];
for (let i = 0; i < N; i++) {
  const end = rng.chance(0.5) ? -1 : 1;
  const fr = { x: rng.float(-5, 5), y: rng.float(0.4, 1.6), z: end * rng.float(9, 14) };
  if (rng.chance(0.15)) { fr.z = end * rng.float(1.5, 4); fr.y = rng.float(0.5, 1.5); }
  const to = { x: rng.float(-3.8, 3.8), z: -end * rng.float(2.5, 11.4) };
  const dd0 = Math.hypot(to.x - fr.x, to.z - fr.z), o = { speed: rng.float(14, 16 + 22 * Math.min(1, dd0 / 22)), top: rng.float(-250, 420), side: rng.chance(0.2) ? rng.float(-120, 120) : 0, clearance: rng.chance(0.5) ? rng.float(0.1, 0.8) : null, lob: rng.chance(0.08), env: { surface: rng.pick(['grass', 'clay', 'hard', 'carpet']), wind: { x: rng.float(-4, 4), y: 0, z: rng.float(-4, 4) } } };
  if (o.lob) o.speed = rng.float(14, 22);
  cases.push([fr, to, o]);
}
const c0 = B.solveStats.evals;
const t0 = process.hrtime.bigint();
for (const [fr, to, o] of cases) {
  const s = B.solve(fr, to, o);
  if (s.ok) { okN++; worst = Math.max(worst, s.err); if (o.clearance != null && !(s.clearance >= o.clearance - 1e-6)) badClear++; }
}
const ms = Number(process.hrtime.bigint() - t0) / 1e6;
console.log('solve bench: ' + N + ' random shots, ' + (ms / N).toFixed(3) + ' ms/solve, ' + ((B.solveStats.evals - c0) / N).toFixed(1) + ' evals/solve, ok ' + (100 * okN / N).toFixed(1) + '%, worst ok err ' + f3(worst) + ' m');
check('solve < 0.3 ms average', ms / N < 0.3, (ms / N).toFixed(3) + ' ms');
check('solve ok >= 95% of random shots', okN / N >= 0.95);
check('ok solutions honour clearance', badClear === 0, String(badClear));
const slowLong = B.solve({ x: 0, y: 1, z: -11 }, { x: 0, z: 11 }, { speed: 12, top: 0 });
const fastShort = B.solve({ x: 0, y: 1, z: -11 }, { x: 0, z: 5 }, { speed: 36, top: 0, clearance: 0.3 });
console.log('speed adjust: 12 m/s to 22 m -> scale ' + f2(slowLong.speedScale) + ' ok ' + slowLong.ok + '; 36 m/s to a short target -> scale ' + f2(fastShort.speedScale) + ' ok ' + fastShort.ok);
check('too slow -> speeds up', slowLong.speedScale > 1);
check('too fast for a short target -> slows down', fastShort.speedScale < 1 && fastShort.ok);

if (env.errors.length) { console.log(env.errors.join('\n')); fails++; }
console.log(fails ? fails + ' FAILED' : 'ALL PASS');
process.exit(fails ? 1 : 0);
