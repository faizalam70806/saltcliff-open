// weather.js — coastal wind, passing showers, court covers and pooled particle effects.
// Writes: SC.weather   (headless, update order 30)
//
// Headless part (init/step/wind/set/pullCovers): no THREE, no DOM. Visual part (initVisual/update):
// one Points cloud for every particle effect, one LineSegments for rain streaks, the covers tarp
// (sheet + roll) and the coin-toss coin.
//
// API (ARCHITECTURE.md §13 plus additions marked +):
//   mode 'clear'|'breezy'|'showers', raining, rain 0..1, indoor, overcast (+), windNow {x, z, speed, dir,
//   gust 0..1 (+), court (+, speed at court level), cx/cz (+, court-level vector)} — dir = yaw the wind
//   blows TOWARD (yaw convention of §2: forward = (sin dir, 0, cos dir)).
//   wind(pos, t, out?) → {x,y,z} m/s — pure function of seed, mode and t (and pos); `out` (+) is reused if given.
//   set(mode), pullCovers(on) → Task, covers {progress, moving, edgeZ (+, z of the roll)},
//   shower(on, {intensity, duration}) (+, forces a shower in showers mode; never in sim), step(dt, t) (+),
//   shelter(pos) (+, 0..1.2 wind factor at a point), fx.chalk/puff/splash/streamers/confetti/sparkle/divot,
//   fx.coin(pos) → Task (result 'heads'|'tails').

var WE = SC.module('weather', { headless: true, order: 30 });
var WU = SC.util;

// ------------------------------------------------------------------ state
WE.MODES = {
  //          mean open-air speed, gust amplitude, slow veer (rad), overcast floor
  clear:   { mean: 0.95, gust: 1.1, veer: 0.9, overcast: 0 },
  breezy:  { mean: 4.0, gust: 4.9, veer: 0.4, overcast: 0.08 },
  showers: { mean: 2.8, gust: 3.6, veer: 0.5, overcast: 0.3 }
};
WE.BASE_YAW = Math.PI - 0.39;   // blowing toward NNE, i.e. from the SSW (onshore, from the sea)
WE.mode = 'breezy'; WE.raining = false; WE.rain = 0; WE.indoor = false; WE.overcast = 0;
WE.covers = { progress: 0, moving: false, edgeZ: SC.layout.COVERS.rollZ };
WE.windNow = { x: 0, z: 0, speed: 0, dir: WE.BASE_YAW, gust: 0, court: 0, cx: 0, cz: 0 };
WE.currentShower = null;              // current shower {intensity, end} (read-only for others)

var wSeed = { str: null, s: [] };
var blend = { from: null, at: -1e9 };     // mode change cross-fade (sim time)
var sched = { next: null, end: 0, intensity: 0 };
var gustTrack = { p1: 0, p2: 0, last: -1e9 };
var simT = 0, lastOvercast = -1, surfaceIndoor = false;
var NO_RAIN_PHASES = { ceremony: 1, done: 1, toss: 1, challenge: 1, walkon: 1 };

function isSim() { return !!(SC.config.sim || SC.config.headless); }
function ensureSeed() {
  if (wSeed.str === SC.rng.seed) return;
  wSeed.str = SC.rng.seed;
  var base = SC.rng.hash('weather:' + SC.rng.seed);
  for (var i = 0; i < 8; i++) wSeed.s[i] = SC.rng.hash(base + ':' + i) | 0;
}
// integer hash -> [0,1)
function hash1(i, s) {
  var x = Math.imul(i ^ s, 0x27d4eb2d);
  x ^= x >>> 15; x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
// smooth 1D value noise in [0,1)
function vnoise(t, s) {
  var i = Math.floor(t), f = t - i, u = f * f * f * (f * (f * 6 - 15) + 10);
  var a = hash1(i | 0, s), b = hash1((i + 1) | 0, s);
  return a + (b - a) * u;
}
function smooth(a, b, v) { return WU.smoothstep(a, b, v); }

// Wind factor at a point: the horseshoe shelters the court (least at the open south end), the
// cliff top and the beach are exposed. Returns the speed factor; *eddy gets the bowl weight.
var shelterOut = { factor: 1, bowl: 0, lift: 0 };
function shelterAt(x, y, z) {
  var ax = x < 0 ? -x : x;
  var bowl = (1 - smooth(10, 17, ax)) * smooth(-31, -22, z) * (1 - smooth(14, 24, z)) * (1 - smooth(6, 16, y));
  var south = smooth(-16, 16, z);
  var f = 1 - bowl * (0.52 - 0.22 * south);
  var exposed = smooth(30, 48, z) * 0.15 + (y < -10 ? 0.1 : 0);
  f *= 1 + exposed;
  shelterOut.factor = f; shelterOut.bowl = bowl;
  shelterOut.lift = smooth(42, 50, z) * (1 - smooth(54, 60, z)) * (y > -21 ? 1 : 0);   // updraft on the cliff face
  return shelterOut;
}
WE.shelter = function (pos) { pos = pos || {}; return shelterAt(pos.x || 0, pos.y || 0, pos.z || 0).factor; };

var parOut = { mean: 0, gust: 0, veer: 0 };
function paramsAt(t) {
  var p = WE.MODES[WE.mode] || WE.MODES.clear;
  var k = (blend.from && t >= blend.at) ? smooth(blend.at, blend.at + 6, t) : 1;
  if (k >= 1) { parOut.mean = p.mean; parOut.gust = p.gust; parOut.veer = p.veer; return parOut; }
  var q = blend.from;
  parOut.mean = q.mean + (p.mean - q.mean) * k; parOut.gust = q.gust + (p.gust - q.gust) * k; parOut.veer = q.veer + (p.veer - q.veer) * k;
  return parOut;
}

// The wind field. Deterministic in (seed, mode, t, pos).
var gustLast = 0;
function windField(x, y, z, t, out) {
  if (WE.indoor) { out.x = 0; out.y = 0; out.z = 0; gustLast = 0; return out; }
  ensureSeed();
  var s = wSeed.s, p = paramsAt(t);
  var bx = Math.sin(WE.BASE_YAW), bz = Math.cos(WE.BASE_YAW);
  // gusts travel downwind: a point further downwind feels the same gust a little later
  var tc = t - (x * bx + z * bz) / Math.max(2, p.mean * 1.2);
  var slow = vnoise(tc / 45, s[0]);
  var g = vnoise(tc / 6.5, s[1]) * 0.65 + vnoise(tc / 2.2, s[2]) * 0.35;
  var gs = g > 0.5 ? (g - 0.5) * 2 : 0;
  gs = gs * Math.sqrt(gs);
  gustLast = gs;
  var speed = p.mean * (0.7 + 0.6 * slow) + p.gust * gs;
  speed *= 1 + 0.08 * (vnoise(x * 0.05 + z * 0.031 + t * 0.1, s[6]) * 2 - 1);
  var yaw = WE.BASE_YAW + p.veer * (vnoise(t / 80, s[3]) * 2 - 1) + 0.18 * (vnoise(tc / 4, s[4]) * 2 - 1);
  var sh = shelterAt(x, y, z);
  if (sh.bowl > 0) yaw += sh.bowl * 0.45 * (vnoise(t / 3 + x * 0.15 + z * 0.07, s[5]) * 2 - 1);   // eddies in the bowl
  speed *= sh.factor;
  out.x = Math.sin(yaw) * speed; out.z = Math.cos(yaw) * speed;
  out.y = speed * (0.35 * sh.lift * Math.max(0, -Math.cos(yaw)) + 0.04 * (vnoise(t * 0.7 + x * 0.2, s[7]) * 2 - 1));
  return out;
}
WE.wind = function (pos, t, out) {
  out = out || { x: 0, y: 0, z: 0 };
  if (t == null) t = SC.clock.time;
  return windField(pos ? pos.x || 0 : 0, pos ? pos.y || 0 : 0, pos ? pos.z || 0 : 0, t, out);
};

// ------------------------------------------------------------------ mode, rain, overcast
WE.set = function (mode) {
  if (!WE.MODES[mode]) return;
  var prev = WE.mode;
  if (prev !== mode) {
    blend.from = { mean: paramsAt(simT).mean, gust: parOut.gust, veer: parOut.veer };
    blend.at = simT;
  }
  WE.mode = mode;
  if (SC.settings.get('weather') !== mode) SC.settings.set('weather', mode);
  if (prev === mode) return;
  if (mode !== 'showers' && WE.raining) stopRain();
  sched.next = null;
  SC.bus.emit('weather:changed', { mode: mode });
};
function canRain() { return WE.mode === 'showers' && !WE.indoor && !isSim(); }
function startRain(intensity, duration, t) {
  WE.raining = true;
  sched.intensity = intensity; sched.end = t + duration;
  WE.currentShower = { intensity: intensity, end: sched.end };
  SC.bus.emit('rain:start', { intensity: intensity });
}
function stopRain() {
  if (!WE.raining) return;
  WE.raining = false; WE.currentShower = null;
  SC.bus.emit('rain:stop', {});
}
WE.shower = function (on, opts) {
  opts = opts || {};
  if (!on) { stopRain(); sched.next = simT + 120; return true; }
  if (!canRain() || WE.raining) return false;
  var R = SC.rng.stream('weather');
  startRain(opts.intensity != null ? WU.clamp(opts.intensity, 0.1, 1) : R.float(0.5, 1), opts.duration || R.float(30, 90), simT);
  return true;
};
function blockedNow() {
  if (SC.lighting && SC.lighting.mode === 'night') return true;
  var m = SC.state.match;
  return !!(m && NO_RAIN_PHASES[m.phase]);
}
function updateIndoor() {
  var roof = SC.venue && SC.venue.roof;
  var ind = surfaceIndoor || !!(roof && roof.closed === true);
  if (ind !== WE.indoor) {
    WE.indoor = ind;
    if (ind) stopRain();
  }
}

// Advance the headless weather state: windNow, gust events, the shower schedule, rain ramp, overcast.
WE.step = function (dt, t) {
  if (t == null) t = simT + dt;
  if (t < simT - 1) { sched.next = null; gustTrack.last = -1e9; }   // clock went backwards (new session)
  simT = t;
  updateIndoor();
  // wind now (open air at the court centre, plus the court-level value)
  var w = windField(0, 20, 0, t, tmpW), gust = gustLast, W = WE.windNow;
  W.x = w.x; W.z = w.z; W.speed = Math.sqrt(w.x * w.x + w.z * w.z); W.gust = gust;
  if (W.speed > 1e-4) W.dir = Math.atan2(w.x, w.z);
  var c = windField(0, 1, 0, t, tmpW);
  W.cx = c.x; W.cz = c.z; W.court = Math.sqrt(c.x * c.x + c.z * c.z);
  // gust peaks
  var p = WE.MODES[WE.mode] || WE.MODES.clear, thr = Math.max(6, p.mean * 1.45);
  if (dt > 0) {
    if (gustTrack.p1 > gustTrack.p2 && gustTrack.p1 >= W.speed && gustTrack.p1 > thr && t - gustTrack.last > 10 && !WE.indoor) {
      gustTrack.last = t;
      SC.bus.emit('wind:gust', { speed: Math.round(gustTrack.p1 * 10) / 10 });
    }
    gustTrack.p2 = gustTrack.p1; gustTrack.p1 = W.speed;
  }
  // showers
  if (!canRain()) {
    if (WE.raining) stopRain();
    sched.next = null;
  } else {
    var R = SC.rng.stream('weather');
    if (sched.next == null || sched.next - t > 2000) sched.next = t + R.float(25, 70);
    if (!WE.raining && t >= sched.next) {
      if (blockedNow()) sched.next = t + 45;
      else startRain(R.float(0.45, 1), R.float(30, 90), t);
    }
    if (WE.raining && t >= sched.end) { stopRain(); sched.next = t + R.float(150, 360); }
  }
  var goal = WE.raining ? sched.intensity : 0;
  if (dt > 0) WE.rain = goal > WE.rain ? Math.min(goal, WE.rain + dt / 8) : Math.max(goal, WE.rain - dt / 12);
  if (WE.indoor) WE.rain = 0;
  // overcast
  var oc = 0;
  if (!WE.indoor) {
    oc = p.overcast;
    if (WE.mode === 'showers' && sched.next != null && !WE.raining) oc = Math.max(oc, 0.3 + 0.45 * smooth(sched.next - 25, sched.next, t));
    if (WE.raining) oc = Math.max(oc, 0.65 + 0.3 * sched.intensity);
    oc = Math.max(oc, WE.rain * 0.95);
  }
  WE.overcast = oc;
  if (Math.abs(oc - lastOvercast) > 0.005 && SC.lighting && SC.lighting.setOvercast) { lastOvercast = oc; SC.lighting.setOvercast(oc); }
  stepCovers(dt);
};
var tmpW = { x: 0, y: 0, z: 0 };

// ------------------------------------------------------------------ covers
var CV = SC.layout.COVERS;
var cov = { task: null, target: 0, speed: 1 / 7, real: 0, lastMark: 0 };
function edgeOf(p) { return CV.rollZ + (CV.z0 - CV.rollZ) * p; }
function coverEvent(state) { SC.bus.emit('covers', { state: state, progress: WE.covers.progress }); }
function finishCovers() {
  var C = WE.covers;
  C.progress = cov.target; C.moving = false; C.edgeZ = edgeOf(C.progress);
  var t = cov.task; cov.task = null;
  coverEvent(cov.target >= 1 ? 'on' : 'off');
  if (t) t.finish(cov.target >= 1 ? 'on' : 'off');
}
WE.pullCovers = function (on) {
  var C = WE.covers, target = on ? 1 : 0;
  if (cov.task) { var old = cov.task; cov.task = null; old.finish('interrupted'); }
  cov.target = target;
  if (!vis || C.progress === target) {
    C.progress = target; C.moving = false; C.edgeZ = edgeOf(target);
    coverEvent(on ? 'on' : 'off');
    return WU.task('covers').finish(on ? 'on' : 'off');
  }
  var t = WU.task('covers');
  cov.task = t; cov.real = 0; cov.lastMark = C.progress;
  cov.speed = 1 / 7;          // full pull ≈ 7 s of sim time
  C.moving = true;
  coverEvent('moving');
  return t;
};
function stepCovers(dt) {
  var C = WE.covers;
  if (!C.moving) return;
  var d = cov.target - C.progress, s = cov.speed * dt;
  C.progress = Math.abs(d) <= s ? cov.target : C.progress + (d > 0 ? s : -s);
  C.edgeZ = edgeOf(C.progress);
  if (Math.abs(C.progress - cov.lastMark) >= 0.25 && C.progress !== cov.target) { cov.lastMark = C.progress; coverEvent('moving'); }
  if (C.progress === cov.target) finishCovers();
}
function coversTimeout(realDt) {
  if (!WE.covers.moving) return;
  cov.real += realDt;
  if (cov.real > 20) finishCovers();     // never leave a scene waiting (e.g. paused for long)
}

// ------------------------------------------------------------------ init (headless-safe)
WE.init = function () {
  surfaceIndoor = SC.settings.get('surface') === 'carpet';
  var m = SC.settings.get('weather');
  WE.mode = WE.MODES[m] ? m : 'clear';
  WE.indoor = surfaceIndoor;
  WE.covers.progress = 0; WE.covers.moving = false; WE.covers.edgeZ = CV.rollZ;
  SC.bus.on('setting:changed', function (e) {
    if (e.key === 'weather') WE.set(e.value);
    else if (e.key === 'surface') { surfaceIndoor = e.value === 'carpet'; updateIndoor(); }
  });
  SC.bus.on('match:new', function (e) {
    if (e && e.match && e.match.surface) { surfaceIndoor = e.match.surface === 'carpet'; updateIndoor(); }
  });
  SC.bus.on('ball:bounce', onBounce);
  WE.step(0, SC.clock.time || 0);
};

// ================================================================== visuals
var vis = false;
var FX = { n: 1400 }, RN = { n: 900 }, COIN = { mesh: null, task: null }, CVM = { sheet: null, roll: null };
var fxR = null;
var rgbCache = {};
function rgbOf(c) { var h = SC.palette.hex(c); return rgbCache[h] || (rgbCache[h] = SC.palette.rgb(h)); }
function rnd() { return fxR.next(); }
function rr(a, b) { return a + (b - a) * fxR.next(); }

WE.fx = {};
function spawn(x, y, z, vx, vy, vz, color, size, life, o) {
  var i = FX.head; FX.head = (FX.head + 1) % FX.n;
  if (FX.life[i] <= 0) FX.alive++;
  var i3 = i * 3, c = rgbOf(color);
  FX.pos[i3] = x; FX.pos[i3 + 1] = y; FX.pos[i3 + 2] = z;
  FX.vel[i3] = vx; FX.vel[i3 + 1] = vy; FX.vel[i3 + 2] = vz;
  FX.col[i3] = c[0]; FX.col[i3 + 1] = c[1]; FX.col[i3 + 2] = c[2];
  FX.size0[i] = size; FX.size[i] = size;
  FX.life[i] = life; FX.max[i] = life;
  FX.grav[i] = o.grav == null ? 1 : o.grav;
  FX.drag[i] = o.drag || 0;
  FX.windK[i] = o.wind || 0;
  FX.kind[i] = o.kind || 0;
  FX.ground[i] = o.ground == null ? -1e4 : o.ground;
  FX.phase[i] = rnd() * 6.283;
  FX.dirty = true;
}
function groundAt(x, z) {
  if (SC.walk && SC.walk.grid) return SC.walk.heightAt(x, z);
  return 0;
}
function pv(pos, defY) { return { x: pos && pos.x || 0, y: pos && pos.y != null ? pos.y : (defY || 0), z: pos && pos.z || 0 }; }

WE.fx.chalk = function (pos) {
  if (!vis) return;
  var p = pv(pos), g = groundAt(p.x, p.z), cols = ['chalk', 'white', 'white', 'mist'];
  for (var k = 0; k < 12; k++) {
    var a = rnd() * 6.283, sp = rr(0.3, 1.3);
    spawn(p.x + rr(-0.05, 0.05), g + 0.03, p.z + rr(-0.05, 0.05), Math.cos(a) * sp, rr(0.4, 1.6), Math.sin(a) * sp,
      cols[k % 4], rr(0.07, 0.12), rr(0.45, 0.9), { grav: 0.15, drag: 3.5, wind: 0.6, kind: 2, ground: g + 0.01 });
  }
};
WE.fx.puff = function (pos, surface) {
  if (!vis) return;
  surface = surface || (SC.state.match && SC.state.match.surface) || SC.settings.get('surface');
  var p = pv(pos), g = groundAt(p.x, p.z), k, a, sp;
  if (surface === 'clay') {
    var cc = ['clay', 'clayLight', 'clay', 'orange', 'clayDark'];
    for (k = 0; k < 14; k++) {
      a = rnd() * 6.283; sp = rr(0.3, 1.6);
      spawn(p.x, g + 0.03, p.z, Math.cos(a) * sp, rr(0.3, 1.3), Math.sin(a) * sp, cc[k % 5], rr(0.09, 0.16), rr(0.7, 1.3),
        { grav: 0.1, drag: 2.6, wind: 0.8, kind: 2, ground: g + 0.01 });
    }
  } else if (surface === 'grass') {
    var gc = ['grass', 'grassLight', 'lime', 'green3'];
    for (k = 0; k < 6; k++) {
      a = rnd() * 6.283; sp = rr(0.4, 1.4);
      spawn(p.x, g + 0.03, p.z, Math.cos(a) * sp, rr(1.0, 2.4), Math.sin(a) * sp, gc[k % 4], rr(0.03, 0.05), rr(0.5, 0.8),
        { grav: 0.6, drag: 1.2, wind: 0.4, ground: g + 0.01 });
    }
  } else if (surface === 'sand') {
    for (k = 0; k < 10; k++) {
      a = rnd() * 6.283; sp = rr(0.4, 1.5);
      spawn(p.x, g + 0.03, p.z, Math.cos(a) * sp, rr(0.8, 2.0), Math.sin(a) * sp, k % 2 ? 'sand' : 'sandLight', rr(0.04, 0.07), rr(0.5, 0.9),
        { grav: 0.8, drag: 1.5, wind: 0.3, ground: g + 0.01 });
    }
  } else {   // hard / carpet: a tiny scuff
    for (k = 0; k < 3; k++) {
      a = rnd() * 6.283; sp = rr(0.2, 0.6);
      spawn(p.x, g + 0.03, p.z, Math.cos(a) * sp, rr(0.2, 0.6), Math.sin(a) * sp, k ? 'mist' : 'slate1', 0.03, rr(0.2, 0.35),
        { grav: 0.1, drag: 4, wind: 0.3, kind: 2, ground: g + 0.01 });
    }
  }
};
WE.fx.splash = function (pos) {
  if (!vis) return;
  var p = pv(pos), g = pos && pos.y != null ? p.y : groundAt(p.x, p.z), cols = ['foam', 'skyLight', 'mist'];
  for (var k = 0; k < 9; k++) {
    var a = rnd() * 6.283, sp = rr(0.4, 1.4);
    spawn(p.x, g + 0.03, p.z, Math.cos(a) * sp, rr(1.2, 2.4), Math.sin(a) * sp, cols[k % 3], rr(0.03, 0.05), rr(0.3, 0.5),
      { grav: 1, drag: 0.5, ground: g });
  }
};
var FESTIVE = ['gold', 'red', 'white', 'blue', 'coral', 'yellow', 'cyan', 'lilac'];
WE.fx.streamers = function (pos) {
  if (!vis) return;
  var p = pv(pos, 0.6), st = SC.layout.CEREMONY.stage;
  var dx = st.x - p.x, dz = st.z - p.z, dl = Math.sqrt(dx * dx + dz * dz) || 1;
  dx /= dl; dz /= dl;
  for (var k = 0; k < 70; k++) {
    var a = rnd() * 6.283, r = rr(0, 2.4), lean = rr(0.6, 2.2);
    spawn(p.x, p.y, p.z, Math.cos(a) * r + dx * lean, rr(8, 13), Math.sin(a) * r + dz * lean, FESTIVE[k % FESTIVE.length], rr(0.08, 0.14), rr(5, 7.5),
      { grav: 0.35, drag: 0.9, wind: 0.7, kind: 1, ground: groundAt(p.x, p.z) + 0.02 });
  }
};
WE.fx.confetti = function () {
  if (!vis) return;
  var st = SC.layout.CEREMONY.stage;
  for (var k = 0; k < 170; k++) {
    var x = st.x + rr(-7.5, 7.5), z = st.z + rr(-5, 6), y = rr(6, 15);
    spawn(x, y, z, rr(-0.3, 0.3), rr(-0.8, 0), rr(-0.3, 0.3), FESTIVE[k % FESTIVE.length], rr(0.06, 0.1), rr(7, 10),
      { grav: 0.12, drag: 1.4, wind: 0.8, kind: 1, ground: groundAt(x, z) + 0.02 });
  }
};
WE.fx.sparkle = function (pos) {
  if (!vis) return;
  var p = pv(pos, 1.5), cols = ['white', 'glow', 'yellow'];
  for (var k = 0; k < 6; k++) {
    spawn(p.x + rr(-0.25, 0.25), p.y + rr(-0.2, 0.3), p.z + rr(-0.25, 0.25), 0, rr(0, 0.15), 0, cols[k % 3], rr(0.07, 0.12), rr(0.3, 0.7),
      { grav: 0, drag: 2, kind: 3 });
  }
};
WE.fx.divot = function (pos) {
  if (!vis) return;
  var p = pv(pos), g = groundAt(p.x, p.z), cols = ['green3', 'grass', 'sandWet', 'grassLight', 'wood3'];
  for (var k = 0; k < 6; k++) {
    var a = rnd() * 6.283, sp = rr(0.6, 1.8);
    spawn(p.x, g + 0.04, p.z, Math.cos(a) * sp, rr(1.5, 3), Math.sin(a) * sp, cols[k % 5], rr(0.05, 0.09), rr(1.2, 2.2),
      { grav: 1, drag: 0.3, ground: g + 0.015 });
  }
};
// Coin toss: spinning arc, lands flat on the court. Result from a deterministic stream.
WE.fx.coin = function (pos) {
  var result = SC.rng.stream('coin').chance(0.5) ? 'heads' : 'tails';
  var t = WU.task('coin');
  if (!vis || !COIN.mesh) return t.finish(result);
  if (COIN.task) { var old = COIN.task; COIN.task = null; old.finish(COIN.result); }
  var p = pv(pos, 1.25), L = SC.layout.COIN_TOSS;
  if (!pos) { p.x = L.x; p.z = L.z; }
  if (p.y < 0.3) p.y = 1.25;
  COIN.task = t; COIN.result = result;
  COIN.p = { x: p.x, y: p.y, z: p.z }; COIN.v = { x: rr(-0.25, 0.25), y: 4.2, z: rr(-0.25, 0.25) };
  COIN.ground = groundAt(p.x, p.z) + 0.013; COIN.spin = 0; COIN.rest = -1; COIN.real = 0; COIN.bounced = false;
  COIN.mesh.visible = true;
  COIN.mesh.position.set(p.x, p.y, p.z);
  return t;
};
function stepCoin(dt, realDt) {
  if (!COIN.task) return;
  COIN.real += realDt;
  var m = COIN.mesh;
  if (COIN.rest < 0) {
    COIN.v.y -= 9.81 * dt;
    COIN.p.x += COIN.v.x * dt; COIN.p.y += COIN.v.y * dt; COIN.p.z += COIN.v.z * dt;
    COIN.spin += 26 * dt;
    if (COIN.p.y <= COIN.ground && COIN.v.y < 0) {
      COIN.p.y = COIN.ground;
      if (!COIN.bounced && COIN.v.y < -1.5) { COIN.bounced = true; COIN.v.y *= -0.22; COIN.v.x *= 0.4; COIN.v.z *= 0.4; }
      else { COIN.rest = 0; COIN.v.x = 0; COIN.v.z = 0; WE.fx.sparkle({ x: COIN.p.x, y: COIN.ground + 0.15, z: COIN.p.z }); }
    }
    m.rotation.x = COIN.rest < 0 ? COIN.spin : (COIN.result === 'heads' ? 0 : Math.PI);
  } else {
    COIN.rest += dt;
    m.rotation.x = COIN.result === 'heads' ? 0 : Math.PI;
  }
  m.position.set(COIN.p.x, COIN.p.y, COIN.p.z);
  if ((COIN.rest >= 0.8) || COIN.real > 6) {
    var t = COIN.task; COIN.task = null;
    m.rotation.x = COIN.result === 'heads' ? 0 : Math.PI;
    COIN.hideIn = 2.5;
    t.finish(COIN.result);
  }
}

function onBounce(e) {
  if (!vis || !e || e.replay || !e.pos) return;
  var p = e.pos, surf = e.surface || (SC.state.match && SC.state.match.surface) || 'grass', sp = e.speed || 0;
  if (WE.rain > 0.12 && !WE.indoor) WE.fx.splash({ x: p.x, z: p.z });
  if (surf === 'clay') WE.fx.puff(p, 'clay');
  else if (surf === 'grass' && sp > 12) WE.fx.puff(p, 'grass');
  else if ((surf === 'hard' || surf === 'carpet') && sp > 18) WE.fx.puff(p, surf);
  // the ball touched a line: margin (m, + inside) within the line width + contact patch
  if (e.call && typeof e.margin === 'number' && e.margin >= -0.005 && e.margin <= 0.085 && surf !== 'clay') WE.fx.chalk(p);
}

// ------------------------------------------------------------------ visual init
var PT_VS = [
  'attribute float aSize; attribute vec3 aColor;',
  'uniform float uPx; uniform float uTint; varying vec3 vColor;',
  'void main(){',
  '  vColor = aColor * uTint;',
  '  if (aSize <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }',
  '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
  '  gl_PointSize = clamp(floor(aSize * uPx + 0.5), 1.0, 9.0);',
  '}'
].join('\n');
var PT_FS = ['varying vec3 vColor;', 'void main(){ gl_FragColor = vec4(vColor, 1.0); }'].join('\n');

WE.initVisual = function () {
  var P = SC.palette.c, scene = SC.render.scene;
  fxR = SC.rng.stream('weather-fx');
  // particle pool
  var n = FX.n;
  FX.pos = new Float32Array(n * 3); FX.col = new Float32Array(n * 3); FX.size = new Float32Array(n);
  FX.vel = new Float32Array(n * 3); FX.size0 = new Float32Array(n); FX.life = new Float32Array(n); FX.max = new Float32Array(n);
  FX.grav = new Float32Array(n); FX.drag = new Float32Array(n); FX.windK = new Float32Array(n); FX.ground = new Float32Array(n);
  FX.phase = new Float32Array(n); FX.kind = new Uint8Array(n);
  FX.head = 0; FX.alive = 0; FX.dirty = true; FX.t = 0;
  var g = new THREE.BufferGeometry();
  FX.aPos = new THREE.BufferAttribute(FX.pos, 3); FX.aPos.setUsage(THREE.DynamicDrawUsage);
  FX.aCol = new THREE.BufferAttribute(FX.col, 3); FX.aCol.setUsage(THREE.DynamicDrawUsage);
  FX.aSize = new THREE.BufferAttribute(FX.size, 1); FX.aSize.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', FX.aPos); g.setAttribute('aColor', FX.aCol); g.setAttribute('aSize', FX.aSize);
  FX.mat = new THREE.ShaderMaterial({ vertexShader: PT_VS, fragmentShader: PT_FS, transparent: true, depthWrite: false,
    uniforms: { uPx: { value: 4 }, uTint: { value: 1 } } });
  FX.points = new THREE.Points(g, FX.mat);
  FX.points.frustumCulled = false; FX.points.renderOrder = 6; FX.points.visible = false;
  scene.add(FX.points);
  // rain streaks
  var m = RN.n;
  RN.pos = new Float32Array(m * 6); RN.ground = new Float32Array(m); RN.active = 0;
  var rg = new THREE.BufferGeometry();
  RN.aPos = new THREE.BufferAttribute(RN.pos, 3); RN.aPos.setUsage(THREE.DynamicDrawUsage);
  rg.setAttribute('position', RN.aPos);
  rg.setDrawRange(0, 0);
  RN.mat = new THREE.LineBasicMaterial({ color: P.mist, transparent: true, depthWrite: false });
  RN.lines = new THREE.LineSegments(rg, RN.mat);
  RN.lines.frustumCulled = false; RN.lines.renderOrder = 5; RN.lines.visible = false;
  RN.geo = rg;
  scene.add(RN.lines);
  // covers: sheet (unit quad scaled along z) + roll (cylinder along x)
  var b = SC.geo.builder(), seamY = 0.004;
  b.flat(0, 0, 0, 1, 1, P.green3);
  [-0.34, -0.17, 0, 0.17, 0.34].forEach(function (sx) { b.flat(sx, seamY, 0, 0.007, 1, P.green4); });
  b.flat(-0.497, seamY, 0, 0.006, 1, P.chalk2); b.flat(0.497, seamY, 0, 0.006, 1, P.chalk2);
  CVM.sheet = b.mesh({ cast: false, receive: true });
  CVM.sheet.visible = false;
  scene.add(CVM.sheet);
  var cg = new THREE.CylinderGeometry(1, 1, CV.x1 - CV.x0 + 0.3, 10, 1, false);
  cg.rotateZ(Math.PI / 2);
  CVM.roll = new THREE.Mesh(cg, SC.geo.mat(P.green3));
  CVM.roll.castShadow = true; CVM.roll.receiveShadow = true;
  scene.add(CVM.roll);
  // coin
  var coinGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.025, 12, 1, false);
  COIN.mesh = new THREE.Mesh(coinGeo, [SC.geo.mat(P.goldDark), SC.geo.basic(P.gold), SC.geo.mat(P.silver)]);
  COIN.mesh.visible = false; COIN.mesh.castShadow = true;
  scene.add(COIN.mesh);
  vis = true;
  layoutCovers();
};

function layoutCovers() {
  var C = WE.covers, z1 = CV.z1, ez = C.edgeZ;
  var len = Math.max(0, z1 - Math.max(ez, CV.z0));
  var sh = CVM.sheet;
  if (len < 0.02) sh.visible = false;
  else { sh.visible = true; sh.scale.set(CV.x1 - CV.x0, 1, len); sh.position.set((CV.x0 + CV.x1) / 2, CV.y, z1 - len / 2); }
  // roll radius shrinks as the tarp unrolls; rolls (rotates) as it travels
  var unrolled = len / (z1 - CV.z0), r = 0.46 - 0.26 * unrolled;
  var roll = CVM.roll;
  roll.scale.set(1, r, r);
  roll.position.set((CV.x0 + CV.x1) / 2, CV.y + r, ez);
  roll.rotation.x = (CV.rollZ - ez) / 0.33;
}

// ------------------------------------------------------------------ per-frame
WE.update = function (dt, info) {
  WE.step(dt, info.t);
  if (!vis) return;
  var realDt = Math.min(info.realDt || 0, 0.1);
  var fdt = dt > 0 ? Math.min(dt, 0.1) : (info.replay ? realDt * 0.3 : 0);
  coversTimeout(realDt);
  layoutCovers();
  stepCoin(fdt, realDt);
  if (!COIN.task && COIN.hideIn != null) { COIN.hideIn -= fdt; if (COIN.hideIn <= 0) { COIN.hideIn = null; COIN.mesh.visible = false; } }
  stepRain(fdt);
  stepParticles(fdt);
  // pixel size (low-res pixels per metre) and light tint
  var zoom = (SC.cam && SC.cam.zoom) || 64, viewH = SC.render.viewH || 240;
  FX.mat.uniforms.uPx.value = viewH / zoom;
  var Lg = SC.lighting || {}, night = Lg.night || 0, flood = Lg.flood || 0;
  var tint = WU.clamp(1 - 0.55 * night + 0.4 * flood * night, 0.4, 1) * (1 - 0.15 * (Lg.overcast || 0));
  FX.mat.uniforms.uTint.value = tint;
  var rc = night > 0.5 ? SC.palette.c.slate1 : SC.palette.c.mist;
  if (RN.color !== rc) { RN.color = rc; RN.mat.color.setHex(rc); }
};

function stepParticles(dt) {
  if (FX.alive <= 0) { if (FX.points.visible) FX.points.visible = false; return; }
  FX.points.visible = true;
  if (dt <= 0 && !FX.dirty) return;
  FX.t += dt;
  var W = WE.windNow, wx = W.cx, wz = W.cz, n = FX.n, alive = 0;
  for (var i = 0; i < n; i++) {
    if (FX.life[i] <= 0) continue;
    var life = FX.life[i] - dt;
    if (life <= 0) { FX.life[i] = 0; FX.size[i] = 0; continue; }
    FX.life[i] = life; alive++;
    var i3 = i * 3, k = FX.kind[i], dr = FX.drag[i] * dt, wk = FX.windK[i];
    var vx = FX.vel[i3], vy = FX.vel[i3 + 1], vz = FX.vel[i3 + 2];
    vy -= 9.81 * FX.grav[i] * dt;
    if (dr > 0) { if (dr > 1) dr = 1; vx -= (vx - wx * wk) * dr; vy -= vy * dr * 0.5; vz -= (vz - wz * wk) * dr; }
    var x = FX.pos[i3] + vx * dt, y = FX.pos[i3 + 1] + vy * dt, z = FX.pos[i3 + 2] + vz * dt;
    if (k === 1 && y > FX.ground[i] + 0.02) {   // fluttering paper
      var ph = FX.phase[i] + FX.t * 5;
      x += Math.sin(ph) * 0.7 * dt; z += Math.cos(ph * 0.7) * 0.5 * dt;
    }
    if (y < FX.ground[i]) { y = FX.ground[i]; vy = 0; vx *= 0.3; vz *= 0.3; }
    FX.pos[i3] = x; FX.pos[i3 + 1] = y; FX.pos[i3 + 2] = z;
    FX.vel[i3] = vx; FX.vel[i3 + 1] = vy; FX.vel[i3 + 2] = vz;
    var s0 = FX.size0[i], age = FX.max[i] - life, s;
    if (k === 2) s = s0 * (0.6 + 0.9 * age / FX.max[i]) * Math.min(1, life / (0.3 * FX.max[i]));
    else if (k === 3) s = s0 * Math.abs(Math.sin(age * 14 + FX.phase[i]));
    else s = s0 * Math.min(1, life / 0.3);
    FX.size[i] = s > 0.001 ? s : 0.001;
  }
  FX.alive = alive; FX.dirty = false;
  FX.aPos.needsUpdate = true; FX.aSize.needsUpdate = true; FX.aCol.needsUpdate = true;
}

function rainBox() {
  var cam = SC.cam || {}, t = cam.target || { x: 0, y: 0, z: 0 }, zoom = cam.zoom || 64;
  RN.cx = t.x; RN.cz = t.z;
  RN.hs = WU.clamp(zoom * 0.85, 8, 70);
  RN.H = WU.clamp(zoom * 0.45, 6, 36);
}
function placeDrop(i, top) {
  var hs = RN.hs, a = rnd() * 2 - 1, b = rnd() * 2 - 1;
  var x = RN.cx + (a < 0 ? -1 : 1) * Math.pow(Math.abs(a), 1.5) * hs;   // densest around the camera target
  var z = RN.cz + (b < 0 ? -1 : 1) * Math.pow(Math.abs(b), 1.5) * hs;
  var g = groundAt(x, z);
  RN.ground[i] = g;
  var y = g + (top ? RN.H * rr(0.75, 1.05) : RN.H * rnd());
  var j = i * 6;
  RN.pos[j] = x; RN.pos[j + 1] = y; RN.pos[j + 2] = z;
  RN.pos[j + 3] = x; RN.pos[j + 4] = y + 0.3; RN.pos[j + 5] = z;
}
function stepRain(dt) {
  var want = WE.indoor ? 0 : Math.round(WE.rain * RN.n);
  rainBox();
  if (want > RN.active) for (var i0 = RN.active; i0 < want; i0++) placeDrop(i0, false);
  RN.active = want;
  if (!want) { if (RN.lines.visible) RN.lines.visible = false; return; }
  RN.lines.visible = true;
  RN.geo.setDrawRange(0, want * 2);
  if (dt <= 0) return;
  var W = WE.windNow, vx = W.x * 0.7, vz = W.z * 0.7, vy = -10;
  var vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
  var texel = SC.render.texelWorld ? SC.render.texelWorld((SC.cam && SC.cam.zoom) || 64) : 0.25;
  var st = Math.max(0.3, texel * 3.2) / vl;     // streak ≈ 3 low-res pixels long
  var splashP = 0.3 * WE.rain, cv = WE.covers.progress > 0.02, run = SC.layout.COURT;
  for (var i = 0; i < want; i++) {
    var j = i * 6;
    var x = RN.pos[j] + vx * dt, y = RN.pos[j + 1] + vy * dt, z = RN.pos[j + 2] + vz * dt;
    if (y <= RN.ground[i] || Math.abs(x - RN.cx) > RN.hs || Math.abs(z - RN.cz) > RN.hs) {
      if (y <= RN.ground[i] && Math.abs(x) < run.runX && Math.abs(z) < run.runZ && rnd() < splashP) {
        var gy = RN.ground[i] + (cv && Math.abs(x) < CV.x1 && z > Math.max(WE.covers.edgeZ, CV.z0) && z < CV.z1 ? CV.y + 0.01 : 0.005);
        for (var k = 0; k < 2; k++) spawn(x, gy, z, rr(-0.5, 0.5), rr(0.8, 1.4), rr(-0.5, 0.5), k ? 'foam' : 'mist', 0.035, rr(0.18, 0.3), { grav: 1, ground: gy });
      }
      placeDrop(i, true);
      continue;
    }
    RN.pos[j] = x; RN.pos[j + 1] = y; RN.pos[j + 2] = z;
    RN.pos[j + 3] = x - vx * st; RN.pos[j + 4] = y - vy * st; RN.pos[j + 5] = z - vz * st;
  }
  RN.aPos.needsUpdate = true;
}
