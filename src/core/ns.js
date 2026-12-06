// core/ns.js — SC namespace bootstrap: module registry, config, clock, util.
// Writes: SC.version, SC.modules, SC.module, SC.util, SC.config, SC.clock

SC.version = '1.0.0';
SC.modules = SC.modules || [];

// Register a module. Creates SC[name] (throws on duplicates) and returns it.
// opts.headless: module runs in ?sim mode (its init() must not touch THREE/DOM)
// opts.order:    update order (lower first), see ARCHITECTURE.md §4
SC.module = function (name, opts) {
  opts = opts || {};
  if (Object.prototype.hasOwnProperty.call(SC, name)) {
    throw new Error('SC.module: namespace "' + name + '" already exists');
  }
  var m = {
    name: name,
    headless: !!opts.headless,
    order: opts.order == null ? 50 : opts.order,
    init: null,        // always (headless-safe for headless modules)
    initVisual: null,  // visual mode only, after every init()
    update: null       // visual mode only, every frame: update(dt, info)
  };
  SC[name] = m;
  SC.modules.push(m);
  return m;
};

// ---------------------------------------------------------------- util
var U = SC.module('util', { headless: true, order: 0 });
U.clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };
U.lerp = function (a, b, t) { return a + (b - a) * t; };
U.invLerp = function (a, b, v) { return b === a ? 0 : (v - a) / (b - a); };
U.smoothstep = function (a, b, v) { var t = U.clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
U.ease = function (t) { t = U.clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };
// Frame-rate independent exponential approach: damp(current, target, rate, dt)
U.damp = function (a, b, rate, dt) { return a + (b - a) * (1 - Math.exp(-rate * dt)); };
U.wrapAngle = function (a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
U.dampAngle = function (a, b, rate, dt) { return a + U.wrapAngle(b - a) * (1 - Math.exp(-rate * dt)); };
U.deg = Math.PI / 180;
// Plain vector helpers ({x,y,z} objects; headless-safe, no THREE)
U.v3 = function (x, y, z) { return { x: x || 0, y: y || 0, z: z || 0 }; };
U.vset = function (o, x, y, z) { o.x = x; o.y = y; o.z = z; return o; };
U.vcopy = function (o, a) { o.x = a.x; o.y = a.y; o.z = a.z; return o; };
U.vclone = function (a) { return { x: a.x, y: a.y, z: a.z }; };
U.vadd = function (a, b) { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; };
U.vsub = function (a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; };
U.vscale = function (a, s) { return { x: a.x * s, y: a.y * s, z: a.z * s }; };
U.vlen = function (a) { return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z); };
U.vdot = function (a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; };
U.vcross = function (a, b) { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; };
U.vnorm = function (a) { var l = U.vlen(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };
U.dist2d = function (a, b) { var dx = a.x - b.x, dz = a.z - b.z; return Math.sqrt(dx * dx + dz * dz); };
// Yaw convention: yaw 0 faces +Z, positive yaw turns toward +X. forward = (sin yaw, 0, cos yaw)
U.yawTo = function (from, to) { return Math.atan2(to.x - from.x, to.z - from.z); };
U.forward = function (yaw) { return { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) }; };
// Rotate a local offset (x = character's left, y up, z forward) by yaw into world space
U.rotYaw = function (o, yaw) {
  var c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: o.x * c + o.z * s, y: o.y, z: -o.x * s + o.z * c };
};
U.kmh = function (ms) { return ms * 3.6; };
U.mph = function (ms) { return ms * 2.23694; };
U.fmtClock = function (sec) {
  sec = Math.max(0, Math.floor(sec));
  var m = Math.floor(sec / 60), s = sec % 60;
  return m + ':' + (s < 10 ? '0' : '') + s;
};
U.ordinal = function (n) { return ['first', 'second', 'third', 'fourth', 'fifth'][n] || (n + 1) + 'th'; };
U.hex = function (c) { return '#' + ('000000' + (c >>> 0).toString(16)).slice(-6); };
U.noop = function () {};
// A Task is the unit of waiting shared by people/weather/director: {done, cancelled, cancel()}
U.task = function (name) {
  var t = { name: name || 'task', done: false, cancelled: false, result: null };
  t.finish = function (r) { if (!t.done) { t.done = true; t.result = r == null ? null : r; } return t; };
  t.cancel = function () { if (!t.done) { t.cancelled = true; t.done = true; } return t; };
  return t;
};
U.doneTask = function (name) { return U.task(name).finish(); };

// ---------------------------------------------------------------- config
// Sources (later wins): defaults < ?query < #hash tokens (e.g. #sim-20 or #surface-clay) < SC.bootConfig
var C = SC.module('config', { headless: true, order: 0 });
C.parse = function () {
  var q = {};
  try {
    if (typeof location !== 'undefined' && location) {
      if (location.search && typeof URLSearchParams !== 'undefined') {
        new URLSearchParams(location.search).forEach(function (v, k) { q[k] = v; });
      }
      var h = (location.hash || '').replace(/^#/, '');
      if (h) {
        h.split(/[&+]/).forEach(function (tok) {
          if (!tok) return;
          var m = tok.match(/^([a-zA-Z]+)[-=](.*)$/);
          if (m) q[m[1]] = m[2]; else q[tok] = '1';
        });
      }
    }
  } catch (e) { /* no location in node */ }
  var boot = SC.bootConfig || {};
  Object.keys(boot).forEach(function (k) { q[k] = boot[k]; });
  C.params = q;
  C.sim = q.sim ? Math.max(1, parseInt(q.sim, 10) || 1) : 0;
  C.sync = !!q.sync;               // sim: run synchronously (node)
  C.smoke = !!q.smoke;             // node smoke test: no WebGL, no rAF
  C.headless = !!(C.sim || q.headless);
  C.debug = !!q.debug;
  C.seed = q.seed != null ? String(q.seed) : null;
  return C;
};
C.parse();

// ---------------------------------------------------------------- clock
// time: simulation seconds (scaled by speed, frozen when paused or replaying)
// realTime: wall seconds since boot. Written only by SC.main.
var K = SC.module('clock', { headless: true, order: 0 });
K.time = 0; K.realTime = 0; K.frame = 0; K.dt = 0; K.realDt = 0;
