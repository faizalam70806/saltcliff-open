#!/usr/bin/env node
// tests/strokes/check.js — strokes module checks. Run `npm run build` first, then `node tests/strokes/check.js [-v]`.
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('../../tools/headless-env');
const verbose = process.argv.includes('-v');
const env = makeContext({ three: false, dom: false, boot: { headless: 1 } });
env.run(fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8'), 'bundle.js');
const SC = env.ctx.SC, SK = SC.strokes;
let fails = 0;
const fail = (m) => { fails++; console.log('FAIL ' + m); };
const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// 1. IK residuals
const t0 = Date.now();
const diag = SK.diag();
const buildMs = Date.now() - t0;
diag.forEach(r => {
  if (verbose) console.log(r.label.padEnd(26), 'pos', r.r.toFixed(3), 'dir', (r.d || 0).toFixed(2), 'off', r.l.toFixed(3));
  if (r.r > 0.12) fail('IK miss ' + r.label + ' ' + r.r.toFixed(3));
});
console.log('build all keyframes: ' + buildMs + ' ms, ' + diag.length + ' keyframes');

// 2. contact consistency with FK of pose(t=0), all strokes, both hands, heights 1.65..1.98
const profiles = [];
[1.65, 1.72, 1.8, 1.88, 1.98].forEach(h => ['R', 'L'].forEach(hand => ['one', 'two'].forEach(bh =>
  profiles.push({ id: 'p' + h + hand + bh, height: h, hand, backhand: bh, serve: { bounces: 3, tossHeight: 0.8, quirk: '' } }))));
let worst = 0;
profiles.forEach(p => {
  SK.STROKES.filter(s => s !== 'serve').forEach(st => {
    const pose = SK.pose({ name: 'stroke', stroke: st, t: 0 }, p);
    const f = SC.rig.fk(pose, { hand: p.hand, height: p.height });
    const c = SK.contact(st, p), e = d3(f.racketSweet, c);
    worst = Math.max(worst, e);
    if (e > 0.08) fail('contact ' + st + ' ' + p.id + ' err ' + e.toFixed(3));
    const m = p.hand === 'L' ? -1 : 1;
    if (SK.forehandSide(st) && st !== 'smash' && c.x * m > 0) fail(st + ' forehand contact on the wrong side ' + p.id);
    if (!SK.forehandSide(st) && c.x * m < 0) fail(st + ' backhand contact on the wrong side ' + p.id);
    if (c.z < 0.2 * p.height / 1.8) fail(st + ' contact not in front ' + c.z);
  });
  ['flat', 'slice', 'kick'].forEach(kind => {
    const r = SK.serveRoutine(p, kind);
    const pose = SK.pose({ name: 'serve', t: r.contact, serveKind: kind }, p);
    const f = SC.rig.fk(pose, { hand: p.hand, height: p.height });
    const c = SK.contact('serve', p, kind), e = d3(f.racketSweet, c);
    worst = Math.max(worst, e);
    if (e > 0.08) fail('serve contact ' + kind + ' ' + p.id + ' err ' + e.toFixed(3));
    const b = SK.tossBall(p, r.contact, r);
    if (!b || d3(b, c) > 0.01) fail('toss not at contact ' + kind + ' ' + p.id);
    if (SK.tossBall(p, r.contact + 0.01, r) !== null) fail('toss not null after contact');
    if (c.y < 2.2 * p.height / 1.8) fail('serve contact too low ' + c.y);
  });
});
console.log('worst contact/FK distance: ' + worst.toExponential(2) + ' m');
if (verbose) ['fh', 'bh', 'fhSlice', 'fhVolley', 'bhVolley', 'smash', 'fhLob', 'fhBlock'].forEach(st => console.log(st, JSON.stringify(SK.contact(st, { height: 1.8, hand: 'R', backhand: 'two' }))));
if (verbose) ['flat', 'slice', 'kick'].forEach(k => console.log('serve ' + k, JSON.stringify(SK.contact('serve', { height: 1.8 }, k))));

// 3. roster routines: ordering, toss continuity, ball reaches the ground on bounces, feet on the ground
SC.data.roster.forEach(p => ['flat', 'slice', 'kick'].forEach(kind => {
  const r = SK.serveRoutine(p, kind);
  if (r.bounces.length !== p.serve.bounces) fail(p.id + ' bounce count');
  if (!(r.bounces[r.bounces.length - 1] < r.tossStart && r.tossStart < r.trophy && r.trophy < r.contact && r.contact < r.end)) fail(p.id + ' routine order ' + JSON.stringify(r));
  let prev = null, minY = 9, maxJump = 0;
  for (let t = 0; t <= r.contact + 1e-9; t += 1 / 120) {
    const b = SK.tossBall(p, Math.min(t, r.contact), r);
    if (!b) { fail(p.id + ' toss null early at ' + t); break; }
    if (t < r.tossStart) minY = Math.min(minY, b.y);
    if (prev) maxJump = Math.max(maxJump, d3(prev, b));
    prev = b;
  }
  if (r.bounces.length && minY > 0.05) fail(p.id + ' ball never reaches the ground ' + minY);
  if (maxJump > 0.25) fail(p.id + ' ball teleports ' + maxJump.toFixed(3));
  let apexY = 0;
  for (let i = 0; i < 200; i++) { const b = SK.tossBall(p, r.release + (r.contact - r.release) * i / 199, r); if (b) apexY = Math.max(apexY, b.y); }
  const c = SK.contact('serve', p, kind);
  if (Math.abs(apexY - c.y - r.tossHeight) > 0.03) fail(p.id + ' toss apex ' + apexY);
  for (let t = 0; t < r.end; t += 0.05) {
    const pose = SK.pose({ name: 'serve', t, serveKind: kind }, p);
    const f = SC.rig.fk(pose, { hand: p.hand, height: p.height });
    const low = Math.min(f.joints.ankleR.y, f.joints.ankleL.y);
    if (low < 0.0) fail(p.id + ' foot below ground t=' + t.toFixed(2) + ' ' + low.toFixed(3));
  }
  if (verbose && kind === 'flat') console.log(p.id.padEnd(11), 'bounces', r.bounces.map(x => x.toFixed(2)).join(','), 'toss', r.tossStart.toFixed(2),
    'trophy', r.trophy.toFixed(2), 'contact', r.contact.toFixed(2), 'end', r.end.toFixed(2), 'quirks', r.quirks.join(','));
}));

// 4. misc API, continuity, cost
['ready', 'split'].forEach(n => { if (!SK.pose({ name: n, t: 0.1 }, SC.data.roster[0])) fail(n + ' pose null'); });
if (SK.pose({ name: 'run', t: 0 }, SC.data.roster[0]) !== null) fail('run should be null');
SK.STROKES.forEach(st => {
  const tm = SK.timing(st), rc = SK.reach(st, SC.data.roster[1]);
  if (!(tm.windup > 0 && tm.follow > 0 && rc.lateral > 0 && rc.high > rc.low)) fail('timing/reach ' + st);
});
SK.STROKES.filter(s => s !== 'serve').forEach(st => {
  const p = SC.data.roster[2], tm = SK.timing(st); let prev = null, mx = 0;
  for (let t = -tm.windup - 0.1; t <= tm.follow + 0.1; t += 1 / 120) {
    const f = SC.rig.fk(SK.pose({ name: 'stroke', stroke: st, t }, p), { hand: p.hand, height: p.height }).racketSweet;
    if (prev) mx = Math.max(mx, d3(prev, f));
    prev = { x: f.x, y: f.y, z: f.z };
  }
  if (verbose) console.log(st.padEnd(9), 'max racket step per 1/120 s', mx.toFixed(3));
  if (mx > 0.35) fail(st + ' racket jumps ' + mx.toFixed(3));
});
const p0 = SC.data.roster[0], tp = Date.now();
for (let i = 0; i < 20000; i++) SK.pose({ name: 'stroke', stroke: 'fh', t: (i % 100) / 100 - 0.5 }, p0);
console.log('pose(): ' + ((Date.now() - tp) / 20).toFixed(1) + ' us/call');
if (env.errors.length) fail('console errors: ' + env.errors[0]);
console.log(fails ? fails + ' failures' : 'strokes: all checks passed');
process.exit(fails ? 1 : 0);
