// stubs/strokes.js — minimal stand-in for src/strokes.js (API contract only). Replaced by the real module.
var SK = SC.module('strokes', { headless: true, order: 55 });
SK.STROKES = ['fh', 'bh', 'fhSlice', 'bhSlice', 'fhVolley', 'bhVolley', 'smash', 'fhDrop', 'bhDrop', 'fhLob', 'bhLob', 'fhBlock', 'bhBlock', 'serve'];
var BASE = {
  fh: [-0.85, 0.95, 0.45], bh: [0.8, 0.9, 0.5], fhSlice: [-0.8, 0.85, 0.4], bhSlice: [0.75, 0.85, 0.45],
  fhVolley: [-0.6, 1.15, 0.65], bhVolley: [0.55, 1.15, 0.65], smash: [-0.25, 2.55, 0.45],
  fhDrop: [-0.8, 0.9, 0.45], bhDrop: [0.75, 0.9, 0.45], fhLob: [-0.85, 0.9, 0.4], bhLob: [0.8, 0.9, 0.45],
  fhBlock: [-0.75, 1.0, 0.5], bhBlock: [0.7, 1.0, 0.5], serve: [-0.15, 2.65, 0.4]
};
SK.forehandSide = function (stroke) { return stroke.charAt(0) === 'f' || stroke === 'smash' || stroke === 'serve'; };
SK.contact = function (stroke, profile) {
  var b = BASE[stroke] || BASE.fh, s = (profile && profile.height || 1.8) / 1.8, m = profile && profile.hand === 'L' ? -1 : 1;
  return { x: b[0] * s * m, y: b[1] * s, z: b[2] * s };
};
SK.timing = function (stroke) {
  if (stroke === 'serve') return { windup: 0.9, follow: 0.6 };
  if (/Volley|Block/.test(stroke)) return { windup: 0.25, follow: 0.3 };
  return { windup: 0.5, follow: 0.55 };
};
SK.reach = function (stroke, profile) { var s = (profile && profile.height || 1.8) / 1.8; return { lateral: 1.2 * s, low: 0.25, high: (stroke === 'smash' ? 2.9 : 1.9) * s }; };
SK.serveRoutine = function (profile, kind) {
  var n = profile && profile.serve ? profile.serve.bounces : 3, bounces = [];
  for (var i = 0; i < n; i++) bounces.push(0.3 + i * 0.5);
  var tossStart = 0.4 + n * 0.5;
  return { bounces: bounces, tossStart: tossStart, trophy: tossStart + 0.45, contact: tossStart + 0.95, end: tossStart + 1.6, tossHeight: (profile && profile.serve ? profile.serve.tossHeight : 0.8) };
};
SK.tossBall = function (profile, t, routine) {
  var s = (profile && profile.height || 1.8) / 1.8, m = profile && profile.hand === 'L' ? -1 : 1;
  if (t >= routine.contact) return null;
  if (t < routine.tossStart) {
    var ph = (t % 0.5) / 0.5, y = t < routine.bounces[routine.bounces.length - 1] + 0.5 ? Math.abs(Math.cos(ph * Math.PI)) * 0.9 : 0.9;
    return { x: 0.25 * s * m, y: Math.max(0.04, y * s), z: 0.35 * s };
  }
  var k = (t - routine.tossStart) / (routine.contact - routine.tossStart), top = 2.65 * s + routine.tossHeight;
  return { x: -0.15 * s * m, y: 1.0 * s + (top - 1.0 * s) * Math.sin(k * Math.PI * 0.62) / Math.sin(Math.PI * 0.62), z: 0.4 * s };
};
SK.pose = function (anim, profile) {
  if (!anim || (anim.name !== 'stroke' && anim.name !== 'serve')) return null;
  var p = SC.rig.pose(), t = anim.t || 0;
  if (anim.name === 'stroke') {
    var k = SC.util.clamp((t + 0.5) / 1.0, 0, 1);
    p.joints.spine = [0, (k - 0.5) * 1.6, 0];
    p.joints.shoulderR = [-1.2, 0, -0.6];
    p.joints.elbowR = [-0.4, 0, 0];
  } else {
    p.joints.shoulderR = [-2.8, 0, 0];
    p.joints.shoulderL = [-2.6, 0, 0];
  }
  return profile && profile.hand === 'L' ? SC.rig.mirror(p) : p;
};
