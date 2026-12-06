// audio.js — synthesised sound for the diorama: racket/ball/net, crowd, umpire & TrueLine calls,
// seaside ambience. Writes: SC.audio
//
// Everything is WebAudio synthesis: oscillators, noise/clap/patter buffers generated once in JS,
// biquad filters, envelopes, a generated convolution reverb and feedback-delay echoes. No audio
// files, no speech synthesis. Nothing is created until enable(true) (call it from a user gesture).
//
// API
//   enabled            bool (muted by default)
//   enable(on)         creates/resumes the AudioContext lazily, sets settings 'sound', emits audio:toggle
//   say(who, text)     who: 'umpire' (chime + formant murmur) | 'announcer' | 'line' (shouted OUT/FAULT/
//                      LET/FOOT FAULT) | 'chime' | 'crowd' (text = crowd:react kind) → bool
//   play(name, opts)   one-shot by name (see AU.SOUNDS); opts {pos, intensity, speed, surface, kind,
//                      stroke, gain, pan, slow} → bool
//   supported()        is WebAudio available
//   stats()            {voices, created, dropped, peak, state} (debug / tests)
//
// Graph: one-shot voices → panner → bus (sfx | crowd | voice | amb/outdoor) → master (volume) →
// compressor → limiter → destination. Buses send into a shared reverb; voice + distant sounds also
// into echo delays. At most MAX_VOICES one-shots live at once; the lowest-priority, oldest voice is
// recycled. Event sounds stop while paused (ambience keeps going, ducked); at ≥ 4× speed bounces,
// crowd and voice cues are thinned and rate-limited.

var AU = SC.module('audio', { order: 70 });
var U = SC.util;
AU.enabled = false;
AU.MAX_VOICES = 24;
AU.SOUNDS = ['hit', 'serve', 'bounce', 'net', 'cord', 'squeak', 'out', 'fault', 'let', 'footfault',
  'ooh', 'gasp', 'applause', 'cheer', 'groan', 'laugh', 'hush', 'murmur', 'ovation', 'clap',
  'chime', 'gull', 'bell', 'horn', 'pop'];

var actx = null;          // AudioContext
var N = null;             // persistent nodes
var BUF = null;           // generated buffers
var rs = null;            // SC.rng.stream('audio')
var voices = [], grave = [];
var last = {};            // rate-limit stamps (context time)
var view = { cx: 0, w: 0 };
var S = {
  created: 0, dropped: 0, peak: 0,
  phase: 'idle', inPoint: false, rally: false, pointT: 0, serveKind: 'flat',
  boost: 0, gust: 0, replay: false, tick: 0,
  waveNext: 0, gullNext: 0, bellNext: 0, voiceEnd: 0,
  talkers: [], prevVel: [null, null], squeakT: [0, 0]
};

// ------------------------------------------------------------------ small helpers
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function rnd() { return rs.next(); }
function rr(a, b) { return a + (b - a) * rs.next(); }
function chance(p) { return rs.next() < p; }
function ctor() {
  if (typeof window === 'undefined' || !window) return null;
  return window.AudioContext || window.webkitAudioContext || null;
}
function speedSetting() { var s = SC.settings.get('speed'); return typeof s === 'number' ? s : 1; }
function fast() { return speedSetting() >= 4; }
function paused() { return !!SC.settings.get('paused'); }
function live() { return AU.enabled && !!actx && !!N && !paused(); }
function now() { return actx.currentTime; }
function volume() { var v = SC.settings.get('volume'); return typeof v === 'number' && isFinite(v) ? clamp(v, 0, 1) : 0.7; }
function gate(name, gap, fastGap) {
  var t = now(), g = fast() ? (fastGap != null ? fastGap : gap * 2) : gap;
  if (t - (last[name] == null ? -99 : last[name]) < g) return false;
  last[name] = t; return true;
}
function surfaceNow() {
  var m = SC.state.match;
  return (m && m.surface) || SC.settings.get('surface') || 'hard';
}
function indoor() {
  var v = SC.venue, w = SC.weather;
  return !!((w && w.indoor) || (v && v.roof && v.roof.closed));
}
function crowdFill() {
  var c = SC.people && SC.people.crowd, keys = ['level', 'filled', 'fillLevel', 'seated', 'fillFrac'], i;
  if (c) for (i = 0; i < keys.length; i++) if (typeof c[keys[i]] === 'number' && isFinite(c[keys[i]])) return clamp(c[keys[i]], 0, 1);
  var ph = S.phase;
  if (ph === 'idle') return 0.25;
  if (ph === 'arrival') return 0.6;
  if (ph === 'done') return 0.6;
  return 0.92;
}
// hash noise (deterministic, no Math.random) for smooth modulation
function hash1(n) { var x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
function noise1(x) { var i = Math.floor(x), f = x - i; f = f * f * (3 - 2 * f); return hash1(i) * (1 - f) + hash1(i + 1) * f; }
function prng(seed) {
  var a = seed | 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ node helpers
function gainN(v) { var g = actx.createGain(); g.gain.value = v == null ? 1 : v; return g; }
function filt(type, f, q) {
  var b = actx.createBiquadFilter(); b.type = type;
  b.frequency.value = clamp(f, 10, 20000); if (q != null) b.Q.value = q;
  return b;
}
function osc(type, f) { var o = actx.createOscillator(); o.type = type; o.frequency.value = clamp(f, 1, 20000); return o; }
function bufSrc(buf, loop, rate) {
  var s = actx.createBufferSource(); s.buffer = buf; s.loop = !!loop;
  if (rate) s.playbackRate.value = rate;
  return s;
}
function panN(p) {
  if (!actx.createStereoPanner) return null;
  var n = actx.createStereoPanner(); n.pan.value = clamp(p || 0, -1, 1); return n;
}
function link() { var a = arguments, prev = null; for (var i = 0; i < a.length; i++) { if (!a[i]) continue; if (prev) prev.connect(a[i]); prev = a[i]; } return prev; }
function smooth(param, v, tc) { if (isFinite(v)) param.setTargetAtTime(v, actx.currentTime, tc || 0.1); }
// attack/decay envelope on a gain param starting at t
function env(p, t, peak, a, d) {
  p.setValueAtTime(0.0001, t);
  p.linearRampToValueAtTime(Math.max(0.0002, peak), t + Math.max(0.001, a));
  p.exponentialRampToValueAtTime(0.0001, t + Math.max(0.001, a) + Math.max(0.005, d));
}
function glide(p, f0, f1, t, dur) {
  f0 = clamp(f0, 1, 20000); f1 = clamp(f1, 1, 20000);
  p.setValueAtTime(f0, t);
  if (Math.abs(f1 - f0) > 0.5) p.exponentialRampToValueAtTime(f1, t + Math.max(0.005, dur));
}

// ------------------------------------------------------------------ voices (one-shot groups)
// voice({pos, pan, gain, prio, bus, echo, minGain}) → {out, t, ...} or null (cap reached)
function voice(o) {
  var t = now();
  prune(t);
  if (voices.length >= AU.MAX_VOICES) {
    var victim = null, i, v;
    for (i = 0; i < voices.length; i++) {
      v = voices[i];
      if (v.prio > (o.prio || 1)) continue;
      if (!victim || v.prio < victim.prio || (v.prio === victim.prio && v.t0 < victim.t0)) victim = v;
    }
    if (!victim) { S.dropped++; return null; }
    kill(victim, t);
  }
  var sp = o.pos ? spatial(o.pos) : { pan: o.pan || 0, gain: 1 };
  var g = clamp(sp.gain, o.minGain || 0, 2) * (o.gain == null ? 1 : o.gain);
  var out = gainN(g);
  var pn = panN(o.pan != null ? o.pan : sp.pan);
  link(out, pn, o.bus || N.sfx);
  if (o.echo && N.echo) { var s = gainN(o.echo); out.connect(s); s.connect(N.echo); }
  var vo = { out: out, pan: pn, srcs: [], end: t + 0.05, t0: t, t: t + 0.004, prio: o.prio || 1 };
  voices.push(vo);
  S.created++;
  if (voices.length > S.peak) S.peak = voices.length;
  return vo;
}
function run(v, s, t0, t1, off) {
  if (off != null) s.start(t0, Math.max(0, off)); else s.start(t0);
  s.stop(t1);
  v.srcs.push(s);
  if (t1 > v.end) v.end = t1;
  return s;
}
function release(v) {
  try { v.out.disconnect(); } catch (e) { /* already gone */ }
  if (v.pan) { try { v.pan.disconnect(); } catch (e) { /* already gone */ } }
  v.srcs.length = 0;
}
function kill(v, t) {
  try { v.out.gain.cancelScheduledValues(t); v.out.gain.setTargetAtTime(0, t, 0.012); } catch (e) { /* ignore */ }
  v.srcs.forEach(function (s) { try { s.stop(t + 0.08); } catch (e) { /* ended */ } });
  v.end = t + 0.1;
  var i = voices.indexOf(v); if (i >= 0) voices.splice(i, 1);
  grave.push(v);
}
function prune(t) {
  var i;
  for (i = voices.length - 1; i >= 0; i--) if (voices[i].end + 0.05 < t) { release(voices[i]); voices.splice(i, 1); }
  for (i = grave.length - 1; i >= 0; i--) if (grave[i].end + 0.05 < t) { release(grave[i]); grave.splice(i, 1); }
}
// building blocks inside a voice
function noiseHit(v, dest, type, f, q, amp, a, d, t, f2, buf) {
  var b = buf || BUF.white;
  var s = bufSrc(b, a + d > b.duration * 0.5), fl = filt(type, f, q), g = gainN(0);
  if (f2) glide(fl.frequency, f, f2, t, a + d);
  link(s, fl, g, dest);
  env(g.gain, t, amp, a, d);
  run(v, s, t, t + a + d + 0.03, rnd() * Math.max(0, b.duration - a - d - 0.1));
  return g;
}
function tone(v, dest, type, f0, f1, amp, a, d, t) {
  var o = osc(type, f0), g = gainN(0);
  glide(o.frequency, f0, f1 || f0, t, a + d);
  link(o, g, dest);
  env(g.gain, t, amp, a, d);
  run(v, o, t, t + a + d + 0.03);
  return o;
}
// amplitude-modulated noise (net rattle, mesh rustle)
function rattle(v, dest, type, f, q, amp, a, d, rate, t) {
  var am = gainN(0.5), lfo = osc('square', rate), lg = gainN(0.5);
  link(lfo, lg); lg.connect(am.gain);
  noiseHit(v, am, type, f, q, amp, a, d, t);
  am.connect(dest);
  run(v, lfo, t, t + a + d + 0.03);
}

// ------------------------------------------------------------------ spatialisation
function updateView() {
  view.w = 0;
  try {
    var c = SC.render && SC.render.canvas;
    if (c && c.getBoundingClientRect) { var r = c.getBoundingClientRect(); view.cx = r.left + r.width / 2; view.w = r.width; }
    else if (typeof window !== 'undefined' && window.innerWidth) { view.cx = window.innerWidth / 2; view.w = window.innerWidth; }
  } catch (e) { view.w = 0; }
}
function zoomF() { var z = (SC.cam && SC.cam.zoom) || 60; return clamp(Math.sqrt(36 / Math.max(1, z)), 0.35, 1.25); }
function screenPan(pos) {
  var cam = SC.cam;
  if (!cam || !cam.project || !(view.w > 0)) return { pan: 0, visible: true };
  try {
    var p = cam.project(pos);
    if (!p || !isFinite(p.x)) return { pan: 0, visible: true };
    return { pan: clamp((p.x - view.cx) / (view.w * 0.5), -1, 1) * 0.85, visible: p.visible !== false };
  } catch (e) { return { pan: 0, visible: true }; }
}
function spatial(pos) {
  var cam = SC.cam || {}, tg = cam.target || { x: 0, y: 0, z: 0 }, zoom = cam.zoom || 60;
  var dx = (pos.x || 0) - (tg.x || 0), dz = (pos.z || 0) - (tg.z || 0), dy = (pos.y || 0) - (tg.y || 0);
  var d = Math.sqrt(dx * dx + dz * dz + 0.25 * dy * dy), ref = Math.max(14, zoom * 0.6);
  var g = zoomF() / (1 + (d / ref) * (d / ref));
  var sp = screenPan(pos);
  if (!sp.visible) g *= 0.75;
  return { pan: sp.pan, gain: clamp(g, 0.03, 1.3) };
}

// ------------------------------------------------------------------ generated buffers
function makeNoise(kind, sec, seed) {
  var sr = actx.sampleRate, len = Math.floor(sec * sr), buf = actx.createBuffer(1, len, sr), d = buf.getChannelData(0), r = prng(seed);
  var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, lastv = 0, i, w;
  for (i = 0; i < len; i++) {
    w = r() * 2 - 1;
    if (kind === 'pink') {
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    } else if (kind === 'brown') {
      lastv = (lastv + 0.02 * w) / 1.02; d[i] = lastv * 3.5;
    } else d[i] = w * 0.9;
  }
  // cross-fade the loop seam
  var fade = Math.min(len >> 3, Math.floor(0.02 * sr));
  for (i = 0; i < fade; i++) { var k = i / fade; d[len - fade + i] = d[len - fade + i] * (1 - k) + d[i] * k; }
  return buf;
}
// Stereo loop of many short resonant grains (claps, rain drops). Grains wrap so the loop is seamless.
function makeGrains(sec, rate, o, seed) {
  var sr = actx.sampleRate, len = Math.floor(sec * sr), buf = actx.createBuffer(2, len, sr);
  var L = buf.getChannelData(0), Rc = buf.getChannelData(1), r = prng(seed), n = Math.floor(sec * rate), i, j;
  var burst = Math.max(1, Math.floor(0.0015 * sr)), on = Math.floor(0.0007 * sr), early = Math.floor(0.004 * sr);
  for (i = 0; i < n; i++) {
    var start = Math.floor(r() * len), f = o.f0 + r() * (o.f1 - o.f0), q = o.q0 + r() * (o.q1 - o.q0);
    var amp = 0.3 + r() * 0.7, dec = (o.d0 + r() * (o.d1 - o.d0)) * sr, pan = 0.08 + r() * 0.84;
    var gl = Math.cos(pan * Math.PI / 2) * amp, gr = Math.sin(pan * Math.PI / 2) * amp;
    var w0 = 2 * Math.PI * f / sr, al = Math.sin(w0) / (2 * q), a0 = 1 + al, a1 = -2 * Math.cos(w0) / a0, a2 = (1 - al) / a0, bb = al / a0;
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0, clen = Math.floor(dec * 6);
    for (j = 0; j < clen; j++) {
      var e = Math.exp(-j / dec);
      if (o.multi && j < early) e *= (j % burst) < on ? 1 : 0.25;   // clap: a few micro-transients
      var x = (r() * 2 - 1) * e, y = bb * x - bb * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      var idx = (start + j) % len;
      L[idx] += y * gl; Rc[idx] += y * gr;
    }
  }
  normalise([L, Rc], 0.9);
  return buf;
}
function makeImpulse(sec, decay, seed) {
  var sr = actx.sampleRate, len = Math.floor(sec * sr), buf = actx.createBuffer(2, len, sr), r = prng(seed);
  for (var c = 0; c < 2; c++) {
    var d = buf.getChannelData(c), y = 0;
    for (var i = 0; i < len; i++) {
      var t = i / sr, a = 0.6 * Math.exp(-t / 0.25) + 0.05;   // darker as it decays
      y += a * ((r() * 2 - 1) - y);
      d[i] = y * Math.exp(-t / decay);
    }
    [0.011, 0.023, 0.037, 0.052].forEach(function (er, k) { var ix = Math.floor((er + c * 0.003) * sr); if (ix < len) d[ix] += 0.5 / (k + 1); });
  }
  normalise([buf.getChannelData(0), buf.getChannelData(1)], 0.6);
  return buf;
}
function normalise(chs, peak) {
  var m = 0, c, i;
  for (c = 0; c < chs.length; c++) for (i = 0; i < chs[c].length; i++) { var a = Math.abs(chs[c][i]); if (a > m) m = a; }
  if (m <= 0) return;
  var k = peak / m;
  for (c = 0; c < chs.length; c++) for (i = 0; i < chs[c].length; i++) chs[c][i] *= k;
}

// ------------------------------------------------------------------ graph
function build() {
  rs = SC.rng.stream('audio');
  BUF = {
    white: makeNoise('white', 2, 11), pink: makeNoise('pink', 4, 23), brown: makeNoise('brown', 4, 37),
    clapDense: makeGrains(3, 55, { f0: 700, f1: 2400, q0: 1.2, q1: 3, d0: 0.006, d1: 0.016, multi: true }, 41),
    clapSparse: makeGrains(3, 14, { f0: 800, f1: 2200, q0: 1.2, q1: 3, d0: 0.006, d1: 0.014, multi: true }, 43),
    patter: makeGrains(2, 140, { f0: 1800, f1: 6000, q0: 4, q1: 9, d0: 0.0015, d1: 0.004 }, 47),
    ir: makeImpulse(1.8, 0.55, 53)
  };
  var n = N = {};
  n.master = gainN(0);
  n.comp = actx.createDynamicsCompressor();
  n.comp.threshold.value = -16; n.comp.knee.value = 8; n.comp.ratio.value = 5; n.comp.attack.value = 0.004; n.comp.release.value = 0.25;
  n.lim = actx.createDynamicsCompressor();
  n.lim.threshold.value = -2; n.lim.knee.value = 0; n.lim.ratio.value = 20; n.lim.attack.value = 0.001; n.lim.release.value = 0.1;
  link(n.master, n.comp, n.lim, actx.destination);
  // reverb + echoes
  n.rev = actx.createConvolver(); n.rev.buffer = BUF.ir;
  n.revOut = gainN(0.5); link(n.rev, n.revOut, n.master);
  n.echo = actx.createDelay(1.5); n.echo.delayTime.value = 0.55;
  n.echoFb = gainN(0.32); n.echoLp = filt('lowpass', 1400, 0.7); n.echoOut = gainN(0.5);
  link(n.echo, n.echoLp, n.echoFb, n.echo); link(n.echoLp, n.echoOut, n.master);
  n.pa = actx.createDelay(0.5); n.pa.delayTime.value = 0.11;
  n.paFb = gainN(0.22); n.paLp = filt('lowpass', 2600, 0.7); n.paOut = gainN(0.4);
  link(n.pa, n.paLp, n.paFb, n.pa); link(n.paLp, n.paOut, n.master);
  // buses
  function bus(level, rev) { var g = gainN(level); g.connect(n.master); if (rev) { var s = gainN(rev); g.connect(s); s.connect(n.rev); } return g; }
  n.sfxIn = gainN(1); n.sfxTone = filt('lowpass', 18000, 0.5); n.sfx = n.sfxIn;
  n.sfxOut = bus(0.9, 0.16); link(n.sfxIn, n.sfxTone, n.sfxOut);
  n.crowd = bus(0.7, 0.22);
  n.voice = bus(0.85, 0.3); var vpa = gainN(0.5); n.voice.connect(vpa); vpa.connect(n.pa);
  n.amb = bus(0.6, 0.08);
  n.outdoor = gainN(1); n.outLP = filt('lowpass', 16000, 0.5); link(n.outdoor, n.outLP, n.amb);
  // continuous layers --------------------------------------------------
  var t = now();
  function loop(buf, rate) { var s = bufSrc(buf, true, rate); s.start(t, rnd() * (buf.duration - 0.1)); return s; }
  // crowd murmur bed (two decorrelated sides)
  n.bed = gainN(0); n.bed.connect(n.crowd);
  [-0.6, 0.6].forEach(function (p, k) { link(loop(BUF.pink, k ? 0.97 : 1.03), filt('bandpass', 480 + k * 60, 0.55), filt('lowpass', 1900, 0.6), panN(p), n.bed); });
  // babble talkers: buzzy sources through moving vowel formants, gated by syllables
  n.talk = gainN(1); n.talk.connect(n.crowd);
  S.talkers = [];
  for (var i = 0; i < 5; i++) {
    var o = osc('sawtooth', rr(95, 230)), f1 = filt('bandpass', 600, 6), f2 = filt('bandpass', 1300, 9), g2 = gainN(0.6), g = gainN(0), lp = filt('lowpass', 2400, 0.6);
    link(o, lp); lp.connect(f1); lp.connect(f2); f2.connect(g2); f1.connect(g); g2.connect(g);
    link(g, panN(rr(-0.85, 0.85)), n.talk);
    o.start(t);
    S.talkers.push({ o: o, f1: f1, f2: f2, g: g, base: o.frequency.value, next: t + rr(0, 1) });
  }
  // waves: brown-noise swell + foam hiss, panned toward the sea
  n.wPan = panN(0); n.wLvl = gainN(0.3); link(n.wLvl, n.wPan, n.outdoor);
  n.wLp = filt('lowpass', 500, 0.6); n.wG = gainN(0.2); link(loop(BUF.brown, 1), n.wLp, n.wG, n.wLvl);
  n.fG = gainN(0); link(loop(BUF.white, 0.8), filt('bandpass', 2800, 0.6), n.fG, n.wLvl);
  S.waveNext = t + 0.5;
  // wind
  n.windF = filt('bandpass', 400, 0.9); n.windG = gainN(0); link(loop(BUF.pink, 0.6), n.windF, n.windG, n.outdoor);
  // rain hiss (outdoor) + patter on umbrellas (stands)
  n.rainG = gainN(0); link(loop(BUF.white, 1), filt('highpass', 1700, 0.6), filt('lowpass', 9000, 0.6), n.rainG, n.outdoor);
  n.patG = gainN(0); link(loop(BUF.patter, 1), n.patG, n.amb);
  // floodlight hum (mains harmonics)
  n.humG = gainN(0); var hlp = filt('lowpass', 420, 0.7); link(hlp, n.humG, n.amb);
  var h1 = osc('sine', 100), h2 = osc('sawtooth', 150); var h2g = gainN(0.25);
  h1.connect(hlp); link(h2, h2g, hlp); h1.start(t); h2.start(t);
  // covers roller rumble
  n.covG = gainN(0); link(loop(BUF.brown, 0.7), filt('lowpass', 220, 0.8), n.covG, n.amb);
  S.gullNext = t + rr(2, 6); S.bellNext = t + rr(25, 60);
}

// ------------------------------------------------------------------ racket hits
// ck: click [freq, Q, amp, decay]; cr: crack amp; bd: body [f0, f1, amp, decay, wave]; bz: string buzz;
// br: brush [f0, f1, amp, decay]; lp: tone lowpass
var HIT = {
  flat:       { ck: [3300, 1.3, 1.0, 0.011], cr: 0.6, bd: [540, 210, 0.75, 0.05, 'triangle'], bz: 0.1, lp: 12000 },
  kick:       { ck: [2600, 1.0, 0.7, 0.010], cr: 0.25, bd: [450, 200, 0.65, 0.06, 'triangle'], bz: 0.15, br: [1200, 4200, 0.55, 0.06], lp: 10000 },
  sliceServe: { ck: [2900, 1.1, 0.8, 0.010], cr: 0.3, bd: [470, 210, 0.65, 0.05, 'triangle'], br: [3600, 1500, 0.35, 0.05], lp: 10000 },
  smash:      { ck: [3500, 1.2, 1.0, 0.012], cr: 0.85, bd: [580, 220, 0.8, 0.05, 'triangle'], bz: 0.08, lp: 12000 },
  topspin:    { ck: [2400, 1.0, 0.6, 0.012], bd: [380, 180, 0.75, 0.07, 'triangle'], bz: 0.22, br: [1500, 3600, 0.3, 0.05], lp: 8000 },
  drive:      { ck: [2700, 1.0, 0.7, 0.011], cr: 0.15, bd: [420, 190, 0.8, 0.06, 'triangle'], bz: 0.12, lp: 9000 },
  slice:      { ck: [1800, 0.9, 0.45, 0.010], bd: [300, 150, 0.8, 0.08, 'sine'], br: [3000, 1200, 0.25, 0.07], lp: 2400 },
  volley:     { ck: [2200, 1.0, 0.6, 0.008], bd: [470, 260, 0.9, 0.035, 'triangle'], lp: 6000 },
  drop:       { ck: [1500, 0.9, 0.25, 0.008], bd: [330, 200, 0.45, 0.05, 'sine'], br: [2500, 1200, 0.12, 0.05], lp: 1900 },
  lob:        { ck: [1700, 0.9, 0.3, 0.009], bd: [300, 170, 0.5, 0.07, 'sine'], br: [1400, 3000, 0.2, 0.06], lp: 2600 }
};
function hitType(e) {
  var st = String(e.stroke || ''), k = e.kind, top = (e.spin && e.spin.top) || 0;
  if (k === 'serve' || st === 'serve') return S.serveKind === 'kick' ? 'kick' : (S.serveKind === 'slice' ? 'sliceServe' : 'flat');
  if (k === 'smash' || st === 'smash') return 'smash';
  if (k === 'drop' || /Drop/.test(st)) return 'drop';
  if (k === 'lob' || /Lob/.test(st)) return 'lob';
  if (k === 'volley' || /Volley|Block/.test(st)) return 'volley';
  if (/Slice/.test(st) || top < -20) return 'slice';
  return top > 150 ? 'topspin' : 'drive';
}
function sHit(type, o) {
  var P = HIT[type] || HIT.drive, r = o.slow || 1, loud = o.loud == null ? 0.8 : o.loud;
  var v = voice({ pos: o.pos, pan: o.pan, gain: 0.6 * loud * (o.gain || 1), prio: 3, bus: N.sfx });
  if (!v) return false;
  var t = v.t, j = rr(0.96, 1.04), tl = filt('lowpass', Math.min(18000, P.lp * r), 0.7);
  tl.connect(v.out);
  var ck = P.ck, bd = P.bd, mis = !!o.mishit;
  noiseHit(v, tl, 'bandpass', ck[0] * r * j, ck[1], ck[2] * (mis ? 0.4 : 1), 0.001, ck[3] / r, t);
  if (P.cr && !mis) noiseHit(v, tl, 'highpass', 5200 * r, 0.7, P.cr, 0.0008, 0.006 / r, t);
  tone(v, tl, bd[4], bd[0] * r * j, bd[1] * r, bd[2], 0.002, bd[3] / r, t);
  if (P.bz && !mis) {
    var bz = filt('bandpass', 1300 * r, 3); bz.connect(tl);
    tone(v, bz, 'sawtooth', 640 * r * j, 590 * r, P.bz * 2.2, 0.003, 0.08 / r, t + 0.002);
  }
  if (P.br) noiseHit(v, tl, 'bandpass', P.br[0] * r, 1.5, P.br[2], 0.004, P.br[3] / r, t, P.br[1] * r);
  if (mis) {
    tone(v, v.out, 'square', 880 * r, 840 * r, 0.12, 0.001, 0.09, t);
    tone(v, v.out, 'sine', 1370 * r, 1350 * r, 0.25, 0.001, 0.16, t);
    noiseHit(v, v.out, 'bandpass', 620 * r, 1, 0.4, 0.001, 0.05, t);
  }
  return true;
}

// ------------------------------------------------------------------ bounces, net, squeaks
function sBounce(surf, o) {
  var r = o.slow || 1, imp = o.imp == null ? 0.6 : o.imp, vh = o.vh || 0;
  var v = voice({ pos: o.pos, pan: o.pan, gain: 0.55 * imp * (o.gain || 1), prio: 2, bus: N.sfx });
  if (!v) return false;
  var t = v.t, out = v.out;
  if (surf === 'grass') {
    tone(v, out, 'sine', 150 * r, 70 * r, 0.8, 0.002, 0.07 / r, t);
    noiseHit(v, out, 'lowpass', 600 * r, 0.7, 0.45, 0.001, 0.04 / r, t);
  } else if (surf === 'clay') {
    tone(v, out, 'sine', 175 * r, 90 * r, 0.6, 0.002, 0.05 / r, t);
    noiseHit(v, out, 'lowpass', 900 * r, 0.7, 0.35, 0.001, 0.03 / r, t);
    noiseHit(v, out, 'bandpass', 2600 * r, 0.8, 0.35, 0.004, (0.08 + clamp(vh, 0, 40) / 300) / r, t, 1700 * r);   // gritty slide
  } else if (surf === 'carpet') {
    noiseHit(v, out, 'lowpass', 900 * r, 0.7, 0.55, 0.001, 0.03 / r, t);
    tone(v, out, 'sine', 210 * r, 120 * r, 0.55, 0.002, 0.04 / r, t);
  } else {   // hard: sharp pock
    noiseHit(v, out, 'bandpass', 1500 * r, 3, 0.9, 0.0008, 0.02 / r, t);
    tone(v, out, 'sine', 280 * r, 170 * r, 0.5, 0.001, 0.035 / r, t);
    tone(v, out, 'sine', 1150 * r, 1100 * r, 0.12, 0.001, 0.03 / r, t);
  }
  return true;
}
function sNet(cord, o) {
  var r = o.slow || 1, imp = o.imp == null ? 0.7 : o.imp;
  var v = voice({ pos: o.pos, pan: o.pan, gain: 0.6 * imp * (o.gain || 1), prio: 3, bus: N.sfx });
  if (!v) return false;
  var t = v.t, out = v.out;
  if (cord) {
    noiseHit(v, out, 'bandpass', 3200 * r, 2, 0.9, 0.0008, 0.012 / r, t);
    tone(v, out, 'sine', 1800 * r, 1760 * r, 0.12, 0.001, 0.1 / r, t);
    rattle(v, out, 'bandpass', 1100 * r, 1.5, 0.45, 0.005, 0.25 / r, 28 * r, t + 0.005);
  } else {
    noiseHit(v, out, 'lowpass', 300 * r, 0.7, 0.8, 0.002, 0.08 / r, t);
    tone(v, out, 'sine', 95 * r, 70 * r, 0.5, 0.002, 0.08 / r, t);
    rattle(v, out, 'highpass', 2600 * r, 0.7, 0.25, 0.01, 0.3 / r, 17 * r, t + 0.01);
  }
  return true;
}
function sSqueak(o) {
  var v = voice({ pos: o.pos, pan: o.pan, gain: 0.35 * (o.gain || 1), prio: 1, bus: N.sfx });
  if (!v) return false;
  var t = v.t, f = rr(1900, 2500), hp = filt('highpass', 1200, 0.7); hp.connect(v.out);
  var o1 = tone(v, hp, 'sine', f, f * rr(1.08, 1.2), 0.35, 0.01, rr(0.08, 0.14), t);
  var lfo = osc('sine', rr(35, 55)), lg = gainN(rr(60, 120)); link(lfo, lg, o1.frequency); run(v, lfo, t, t + 0.2);
  return true;
}
function sPop(o) {
  var v = voice({ pos: o.pos, pan: o.pan, gain: 0.7 * (o.gain || 1), prio: 3, bus: N.sfx, echo: 0.2 });
  if (!v) return false;
  var t = v.t;
  tone(v, v.out, 'sine', 95, 40, 0.8, 0.002, 0.14, t);
  noiseHit(v, v.out, 'lowpass', 1500, 0.7, 0.7, 0.001, 0.1, t);
  noiseHit(v, v.out, 'highpass', 4000, 0.5, 0.2, 0.05, 1.2, t + 0.05);
  return true;
}

// ------------------------------------------------------------------ crowd
var VOW = {
  a: [800, 1200, 2500], e: [500, 1800, 2500], i: [320, 2200, 2900], o: [520, 860, 2450], u: [340, 820, 2300],
  U: [420, 1000, 2350], O: [600, 900, 2450], E: [580, 1800, 2500], h: [600, 1150, 2400], l: [380, 1000, 2600]
};
function crowdLvl(I) { return (0.25 + 0.75 * clamp(I, 0, 1)) * (0.2 + 0.8 * crowdFill()) * clamp(Math.sqrt(zoomF()), 0.7, 1.1); }
// many buzzy voices through one formant pair with a shared pitch contour
function chorus(v, o) {
  var t = (o.t != null ? o.t : v.t), dur = o.dur, V0 = o.vow[0], V1 = o.vow[1] || o.vow[0];
  var f1 = filt('bandpass', V0[0], 5), f2 = filt('bandpass', V0[1], 8), g2 = gainN(0.6), e = gainN(0);
  f1.connect(e); link(f2, g2, e); e.connect(v.out);
  f1.frequency.setValueAtTime(V0[0], t); f1.frequency.linearRampToValueAtTime(V1[0], t + dur);
  f2.frequency.setValueAtTime(V0[1], t); f2.frequency.linearRampToValueAtTime(V1[1], t + dur);
  var per = 1 / Math.sqrt(o.n);
  for (var k = 0; k < o.n; k++) {
    var base = rr(o.p[0], o.p[1]), s = osc('sawtooth', base), sg = gainN(per), t0 = t + rr(0, 0.12);
    s.detune.value = rr(-25, 25);
    s.frequency.setValueAtTime(base * o.c[0][1], t0);
    for (var c = 1; c < o.c.length; c++) s.frequency.linearRampToValueAtTime(base * o.c[c][1], t0 + dur * o.c[c][0]);
    link(s, sg); sg.connect(f1); sg.connect(f2);
    run(v, s, t0, t0 + dur + 0.05);
  }
  if (o.pulse) {   // laughter: "ha-ha-ha"
    e.gain.setValueAtTime(0, t);
    var K = o.pulse, tk;
    for (var p = 0; p < K; p++) {
      tk = t + p * rr(0.16, 0.2);
      e.gain.setTargetAtTime(o.amp * (1 - 0.6 * p / K), tk, 0.015);
      e.gain.setTargetAtTime(0, tk + 0.085, 0.03);
    }
  } else env(e.gain, t, o.amp, o.a, dur - o.a);
  return e;
}
function rApplause(I, sus, o) {
  o = o || {};
  var v = voice({ pan: 0, gain: crowdLvl(I) * 0.9, prio: 2, bus: N.crowd });
  if (!v) return false;
  var t = v.t + (o.delay || 0), a = 0.25, rel = 1.6 * (0.6 + 0.4 * I);
  sus = Math.max(0.3, sus);
  [I > 0.4 ? BUF.clapDense : null, BUF.clapSparse].forEach(function (b, k) {
    if (!b) return;
    var s = bufSrc(b, true, rr(0.94, 1.06)), g = gainN(0), amp = k ? (I > 0.4 ? 0.5 : 0.9) : 0.9 * I + 0.2;
    link(s, g, v.out);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(amp, t + a);
    g.gain.setValueAtTime(amp, t + a + sus); g.gain.exponentialRampToValueAtTime(0.0001, t + a + sus + rel);
    run(v, s, t, t + a + sus + rel + 0.05, rnd() * (b.duration - 0.1));
  });
  return true;
}
function rOoh(I) {
  var v = voice({ pan: rr(-0.2, 0.2), gain: crowdLvl(I), prio: 2, bus: N.crowd }); if (!v) return false;
  chorus(v, { n: 6, p: [120, 290], c: [[0, 0.92], [0.35, 1.12], [1, 0.8]], dur: 1.3, vow: [VOW.u, VOW.U], amp: 0.9, a: 0.18 });
  noiseHit(v, v.out, 'lowpass', 700, 0.7, 0.2, 0.15, 0.9, v.t, null, BUF.pink);
  return true;
}
function rGasp(I) {
  var v = voice({ pan: rr(-0.2, 0.2), gain: crowdLvl(I), prio: 2, bus: N.crowd }); if (!v) return false;
  noiseHit(v, v.out, 'bandpass', 1900, 0.9, 0.8, 0.04, 0.45, v.t, 1500);
  chorus(v, { n: 5, p: [200, 380], c: [[0, 1], [0.3, 1.1], [1, 0.9]], dur: 0.5, vow: [VOW.a, VOW.h], amp: 0.5, a: 0.03 });
  return true;
}
function rGroan(I) {
  var v = voice({ pan: rr(-0.2, 0.2), gain: crowdLvl(I), prio: 2, bus: N.crowd }); if (!v) return false;
  chorus(v, { n: 6, p: [90, 170], c: [[0, 1.05], [0.2, 1.08], [1, 0.72]], dur: 1.4, vow: [VOW.o, VOW.h], amp: 0.9, a: 0.2 });
  noiseHit(v, v.out, 'lowpass', 600, 0.7, 0.2, 0.2, 1.0, v.t, null, BUF.pink);
  return true;
}
function rLaugh(I) {
  var v = voice({ pan: rr(-0.2, 0.2), gain: crowdLvl(I) * 0.8, prio: 2, bus: N.crowd }); if (!v) return false;
  var k = 5 + Math.round(I * 4);
  chorus(v, { n: 3, p: [150, 290], c: [[0, 1.1], [1, 0.9]], dur: k * 0.19, vow: [VOW.a, VOW.E], amp: 0.8, pulse: k });
  chorus(v, { t: v.t + 0.09, n: 3, p: [110, 220], c: [[0, 1.05], [1, 0.92]], dur: k * 0.19, vow: [VOW.a, VOW.h], amp: 0.6, pulse: k - 1 });
  return true;
}
function whistle(v, t) {
  var f = rr(2200, 2800);
  var o = osc('sine', f), g = gainN(0); link(o, g, v.out);
  o.frequency.setValueAtTime(f * 0.8, t); o.frequency.linearRampToValueAtTime(f * 1.12, t + 0.25);
  o.frequency.linearRampToValueAtTime(f * 1.1, t + 0.6); o.frequency.exponentialRampToValueAtTime(f * 0.75, t + 0.9);
  env(g.gain, t, 0.18, 0.05, 0.85);
  run(v, o, t, t + 0.95);
}
function rCheer(I, long) {
  rApplause(I * 0.8, (long ? 5 : 1.4) + I * 2);
  var v = voice({ pan: rr(-0.15, 0.15), gain: crowdLvl(I), prio: 2, bus: N.crowd }); if (!v) return false;
  var t = v.t, dur = (long ? 3.4 : 1.8) + I * 1.2;
  noiseHit(v, v.out, 'bandpass', 900, 1, 0.5, 0.35, dur, t, null, BUF.pink);
  noiseHit(v, v.out, 'bandpass', 2300, 1.4, 0.3, 0.3, dur * 0.8, t, null, BUF.pink);
  chorus(v, { n: 7, p: [160, 420], c: [[0, 0.9], [0.25, 1.25], [0.7, 1.18], [1, 0.95]], dur: dur, vow: [VOW.a, VOW.E], amp: 0.8, a: 0.3 });
  var w = I > 0.6 ? (long ? 3 : 1 + (chance(0.5) ? 1 : 0)) : 0;
  for (var k = 0; k < w; k++) whistle(v, t + rr(0.2, dur * 0.6));
  return true;
}
function rHush(I) {
  S.boost = 0; last.hushT = now();
  if (I < 0.3) return true;
  var v = voice({ pan: rr(-0.3, 0.3), gain: crowdLvl(I) * 0.6, prio: 1, bus: N.crowd }); if (!v) return false;
  noiseHit(v, v.out, 'highpass', 3600, 0.7, 0.3, 0.2, 0.9, v.t);
  return true;
}
function rClapRhythm(I) {   // slow handclap that speeds up while a challenge is reviewed
  var v = voice({ pan: 0, gain: crowdLvl(I), prio: 2, bus: N.crowd }); if (!v) return false;
  var t = v.t, gap = 0.55;
  for (var k = 0; k < 12 && t < v.t + 4; k++) {
    noiseHit(v, v.out, 'bandpass', rr(1000, 1250), 0.8, 0.7 * (0.6 + 0.4 * k / 12), 0.003, 0.07, t, null, BUF.pink);
    t += gap; gap = Math.max(0.2, gap * 0.88);
  }
  return true;
}
function react(kind, I) {
  I = clamp(I == null ? 0.6 : +I || 0, 0, 1);
  switch (kind) {
    case 'ooh': return rOoh(I);
    case 'gasp': return rGasp(I);
    case 'groan': return rGroan(I);
    case 'laugh': return rLaugh(I);
    case 'applause': return rApplause(I, (fast() ? 0.6 : 1.2) + I * (fast() ? 1 : 2.6));
    case 'cheer': return rCheer(I, false);
    case 'hush': return rHush(I);
    case 'murmur': S.boost = Math.max(S.boost, 0.6 * I); return true;
    case 'ovation': return ovation();
    case 'clap': return rClapRhythm(I);
  }
  return false;
}
function ovation() {
  S.boost = 1;
  rApplause(1, fast() ? 3 : 8);
  return rCheer(1, true);
}

// ------------------------------------------------------------------ voices: umpire, announcer, calls
var CONS = { s: [5500, 1.5, 0.5], t: [3000, 0.8, 0.6], f: [2500, 0.4, 0.35], h: [1500, 0.5, 0.2] };
var NUMW = { '15': 'fif teen', '30': 'thir ty', '40': 'for ty', '0': 'ze ro', '1': 'one', '2': 'two', '3': 'three', '4': 'four',
  '5': 'five', '6': 'six', '7': 'se ven', '8': 'eight', '9': 'nine', '10': 'ten', '11': 'e le ven', '12': 'twelve' };
var CALLS = {
  out: [{ v: 'a', d: 0.11, p: 1.06, a: 1 }, { v: 'U', d: 0.17, p: 0.9, a: 0.9, tc: 0.06 }, { stop: 't' }],
  fault: [{ n: 'f', nd: 0.09, na: 0.6, v: 'O', d: 0.17, p: 1.05, a: 1 }, { v: 'l', d: 0.06, p: 0.95, a: 0.7 }, { stop: 't' }],
  let: [{ v: 'l', d: 0.05, p: 1, a: 0.6 }, { v: 'E', d: 0.15, p: 1, a: 1 }, { stop: 't' }],
  footfault: [{ n: 'f', nd: 0.07, na: 0.5, v: 'U', d: 0.1, p: 1, a: 0.9 }, { stop: 't' }, { pause: 0.07 },
    { n: 'f', nd: 0.08, na: 0.6, v: 'O', d: 0.17, p: 1.08, a: 1 }, { v: 'l', d: 0.06, p: 0.95, a: 0.7 }, { stop: 't' }]
};
var CALL_PITCH = { out: 215, fault: 200, let: 175, footfault: 195 };
function consClass(ch) {
  if (/[sczx]/.test(ch)) return 's';
  if (/[tdkpbgq]/.test(ch)) return 't';
  if (/[fv]/.test(ch)) return 'f';
  if (ch === 'h') return 'h';
  return null;
}
// text → syllable segments whose vowels follow the letters of the text
function textSegs(text, maxSyl) {
  var words = String(text || '').replace(/[–—]/g, ' - ').replace(/(\d)-(\d)/g, '$1 - $2').split(/\s+/), segs = [], n = 0;
  for (var wi = 0; wi < words.length && n < maxSyl; wi++) {
    var w = words[wi];
    if (w === '-') { segs.push({ pause: 0.12 }); continue; }
    var punct = /[,.!?;:]$/.test(w), s = w.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!s) continue;
    if (/^\d+$/.test(s)) s = NUMW[s] || s.split('').map(function (d) { return NUMW[d]; }).join(' ');
    var parts = s.split(' ');
    for (var pi = 0; pi < parts.length && n < maxSyl; pi++) {
      var pw = parts[pi], ns = Math.max(1, Math.round(pw.length / 3)), cs = Math.ceil(pw.length / ns);
      for (var k = 0; k < ns && n < maxSyl; k++) {
        var ch = pw.substr(k * cs, cs), m = /[aeiouy]/.exec(ch), vw = m ? (m[0] === 'y' ? 'i' : m[0]) : 'h';
        var stress = k === 0 && pi === 0;
        segs.push({ v: vw, d: rr(0.12, 0.18) * (stress ? 1.1 : 1), p: stress ? 1.06 : 1, a: stress ? 1 : 0.85, n: consClass(ch.charAt(0)), na: 0.3, nd: 0.05 });
        n++;
      }
    }
    segs.push({ pause: punct ? 0.16 : 0.035 });
  }
  var vi = 0, vt = segs.filter(function (q) { return q.v; }).length;
  segs.forEach(function (q) { if (!q.v) return; q.p *= 1.1 - 0.22 * vi / Math.max(1, vt); vi++; if (vi === vt) { q.p *= 0.9; q.d *= 1.25; } });
  return segs;
}
// Formant "voice": buzzy source → three vowel formant band-passes, plus a noise channel for consonants.
// o: {pitch, pos, pan, gain, bus, t, shout, fs (formant scale), slow}  → end time or 0
function utter(segs, o) {
  if (!segs.length) return 0;
  var v = voice({ pos: o.pos, pan: o.pan, gain: o.gain || 1, prio: 4, bus: o.bus || N.voice });
  if (!v) return 0;
  var t = Math.max(v.t, o.t || 0), r = o.slow || 1, fs = (o.fs || 1) * r, pitch = o.pitch * r;
  var src = osc('sawtooth', pitch), pre = filt('lowpass', o.shout ? 4200 : 3200, 0.7);
  var F = [filt('bandpass', 600, 7), filt('bandpass', 1200, 11), filt('bandpass', 2500, 14)];
  var FG = o.shout ? [1, 0.7, 0.35] : [1, 0.55, 0.22], sum = gainN(o.shout ? 3.2 : 2.4), hp = filt('highpass', 230, 0.7), e = gainN(0);
  link(src, pre);
  F.forEach(function (f, i) { pre.connect(f); var g = gainN(FG[i]); link(f, g, sum); });
  link(sum, hp, e, v.out);
  var ns = bufSrc(BUF.white, true), nf = filt('bandpass', 3000, 0.8), ng = gainN(0);
  link(ns, nf, ng, v.out);
  e.gain.setValueAtTime(0, t); ng.gain.setValueAtTime(0, t);
  var tt = t, atk = o.shout ? 0.008 : 0.015;
  segs.forEach(function (q) {
    if (q.pause) { e.gain.setTargetAtTime(0, tt, 0.02); tt += q.pause / r; return; }
    if (q.stop) {   // released stop burst ('t')
      var c0 = CONS.t;
      nf.frequency.setValueAtTime(3500 * r, tt + 0.03); nf.Q.setValueAtTime(c0[1], tt + 0.03);
      ng.gain.setTargetAtTime(c0[2] * (o.shout ? 0.9 : 0.5), tt + 0.03, 0.002); ng.gain.setTargetAtTime(0, tt + 0.055, 0.008);
      tt += 0.07 / r; return;
    }
    if (q.n) {
      var c = CONS[q.n];
      nf.frequency.setValueAtTime(c[0] * r, tt); nf.Q.setValueAtTime(c[1], tt);
      ng.gain.setTargetAtTime(c[2] * (q.na || 0.3) * 2, tt, 0.006); ng.gain.setTargetAtTime(0, tt + (q.nd || 0.05) / r, 0.01);
      if (q.n !== 'h') tt += (q.nd || 0.05) * 0.8 / r;
    }
    var V = VOW[q.v] || VOW.h, tc = q.tc || 0.02;
    for (var i = 0; i < 3; i++) F[i].frequency.setTargetAtTime(clamp(V[i] * fs, 50, 12000), tt, tc);
    src.frequency.setTargetAtTime(clamp(pitch * (q.p || 1) * rr(0.98, 1.02), 40, 2000), tt, 0.03);
    e.gain.setTargetAtTime(q.a || 1, tt, atk);
    e.gain.setTargetAtTime(0, tt + q.d * 0.8 / r, 0.03);
    tt += q.d / r;
  });
  var end = tt + 0.25;
  run(v, src, t, end); run(v, ns, t, end, rnd() * 1.5);
  return end;
}
function chime(notes, t, gain) {
  var v = voice({ pan: -0.1, gain: gain || 0.5, prio: 4, bus: N.voice }); if (!v) return 0;
  t = Math.max(v.t, t || 0);
  notes.forEach(function (f, k) {
    var tk = t + k * 0.38;
    [[1, 1], [2, 0.35], [3.01, 0.12], [4.2, 0.05]].forEach(function (p) { tone(v, v.out, 'sine', f * p[0], 0, 0.5 * p[1], 0.004, 1.3 / p[0], tk); });
  });
  return t + (notes.length - 1) * 0.38 + 0.4;
}
function umpirePos() { var u = SC.layout && SC.layout.UMPIRE; return u ? { x: u.x, y: 2.3, z: u.z } : { x: -7.6, y: 2.3, z: 0 }; }
function speak(who, text, kind) {
  var t = Math.max(now(), S.voiceEnd + 0.1);
  if (t - now() > 3) return false;          // backlog: drop rather than pile up
  var maxSyl = fast() ? 3 : 16, end;
  if (who === 'announcer') {
    if (kind === 'intro' || kind === 'info' || kind === 'toss') t = chime([523, 659, 784], t, 0.4) + 0.15;
    end = utter(textSegs(text, maxSyl + 4), { pitch: 108, pan: 0, gain: 0.85, t: t, fs: 0.95 });
  } else {
    t = chime([659, 523], t, 0.45) + 0.12;
    end = utter(textSegs(text, maxSyl), { pitch: 135, pos: umpirePos(), gain: 0.8, t: t, fs: 1.05 });
  }
  if (end) S.voiceEnd = end;
  return !!end;
}
function lineCall(kind, o) {
  var segs = CALLS[kind]; if (!segs) return false;
  o = o || {};
  var sp = o.pos ? screenPan(o.pos).pan * 0.5 : (o.pan || 0);
  return !!utter(segs, { pitch: CALL_PITCH[kind] * rr(0.97, 1.03), pan: sp, gain: 1.1 * (o.gain || 1), shout: true, fs: 1.08, slow: o.slow });
}

// ------------------------------------------------------------------ ambience one-shots
function seaPoint() { return { x: rr(-80, 80), y: rr(-12, 8), z: rr(45, 95) }; }
function gull(o) {
  o = o || {};
  var distant = !!o.distant;
  var v = voice({ pos: o.pos || seaPoint(), gain: (distant ? 0.25 : 0.55) * (o.gain || 1), minGain: 0.25, prio: 1, bus: N.outdoor, echo: distant ? 0.35 : 0.12 });
  if (!v) return false;
  var bp = filt('bandpass', distant ? 1300 : 1600, 1.2); bp.connect(v.out);
  var calls = 2 + Math.floor(rnd() * 3), t = v.t, base = rr(0.9, 1.15);
  for (var k = 0; k < calls; k++) {
    var c = osc('triangle', 1050 * base), g = gainN(0), m = osc('sine', 230 * base), mg = gainN(260 * base);
    link(m, mg, c.frequency); link(c, g, bp);
    c.frequency.setValueAtTime(1050 * base, t); c.frequency.exponentialRampToValueAtTime(1750 * base, t + 0.05); c.frequency.exponentialRampToValueAtTime(900 * base, t + 0.32);
    m.frequency.setValueAtTime(230 * base, t); m.frequency.linearRampToValueAtTime(140 * base, t + 0.32);
    env(g.gain, t, 0.5 * (k === 0 ? 1 : rr(0.6, 0.9)), 0.02, 0.32);
    run(v, c, t, t + 0.38); run(v, m, t, t + 0.38);
    t += rr(0.28, 0.42);
  }
  return true;
}
function bell(o) {
  o = o || {};
  var pier = SC.layout && SC.layout.PIER, pos = o.pos || (pier ? { x: (pier.x0 + pier.x1) / 2, y: pier.y, z: pier.z1 } : { x: 40, y: -19, z: 92 });
  var v = voice({ pos: pos, gain: 0.3 * (o.gain || 1), minGain: 0.2, prio: 1, bus: N.outdoor, echo: 0.3 });
  if (!v) return false;
  var strokes = chance(0.5) ? 2 : 1;
  for (var s = 0; s < strokes; s++) {
    var t = v.t + s * 1.6;
    [[1, 1], [2, 0.6], [2.76, 0.4], [5.4, 0.25], [8.9, 0.1]].forEach(function (p) { tone(v, v.out, 'sine', 420 * p[0], 0, 0.3 * p[1], 0.003, 4 / Math.sqrt(p[0]), t); });
  }
  return true;
}
function ferryPos() {
  var f = SC.venue && SC.venue.ferry;
  if (f && f.pos && isFinite(f.pos.x)) return f.pos;
  var F = SC.layout && SC.layout.FERRY;
  return F ? F.berth : { x: 46.5, y: -22, z: 86 };
}
function horn(blasts, o) {
  o = o || {};
  var v = voice({ pos: o.pos || ferryPos(), gain: 0.75 * (o.gain || 1), minGain: 0.3, prio: 3, bus: N.outdoor, echo: 0.4 });
  if (!v) return false;
  var lp = filt('lowpass', 650, 1.5), e = gainN(0); link(lp, e, v.out);
  var t = v.t, blen = blasts > 1 ? 0.9 : 2.3, tend = t + blasts * (blen + 0.55);
  [92, 138.5, 184.8].forEach(function (f, k) { var s = osc('sawtooth', f); s.detune.value = (k - 1) * 6; link(s, lp); run(v, s, t, tend); });
  e.gain.setValueAtTime(0, t);
  for (var b = 0; b < blasts; b++) {
    var tb = t + b * (blen + 0.55);
    e.gain.setTargetAtTime(0.5, tb, 0.06);
    e.gain.setTargetAtTime(0, tb + blen, 0.12);
  }
  return true;
}

// ------------------------------------------------------------------ continuous layers (≈10 Hz)
var PHASE_LVL = { idle: 0.25, arrival: 0.55, walkon: 0.8, toss: 0.45, warmup: 0.5, play: 0.5, changeover: 0.65,
  setbreak: 0.7, rain: 0.35, challenge: 0.65, ceremony: 0.75, done: 0.5 };
function tickParams(t) {
  var p = paused(), ind = indoor(), fill = crowdFill(), n = N;
  smooth(n.amb.gain, p ? 0.35 : 0.6, 0.4);
  smooth(n.crowd.gain, p ? 0.35 : 0.7, 0.4);
  smooth(n.outLP.frequency, ind ? 650 : 16000, 0.5);
  smooth(n.outdoor.gain, ind ? 0.35 : 1, 0.5);
  smooth(n.sfxTone.frequency, S.replay ? 2600 : 18000, 0.15);
  // crowd bed + babble: quiet during points, back up between them
  if (S.inPoint && t - S.pointT > 30) S.inPoint = false;   // safety if point:end was missed
  var base = PHASE_LVL[S.phase] == null ? 0.45 : PHASE_LVL[S.phase];
  var hushed = t - (last.hushT || -99) < 2.5;
  var hush = S.inPoint ? (S.rally ? 0.12 : 0.3) : (hushed ? 0.4 : 1);
  var bed = clamp(base * hush + S.boost * 0.6, 0, 1.3) * (0.15 + 0.85 * fill);
  smooth(n.bed.gain, bed * 0.32, S.inPoint ? 0.25 : 0.9);
  S.talk = S.inPoint ? 0 : base * fill * (hushed ? 0.3 : 1);
  // wind with gust swells
  var w = (SC.weather && SC.weather.windNow && SC.weather.windNow.speed) || 0;
  var gusty = 0.6 + 0.4 * noise1(t * 0.23);
  var wg = ind ? 0 : Math.pow(clamp(w / 14, 0, 1), 1.4) * 0.45 * gusty + S.gust * 0.3;
  smooth(n.windG.gain, wg, 0.4);
  smooth(n.windF.frequency, 260 + w * 40 + S.gust * 500 + 120 * noise1(t * 0.5 + 9), 0.4);
  // rain + patter on umbrellas
  var rain = clamp((SC.weather && SC.weather.rain) || 0, 0, 1);
  smooth(n.rainG.gain, rain * 0.32, 0.8);
  smooth(n.patG.gain, ind ? 0 : rain * 0.22 * fill, 0.8);
  // floodlight hum at night (or under the roof)
  var LI = SC.lighting || {}, flood = LI.flood || 0, night = LI.night || 0;
  smooth(n.humG.gain, flood * (ind ? 0.9 : night) * 0.018 * zoomF(), 0.5);
  // covers rolling
  smooth(n.covG.gain, SC.weather && SC.weather.covers && SC.weather.covers.moving ? 0.25 : 0, 0.3);
  // waves: pan toward the sea, louder when zoomed out over the diorama
  var zoom = (SC.cam && SC.cam.zoom) || 60;
  smooth(n.wLvl.gain, 0.25 + 0.45 * clamp((zoom - 30) / 170, 0, 1), 0.6);
  if (n.wPan) smooth(n.wPan.pan, screenPan({ x: 0, y: -21, z: 70 }).pan * 0.8, 0.3);
}
function scheduleWave(t) {
  if (t < S.waveNext - 0.1) return;
  var t0 = Math.max(t, S.waveNext), T = rr(6, 10), n = N;
  var build = t0 + 0.55 * T, crash = t0 + 0.62 * T, end = t0 + T;
  n.wG.gain.setValueAtTime(0.18, t0); n.wG.gain.linearRampToValueAtTime(0.35, build);
  n.wG.gain.linearRampToValueAtTime(rr(0.8, 1), crash); n.wG.gain.exponentialRampToValueAtTime(0.18, end);
  n.wLp.frequency.setValueAtTime(380, t0); n.wLp.frequency.linearRampToValueAtTime(700, build);
  n.wLp.frequency.linearRampToValueAtTime(rr(1300, 1700), crash); n.wLp.frequency.exponentialRampToValueAtTime(380, end);
  n.fG.gain.setValueAtTime(0.0001, t0); n.fG.gain.setValueAtTime(0.0001, build);
  n.fG.gain.linearRampToValueAtTime(rr(0.12, 0.2), crash + 0.15); n.fG.gain.exponentialRampToValueAtTime(0.0001, end);
  S.waveNext = end;
}
function scheduleTalkers(t) {
  var lvl = S.talk || 0;
  S.talkers.forEach(function (k) {
    if (k.next < t) k.next = t;
    if (k.next > t + 0.15) return;
    if (lvl < 0.03) { k.next = t + 0.3; return; }
    var t0 = k.next, d = rr(0.09, 0.22), V = VOW[rs.pick(['a', 'e', 'i', 'o', 'u', 'h'])];
    k.f1.frequency.setTargetAtTime(V[0], t0, 0.02); k.f2.frequency.setTargetAtTime(V[1], t0, 0.02);
    k.o.frequency.setTargetAtTime(k.base * rr(0.9, 1.15), t0, 0.04);
    k.g.gain.setTargetAtTime(lvl * rr(0.4, 1) * 0.22, t0, 0.02); k.g.gain.setTargetAtTime(0, t0 + d, 0.03);
    k.next = t0 + d + (chance(0.22) ? rr(0.3, 1.4) : rr(0.02, 0.08));
  });
}
function scheduleAmbience(t) {
  var night = (SC.lighting && SC.lighting.night) || 0, ind = indoor();
  if (t >= S.gullNext) {
    if (!paused() || chance(0.5)) gull({ distant: chance(0.5) || ind });
    S.gullNext = t + rr(5, 16) * (night > 0.5 ? 4 : 1) * (ind ? 3 : 1);
  }
  if (t >= S.bellNext) { bell(); S.bellNext = t + rr(40, 110); }
}
function checkSqueaks(dt) {
  var surf = surfaceNow();
  if (!(dt > 0) || fast() || (surf !== 'hard' && surf !== 'carpet')) { S.prevVel = [null, null]; return; }
  var pl = SC.state.view && SC.state.view.players;
  if (!pl) return;
  var t = now();
  for (var i = 0; i < 2; i++) {
    var p = pl[i]; if (!p || !p.vel) continue;
    var pv = S.prevVel[i], vx = p.vel.x || 0, vz = p.vel.z || 0;
    S.prevVel[i] = { x: vx, z: vz };
    if (!pv || p.driver !== 'rally') continue;
    var sp0 = Math.sqrt(pv.x * pv.x + pv.z * pv.z), dv = Math.sqrt((vx - pv.x) * (vx - pv.x) + (vz - pv.z) * (vz - pv.z)) / dt;
    if (sp0 > 3.5 && dv > 18 && t - S.squeakT[i] > 0.5) { S.squeakT[i] = t; sSqueak({ pos: p.pos }); }
  }
}

// ------------------------------------------------------------------ bus reactions
function onHit(e) {
  if (!live() || !gate('hit', 0.03, 0.07)) return;
  var type = hitType(e), sp = +e.speed || 25;
  var loud = clamp(0.25 + sp / 45, 0.2, 1.4) * (type === 'drop' ? 0.6 : 1);
  var mis = !e.replay && (type === 'drive' || type === 'topspin' || type === 'slice' || type === 'volley') && chance(0.025);
  sHit(type, { pos: e.pos, loud: loud, slow: e.replay ? 0.72 : 1, mishit: mis });
  if (e.kind === 'serve' || e.stroke === 'serve') S.rally = true;
}
function onBounce(e) {
  if (!live()) return;
  var vel = e.vel || { x: 0, y: -(+e.speed || 5) * 0.4, z: 0 };
  var vy = Math.abs(vel.y || 0), vh = Math.sqrt((vel.x || 0) * (vel.x || 0) + (vel.z || 0) * (vel.z || 0));
  if (vy < 0.5) return;                                     // rolling dribble
  if (fast() && (e.call == null || chance(0.4))) return;      // thin out at high speed
  if (!gate('bounce', 0.02, 0.1)) return;
  sBounce(e.surface || surfaceNow(), { pos: e.pos, imp: clamp(vy / 9, 0.12, 1.1), vh: vh, slow: e.replay ? 0.72 : 1 });
}
function onNet(e) {
  if (!live() || !gate('net', 0.05, 0.1)) return;
  sNet(!!e.cord, { pos: e.pos, imp: clamp((+e.speed || 20) / 30, 0.3, 1.1), slow: e.replay ? 0.72 : 1 });
}
function onCall(e) {
  if (!live()) return;
  if (!gate('call', 0.25, 0.6)) return;
  if (e.kind === 'let') last.letCall = now();
  lineCall(e.kind, { pos: e.pos, slow: e.replay ? 0.85 : 1 });
}
function onLet() {
  if (!live() || now() - (last.letCall == null ? -99 : last.letCall) < 0.8) return;
  last.letCall = now();
  lineCall('let', {});
}
function onRoutine(e) {
  if (!live()) return;
  if (e.phase === 'bounce' && !fast()) {
    var p = SC.state.live.players[e.slot];
    if (p && gate('routine', 0.15)) sBounce(surfaceNow(), { pos: { x: p.pos.x + 0.3, y: 0, z: p.pos.z }, imp: 0.3 });
  } else if (e.phase === 'toss') { last.hushT = now(); }
}
function onReact(e) {
  if (!live()) return;
  var k = e.kind;
  if (!gate('crowd:' + k, 0.3, 1) || (fast() && !gate('crowd', 0, 0.6))) return;
  react(k, e.intensity);
}
function onAnnounce(e) {
  if (!live() || e.replay || !gate('announce', 0.2, 1.2)) return;
  speak(e.who === 'announcer' ? 'announcer' : 'umpire', e.text || '', e.kind);
}
function subscribe() {
  var on = SC.bus.on;
  on('ball:hit', onHit);
  on('ball:bounce', onBounce);
  on('ball:net', onNet);
  on('call', onCall);
  on('point:let', onLet);
  on('serve:routine', onRoutine);
  on('serve:struck', function (e) { S.serveKind = e.kind || 'flat'; });
  on('point:start', function () { S.inPoint = true; S.rally = false; S.pointT = actx ? now() : 0; });
  on('point:end', function (e) { if (e && e.replay) return; S.inPoint = false; S.rally = false; });
  on('crowd:react', onReact);
  on('announce', onAnnounce);
  on('caption', function (e) {
    if (!live() || S.phase !== 'ceremony' || !e || !e.text || !gate('caption', 1)) return;
    utter(textSegs(e.text, fast() ? 3 : 12), { pitch: 120, pan: 0, gain: 0.6, t: Math.max(now(), S.voiceEnd + 0.1), fs: 1 });
  });
  on('match:phase', function (e) { S.phase = e.phase || 'idle'; if (S.phase !== 'play') { S.inPoint = false; S.rally = false; } });
  on('match:new', function (e) { S.phase = (e.match && e.match.phase) || 'idle'; });
  on('match:end', function (e) { if (e && e.replay) return; if (live()) ovation(); });
  on('challenge:request', function () { if (live() && gate('challenge', 2)) rClapRhythm(0.7); });
  on('ceremony:step', function (e) { if (live() && e.step === 'streamers') { sPop({ pan: -0.3 }); sPop({ pan: 0.3 }); } });
  on('ferry:docked', function () { if (live() && gate('horn', 3)) horn(1); });
  on('ferry:depart', function () { if (live() && gate('horn', 3)) horn(2); });
  on('wind:gust', function (e) { S.gust = clamp(((e && e.speed) || 8) / 15, 0, 1); });
  on('violation', function () { S.boost = Math.max(S.boost, 0.4); });
  on('replay:start', function () { S.replay = true; });
  on('replay:end', function () { S.replay = false; });
  on('setting:changed', function (e) {
    if (e.key === 'volume' && actx && N && AU.enabled) smooth(N.master.gain, volume() * 0.9, 0.05);
    else if (e.key === 'sound' && !!e.value !== AU.enabled) AU.enable(!!e.value);
  });
}

// ------------------------------------------------------------------ public API
AU.supported = function () { return !!ctor(); };
AU.enable = function (on) {
  on = !!on;
  if (on) {
    try {
      if (!actx) { var C = ctor(); if (C) { actx = new C(); build(); } }
      if (actx) {
        if (actx.state === 'suspended' && actx.resume) { var pr = actx.resume(); if (pr && pr.catch) pr.catch(function () {}); }
        var t = now(); N.master.gain.cancelScheduledValues(t); N.master.gain.setTargetAtTime(volume() * 0.9, t, 0.15);
      }
    } catch (err) {
      console.warn('[audio] WebAudio unavailable:', err && err.message);
      actx = null; N = null;
    }
    AU.enabled = !!(actx && N);
  } else {
    AU.enabled = false;
    if (actx && N) {
      try {
        var t2 = now(); N.master.gain.cancelScheduledValues(t2); N.master.gain.setTargetAtTime(0, t2, 0.02);
        var c = actx;
        var stop = function () { if (!AU.enabled && c.state === 'running' && c.suspend) { var p2 = c.suspend(); if (p2 && p2.catch) p2.catch(function () {}); } };
        if (typeof setTimeout === 'function') setTimeout(stop, 120); else stop();
      } catch (err) { /* ignore */ }
    }
  }
  if (SC.settings.get('sound') !== AU.enabled) SC.settings.set('sound', AU.enabled);
  SC.bus.emit('audio:toggle', { on: AU.enabled });
  return AU.enabled;
};
AU.say = function (who, text) {
  if (!AU.enabled || !actx || !N) return false;
  who = String(who || 'umpire');
  var s = String(text == null ? '' : text);
  if (who === 'chime') return !!chime([659, 523], now(), 0.45);
  if (who === 'crowd') return react(s, 0.7);
  if (who === 'line' || who === 'call') {
    var k = s.toLowerCase().replace(/[^a-z]/g, '');
    if (CALLS[k]) return lineCall(k, {});
    return !!utter(textSegs(s, 4), { pitch: 205, pan: 0, gain: 1.1, shout: true, fs: 1.08 });
  }
  return speak(who === 'announcer' ? 'announcer' : 'umpire', s, 'info');
};
AU.play = function (name, opts) {
  if (!AU.enabled || !actx || !N) return false;
  var o = opts || {}, I = o.intensity == null ? 0.7 : o.intensity, slow = o.slow ? (o.slow === true ? 0.72 : o.slow) : 1;
  switch (name) {
    case 'hit': return sHit(o.type || hitType({ stroke: o.stroke, kind: o.kind, spin: o.spin }), { pos: o.pos, pan: o.pan, gain: o.gain, slow: slow, mishit: !!o.mishit, loud: clamp(0.25 + (o.speed || 25) / 45, 0.2, 1.4) });
    case 'serve': return sHit(o.kind === 'kick' ? 'kick' : (o.kind === 'slice' ? 'sliceServe' : 'flat'), { pos: o.pos, pan: o.pan, gain: o.gain, slow: slow, loud: clamp(0.25 + (o.speed || 50) / 45, 0.2, 1.4) });
    case 'bounce': return sBounce(o.surface || surfaceNow(), { pos: o.pos, pan: o.pan, gain: o.gain, slow: slow, imp: I });
    case 'net': return sNet(false, { pos: o.pos, pan: o.pan, gain: o.gain, slow: slow, imp: I });
    case 'cord': return sNet(true, { pos: o.pos, pan: o.pan, gain: o.gain, slow: slow, imp: I });
    case 'squeak': return sSqueak(o);
    case 'pop': return sPop(o);
    case 'out': case 'fault': case 'let': case 'footfault': return lineCall(name, { pos: o.pos, pan: o.pan, gain: o.gain, slow: slow });
    case 'chime': return !!chime(o.notes || [659, 523], now(), o.gain || 0.45);
    case 'gull': return gull(o);
    case 'bell': return bell(o);
    case 'horn': return horn(o.blasts || 1, o);
  }
  return react(name, I);
};
AU.stats = function () {
  return { voices: voices.length, created: S.created, dropped: S.dropped, peak: S.peak, state: actx ? actx.state : 'none', enabled: AU.enabled };
};

// ------------------------------------------------------------------ lifecycle
AU.init = function () { subscribe(); };
AU.update = function (dt, info) {
  if (!AU.enabled || !actx || !N) return;
  var t = now();
  var rdt = (info && info.realDt) || 0;
  updateView();
  prune(t);
  S.boost *= Math.exp(-rdt * 0.5);
  S.gust *= Math.exp(-rdt * 0.6);
  S.tick += rdt;
  if (S.tick >= 0.1) { S.tick = 0; tickParams(t); }
  scheduleWave(t);
  scheduleTalkers(t);
  scheduleAmbience(t);
  if (!paused()) checkSqueaks(dt);
};
