// stubs/ball.js — reference stand-in for src/ball.js: simple drag + Magnus + bounce physics, solver,
// line calls, and a sphere mesh. API contract only; replaced by the real module.
var BA = SC.module('ball', { headless: true, order: 40 });
var U = SC.util;
BA.R = 0.0335; BA.MASS = 0.0577; BA.RHO = 1.21; BA.G = 9.81;
BA.surfaceParams = {
  grass: { e: 0.72, mu: 0.55 }, clay: { e: 0.82, mu: 0.75 }, hard: { e: 0.80, mu: 0.63 }, carpet: { e: 0.74, mu: 0.57 }
};
BA.rpm = function (r) { return r * 2 * Math.PI / 60; };
// spin vector from (top, side) in rad/s for a ball moving with vel
BA.spinVector = function (vel, top, side) {
  var h = Math.sqrt(vel.x * vel.x + vel.z * vel.z) || 1, ax = vel.z / h, az = -vel.x / h;   // y × v̂
  return { x: ax * (top || 0), y: side || 0, z: az * (top || 0) };
};
BA.speedKmh = function (v) { return U.vlen(v) * 3.6; };
var A = Math.PI * BA.R * BA.R;
// Advance state {pos, vel, spin} by dt. env {surface, wind}. Returns events [{type:'bounce'|'net', ...}]
BA.step = function (st, dt, env) {
  env = env || {};
  var ev = [], w = env.wind || { x: 0, y: 0, z: 0 };
  var rx = st.vel.x - w.x, ry = st.vel.y - w.y, rz = st.vel.z - w.z, v = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1e-6;
  var k = 0.5 * BA.RHO * A / BA.MASS, cd = 0.55;
  var om = st.spin, wl = Math.sqrt(om.x * om.x + om.y * om.y + om.z * om.z);
  var cl = wl > 1 ? Math.min(0.3, 1 / (2 + v / (BA.R * wl))) : 0;
  var cx = om.y * rz - om.z * ry, cy = om.z * rx - om.x * rz, cz = om.x * ry - om.y * rx, cn = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1;
  var ax = -k * cd * v * rx + k * cl * v * v * cx / cn, ay = -BA.G - k * cd * v * ry + k * cl * v * v * cy / cn, az = -k * cd * v * rz + k * cl * v * v * cz / cn;
  var oz = st.pos.z;
  st.vel.x += ax * dt; st.vel.y += ay * dt; st.vel.z += az * dt;
  st.pos.x += st.vel.x * dt; st.pos.y += st.vel.y * dt; st.pos.z += st.vel.z * dt;
  if ((oz < 0) !== (st.pos.z < 0) && !st.netDone) {
    var h = SC.layout.netHeight(st.pos.x);
    if (st.pos.y < h + BA.R && Math.abs(st.pos.x) < SC.layout.COURT.postX) {
      var cord = st.pos.y > h - BA.R;
      if (cord) { st.vel.x *= 0.6; st.vel.z *= 0.35; st.vel.y = Math.abs(st.vel.y) * 0.4 + 0.8; ev.push({ type: 'net', cord: true, over: true, pos: U.vclone(st.pos) }); st.netDone = true; }
      else { st.vel.z *= -0.1; st.vel.x *= 0.2; st.pos.z = oz; ev.push({ type: 'net', cord: false, over: false, pos: U.vclone(st.pos) }); st.netDone = true; }
    }
  }
  if (st.pos.y < BA.R && st.vel.y < 0) {
    var sp = BA.surfaceParams[env.surface] || BA.surfaceParams.hard, vin = st.vel.y;
    st.pos.y = BA.R;
    st.vel.y = -vin * sp.e;
    var fr = Math.min(0.45, sp.mu * (1 + sp.e) * Math.abs(vin) / Math.max(1, Math.sqrt(st.vel.x * st.vel.x + st.vel.z * st.vel.z)) * 0.5);
    st.vel.x *= 1 - fr; st.vel.z *= 1 - fr;
    st.spin.x *= 0.5; st.spin.z *= 0.5;
    ev.push({ type: 'bounce', pos: U.vclone(st.pos), vel: U.vclone(st.vel), vin: vin });
  }
  return ev;
};
function cloneState(s) { return { pos: U.vclone(s.pos), vel: U.vclone(s.vel), spin: U.vclone(s.spin) }; }
// Predict: opts {env, dt, maxT, bounces (stop after n bounces)} -> {path:[{t,x,y,z}], bounces:[{t,pos,vel}], net}
BA.simulate = function (state, opts) {
  opts = opts || {};
  var s = cloneState(state), dt = opts.dt || 1 / 120, t = 0, path = [], bounces = [], net = null, nb = opts.bounces == null ? 2 : opts.bounces;
  while (t < (opts.maxT || 6)) {
    var ev = BA.step(s, dt, opts.env);
    t += dt;
    path.push({ t: t, x: s.pos.x, y: s.pos.y, z: s.pos.z });
    for (var i = 0; i < ev.length; i++) {
      if (ev[i].type === 'bounce') bounces.push({ t: t, pos: ev[i].pos, vel: ev[i].vel });
      if (ev[i].type === 'net' && !net) net = ev[i];
    }
    if (bounces.length >= nb || (net && !net.over)) break;
  }
  return { path: path, bounces: bounces, net: net };
};
// Inverse: launch velocity from `from` to land at target {x,z}. opts {speed m/s, top, side (rad/s), env, lob}
BA.solve = function (from, target, opts) {
  opts = opts || {};
  var speed = opts.speed || 25, dx = target.x - from.x, dz = target.z - from.z, dist = Math.sqrt(dx * dx + dz * dz), hx = dx / dist, hz = dz / dist;
  function land(el) {
    var vel = { x: hx * speed * Math.cos(el), y: speed * Math.sin(el), z: hz * speed * Math.cos(el) };
    var r = BA.simulate({ pos: from, vel: vel, spin: BA.spinVector(vel, opts.top, opts.side) }, { env: opts.env, bounces: 1, dt: 1 / 90 });
    if (!r.bounces.length) return { d: (r.net && !r.net.over) ? -1e9 : 1e9, vel: vel, r: r };
    var b = r.bounces[0].pos;
    return { d: (b.x - from.x) * hx + (b.z - from.z) * hz, vel: vel, r: r, t: r.bounces[0].t };
  }
  var lo = opts.lob ? 0.5 : -0.35, hi = opts.lob ? 1.25 : 0.7, best = null;
  for (var i = 0; i < 22; i++) {
    var mid = (lo + hi) / 2, L = land(mid);
    if (!best || Math.abs(L.d - dist) < Math.abs(best.d - dist)) best = L;
    if (opts.lob ? L.d > dist : L.d < dist) lo = mid; else hi = mid;
  }
  var vel = best.vel;
  return { vel: vel, spin: BA.spinVector(vel, opts.top, opts.side), flightTime: best.t || 1, ok: Math.abs(best.d - dist) < 0.6, net: best.r.net };
};
// Line call. rect {x0,x1,z0,z1, netSide?}. Returns {in, margin} (margin > 0 inside, includes contact radius)
BA.lineCall = function (pos, rect, opts) {
  var rc = 0.02;
  var m = Math.min(pos.x - rect.x0, rect.x1 - pos.x, rect.netSide === 'z0' ? 1e9 : pos.z - rect.z0, rect.netSide === 'z1' ? 1e9 : rect.z1 - pos.z) + rc;
  return { in: m >= 0, margin: m };
};
BA.initVisual = function () {
  BA.mesh = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), SC.geo.basic(SC.palette.c.ball));
  BA.mesh.castShadow = true;
  SC.render.add(BA.mesh);
};
BA.update = function () {
  if (!BA.mesh) return;
  var b = SC.state.view.ball;
  BA.mesh.visible = !!b.visible;
  BA.mesh.position.set(b.pos.x, b.pos.y, b.pos.z);
};
BA.trueLine = { show: function () { return SC.util.doneTask('trueline'); }, hide: function () {} };
