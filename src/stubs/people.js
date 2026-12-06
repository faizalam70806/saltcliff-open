// stubs/people.js — stand-in for src/people.js: box players at SC.state.view.players; task API.
var PE = SC.module('people', { order: 50 });
var ents = {};
PE.ids = function () { return Object.keys(ents); };
PE.get = function (id) { return ents[id] || null; };
function ent(id) { if (!ents[id]) ents[id] = { id: id, pos: { x: 0, y: 0, z: 0 }, facing: 0, anim: { name: 'idle', t: 0 }, item: null, visible: true }; return ents[id]; }
PE.place = function (id, pos, facing) { var e = ent(id); SC.util.vcopy(e.pos, { x: pos.x, y: pos.y || 0, z: pos.z }); if (facing != null) e.facing = facing; sync(id); };
PE.goto = function (id, dest) { PE.place(id, dest); return SC.util.doneTask('goto'); };
PE.act = function (id, name) { ent(id).anim = { name: name, t: 0 }; sync(id); return SC.util.doneTask('act'); };
PE.face = function (id, yawOrPoint) { var e = ent(id); e.facing = typeof yawOrPoint === 'number' ? yawOrPoint : SC.util.yawTo(e.pos, yawOrPoint); sync(id); };
PE.hold = function (id, item) { ent(id).item = item; sync(id); };
PE.show = function (id, on) { ent(id).visible = !!on; sync(id); };
function sync(id) {
  var m = /^player([01])$/.exec(id); if (!m) return;
  var p = SC.state.live.players[+m[1]], e = ents[id];
  if (p.driver !== 'people') return;
  SC.util.vcopy(p.pos, e.pos); p.facing = e.facing; p.anim = e.anim; p.item = e.item; p.visible = e.visible;
}
PE.crowd = { react: function () {}, umbrellas: function () {} };
PE.initVisual = function () {
  PE.meshes = [0, 1].map(function (i) {
    var b = SC.geo.builder(); b.box(0, 0, 0, 0.45, 1.8, 0.3, i ? SC.palette.c.red : SC.palette.c.blue);
    var m = b.mesh(); SC.render.add(m); return m;
  });
};
PE.update = function () {
  if (!PE.meshes) return;
  SC.state.view.players.forEach(function (p, i) { PE.meshes[i].position.set(p.pos.x, p.pos.y, p.pos.z); PE.meshes[i].rotation.y = p.facing; PE.meshes[i].visible = p.visible !== false; });
};
