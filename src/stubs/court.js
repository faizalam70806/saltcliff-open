// stubs/court.js — stand-in for src/court.js: flat surface, lines and a net box.
var CO = SC.module('court', { order: 60 });
CO.wear = 0;
CO.addMark = function () { return null; };
CO.clearMarks = function () {};
CO.netHit = function () {};
CO.setSurface = function () {};
CO.init = function () {
  var P = SC.palette.c, C = SC.layout.COURT, b = SC.geo.builder();
  b.box(0, -0.2, 0, C.runX * 2, 0.2, C.runZ * 2, P.green3);
  b.box(0, 0, 0, C.halfWD * 2, 0.01, C.halfL * 2, P.grass);
  [[-C.halfWS + 0.025, 0, 0.05, C.halfL * 2], [C.halfWS - 0.025, 0, 0.05, C.halfL * 2], [0, -C.halfL + 0.05, C.halfWS * 2, 0.1], [0, C.halfL - 0.05, C.halfWS * 2, 0.1],
   [0, -C.serviceZ + 0.025, C.halfWS * 2, 0.05], [0, C.serviceZ - 0.025, C.halfWS * 2, 0.05], [0, 0, 0.05, C.serviceZ * 2]].forEach(function (l) { b.flat(l[0], 0.012, l[1], l[2], l[3], P.white); });
  b.box(0, 0, 0, C.postX * 2, 0.95, 0.04, P.slate4);
  SC.render.add(b.mesh());
};
