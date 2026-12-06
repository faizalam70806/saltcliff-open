// stubs/venue.js — stand-in for src/venue.js: plinth, plateau, sea, stand blocks (cut-away aware).
var VE = SC.module('venue', { order: 62 });
VE.roof = { closed: false, progress: 0 };
VE.ferry = { state: 'away', pos: { x: 140, y: -22, z: 86 } };
VE.setRoof = function (closed) { VE.roof.closed = closed; SC.cutaway.roofClosed = closed; };
VE.board = { show: function () {} };
VE.init = function () {
  var P = SC.palette.c, L = SC.layout, W = L.WORLD, b = SC.geo.builder();
  b.boxMinMax(W.x0, W.baseBottom, W.z0, W.x1, W.seaY - 1, W.z1, P.coal);
  L.PLATEAU.forEach(function (r) { b.boxMinMax(r.x0, W.seaY - 1, r.z0, r.x1, -0.25, r.z1, P.chalk2, { top: P.grass }); });
  b.boxMinMax(L.BEACH.x0, W.seaY - 1, L.BEACH.z0, L.BEACH.x1, L.BEACH.y, L.BEACH.z1, P.sand);
  SC.render.add(b.mesh());
  var sea = new THREE.Mesh(new THREE.PlaneGeometry(W.x1 - W.x0, W.z1 - W.z0), SC.geo.mat(P.sea));
  sea.rotation.x = -Math.PI / 2; sea.position.set((W.x0 + W.x1) / 2, W.seaY, (W.z0 + W.z1) / 2); sea.receiveShadow = true;
  SC.render.add(sea);
  L.SECTIONS.forEach(function (s) {
    var sb = SC.geo.builder(), o = s.outward;
    for (var r = 0; r < L.STAND.rows; r++) {
      if (s.kind === 'straight') {
        var len = Math.hypot(s.b.x - s.a.x, s.b.z - s.a.z), mx = (s.a.x + s.b.x) / 2 + o.x * (r + 0.5) * L.STAND.rowDepth, mz = (s.a.z + s.b.z) / 2 + o.z * (r + 0.5) * L.STAND.rowDepth;
        sb.box(mx, 0, mz, o.x ? L.STAND.rowDepth : len, L.stepY(r), o.x ? len : L.STAND.rowDepth, r % 2 ? P.slate2 : P.slate1);
      }
    }
    var mesh = sb.mesh(); SC.render.add(mesh); SC.cutaway.attach(mesh, s.id);
  });
};
