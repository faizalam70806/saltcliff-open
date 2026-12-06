// core/camera.js — orthographic dimetric camera rig: modes, 90° snaps (Q/E), smooth wheel zoom,
// left-drag orbit, right-drag pan, touch, follow mode (F), cinematic overrides, pixel snapping.
// Writes: SC.cam
//
// yaw (deg): 0 = camera south of the target looking north; 45 = from the south-east (default).
// elev (deg): 0 horizon .. 90 straight down. zoom: visible world height in metres.

var CAM = SC.module('cam', { order: 90 });
var U = SC.util, DEG = Math.PI / 180;
CAM.DIST = 320;               // camera distance from target along the view direction
CAM.mode = 'free';
CAM.quarter = 0;              // Q/E quarter turns applied on top of a preset yaw
CAM.follow = false;
CAM.zoom = 64; CAM.yaw = 45; CAM.elev = 30;
CAM.target = { x: 0, y: 0, z: 0 };
var goal = { x: 0, y: 0, z: 0, yaw: 45, elev: 30, zoom: 64 };
var cine = null;              // cinematic override goal
var shake = 0;
CAM.goal = goal;

function preset(mode) { return SC.layout.CAMERA_PRESETS[mode] || SC.layout.CAMERA_PRESETS.free; }
function applyPreset(mode, keepQuarter) {
  var p = preset(mode);
  goal.x = p.target.x; goal.y = p.target.y; goal.z = p.target.z;
  goal.zoom = p.zoom; goal.elev = p.elev;
  if (!keepQuarter) CAM.quarter = 0;
  goal.yaw = p.yaw + CAM.quarter * 90;
}
CAM.setMode = function (mode, opts) {
  if (!SC.layout.CAMERA_PRESETS[mode]) return;
  var prev = CAM.mode;
  CAM.mode = mode;
  applyPreset(mode, true);
  if (opts && opts.instant) snapToGoal();
  if (SC.settings.get('camMode') !== mode) SC.settings.set('camMode', mode);
  if (prev !== mode) SC.bus.emit('cam:mode', { mode: mode });
};
CAM.reset = function () {
  CAM.quarter = 0; CAM.follow = false; cine = null;
  if (SC.settings.get('follow')) SC.settings.set('follow', false);
  CAM.setMode('free');
  applyPreset('free', false);
};
// dir: +1 = clockwise (E), -1 = counter-clockwise (Q)
CAM.rotate = function (dir) {
  CAM.quarter = (CAM.quarter + dir + 4) % 4;
  if (CAM.mode === 'free') {
    var snapped = Math.round((goal.yaw - 45) / 90) * 90 + 45;
    goal.yaw = snapped + dir * 90;
  } else {
    goal.yaw = goal.yaw + dir * 90;
  }
  SC.bus.emit('cam:rotate', { quarter: CAM.quarter });
};
CAM.setFollow = function (on) {
  CAM.follow = !!on;
  if (SC.settings.get('follow') !== CAM.follow) SC.settings.set('follow', CAM.follow);
};
// Temporary shot used by TrueLine reviews, ceremony etc. {target:{x,y,z}, yaw, elev, zoom}
CAM.cinematic = function (shot) { cine = { x: shot.target.x, y: shot.target.y || 0, z: shot.target.z, yaw: shot.yaw == null ? CAM.yaw : shot.yaw, elev: shot.elev == null ? 35 : shot.elev, zoom: shot.zoom || 8 }; };
CAM.endCinematic = function () { cine = null; };
CAM.inCinematic = function () { return !!cine; };
CAM.shake = function (amount) { shake = Math.max(shake, amount || 0.2); };
function snapToGoal() { CAM.target.x = goal.x; CAM.target.y = goal.y; CAM.target.z = goal.z; CAM.yaw = goal.yaw; CAM.elev = goal.elev; CAM.zoom = goal.zoom; }

// Where follow mode looks: the ball while in play, else the two players
CAM.followPoint = function () {
  var v = SC.state.view;
  if (v.ball && v.ball.visible && v.ball.inPlay) return { x: v.ball.pos.x * 0.7, y: 0.5, z: v.ball.pos.z * 0.75 };
  var a = v.players[0].pos, b = v.players[1].pos;
  return { x: (a.x + b.x) / 2, y: 0.5, z: (a.z + b.z) / 2 };
};

CAM.init = function () {
  CAM.camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 1, 900);
};
CAM.initVisual = function () {
  CAM.mode = SC.settings.get('camMode') || 'free';
  applyPreset(CAM.mode, false);
  snapToGoal();
  CAM.follow = !!SC.settings.get('follow');
  SC.bus.on('setting:changed', function (e) {
    if (e.key === 'camMode' && e.value !== CAM.mode) CAM.setMode(e.value);
    if (e.key === 'follow') CAM.follow = !!e.value;
  });
  CAM.apply();
  if (!SC.render.canvas) return;
  bindInput(SC.render.canvas);
};

// ---------------------------------------------------------------- input
function bindInput(el) {
  var pointers = {}, drag = null;
  el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  el.addEventListener('pointerdown', function (e) {
    el.setPointerCapture && el.setPointerCapture(e.pointerId);
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(pointers);
    if (ids.length === 2) { drag = { kind: 'pinch', d0: pinchDist(), zoom0: goal.zoom, c0: pinchCentre() }; return; }
    drag = { kind: (e.button === 2 || e.button === 1 || e.shiftKey) ? 'pan' : 'orbit', x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), moved: 0, button: e.button };
  });
  el.addEventListener('pointermove', function (e) {
    if (!pointers[e.pointerId]) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    if (!drag) return;
    if (drag.kind === 'pinch') {
      if (Object.keys(pointers).length < 2) return;
      var d = pinchDist(), c = pinchCentre();
      goal.zoom = U.clamp(drag.zoom0 * drag.d0 / Math.max(10, d), 4, 260);
      panBy(c.x - drag.c0.x, c.y - drag.c0.y); drag.c0 = c;
      return;
    }
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.moved < 4) return;
    if (drag.kind === 'orbit') {
      toFree();
      goal.yaw -= dx * 0.35;
      goal.elev = U.clamp(goal.elev + dy * 0.25, 4, 89.4);
    } else {
      toFree();
      panBy(dx, dy);
    }
  });
  function end(e) {
    if (drag && drag.kind !== 'pinch' && drag.moved < 6 && performance.now() - drag.t < 500 && drag.button === 0) {
      SC.bus.emit('cam:click', { clientX: e.clientX, clientY: e.clientY, ground: CAM.screenToGround(e.clientX, e.clientY, 0) });
    }
    delete pointers[e.pointerId];
    if (Object.keys(pointers).length === 0) drag = null;
  }
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('wheel', function (e) {
    e.preventDefault();
    var dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    goal.zoom = U.clamp(goal.zoom * Math.exp(dy * 0.0012), 4, 260);
  }, { passive: false });
  window.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName) || '';
    if (/INPUT|SELECT|TEXTAREA/.test(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
    var k = e.key.toLowerCase();
    if (k === 'q') CAM.rotate(-1);
    else if (k === 'e') CAM.rotate(1);
    else if (k === 'f') CAM.setFollow(!CAM.follow);
  });
  function pinchDist() { var p = Object.keys(pointers).map(function (k) { return pointers[k]; }); return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); }
  function pinchCentre() { var p = Object.keys(pointers).map(function (k) { return pointers[k]; }); return { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 }; }
}
function toFree() {
  if (CAM.mode !== 'free') { CAM.mode = 'free'; SC.settings.set('camMode', 'free'); SC.bus.emit('cam:mode', { mode: 'free' }); }
}
// pan by screen pixels (CSS)
function panBy(dx, dy) {
  var R = SC.render, perPx = goal.zoom / Math.max(1, R.cssH || 600);
  var yaw = goal.yaw * DEG, elev = goal.elev * DEG;
  // camera right (on ground) and forward-on-ground
  var rx = Math.cos(yaw), rz = -Math.sin(yaw);
  var fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  var k = 1 / Math.max(0.25, Math.sin(elev));
  goal.x += (-dx * rx + dy * fx * k) * perPx;
  goal.z += (-dx * rz + dy * fz * k) * perPx;
  goal.x = U.clamp(goal.x, -110, 110); goal.z = U.clamp(goal.z, -100, 110);
}

// ---------------------------------------------------------------- per frame
CAM.update = function (dt, info) {
  var rdt = Math.min(info.realDt, 0.1);
  if (CAM.follow && !cine) {
    var f = CAM.followPoint();
    goal.x = U.damp(goal.x, f.x, 3, rdt); goal.z = U.damp(goal.z, f.z, 3, rdt); goal.y = U.damp(goal.y, f.y, 3, rdt);
  }
  var G = cine || goal, rate = cine ? 3.2 : 7;
  CAM.target.x = U.damp(CAM.target.x, G.x, rate, rdt);
  CAM.target.y = U.damp(CAM.target.y, G.y, rate, rdt);
  CAM.target.z = U.damp(CAM.target.z, G.z, rate, rdt);
  CAM.yaw = CAM.yaw + U.wrapAngle((G.yaw - CAM.yaw) * DEG) / DEG * (1 - Math.exp(-rate * rdt));
  CAM.elev = U.damp(CAM.elev, G.elev, rate, rdt);
  CAM.zoom = Math.exp(U.damp(Math.log(CAM.zoom), Math.log(G.zoom), rate, rdt));
  if (shake > 0) shake = Math.max(0, shake - rdt * 1.5);
  CAM.apply();
};

var _snapTmp = null;
CAM.apply = function () {
  var c = CAM.camera, R = SC.render;
  if (!c) return;
  var yaw = CAM.yaw * DEG, elev = CAM.elev * DEG;
  var dir = { x: Math.sin(yaw) * Math.cos(elev), y: Math.sin(elev), z: Math.cos(yaw) * Math.cos(elev) };
  var t = CAM.target, sx = 0, sy = 0;
  if (shake > 0) { var rs = SC.rng.stream('camshake'); sx = rs.float(-1, 1) * shake; sy = rs.float(-1, 1) * shake; }
  var px = t.x + dir.x * CAM.DIST + sx, py = t.y + dir.y * CAM.DIST + sy, pz = t.z + dir.z * CAM.DIST;
  c.position.set(px, py, pz);
  c.up.set(0, 1, 0);
  c.lookAt(t.x + sx, t.y + sy, t.z);
  var tw = R.texelWorld(CAM.zoom);
  var halfW = R.lowW * tw / 2, halfH = R.lowH * tw / 2;
  c.left = -halfW; c.right = halfW; c.top = halfH; c.bottom = -halfH;
  // low views (baseline, after quarter turns) clip whatever stands more than ~20 m in front of the target
  c.near = CAM.elev < 16 ? CAM.DIST - 20 : 1; c.far = CAM.DIST * 2.4;
  c.updateMatrixWorld(true);
  // pixel snapping: move the camera to the nearest texel in its own right/up plane
  var e = c.matrixWorld.elements;
  var right = { x: e[0], y: e[1], z: e[2] }, up = { x: e[4], y: e[5], z: e[6] };
  var pr = px * right.x + py * right.y + pz * right.z, pu = px * up.x + py * up.y + pz * up.z;
  var qr = Math.round(pr / tw), qu = Math.round(pu / tw);
  var dr = qr * tw - pr, du = qu * tw - pu;
  c.position.set(px + right.x * dr + up.x * du, py + right.y * dr + up.y * du, pz + right.z * dr + up.z * du);
  c.updateProjectionMatrix();
  c.updateMatrixWorld(true);
  R.snap.x = -dr / tw; R.snap.y = -du / tw;
  R.ditherOrigin.x = qr; R.ditherOrigin.y = qu;
  CAM._true = { px: px, py: py, pz: pz, right: right, up: up, fwd: { x: -dir.x, y: -dir.y, z: -dir.z }, tw: tw };
};

// Client (CSS px) -> world point on the horizontal plane y = h (null if parallel)
CAM.screenToGround = function (clientX, clientY, h) {
  var R = SC.render, T = CAM._true;
  if (!T || !R.canvas) return null;
  var rect = R.canvas.getBoundingClientRect();
  var dxPx = (clientX - rect.left - rect.width / 2) * R.dpr / R.scale;   // texels from centre
  var dyPx = -(clientY - rect.top - rect.height / 2) * R.dpr / R.scale;
  var ox = T.px + T.right.x * dxPx * T.tw + T.up.x * dyPx * T.tw;
  var oy = T.py + T.right.y * dxPx * T.tw + T.up.y * dyPx * T.tw;
  var oz = T.pz + T.right.z * dxPx * T.tw + T.up.z * dyPx * T.tw;
  if (Math.abs(T.fwd.y) < 1e-4) return null;
  var k = ((h || 0) - oy) / T.fwd.y;
  return { x: ox + T.fwd.x * k, z: oz + T.fwd.z * k };
};
// World point -> client CSS px ({x, y, visible})
CAM.project = function (p) {
  var R = SC.render, T = CAM._true;
  if (!T || !R.canvas) return { x: 0, y: 0, visible: false };
  var rx = p.x - T.px, ry = p.y - T.py, rz = p.z - T.pz;
  var u = (rx * T.right.x + ry * T.right.y + rz * T.right.z) / T.tw, v = (rx * T.up.x + ry * T.up.y + rz * T.up.z) / T.tw;
  var rect = R.canvas.getBoundingClientRect();
  var x = rect.left + rect.width / 2 + u * R.scale / R.dpr, y = rect.top + rect.height / 2 - v * R.scale / R.dpr;
  return { x: x, y: y, visible: x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom };
};
// Horizontal unit vector from the target toward the camera (x,z) and elevation in degrees
CAM.viewDir = function () { var y = CAM.yaw * DEG; return { x: Math.sin(y), z: Math.cos(y), elev: CAM.elev }; };
