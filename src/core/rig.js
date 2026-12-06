// core/rig.js — the shared character skeleton, pose format, mirroring and forward kinematics.
// Writes: SC.rig
// People builds meshes on this skeleton; strokes produces poses for it. Headless (no THREE).
//
// Rig local axes: +Z forward (the way the character faces), +Y up, +X = the character's LEFT.
// Rest pose: standing straight, arms hanging down, racket hanging down from the dominant hand.
// A joint rotation is Euler [rx, ry, rz] (radians, order XYZ, like THREE) in the parent's frame,
// applied at the joint pivot, relative to the rest pose. Offsets are for a 1.80 m person and are
// scaled uniformly by height / 1.80.
//   shoulder rx < 0 swings the arm forward/up; rz < 0 lifts the RIGHT arm sideways (outwards),
//   rz > 0 lifts the LEFT arm sideways. spine ry > 0 turns the chest toward the character's left.

var RG = SC.module('rig', { headless: true, order: 0 });

RG.BASE_HEIGHT = 1.80;
// name: [parent, offset from parent pivot at rest (x,y,z)]
RG.JOINTS = {
  hips:      [null,        [0, 0.98, 0]],
  spine:     ['hips',      [0, 0.02, 0]],
  head:      ['spine',     [0, 0.54, 0]],    // neck pivot; head box sits above
  shoulderR: ['spine',     [-0.20, 0.42, 0]],
  elbowR:    ['shoulderR', [0, -0.29, 0]],
  wristR:    ['elbowR',    [0, -0.26, 0]],
  shoulderL: ['spine',     [0.20, 0.42, 0]],
  elbowL:    ['shoulderL', [0, -0.29, 0]],
  wristL:    ['elbowL',    [0, -0.26, 0]],
  hipR:      ['hips',      [-0.10, -0.04, 0]],
  kneeR:     ['hipR',      [0, -0.44, 0]],
  ankleR:    ['kneeR',     [0, -0.44, 0]],
  hipL:      ['hips',      [0.10, -0.04, 0]],
  kneeL:     ['hipL',      [0, -0.44, 0]],
  ankleL:    ['kneeL',     [0, -0.44, 0]],
  racket:    ['wristR',    [0, -0.07, 0]]    // re-parented to wristL for left-handers (see mirror)
};
RG.ORDER = ['hips', 'spine', 'head', 'shoulderR', 'elbowR', 'wristR', 'shoulderL', 'elbowL', 'wristL',
  'hipR', 'kneeR', 'ankleR', 'hipL', 'kneeL', 'ankleL', 'racket'];
// Racket in its joint frame (rest: hanging down): grip at origin, shaft along -Y,
// head centre (sweet spot) at (0, -0.50, 0), string face normal along +-X. Length 0.685 m.
RG.RACKET = { length: 0.685, sweet: [0, -0.50, 0], headRadius: 0.13, faceNormal: [1, 0, 0] };
// Visual box sizes for people (width x, height y, depth z) — guidance, not binding
RG.BOX = { head: [0.22, 0.26, 0.24], torso: [0.38, 0.52, 0.22], pelvis: [0.34, 0.16, 0.2], upperArm: [0.09, 0.29, 0.09], foreArm: [0.08, 0.26, 0.08], hand: [0.07, 0.08, 0.07], thigh: [0.13, 0.44, 0.14], shin: [0.11, 0.44, 0.12], foot: [0.11, 0.07, 0.26] };

// Pose: { y: root height offset (jumps), lean: unused, joints: { name: [rx,ry,rz] }, ballInHand: bool }
RG.pose = function () { return { y: 0, joints: {}, ballInHand: false }; };

// Mirror a right-handed pose into a left-handed one: swap R/L joints, negate ry and rz.
// The racket joint keeps its name (it hangs from the dominant hand).
RG.mirror = function (pose) {
  var out = { y: pose.y || 0, joints: {}, ballInHand: !!pose.ballInHand };
  Object.keys(pose.joints || {}).forEach(function (n) {
    var r = pose.joints[n];
    var m = n.charAt(n.length - 1) === 'R' && RG.JOINTS[n.slice(0, -1) + 'L'] ? n.slice(0, -1) + 'L'
          : n.charAt(n.length - 1) === 'L' && RG.JOINTS[n.slice(0, -1) + 'R'] ? n.slice(0, -1) + 'R' : n;
    out.joints[m] = [r[0], -r[1], -r[2]];
  });
  return out;
};

// ---- tiny 3x4 matrix math (column-major rotation + translation), no THREE
function mEuler(rx, ry, rz) {   // rotation matrix for Euler XYZ (THREE convention)
  var a = Math.cos(rx), b = Math.sin(rx), c = Math.cos(ry), d = Math.sin(ry), e = Math.cos(rz), f = Math.sin(rz);
  var ae = a * e, af = a * f, be = b * e, bf = b * f;
  return [c * e, af + be * d, bf - ae * d,   -c * f, ae - bf * d, be + af * d,   d, -b * c, a * c];
  // columns: [m00,m10,m20, m01,m11,m21, m02,m12,m22]
}
function mMul(A, B) {   // 3x3 column-major
  var o = new Array(9);
  for (var col = 0; col < 3; col++) for (var row = 0; row < 3; row++)
    o[col * 3 + row] = A[row] * B[col * 3] + A[3 + row] * B[col * 3 + 1] + A[6 + row] * B[col * 3 + 2];
  return o;
}
function mApply(M, v) { return [M[0] * v[0] + M[3] * v[1] + M[6] * v[2], M[1] * v[0] + M[4] * v[1] + M[7] * v[2], M[2] * v[0] + M[5] * v[1] + M[8] * v[2]]; }

// Forward kinematics in the character's LOCAL frame (feet at origin, facing +Z).
// opts.hand 'R'|'L' (racket parent), opts.height (m). Returns { joints: {name: {x,y,z}},
// rot: {name: 3x3}, racketSweet: {x,y,z}, racketNormal: {x,y,z} }.
RG.fk = function (pose, opts) {
  opts = opts || {};
  var s = (opts.height || RG.BASE_HEIGHT) / RG.BASE_HEIGHT;
  var hand = opts.hand || 'R';
  var J = pose.joints || {};
  var pos = {}, rot = {};
  RG.ORDER.forEach(function (n) {
    var def = RG.JOINTS[n], parent = def[0];
    if (n === 'racket') parent = hand === 'L' ? 'wristL' : 'wristR';
    var off = [def[1][0] * s, def[1][1] * s, def[1][2] * s];
    var r = J[n] || [0, 0, 0];
    var local = mEuler(r[0], r[1], r[2]);
    if (!parent) {
      pos[n] = [off[0], off[1] + (pose.y || 0), off[2]];
      rot[n] = local;
    } else {
      var pr = rot[parent], pp = pos[parent], w = mApply(pr, off);
      pos[n] = [pp[0] + w[0], pp[1] + w[1], pp[2] + w[2]];
      rot[n] = mMul(pr, local);
    }
  });
  var sweetL = [RG.RACKET.sweet[0] * s, RG.RACKET.sweet[1] * s, RG.RACKET.sweet[2] * s];
  var sw = mApply(rot.racket, sweetL), nr = mApply(rot.racket, RG.RACKET.faceNormal);
  var out = { joints: {}, rot: rot,
    racketSweet: { x: pos.racket[0] + sw[0], y: pos.racket[1] + sw[1], z: pos.racket[2] + sw[2] },
    racketNormal: { x: nr[0], y: nr[1], z: nr[2] } };
  Object.keys(pos).forEach(function (n) { out.joints[n] = { x: pos[n][0], y: pos[n][1], z: pos[n][2] }; });
  return out;
};
RG.euler = mEuler;
