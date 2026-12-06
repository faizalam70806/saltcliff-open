#!/usr/bin/env node
// tests/audio/audio.test.js — drives src/audio.js against a strict mock AudioContext in node.
// Checks: nothing created before enable(), enable/disable contract, every sound plays, AudioParam
// automation is valid (finite values/times, no exponential ramps to/from 0, nominal ranges),
// sources start/stop correctly, the voice cap holds under floods and 8x play, pause blocks event sounds.
// Run: node tools/build.js && node tests/audio/audio.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('../../tools/headless-env');
const ROOT = path.join(__dirname, '..', '..');

const problems = [];
const bad = (m) => { if (problems.length < 40) problems.push(m); };
let constructed = 0;
const created = {};

class Param {
  constructor(v, min, max, name) { this._v = v; this.min = min; this.max = max; this.name = name; this.last = v; }
  get value() { return this._v; }
  set value(v) { this._chk(v, 0, 'value'); this._v = v; this.last = v; }
  _chk(v, t, kind) {
    if (!Number.isFinite(v)) bad(this.name + '.' + kind + ' non-finite value ' + v);
    if (!Number.isFinite(t) || t < 0) bad(this.name + '.' + kind + ' bad time ' + t);
    if (v < this.min || v > this.max) bad(this.name + '.' + kind + ' value ' + v + ' outside [' + this.min + ',' + this.max + ']');
  }
  setValueAtTime(v, t) { this._chk(v, t, 'set'); this.last = v; return this; }
  linearRampToValueAtTime(v, t) { this._chk(v, t, 'lin'); this.last = v; return this; }
  exponentialRampToValueAtTime(v, t) {
    this._chk(v, t, 'exp');
    if (v <= 0) bad(this.name + ' exp ramp to ' + v);
    if (this.last === 0) bad(this.name + ' exp ramp from 0 (silent)');
    this.last = v; return this;
  }
  setTargetAtTime(v, t, tc) { this._chk(v, t, 'target'); if (!(tc > 0)) bad(this.name + ' timeConstant ' + tc); this.last = v; return this; }
  cancelScheduledValues(t) { if (!Number.isFinite(t)) bad(this.name + ' cancel bad time'); return this; }
}
const BIG = 1e9, NYQ = 22050;
class Node {
  constructor(ctx, kind) { this.context = ctx; this.kind = kind; created[kind] = (created[kind] || 0) + 1; }
  connect(d) { if (!d || !(d instanceof Node || d instanceof Param)) bad(this.kind + '.connect to non-node'); return d; }
  disconnect() {}
}
class Src extends Node {
  constructor(ctx, kind) { super(ctx, kind); this.started = false; this.stopped = 0; }
  start(t, off) {
    if (this.started) bad(this.kind + ' started twice');
    if (!Number.isFinite(t || 0) || (off != null && (!Number.isFinite(off) || off < 0))) bad(this.kind + ' bad start ' + t + ' ' + off);
    if (off != null && this.buffer && off > this.buffer.duration) bad('offset beyond buffer');
    this.started = true;
  }
  stop(t) { if (!this.started) bad(this.kind + ' stop before start'); if (!Number.isFinite(t || 0)) bad(this.kind + ' bad stop'); this.stopped++; }
}
class Buffer {
  constructor(ch, len, sr) { this.numberOfChannels = ch; this.length = len; this.sampleRate = sr; this.duration = len / sr; this._d = []; for (let i = 0; i < ch; i++) this._d.push(new Float32Array(len)); }
  getChannelData(c) { return this._d[c]; }
}
const buffers = [];
class MockAudioContext {
  constructor() {
    constructed++;
    this.sampleRate = 44100; this.state = 'suspended';
    this.destination = new Node(this, 'destination');
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  suspend() { this.state = 'suspended'; return Promise.resolve(); }
  createGain() { const n = new Node(this, 'gain'); n.gain = new Param(1, -BIG, BIG, 'gain'); return n; }
  createBiquadFilter() {
    const n = new Node(this, 'biquad'); n.type = 'lowpass';
    n.frequency = new Param(350, 0, NYQ, 'frequency'); n.Q = new Param(1, 0.0001, 1000, 'Q'); n.gain = new Param(0, -40, 40, 'fgain'); n.detune = new Param(0, -BIG, BIG, 'detune');
    return n;
  }
  createOscillator() { const n = new Src(this, 'osc'); n.type = 'sine'; n.frequency = new Param(440, -NYQ, NYQ, 'oscfreq'); n.detune = new Param(0, -BIG, BIG, 'detune'); return n; }
  createBufferSource() { const n = new Src(this, 'bufsrc'); n.buffer = null; n.loop = false; n.playbackRate = new Param(1, 0.0625, 16, 'playbackRate'); n.detune = new Param(0, -BIG, BIG, 'detune'); return n; }
  createBuffer(ch, len, sr) { if (!(len > 0)) bad('empty buffer'); const b = new Buffer(ch, len, sr); buffers.push(b); return b; }
  createDynamicsCompressor() {
    const n = new Node(this, 'comp');
    n.threshold = new Param(-24, -100, 0, 'threshold'); n.knee = new Param(30, 0, 40, 'knee'); n.ratio = new Param(12, 1, 20, 'ratio');
    n.attack = new Param(0.003, 0, 1, 'attack'); n.release = new Param(0.25, 0, 1, 'release'); return n;
  }
  createConvolver() { const n = new Node(this, 'conv'); n.buffer = null; return n; }
  createDelay(max) { const n = new Node(this, 'delay'); n.delayTime = new Param(0, 0, max || 1, 'delayTime'); return n; }
  createStereoPanner() { const n = new Node(this, 'pan'); n.pan = new Param(0, -1, 1, 'pan'); return n; }
}

function assert(c, m) { if (!c) bad('ASSERT: ' + m); }

const bundle = fs.readFileSync(path.join(ROOT, 'dist/bundle.js'), 'utf8');
const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: 'audiotest' } });
env.run(bundle, 'bundle.js');
env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC, AU = SC.audio;
let clock = 0;   // shared mock clock (AudioContext.currentTime)
Object.defineProperty(MockAudioContext.prototype, 'currentTime', { get() { return clock; }, configurable: true });
const frame = (dt) => { clock += dt; SC.main.frame(dt); };
const tick = frame;
const toggles = [];
SC.bus.on('audio:toggle', (e) => toggles.push(e.on));

// 1. muted by default, nothing created; no WebAudio → enable fails gracefully
for (let i = 0; i < 30; i++) frame(1 / 60);
assert(AU.enabled === false, 'muted by default');
assert(constructed === 0, 'no context before enable');
assert(AU.enable(true) === false && AU.enabled === false, 'enable without WebAudio returns false');
assert(SC.settings.get('sound') === false, 'sound setting stays false without WebAudio');

// 2. with WebAudio
env.ctx.AudioContext = MockAudioContext;
assert(AU.supported(), 'supported() sees AudioContext');
assert(AU.enable(true) === true, 'enable(true)');
assert(constructed === 1, 'one context constructed');
assert(SC.settings.get('sound') === true, 'sound setting true');
assert(toggles[toggles.length - 1] === true, 'audio:toggle {on:true}');
buffers.forEach((b, i) => b._d.forEach((d) => { for (let k = 0; k < d.length; k += 97) if (!Number.isFinite(d[k])) { bad('buffer ' + i + ' has NaN'); break; } }));

// 3. every named sound and say()
const pos = { x: 2, y: 1, z: 6 };
AU.SOUNDS.forEach((n) => { const ok = AU.play(n, { pos, intensity: 0.8 }); assert(ok, 'play(' + n + ')'); tick(0.25); });
['out', 'fault', 'let', 'foot fault'].forEach((t) => { assert(AU.say('line', t), 'say line ' + t); tick(0.5); });
assert(AU.say('umpire', 'Fifteen-Thirty. Halloran leads 5 games to 4, first set.'), 'say umpire');
tick(4);
assert(AU.say('announcer', 'Ladies and gentlemen, welcome to the Saltcliff Open final'), 'say announcer');
tick(5);
AU.say('chime'); AU.say('crowd', 'cheer');
for (let i = 0; i < 200; i++) tick(1 / 30);

// 4. event flood: voice cap must hold
let peak = 0;
for (let i = 0; i < 300; i++) {
  SC.bus.emit('ball:hit', { slot: i % 2, stroke: 'fh', kind: 'ground', speed: 30, spin: { top: 200, side: 0 }, pos, shotIndex: i });
  SC.bus.emit('ball:bounce', { pos, vel: { x: 3, y: -8, z: 20 }, speed: 22, surface: ['grass', 'clay', 'hard', 'carpet'][i % 4], shotIndex: i, call: 'in', margin: 0.3 });
  SC.bus.emit('crowd:react', { kind: ['ooh', 'applause', 'cheer', 'gasp', 'groan', 'laugh', 'hush', 'murmur'][i % 8], intensity: 0.9 });
  if (i % 10 === 0) SC.bus.emit('ball:net', { pos, cord: i % 20 === 0, over: false, speed: 20 });
  if (i % 15 === 0) SC.bus.emit('call', { kind: ['out', 'fault', 'let', 'footfault'][i % 4], pos, margin: -0.1, slot: 0 });
  if (i % 25 === 0) SC.bus.emit('announce', { who: 'umpire', kind: 'score', text: 'Thirty all' });
  tick(0.01);
  peak = Math.max(peak, AU.stats().voices);
}
assert(peak <= AU.MAX_VOICES, 'voice cap held (peak ' + peak + ')');

// 5. pause: no new event sounds
SC.settings.set('paused', true);
let c0 = AU.stats().created;
SC.bus.emit('ball:hit', { slot: 0, stroke: 'fh', kind: 'ground', speed: 30, spin: { top: 200, side: 0 }, pos, shotIndex: 1 });
SC.bus.emit('crowd:react', { kind: 'cheer', intensity: 1 });
assert(AU.stats().created === c0, 'no event sounds while paused');
SC.settings.set('paused', false);

// 6. play a match: 1x then 8x, with replays
SC.bus.emit('ui:newMatch', { opts: { format: 'fast4', surface: 'hard' } });
for (let i = 0; i < 2500; i++) { tick(1 / 30); peak = Math.max(peak, AU.stats().voices); }
SC.settings.set('speed', 8);
for (let i = 0; i < 4000; i++) {
  tick(1 / 30); peak = Math.max(peak, AU.stats().voices);
  if (i % 900 === 450 && SC.replay.available()) SC.replay.play();
  if (i % 1000 === 0) { SC.settings.set('tod', ['night', 'morning'][i / 1000 % 2]); SC.settings.set('weather', 'showers'); SC.settings.set('volume', 0.4); }
}
assert(peak <= AU.MAX_VOICES, 'voice cap held in play (peak ' + peak + ')');

// 7. disable
assert(AU.enable(false) === false && AU.enabled === false, 'disable');
assert(SC.settings.get('sound') === false, 'sound setting false');
assert(toggles[toggles.length - 1] === false, 'audio:toggle {on:false}');
c0 = AU.stats().created;
SC.bus.emit('ball:hit', { slot: 0, stroke: 'fh', kind: 'ground', speed: 30, spin: { top: 200, side: 0 }, pos, shotIndex: 1 });
for (let i = 0; i < 60; i++) tick(1 / 30);
assert(AU.stats().created === c0, 'silent when disabled');
// re-enable through the setting
SC.settings.set('sound', true);
assert(AU.enabled === true && constructed === 1, 're-enable via setting reuses the context');

if (env.errors.length) bad(env.errors.length + ' console.error(s): ' + env.errors.slice(0, 3).join(' | '));
if (Object.keys(SC.main.errors).length) bad('module update errors: ' + JSON.stringify(SC.main.errors));
const st = AU.stats();
console.log('audio stats ' + JSON.stringify(st) + ' peak ' + peak + ' nodes ' + JSON.stringify(created));
if (problems.length) { console.log('AUDIO TEST FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
console.log('AUDIO TEST PASS');
