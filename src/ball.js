// ball.js — tennis ball physics and presentation.
//   * flight: gravity, quadratic drag (C_d ≈ 0.55, rising slightly with spin and at serve speeds),
//     Magnus lift C_L = 1/(2 + |v_r|/(r|ω|)) (capped), wind-relative air speed, spin decay; RK2 midpoint.
//   * bounce: Cross-style slide/grip model — speed-dependent vertical COR e, tangential friction
//     impulse limited by μ(1+e)|v_y|; if the contact point stops sliding the ball grips (rolls).
//     Spin is updated from the impulse: topspin kicks forward/higher, backspin skids low and slows,
//     sidespin (tilted axis) deflects sideways. Slow balls end up rolling (no more bounce events).
//   * net: crossing z = 0 below the tape between the posts is a net; within ~one radius of the tape it
//     is a net cord (deterministic hash-based deflection; may trickle over or drop back).
//   * solve(): fast launch solver (coarse RK2, early exit at the first bounce, Illinois/bisection on
//     elevation, azimuth correction for sidespin/wind, speed adjusted when the target is impossible).
//   * lineCall(): contact patch (grows with impact speed) included; the shared centre service line.
//   * visuals: ball, soft ground shadow, speed-coloured trail, TrueLine 3D close-call replay.
// Writes: SC.ball   (headless; THREE/DOM only in initVisual/update/trueLine)

var BA = SC.module('ball', { headless: true, order: 40 });
var U = SC.util;

// ------------------------------------------------------------------ constants
BA.R = 0.0335; BA.MASS = 0.0577; BA.RHO = 1.21; BA.G = 9.81;
BA.ALPHA = 0.55;                 // moment of inertia I = α m r² (pressurised shell)
var CD0 = BA.CD0 = 0.55;                   // drag coefficient, no spin
var CD_SPIN = BA.CD_SPIN = 0.12;               // + CD_SPIN * min(S, 0.6), S = rω/v
var CD_FAST = BA.CD_FAST = 0.0015;             // + per m/s above 25 m/s (fuzz drag at serve speeds)
var CL_MAX = BA.CL_MAX = 0.35;
var SPIN_DECAY = BA.SPIN_DECAY = 0.03;            // 1/s, + SPIN_DECAY_V * |v|
var SPIN_DECAY_V = BA.SPIN_DECAY_V = 0.002;
var SIDE_TILT = BA.SIDE_TILT = 0.3;              // fraction of ω_y acting like a forward-axis spin at the bounce
var KICK = BA.KICK = 0.035;                 // extra vertical exit speed per (m/s) of incoming topspin surface speed
var ROLL_VY = BA.ROLL_VY = 0.5;                // below this impact speed the ball rolls instead of bouncing
// Surfaces. e: vertical COR at ~7 m/s impact, mu: sliding friction, roll: rolling resistance (×g).
// ITF court pace rating ≈ 100(1−μ) + 150(0.81−e).
BA.surfaceParams = {
  grass: { e: 0.71, mu: 0.50, roll: 0.05 },
  carpet: { e: 0.74, mu: 0.60, roll: 0.04 },
  hard: { e: 0.80, mu: 0.63, roll: 0.035 },
  clay: { e: 0.82, mu: 0.75, roll: 0.07 }
};
BA.paceRating = function (surface) {
  var sp = BA.surfaceParams[surface] || BA.surfaceParams.hard;
  return 100 * (1 - sp.mu) + 150 * (0.81 - sp.e);
};

var R = BA.R, G = BA.G, ALPHA = BA.ALPHA;
var K = 0.5 * BA.RHO * Math.PI * R * R / BA.MASS;   // drag/lift factor per unit coefficient
var CORD = R + 0.006;            // net-cord band half height around the tape (ball radius + tape)
var MAX_DT = 1 / 100;            // step() sub-divides larger steps
var WALL_X = 10.3, WALL_ZN = -19.7, WALL_ZS = 20.6;   // stand fronts / terrace barrier
var ZERO = { x: 0, y: 0, z: 0 };

BA.rpm = function (r) { return r * 2 * Math.PI / 60; };
BA.speedKmh = function (v) { return U.vlen(v) * 3.6; };
// Spin vector (rad/s) for a ball moving with vel: top about norm(ŷ × v_h), side about +Y
// (positive side curves the ball to the hitter's left).
BA.spinVector = function (vel, top, side) {
  var h = Math.sqrt(vel.x * vel.x + vel.z * vel.z) || 1, ax = vel.z / h, az = -vel.x / h;
  return { x: ax * (top || 0), y: side || 0, z: az * (top || 0) };
};

// ------------------------------------------------------------------ integrator core
function Body() {
  this.px = 0; this.py = 0; this.pz = 0; this.vx = 0; this.vy = 0; this.vz = 0; this.wx = 0; this.wy = 0; this.wz = 0;
  this.netDone = false; this.rolling = false; this.probe = false;
  this.hit = 0; this.hx = 0; this.hy = 0; this.hz = 0; this.hat = 0; this.cord = false;
  this.clear = null; this.crossX = 0; this.crossAt = 0; this.crossed = false;
}
var A = { x: 0, y: 0, z: 0 };
function accel(vx, vy, vz, wx, wy, wz, Wx, Wy, Wz) {
  var rx = vx - Wx, ry = vy - Wy, rz = vz - Wz;
  var v = (rx * rx + ry * ry + rz * rz) ** 0.5;
  if (v < 1e-6) { A.x = 0; A.y = -G; A.z = 0; return; }
  var wl = (wx * wx + wy * wy + wz * wz) ** 0.5, S = R * wl / v;
  var cd = CD0 + CD_SPIN * (S < 0.6 ? S : 0.6) + (v > 25 ? CD_FAST * (v - 25) : 0);
  if (cd > 0.72) cd = 0.72;
  var dk = K * cd * v;
  var ax = -dk * rx, ay = -dk * ry - G, az = -dk * rz;
  if (wl > 1) {
    var cl = 1 / (2 + 1 / S);
    if (cl > CL_MAX) cl = CL_MAX;
    var mk = K * cl * v / wl;               // ½ρA C_L v² (ω̂ × v̂) / m
    ax += mk * (wy * rz - wz * ry); ay += mk * (wz * rx - wx * rz); az += mk * (wx * ry - wy * rx);
  }
  A.x = ax; A.y = ay; A.z = az;
}
function hash3(a, b, c) {
  var s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7 + 0.123) * 43758.5453;
  return s - Math.floor(s);
}
function surf(env) { return BA.surfaceParams[env.surface] || BA.surfaceParams.hard; }

function walls(B) {
  if (B.px > WALL_X && B.vx > 0) { B.px = WALL_X; B.vx *= -0.3; }
  else if (B.px < -WALL_X && B.vx < 0) { B.px = -WALL_X; B.vx *= -0.3; }
  if (B.pz < WALL_ZN && B.vz < 0) { B.pz = WALL_ZN; B.vz *= -0.3; }
  else if (B.pz > WALL_ZS && B.vz > 0) { B.pz = WALL_ZS; B.vz *= -0.3; }
}

function roll(B, h, sp) {
  var vh = Math.sqrt(B.vx * B.vx + B.vz * B.vz);
  if (vh < 0.05) { B.vx = 0; B.vz = 0; }
  else { var k = Math.max(0, vh - sp.roll * G * h) / vh; B.vx *= k; B.vz *= k; }
  var nz = B.pz + B.vz * h;
  if ((B.pz < 0) !== (nz < 0) && Math.abs(B.px) < SC.layout.COURT.postX) { B.vz *= -0.1; nz = B.pz; }
  B.px += B.vx * h; B.pz = nz; B.py = R; B.vy = 0;
  B.wx = B.vz / R; B.wz = -B.vx / R; B.wy *= 0.9;
  walls(B);
}

// Cross-style bounce. (cvx,cvy,cvz) = velocity at contact. Writes the exit velocity/spin into B.
// Returns the bounce event data.
function bounce(B, cvx, cvy, cvz, sp) {
  var vin = -cvy;
  var e = sp.e * (1.04 - 0.008 * vin);
  e = e < 0.45 ? 0.45 : (e > 0.93 ? 0.93 : e);
  var jn = (1 + e) * vin;
  var vh = Math.sqrt(cvx * cvx + cvz * cvz), dx = vh > 1e-3 ? cvx / vh : 0, dz = vh > 1e-3 ? cvz / vh : 0;
  var tilt = -SIDE_TILT * B.wy;                       // sidespin's forward-axis share
  var wex = B.wx + tilt * dx, wez = B.wz + tilt * dz;
  var ux = cvx + R * wez, uz = cvz - R * wex, u = Math.sqrt(ux * ux + uz * uz);  // contact point slip
  var jStop = u / (1 + 1 / ALPHA), jMax = sp.mu * jn, grip = jStop <= jMax, j = grip ? jStop : jMax;
  var fx = 0, fz = 0;
  if (u > 1e-6) { fx = -ux / u; fz = -uz / u; }
  var topIn = B.wx * dz - B.wz * dx;                     // topspin component (rad/s)
  var kick = KICK * U.clamp(R * topIn, -8, 8) * (vin < 4 ? vin / 4 : 1);
  var k = j / (ALPHA * R);
  B.vx = cvx + j * fx; B.vz = cvz + j * fz;
  B.vy = Math.max(0.15 * vin, e * vin + kick);
  B.wx += -k * fz; B.wz += k * fx; B.wy *= 0.75;
  return { grip: grip, e: e, slip: u };
}

// Advance B by h. ev: event array (null in probe mode). tOff: time offset of this sub-step.
function advance(B, h, env, ev, tOff) {
  var sp = surf(env);
  if (B.rolling) { roll(B, h, sp); return; }
  var W = env.wind || ZERO, Wx = W.x || 0, Wy = W.y || 0, Wz = W.z || 0;
  var px = B.px, py = B.py, pz = B.pz, vx = B.vx, vy = B.vy, vz = B.vz, wx = B.wx, wy = B.wy, wz = B.wz;
  accel(vx, vy, vz, wx, wy, wz, Wx, Wy, Wz);
  var mvx = vx + A.x * h * 0.5, mvy = vy + A.y * h * 0.5, mvz = vz + A.z * h * 0.5;
  accel(mvx, mvy, mvz, wx, wy, wz, Wx, Wy, Wz);
  var nvx = vx + A.x * h, nvy = vy + A.y * h, nvz = vz + A.z * h;
  var npx = px + mvx * h, npy = py + mvy * h, npz = pz + mvz * h;
  var spd = (mvx * mvx + mvy * mvy + mvz * mvz) ** 0.5, dec = 1 - h * (SPIN_DECAY + SPIN_DECAY_V * spd);
  B.wx = wx * dec; B.wy = wy * dec; B.wz = wz * dec;

  // ---- net plane
  if (!B.netDone && ((pz < 0) !== (npz < 0))) {
    var f = pz / (pz - npz), xc = px + (npx - px) * f, yc = py + (npy - py) * f;
    B.netDone = true;
    if (Math.abs(xc) < SC.layout.COURT.postX) {
      var nh = SC.layout.netHeight(xc), d = yc - nh;
      B.crossed = true; B.clear = d - R; B.crossX = xc; B.crossAt = tOff + f * h;
      if (d < CORD) {
        if (B.probe) {
          B.hit = 2; B.cord = d > -CORD; B.hx = xc; B.hy = yc; B.hz = 0; B.hat = f * h;
          B.px = xc; B.py = yc; B.pz = 0; B.vx = vx; B.vy = vy; B.vz = vz;
          return;
        }
        netHit(B, xc, yc, d, nh, vx + (nvx - vx) * f, vy + (nvy - vy) * f, vz + (nvz - vz) * f, npz > pz ? 1 : -1, ev, tOff + f * h);
        return;
      }
    }
  }
  // ---- ground
  if (npy < R) {
    if (nvy < 0) {
      var f2 = (py - R) / (py - npy);
      f2 = f2 < 0 ? 0 : (f2 > 1 ? 1 : f2);
      var cx = px + (npx - px) * f2, cz = pz + (npz - pz) * f2;
      var cvx = vx + (nvx - vx) * f2, cvy = vy + (nvy - vy) * f2, cvz = vz + (nvz - vz) * f2;
      if (B.probe) {
        B.hit = 1; B.hx = cx; B.hy = R; B.hz = cz; B.hat = f2 * h;
        B.px = cx; B.py = R; B.pz = cz; B.vx = cvx; B.vy = cvy; B.vz = cvz;
        return;
      }
      if (-cvy < ROLL_VY) {
        B.rolling = true; B.px = cx; B.py = R; B.pz = cz; B.vx = cvx; B.vy = 0; B.vz = cvz;
        walls(B);
        return;
      }
      var wIn = { x: B.wx, y: B.wy, z: B.wz };
      var info = bounce(B, cvx, cvy, cvz, sp);
      var r = (1 - f2) * h;
      npx = cx + B.vx * r; npz = cz + B.vz * r; npy = R + B.vy * r - 0.5 * G * r * r;
      nvx = B.vx; nvy = B.vy - G * r; nvz = B.vz;
      if (ev) {
        ev.push({
          type: 'bounce', pos: { x: cx, y: R, z: cz }, vel: { x: B.vx, y: B.vy, z: B.vz }, vin: cvy,
          velIn: { x: cvx, y: cvy, z: cvz }, spinIn: wIn, spin: { x: B.wx, y: B.wy, z: B.wz },
          speed: Math.sqrt(B.vx * B.vx + B.vy * B.vy + B.vz * B.vz), speedIn: Math.sqrt(cvx * cvx + cvy * cvy + cvz * cvz),
          grip: info.grip, e: info.e, surface: env.surface || 'hard', at: tOff + f2 * h
        });
      }
    } else if (npy < R) npy = R;
  }
  B.px = npx; B.py = npy < R ? R : npy; B.pz = npz; B.vx = nvx; B.vy = nvy; B.vz = nvz;
  walls(B);
}

// Ball meets the net at the crossing point. d = centre height above the tape. s = travel sign in z.
function netHit(B, xc, yc, d, nh, cvx, cvy, cvz, s, ev, at) {
  var speedIn = Math.sqrt(cvx * cvx + cvy * cvy + cvz * cvz);
  var h1 = hash3(xc, yc, cvz), h2 = hash3(cvx + 1.7, cvy, xc * 3.1), h3 = hash3(cvz * 0.7, xc + 2.3, yc * 5.3);
  var cord = d > -CORD, over;
  if (!cord) {
    // into the mesh: it swallows the ball, which drops on the hitter's side
    B.px = xc; B.py = Math.max(yc, R); B.pz = -s * (R + 0.004);
    B.vx = cvx * 0.25 + (h1 - 0.5) * 0.4; B.vy = Math.min(cvy, 0) * 0.3 - 0.2; B.vz = -s * Math.abs(cvz) * (0.05 + 0.08 * h2);
    B.wx *= 0.2; B.wy *= 0.2; B.wz *= 0.2;
    over = false;
  } else {
    // tape contact: normal from the tape to the ball centre in the y/z plane
    var b = U.clamp(d / CORD, -1, 1), ny = b, nz = -s * Math.sqrt(1 - b * b);
    var vn = cvy * ny + cvz * nz;
    var en = 0.12 + 0.22 * h1, ft = 0.5 + 0.3 * h2;
    var tx = cvx, ty = cvy - vn * ny, tz = cvz - vn * nz;
    var nvn = vn < 0 ? -vn * en : vn;
    B.vx = tx * ft * 0.8 + (h3 - 0.5) * 0.9;
    B.vy = ty * ft + nvn * ny + (h1 - 0.5) * 0.5 * Math.max(0, b);
    B.vz = tz * ft + nvn * nz;
    over = B.vz * s > 0.05;
    B.px = xc; B.py = Math.max(yc, nh + 0.25 * R); B.pz = (over ? s : -s) * R * 0.8;
    if (!over && B.vz * s > 0) B.vz = -B.vz;
    B.wx *= 0.4; B.wy *= 0.4; B.wz *= 0.4;
  }
  if (ev) {
    ev.push({
      type: 'net', cord: cord, over: over, pos: { x: B.px, y: B.py, z: B.pz }, contact: { x: xc, y: yc, z: 0 },
      vel: { x: B.vx, y: B.vy, z: B.vz }, speed: speedIn, height: d, at: at
    });
  }
}

function load(B, st) {
  B.px = st.pos.x; B.py = st.pos.y; B.pz = st.pos.z; B.vx = st.vel.x; B.vy = st.vel.y; B.vz = st.vel.z;
  var w = st.spin || ZERO;
  B.wx = w.x; B.wy = w.y; B.wz = w.z;
  B.netDone = !!st.netDone; B.rolling = !!st.rolling; B.probe = false; B.hit = 0;
  B.clear = null; B.crossed = false;
}
function store(B, st) {
  st.pos.x = B.px; st.pos.y = B.py; st.pos.z = B.pz; st.vel.x = B.vx; st.vel.y = B.vy; st.vel.z = B.vz;
  if (!st.spin) st.spin = { x: 0, y: 0, z: 0 };
  st.spin.x = B.wx; st.spin.y = B.wy; st.spin.z = B.wz;
  st.netDone = B.netDone; st.rolling = B.rolling;
}

// ------------------------------------------------------------------ public physics API
var SB = new Body();
// Advance state {pos, vel, spin} (mutated; also keeps .netDone/.rolling flags) by dt.
// env {surface, wind:{x,y,z}}. Returns events:
//   {type:'bounce', pos, vel (exit), vin (incoming v_y, negative), velIn, spinIn, spin, speed, speedIn, grip, e, surface, at}
//   {type:'net', cord, over, pos, contact, vel, speed (incoming), height (centre above tape), at}
// `at` = seconds from the start of this call to the event.
BA.step = function (st, dt, env) {
  env = env || {};
  var ev = [];
  if (!(dt > 0)) return ev;
  load(SB, st);
  var n = Math.max(1, Math.ceil(dt / MAX_DT - 1e-9)), h = dt / n;
  for (var i = 0; i < n; i++) advance(SB, h, env, ev, i * h);
  store(SB, st);
  return ev;
};

// Predict. opts {env, dt (1/120), maxT (6), bounces (stop after n, default 2), path (default true)}
// -> {path:[{t,x,y,z}], bounces:[{t,pos,vel,velIn,grip,speed}], net (first net event + t, or null),
//     cross: {t, x, clear (ball bottom above tape)} | null, t, end:{pos,vel,spin}}
var MB = new Body();
BA.simulate = function (state, opts) {
  opts = opts || {};
  var env = opts.env || {}, dt = opts.dt || 1 / 120, maxT = opts.maxT || 6, nb = opts.bounces == null ? 2 : opts.bounces;
  var rec = opts.path !== false;
  load(MB, state);
  var t = 0, path = [], bounces = [], net = null, cross = null, ev = [];
  while (t < maxT) {
    ev.length = 0;
    var had = MB.crossed;
    advance(MB, dt, env, ev, 0);
    if (!had && MB.crossed) cross = { t: t + MB.crossAt, x: MB.crossX, clear: MB.clear };
    for (var i = 0; i < ev.length; i++) {
      var e = ev[i];
      if (e.type === 'bounce') bounces.push({ t: t + e.at, pos: e.pos, vel: e.vel, velIn: e.velIn, grip: e.grip, speed: e.speed });
      else if (e.type === 'net' && !net) { net = e; e.t = t + e.at; }
    }
    t += dt;
    if (rec) path.push({ t: t, x: MB.px, y: MB.py, z: MB.pz });
    if (bounces.length >= nb || (net && !net.over)) break;
    if (MB.rolling && MB.vx * MB.vx + MB.vz * MB.vz < 0.0025) break;
  }
  return {
    path: path, bounces: bounces, net: net, cross: cross, t: t,
    end: { pos: { x: MB.px, y: MB.py, z: MB.pz }, vel: { x: MB.vx, y: MB.vy, z: MB.vz }, spin: { x: MB.wx, y: MB.wy, z: MB.wz } }
  };
};
// First bounce of a state (no path). -> {t, pos, vel, ...} | null
BA.firstBounce = function (state, env) {
  var r = BA.simulate(state, { env: env, bounces: 1, path: false });
  return r.bounces[0] || null;
};

// ------------------------------------------------------------------ solver
var PB = new Body();
var PR = { kind: 0, x: 0, y: 0, z: 0, t: 0, clear: null, cord: false };
function probe(fx, fy, fz, vx, vy, vz, wx, wy, wz, env, dt, maxT) {
  PB.px = fx; PB.py = fy; PB.pz = fz; PB.vx = vx; PB.vy = vy; PB.vz = vz; PB.wx = wx; PB.wy = wy; PB.wz = wz;
  PB.netDone = false; PB.rolling = false; PB.probe = true; PB.hit = 0; PB.clear = null; PB.crossed = false; PB.cord = false;
  var t = 0;
  while (t < maxT) {
    advance(PB, dt, env, null, 0);
    if (PB.hit) break;
    t += dt;
  }
  PR.kind = PB.hit; PR.x = PB.hx; PR.y = PB.hy; PR.z = PB.hz; PR.t = t + PB.hat; PR.clear = PB.clear; PR.cord = PB.cord;
  return PR;
}
BA.solveStats = { calls: 0, evals: 0 };
// Launch from `from` {x,y,z} to land (first bounce) at target {x,z}.
// opts {speed (m/s), top, side (rad/s), env, lob, clearance (m, ball bottom over the tape; default 0),
//       dt (1/120), minScale (0.5), maxScale (1.4)}
// -> {vel, spin, flightTime, ok, net (null | {type:'net', cord, over:false, pos}), clearance, speed, speedScale,
//     land:{x,z}, err (m), elevation, azimuth (rad, yaw convention)}
BA.solve = function (from, target, opts) {
  opts = opts || {};
  var env = opts.env || {}, dt = opts.dt || 1 / 120, top = opts.top || 0, side = opts.side || 0, lob = !!opts.lob;
  var need = opts.clearance == null ? 0 : opts.clearance;
  var fx = from.x, fy = Math.max(from.y, R), fz = from.z;
  var dx = target.x - fx, dz = target.z - fz, dist = Math.sqrt(dx * dx + dz * dz);
  if (dist < 0.3) { dist = 0.3; if (!dx && !dz) dz = 1; }
  var az0 = Math.atan2(dx, dz), sa0 = Math.sin(az0), ca0 = Math.cos(az0);
  var crosses = (fz < 0) !== (target.z < 0);
  var speed0 = opts.speed || 25, maxT = lob ? 7 : 5;
  var TOL = 0.02;
  BA.solveStats.calls++;

  function evalAt(el, az, speed) {
    BA.solveStats.evals++;
    var c = Math.cos(el), sa = Math.sin(az), ca = Math.cos(az);
    var vx = speed * c * sa, vy = speed * Math.sin(el), vz = speed * c * ca;
    // spinVector inline: top about (v_z, 0, -v_x)/|v_h|
    var wx = ca * top, wy = side, wz = -sa * top;
    var p = probe(fx, fy, fz, vx, vy, vz, wx, wy, wz, env, dt, maxT);
    var E = { el: el, az: az, speed: speed, vx: vx, vy: vy, vz: vz, wx: wx, wy: wy, wz: wz, t: p.t, x: p.x, y: p.y, z: p.z, clear: p.clear, net: p.kind === 2, cord: p.cord, timeout: p.kind === 0 };
    var rx = p.x - fx, rz = p.z - fz;
    E.range = rx * sa0 + rz * ca0; E.lat = rx * ca0 - rz * sa0;
    if (E.net) E.g = -(dist + 1);
    else if (E.timeout) E.g = lob ? dist + 1 : -(dist + 1);
    else E.g = E.range - dist;
    return E;
  }
  // Find elevation for range == dist at (az, speed). G = ±g is increasing in el on the searched branch.
  function solveEl(az, speed, prevEl) {
    var sg = lob ? -1 : 1, lo = lob ? 0.6 : -0.5, hi = lob ? 1.38 : 0.66, eA, eB;
    if (prevEl != null) {
      var a2 = Math.max(lo, prevEl - 0.03), b2 = Math.min(hi, prevEl + 0.03);
      eA = evalAt(a2, az, speed); eB = evalAt(b2, az, speed);
      if (!(sg * eA.g <= 0 && sg * eB.g >= 0)) { eA = null; eB = null; }
    }
    if (!eA && lob) {
      eA = evalAt(lo, az, speed);
      if (sg * eA.g > 0) return { status: 'short', best: eA };
      eB = evalAt(hi, az, speed);
      if (sg * eB.g < 0) return { status: 'long', best: eB };
    } else if (!eA) {
      // low branch: scan upward from a geometric guess until the range passes the target; if the
      // range peaks first (fast balls peak at a few degrees), golden-search the peak.
      var start = U.clamp(-Math.atan2(fy - 0.3, dist * 0.5), lo, 0.2), step = 0.1;
      eA = evalAt(start, az, speed);
      if (eA.g > 0) {
        eB = eA; eA = evalAt(lo, az, speed);
        if (eA.g > 0) return { status: 'long', best: eA };
      } else {
        var prev = null;
        for (;;) {
          var el = eA.el + step;
          if (el > hi) return { status: 'short', best: eA };
          var eN = evalAt(el, az, speed);
          if (eN.g >= 0) { eB = eN; break; }
          if (!eN.net && !eA.net && !eN.timeout && eN.range < eA.range) {
            // peak in [prev or eA, eN]: golden section on range
            var ga0 = prev ? prev.el : eA.el - step, gb0 = eN.el, gr = 0.381966, best0 = eA;
            var x1 = ga0 + gr * (gb0 - ga0), x2 = gb0 - gr * (gb0 - ga0), e1 = evalAt(x1, az, speed), e2 = evalAt(x2, az, speed);
            for (var gi = 0; gi < 7; gi++) {
              if ((e1.net ? -1e9 : e1.range) < (e2.net ? -1e9 : e2.range)) { ga0 = x1; x1 = x2; e1 = e2; x2 = gb0 - gr * (gb0 - ga0); e2 = evalAt(x2, az, speed); }
              else { gb0 = x2; x2 = x1; e2 = e1; x1 = ga0 + gr * (gb0 - ga0); e1 = evalAt(x1, az, speed); }
            }
            var pk = (e1.net ? -1e9 : e1.range) > (e2.net ? -1e9 : e2.range) ? e1 : e2;
            if (!pk.net && pk.range > best0.range) best0 = pk;
            if (best0.g < 0) return { status: 'short', best: best0 };
            eB = best0; eA = prev || evalAt(eA.el - step, az, speed);
            if (eA.g >= 0) eA = evalAt(lo, az, speed);
            break;
          }
          prev = eA; eA = eN;
        }
      }
    }
    var a = eA.el, b = eB.el, ga = sg * eA.g, gb = sg * eB.g, last = 0;
    var best = Math.abs(eA.g) < Math.abs(eB.g) ? eA : eB;
    if (eA.net && !eB.net) best = eB;
    for (var i = 0; i < 32 && Math.abs(best.g) >= TOL; i++) {
      var m;
      if (eA.net || eB.net || eA.timeout || eB.timeout) m = (a + b) / 2;
      else { m = (a * gb - b * ga) / (gb - ga); if (!(m > a && m < b)) m = (a + b) / 2; }
      var eM = evalAt(m, az, speed), gm = sg * eM.g;
      if (!eM.net && !eM.timeout && (best.net || Math.abs(eM.g) < Math.abs(best.g))) best = eM;
      if (gm < 0) { a = m; ga = gm; eA = eM; if (last === -1) gb *= 0.5; last = -1; }
      else { b = m; gb = gm; eB = eM; if (last === 1) ga *= 0.5; last = 1; }
      if (b - a < 2e-5) break;
    }
    if (Math.abs(best.g) < TOL * 4 && !best.net) return { status: 'ok', best: best };
    return { status: best.g > 0 ? 'long' : 'short', best: best };
  }
  function atSpeed(speed) {
    var az = az0, res = null, prev = null;
    for (var it = 0; it < 4; it++) {
      res = solveEl(az, speed, prev);
      if (res.status !== 'ok') return res;
      var lat = res.best.lat;
      if (Math.abs(lat) < 0.03) break;
      az -= lat / Math.max(1, res.best.range);
      prev = res.best.el;
    }
    if (res.status === 'ok' && crosses && !res.best.net && (res.best.clear == null || res.best.clear < need)) res.status = 'long';
    return res;
  }
  var scale = 1, longS = null, shortS = null, minS = opts.minScale || 0.5, maxS = opts.maxScale || 1.4;
  var bestRes = null, res;
  for (var k = 0; k < 12; k++) {
    res = atSpeed(speed0 * scale);
    res.scale = scale;
    if (res.status === 'ok') { bestRes = res; break; }
    if (!bestRes || Math.abs(res.best.g) < Math.abs(bestRes.best.g)) bestRes = res;
    if (res.status === 'long') longS = scale; else shortS = scale;
    var next;
    if (longS != null && shortS != null) { if (Math.abs(longS - shortS) < 0.004) break; next = (longS + shortS) / 2; }
    else next = res.status === 'long' ? scale * 0.8 : scale * 1.15;
    next = U.clamp(next, minS, maxS);
    if (next === scale) break;
    scale = next;
  }
  var E = bestRes.best, ok = bestRes.status === 'ok';
  var ex = E.x - target.x, ez = E.z - target.z, err = Math.sqrt(ex * ex + ez * ez);
  if (err > 0.15) ok = false;
  return {
    vel: { x: E.vx, y: E.vy, z: E.vz }, spin: { x: E.wx, y: E.wy, z: E.wz }, flightTime: E.t, ok: ok,
    net: E.net ? { type: 'net', cord: E.cord, over: false, pos: { x: E.x, y: E.y, z: 0 } } : null,
    clearance: E.clear, speed: E.speed, speedScale: bestRes.scale, land: { x: E.x, z: E.z }, err: err,
    elevation: E.el, azimuth: E.az, status: bestRes.status
  };
};

// ------------------------------------------------------------------ line calls
// Contact patch (ball mark) half extents: rx across the travel direction, rz along it, yaw of travel.
// From the impact velocity when known (compression grows with v_y, smear with the horizontal speed),
// else from a speed with a typical 17° impact angle.
BA.footprint = function (vel, speed) {
  var vy, vh, yaw = 0;
  if (vel) { vy = Math.abs(vel.y); vh = Math.sqrt(vel.x * vel.x + vel.z * vel.z); yaw = vh > 0.01 ? Math.atan2(vel.x, vel.z) : 0; }
  else { var s = speed == null ? 20 : speed; vy = 0.29 * s; vh = 0.96 * s; }
  var rx = U.clamp(0.009 + 0.0013 * vy, 0.009, 0.024);
  var rz = U.clamp(rx + 0.0005 * vh, rx, 0.04);
  return { rx: rx, rz: rz, yaw: yaw };
};
// rect {x0,x1,z0,z1, netSide?:'z0'|'z1'} = outer edges of the lines. opts {speed, vel, footprint}
// -> {in, margin (m, >0 inside incl. the contact patch), footprint, edge:'x0'|'x1'|'z0'|'z1'}
BA.lineCall = function (pos, rect, opts) {
  opts = opts || {};
  var fp = opts.footprint || BA.footprint(opts.vel || null, opts.speed);
  var yaw = fp.yaw || 0, sx = Math.sin(yaw), cz = Math.cos(yaw);
  var ex = Math.sqrt(fp.rz * sx * fp.rz * sx + fp.rx * cz * fp.rx * cz);   // patch extent along x
  var ez = Math.sqrt(fp.rz * cz * fp.rz * cz + fp.rx * sx * fp.rx * sx);   // along z
  var x0 = rect.x0, x1 = rect.x1;
  if (rect.netSide) {                    // service box: the centre service line belongs to both boxes
    var half = SC.layout.COURT.lineW / 2;
    if (x0 === 0) x0 = -half;
    if (x1 === 0) x1 = half;
  }
  var m = pos.x - x0 + ex, edge = 'x0', v;
  v = x1 - pos.x + ex; if (v < m) { m = v; edge = 'x1'; }
  if (rect.netSide !== 'z0') { v = pos.z - rect.z0 + ez; if (v < m) { m = v; edge = 'z0'; } }
  if (rect.netSide !== 'z1') { v = rect.z1 - pos.z + ez; if (v < m) { m = v; edge = 'z1'; } }
  return { in: m >= 0, margin: m, footprint: fp, edge: edge };
};
// Singles half court at end (-1 north / +1 south), with the net edge marked.
BA.halfCourt = function (end) {
  var C = SC.layout.COURT;
  return end < 0 ? { x0: -C.halfWS, x1: C.halfWS, z0: -C.halfL, z1: 0, netSide: 'z1' } : { x0: -C.halfWS, x1: C.halfWS, z0: 0, z1: C.halfL, netSide: 'z0' };
};
BA.serviceBox = function (receiverEnd, side) { return SC.layout.serviceBox(receiverEnd, side); };
// Court lines relevant to singles: {id, axis:'x' (constant x, runs along z)|'z', c (outer edge), w, inward (-1|0|1), a, b (extent)}
BA.lines = function () {
  if (BA._lines) return BA._lines;
  var C = SC.layout.COURT, L = [];
  [-1, 1].forEach(function (s) {
    L.push({ id: (s < 0 ? 'W' : 'E') + ' sideline', axis: 'x', c: s * C.halfWS, w: C.lineW, inward: -s, a: -C.halfL, b: C.halfL });
    L.push({ id: (s < 0 ? 'N' : 'S') + ' baseline', axis: 'z', c: s * C.halfL, w: C.baselineW, inward: -s, a: -C.halfWD, b: C.halfWD });
    L.push({ id: (s < 0 ? 'N' : 'S') + ' service line', axis: 'z', c: s * C.serviceZ, w: C.lineW, inward: -s, a: -C.halfWS, b: C.halfWS });
  });
  L.push({ id: 'centre service line', axis: 'x', c: 0, w: C.lineW, inward: 0, a: -C.serviceZ, b: C.serviceZ });
  BA._lines = L;
  return L;
};
// Nearest line to a ground point -> {line, dist (to the painted strip, 0 if on it), centre (strip centre coordinate), along}
BA.nearestLine = function (p) {
  var best = null;
  BA.lines().forEach(function (l) {
    var mid = l.inward === 0 ? l.c : l.c + l.inward * l.w / 2;
    var across = l.axis === 'x' ? p.x : p.z, along = l.axis === 'x' ? p.z : p.x;
    var dAcross = Math.max(0, Math.abs(across - mid) - l.w / 2);
    var dAlong = along < l.a ? l.a - along : (along > l.b ? along - l.b : 0);
    var d = Math.sqrt(dAcross * dAcross + dAlong * dAlong);
    if (!best || d < best.dist) best = { line: l, dist: d, centre: mid, along: U.clamp(along, l.a, l.b) };
  });
  return best;
};

BA.init = function () { BA._lines = null; };

// ------------------------------------------------------------------ visuals
var V = null;                        // visual state (null in headless mode)
var TRAIL_N = 10;
var SPEED_STOPS = [[0, 'ball'], [90, 'yellow'], [150, 'amber'], [200, 'orange']];
var stopRGB = null, tmpRGB = [0, 0, 0];
function speedColour(kmh) {
  var i = 0;
  while (i < SPEED_STOPS.length - 2 && kmh > SPEED_STOPS[i + 1][0]) i++;
  var a = SPEED_STOPS[i], b = SPEED_STOPS[i + 1], t = U.clamp((kmh - a[0]) / (b[0] - a[0]), 0, 1);
  var ca = stopRGB[i], cb = stopRGB[i + 1];
  tmpRGB[0] = ca[0] + (cb[0] - ca[0]) * t; tmpRGB[1] = ca[1] + (cb[1] - ca[1]) * t; tmpRGB[2] = ca[2] + (cb[2] - ca[2]) * t;
  return tmpRGB;
}
function camFwd(out) {
  var vd = SC.cam.viewDir ? SC.cam.viewDir() : { x: 0.7, z: 0.7, elev: 30 }, el = vd.elev * Math.PI / 180, c = Math.cos(el);
  out.x = -vd.x * c; out.y = -Math.sin(el); out.z = -vd.z * c;
  return out;
}
function texel() { return SC.render && SC.render.texelWorld && SC.cam ? SC.render.texelWorld(SC.cam.zoom) : 0.1; }

BA.initVisual = function () {
  V = { trail: [], fwd: { x: 0, y: -1, z: 0 } };
  stopRGB = SPEED_STOPS.map(function (s) { return SC.palette.rgb(SC.palette.hex(s[1])); });
  var ballMat = new THREE.MeshLambertMaterial({ color: SC.palette.c.ball, emissive: SC.palette.c.ball, emissiveIntensity: 0.35 });
  V.ball = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), ballMat);
  V.ball.castShadow = false; V.ball.visible = false;
  BA.mesh = V.ball;
  SC.render.add(V.ball);
  V.shadowMat = new THREE.MeshBasicMaterial({ color: SC.palette.c.ink, transparent: true, opacity: 0.35, depthWrite: false });
  V.shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 12), V.shadowMat);
  V.shadow.rotation.x = -Math.PI / 2; V.shadow.visible = false; V.shadow.renderOrder = 2;
  SC.render.add(V.shadow);
  // trail ribbon: 2 vertices per sample
  var g = new THREE.BufferGeometry();
  V.trailPos = new Float32Array(TRAIL_N * 2 * 3);
  V.trailCol = new Float32Array(TRAIL_N * 2 * 3);
  g.setAttribute('position', new THREE.BufferAttribute(V.trailPos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(V.trailCol, 3));
  var idx = [];
  for (var i = 0; i < TRAIL_N - 1; i++) { var a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  g.setIndex(idx);
  V.trailGeo = g;
  V.trailMesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide }));
  V.trailMesh.frustumCulled = false; V.trailMesh.visible = false; V.trailMesh.renderOrder = 3;
  SC.render.add(V.trailMesh);
  for (var k = 0; k < TRAIL_N; k++) V.trail.push({ x: 0, y: 0, z: 0, kmh: 0 });
  V.trailCount = 0;
  tlInit();
};

function updateBall() {
  var b = SC.state.view.ball, vis = !!(b && b.visible) && b.pos.y > -5;
  V.ball.visible = vis; V.shadow.visible = vis;
  if (!vis) { V.trailCount = 0; V.trailMesh.visible = false; return; }
  var tw = texel(), rv = Math.max(R, tw * 0.9);
  V.ball.scale.set(rv, rv, rv);
  V.ball.position.set(b.pos.x, b.pos.y, b.pos.z);
  var hgt = Math.max(0, b.pos.y - R), sr = rv * (1.1 + hgt * 0.12);
  V.shadow.scale.set(sr, sr, sr);
  V.shadow.position.set(b.pos.x, 0.012, b.pos.z);
  V.shadowMat.opacity = 0.38 / (1 + hgt * 0.5);
  updateTrail(b, rv);
}
function updateTrail(b, rv) {
  var T = V.trail;
  if (!b.inPlay || b.held != null) { V.trailCount = 0; V.trailMesh.visible = false; return; }
  var head = V.trailCount ? T[0] : null;
  if (head) {
    var dx = b.pos.x - head.x, dy = b.pos.y - head.y, dz = b.pos.z - head.z, d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > 16) V.trailCount = 0;                 // teleport (new shot / replay jump)
    else if (d2 < 0.01) { V.trailMesh.visible = V.trailCount > 1; head.x = b.pos.x; head.y = b.pos.y; head.z = b.pos.z; if (V.trailCount > 1) buildTrail(rv); return; }
  }
  // shift and push the new head
  var last = T[TRAIL_N - 1];
  for (var i = TRAIL_N - 1; i > 0; i--) T[i] = T[i - 1];
  T[0] = last;
  last.x = b.pos.x; last.y = b.pos.y; last.z = b.pos.z; last.kmh = b.speedKmh || 0;
  V.trailCount = Math.min(TRAIL_N, V.trailCount + 1);
  V.trailMesh.visible = V.trailCount > 1;
  if (V.trailCount > 1) buildTrail(rv);
}
function buildTrail(rv) {
  var T = V.trail, n = V.trailCount, P = V.trailPos, C = V.trailCol, f = camFwd(V.fwd);
  for (var i = 0; i < TRAIL_N; i++) {
    var k = i < n ? i : n - 1, p = T[k];
    var a = T[Math.max(0, k - 1)], c = T[Math.min(n - 1, k + 1)];
    var tx = a.x - c.x, ty = a.y - c.y, tz = a.z - c.z;
    var sx = ty * f.z - tz * f.y, sy = tz * f.x - tx * f.z, sz = tx * f.y - ty * f.x, sl = Math.sqrt(sx * sx + sy * sy + sz * sz);
    var w = i < n ? rv * 0.9 * (1 - i / n) : 0;
    if (sl > 1e-6) { sx = sx / sl * w; sy = sy / sl * w; sz = sz / sl * w; } else { sx = 0; sy = 0; sz = 0; }
    var o = i * 6;
    P[o] = p.x + sx; P[o + 1] = p.y + sy; P[o + 2] = p.z + sz;
    P[o + 3] = p.x - sx; P[o + 4] = p.y - sy; P[o + 5] = p.z - sz;
    var col = speedColour(p.kmh);
    C[o] = C[o + 3] = col[0]; C[o + 1] = C[o + 4] = col[1]; C[o + 2] = C[o + 5] = col[2];
  }
  V.trailGeo.attributes.position.needsUpdate = true;
  V.trailGeo.attributes.color.needsUpdate = true;
}

BA.update = function (dt, info) {
  if (!V) return;
  updateBall();
  tlUpdate(info && info.realDt != null ? info.realDt : dt);
};

// ------------------------------------------------------------------ TrueLine 3D replay
var TL_DUR = 4.0, TL_FLIGHT = [0.25, 1.75];
var TLV = null;      // persistent meshes/materials
var TLS = null;      // current show state
var tmpV = null;
function tlInit() {
  tmpV = new THREE.Vector3();
  var g = new THREE.Group();
  g.visible = false;
  var basic = function (c, o) {
    var m = new THREE.MeshBasicMaterial({ color: SC.palette.hex(c), transparent: !!(o && o.opacity != null), opacity: o && o.opacity != null ? o.opacity : 1, depthWrite: !(o && o.opacity != null), side: THREE.DoubleSide });
    return m;
  };
  TLV = { group: g };
  TLV.arcMat = basic('glow');
  TLV.glowMat = basic('cyan', { opacity: 0.35 });
  TLV.ghost = new THREE.Mesh(new THREE.SphereGeometry(R, 10, 8), basic('ball', { opacity: 0.85 }));
  TLV.ghostShadow = new THREE.Mesh(new THREE.CircleGeometry(R * 1.1, 12), basic('ink', { opacity: 0.35 }));
  TLV.ghostShadow.rotation.x = -Math.PI / 2;
  TLV.markMat = basic('lime', { opacity: 0.9 });
  TLV.mark = new THREE.Mesh(new THREE.CircleGeometry(1, 24), TLV.markMat);
  TLV.mark.rotation.order = 'YXZ'; TLV.mark.rotation.x = -Math.PI / 2;
  TLV.lineMat = basic('cyan', { opacity: 0.85 });
  TLV.line = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), TLV.lineMat);
  TLV.line.rotation.x = -Math.PI / 2;
  TLV.labelTex = SC.geo.canvasTex(64, 28, null);
  TLV.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: TLV.labelTex.tex, transparent: true, depthTest: false, depthWrite: false }));
  TLV.label.renderOrder = 20;
  [TLV.ghost, TLV.ghostShadow, TLV.mark, TLV.line, TLV.label].forEach(function (m) { m.renderOrder = m.renderOrder || 12; m.frustumCulled = false; g.add(m); });
  SC.render.add(g);
}
function tlPath(cc, mark) {
  var src = cc.path || [], pts = [], i;
  var stride = Math.max(1, Math.ceil(src.length / 40));
  for (i = 0; i < src.length; i += stride) pts.push(src[i]);
  if (src.length && pts[pts.length - 1] !== src[src.length - 1]) pts.push(src[src.length - 1]);
  var out = [];
  pts.forEach(function (p) {
    if (!p || !isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) return;
    var q = out[out.length - 1];
    if (q && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) + Math.abs(q.z - p.z) < 0.01) return;
    out.push(new THREE.Vector3(p.x, Math.max(R, p.y), p.z));
  });
  if (out.length < 2) {
    // synthesise an incoming arc toward the mark (from the net side)
    var yaw = cc.footprint && cc.footprint.yaw != null ? cc.footprint.yaw : (mark.z < 0 ? Math.PI : 0);
    var dx = Math.sin(yaw), dz = Math.cos(yaw);
    out = [];
    for (i = 0; i <= 12; i++) {
      var u = i / 12, back = (1 - u) * 9;
      out.push(new THREE.Vector3(mark.x - dx * back, R + 1.3 * (1 - u) + 1.2 * u * (1 - u), mark.z - dz * back));
    }
  }
  var l = out[out.length - 1];
  if (Math.abs(l.x - mark.x) + Math.abs(l.z - mark.z) > 0.03 || l.y > 0.1) out.push(new THREE.Vector3(mark.x, R, mark.z));
  else l.set(mark.x, R, mark.z);
  return out;
}
function tlLabel(isIn, mm) {
  var col = SC.palette.css(isIn ? 'lime' : 'red');
  TLV.labelTex.redraw(function (ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = SC.palette.css('ink'); ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = col; ctx.fillRect(0, 0, w, 1); ctx.fillRect(0, h - 1, w, 1); ctx.fillRect(0, 0, 1, h); ctx.fillRect(w - 1, 0, 1, h);
    SC.font.draw(ctx, isIn ? 'IN' : 'OUT', w / 2, 3, { scale: 2, color: col, align: 'center' });
    SC.font.draw(ctx, mm + ' MM', w / 2, 19, { scale: 1, color: SC.palette.css('chalk'), align: 'center' });
  });
}
function tlShot(target, zoom, yawDeg, elev) {
  if (SC.cam && SC.cam.cinematic) SC.cam.cinematic({ target: target, yaw: yawDeg, elev: elev, zoom: zoom });
}
BA.trueLine = {
  active: false,
  // closeCall per ARCHITECTURE §9. -> Task (finishes after ~4 s real time, or when hide() is called)
  show: function (cc) {
    if (!V || !TLV || !cc || !cc.pos) return U.doneTask('trueline');
    if (TLS) BA.trueLine.hide();
    var task = U.task('trueline');
    try {
      var mark = { x: cc.pos.x, z: cc.pos.z };
      var margin = cc.margin == null ? 0 : cc.margin;
      var truth = cc.truth || (margin >= 0 ? 'in' : 'out'), isIn = truth === 'in';
      var pts = tlPath(cc, mark);
      var curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
      var segs = Math.min(72, Math.max(12, pts.length * 3)), radial = 5;
      var arcGeo = new THREE.TubeGeometry(curve, segs, 0.011, radial, false);
      var glowGeo = new THREE.TubeGeometry(curve, segs, 0.026, radial, false);
      var arc = new THREE.Mesh(arcGeo, TLV.arcMat), glow = new THREE.Mesh(glowGeo, TLV.glowMat);
      arc.frustumCulled = false; glow.frustumCulled = false; arc.renderOrder = 11; glow.renderOrder = 12;
      TLV.group.add(arc); TLV.group.add(glow);
      // ball mark
      var a = pts[pts.length - 2], b = pts[pts.length - 1];
      var fp = cc.footprint || BA.footprint(null, 25);
      var yaw = fp.yaw != null ? fp.yaw : Math.atan2(b.x - a.x, b.z - a.z);
      TLV.mark.position.set(mark.x, 0.018, mark.z);
      TLV.mark.rotation.set(-Math.PI / 2, 0, 0); TLV.mark.rotation.z = yaw;   // local y (rz) along travel
      TLV.mark.userData.rx = fp.rx || 0.02; TLV.mark.userData.rz = fp.rz || 0.03;
      TLV.mark.scale.set(0.001, 0.001, 1);
      TLV.markMat.color.setHex(SC.palette.hex(isIn ? 'lime' : 'red'));
      // highlighted line segment
      var nl = BA.nearestLine(mark), L = nl.line, segLen = 1.6;
      var s0 = Math.max(L.a, nl.along - segLen / 2), s1 = Math.min(L.b, nl.along + segLen / 2), sm = (s0 + s1) / 2;
      if (L.axis === 'x') { TLV.line.position.set(nl.centre, 0.014, sm); TLV.line.scale.set(L.w + 0.01, s1 - s0, 1); }
      else { TLV.line.position.set(sm, 0.014, nl.centre); TLV.line.scale.set(s1 - s0, L.w + 0.01, 1); }
      // label
      tlLabel(isIn, Math.round(Math.abs(margin) * 1000));
      TLV.label.position.set(mark.x, 0.62, mark.z);
      TLV.label.visible = false;
      TLV.ghost.visible = true; TLV.ghostShadow.visible = true;
      arcGeo.setDrawRange(0, 0); glowGeo.setDrawRange(0, 0);
      // camera: wide on the flight, then close on the mark looking along the line
      var tdx = b.x - a.x, tdz = b.z - a.z;
      var lineYaw;
      if (L.axis === 'x') lineYaw = tdz >= 0 ? 180 : 0;                  // look along the sideline from behind the ball
      else lineYaw = (Math.abs(tdx) > 0.05 ? (tdx > 0 ? -90 : 90) : (mark.x > 0 ? 90 : -90));
      var off = (L.axis === 'x' ? (mark.x > 0 ? -1 : 1) : (mark.z > 0 ? -1 : 1)) * 28;
      var mid = pts[Math.floor(pts.length * 0.55)];
      TLS = {
        task: task, t: 0, curve: curve, arc: arc, glow: glow, segs: segs, radial: radial, isIn: isIn,
        mark: mark, closeShot: false, yaw: lineYaw + off,
        wide: { target: { x: (mid.x + mark.x) / 2, y: 0.4, z: (mid.z + mark.z) / 2 }, zoom: U.clamp(Math.sqrt(Math.pow(mid.x - mark.x, 2) + Math.pow(mid.z - mark.z, 2)) * 1.2 + 3, 5, 16) }
      };
      tlShot(TLS.wide.target, TLS.wide.zoom, TLS.yaw, 30);
      TLV.group.visible = true;
      BA.trueLine.active = true;
      tlUpdate(0);
    } catch (e) {
      console.warn('[ball] trueLine.show failed', e);
      BA.trueLine.hide();
      task.finish(null);
    }
    return task;
  },
  hide: function () {
    var s = TLS;
    TLS = null;
    BA.trueLine.active = false;
    if (TLV) {
      TLV.group.visible = false;
      if (s) {
        [s.arc, s.glow].forEach(function (m) { if (m) { TLV.group.remove(m); m.geometry.dispose(); } });
      }
    }
    if (SC.cam && SC.cam.endCinematic) SC.cam.endCinematic();
    if (s && s.task && !s.task.done) s.task.finish({ truth: s.isIn ? 'in' : 'out' });
  }
};
function tlUpdate(rdt) {
  var s = TLS;
  if (!s) return;
  s.t += Math.min(rdt || 0, 0.1);
  var t = s.t;
  // arc reveal
  var reveal = U.clamp((t - TL_FLIGHT[0]) / (TL_FLIGHT[1] - TL_FLIGHT[0]), 0, 1);
  var segN = Math.ceil(reveal * s.segs) * s.radial * 6;
  s.arc.geometry.setDrawRange(0, segN); s.glow.geometry.setDrawRange(0, segN);
  // ghost ball along the path (time-uniform parameter)
  s.curve.getPoint(reveal, tmpV);
  TLV.ghost.position.copy(tmpV);
  TLV.ghostShadow.position.set(tmpV.x, 0.016, tmpV.z);
  var landed = t >= TL_FLIGHT[1];
  if (landed) {
    var sq = U.clamp((t - TL_FLIGHT[1]) / 0.12, 0, 1);
    TLV.ghost.scale.set(1 + 0.25 * (1 - sq), 1 - 0.35 * (1 - sq), 1 + 0.25 * (1 - sq));
    TLV.ghost.material.opacity = 0.85 * (1 - U.clamp((t - TL_FLIGHT[1] - 0.4) / 0.5, 0, 1));
  } else { TLV.ghost.scale.set(1, 1, 1); TLV.ghost.material.opacity = 0.85; }
  // ball mark grows in, the line pulses
  var mg = U.ease(U.clamp((t - TL_FLIGHT[1]) / 0.3, 0, 1));
  TLV.mark.scale.set(Math.max(0.001, TLV.mark.userData.rx * mg), Math.max(0.001, TLV.mark.userData.rz * mg), 1);
  TLV.lineMat.opacity = landed ? 0.6 + 0.35 * Math.abs(Math.sin((t - TL_FLIGHT[1]) * 5)) : 0.5;
  // camera: close-up on the mark after the landing
  if (!s.closeShot && t >= TL_FLIGHT[1] - 0.25) {
    s.closeShot = true;
    tlShot({ x: s.mark.x, y: 0.12, z: s.mark.z }, 2.6, s.yaw, 26);
  }
  // label pop
  if (t >= TL_FLIGHT[1] + 0.3) {
    TLV.label.visible = true;
    var tw = texel(), pop = 1 + 0.25 * Math.max(0, 1 - (t - TL_FLIGHT[1] - 0.3) / 0.2);
    TLV.label.scale.set(64 * tw * pop, 28 * tw * pop, 1);
    TLV.label.position.y = 0.25 + 22 * tw;
  }
  if (t >= TL_DUR) {
    var task = s.task;
    task.finish({ truth: s.isIn ? 'in' : 'out' });
    BA.trueLine.hide();
  }
}
