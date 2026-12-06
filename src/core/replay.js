// core/replay.js — records the live point (ball + both players) and plays it back in slow motion.
// Writes: SC.replay  (and SC.state.view while a replay runs)
// R key (or SC.replay.play()) replays the last completed point. While active, SC.main freezes
// match time (dt = 0) and SC.state.view points at the replay frame. Recorded ball/call events are
// re-emitted with {replay:true} so audio/court react; bookkeeping listeners must ignore replay:true.

var RP = SC.module('replay', { order: 25 });
RP.active = false;
RP.last = null;          // { frames:[], events:[], duration }
RP.speed = 0.3;
var rec = null, play = null;
var EVENTS = ['ball:hit', 'ball:bounce', 'ball:net', 'call'];

function snap(t) {
  var L = SC.state.live, b = L.ball;
  return {
    t: t,
    ball: { pos: { x: b.pos.x, y: b.pos.y, z: b.pos.z }, visible: b.visible, inPlay: b.inPlay, held: b.held, speedKmh: b.speedKmh, spin: { x: b.spin.x, y: b.spin.y, z: b.spin.z }, vel: { x: b.vel.x, y: b.vel.y, z: b.vel.z } },
    players: L.players.map(function (p) {
      return { slot: p.slot, pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z }, vel: { x: p.vel.x, y: p.vel.y, z: p.vel.z }, facing: p.facing, anim: Object.assign({}, p.anim), driver: p.driver, visible: p.visible, item: p.item };
    })
  };
}
function lerpFrame(a, b, k) {
  var o = JSON.parse(JSON.stringify(a));
  function lv(oa, va, vb) { oa.x = va.x + (vb.x - va.x) * k; oa.y = va.y + (vb.y - va.y) * k; oa.z = va.z + (vb.z - va.z) * k; }
  lv(o.ball.pos, a.ball.pos, b.ball.pos);
  for (var i = 0; i < o.players.length; i++) {
    lv(o.players[i].pos, a.players[i].pos, b.players[i].pos);
    o.players[i].facing = a.players[i].facing + SC.util.wrapAngle(b.players[i].facing - a.players[i].facing) * k;
    if (a.players[i].anim.name === b.players[i].anim.name && typeof a.players[i].anim.t === 'number') o.players[i].anim.t = a.players[i].anim.t + (b.players[i].anim.t - a.players[i].anim.t) * k;
  }
  return o;
}

RP.init = function () {
  SC.bus.on('point:start', function (e) { if (e.replay) return; rec = { frames: [], events: [], t0: SC.clock.time }; });
  SC.bus.on('point:end', function (e) {
    if (e.replay || !rec) return;
    if (rec.frames.length > 4) { rec.duration = rec.frames[rec.frames.length - 1].t; RP.last = rec; }
    rec = null;
  });
  EVENTS.forEach(function (name) {
    SC.bus.on(name, function (p) {
      if (!rec || p.replay) return;
      rec.events.push({ t: SC.clock.time - rec.t0, name: name, payload: p });
    });
  });
};
RP.initVisual = function () {
  window.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName) || '';
    if (/INPUT|SELECT|TEXTAREA/.test(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'r' || e.key === 'R') RP.play();
  });
};
RP.available = function () { return !!RP.last && !RP.active; };
RP.play = function (speed) {
  if (!RP.last || RP.active) return false;
  RP.active = true;
  play = { t: 0, speed: speed || RP.speed, ev: 0, data: RP.last };
  SC.bus.emit('replay:start', {});
  return true;
};
RP.stop = function () {
  if (!RP.active) return;
  RP.active = false; play = null;
  SC.state.view = SC.state.live;
  SC.bus.emit('replay:end', {});
};
RP.update = function (dt, info) {
  if (RP.active && play) {
    play.t += info.realDt * play.speed;
    var F = play.data.frames, t = play.t;
    while (play.ev < play.data.events.length && play.data.events[play.ev].t <= t) {
      var ev = play.data.events[play.ev++];
      SC.bus.emit(ev.name, Object.assign({}, ev.payload, { replay: true }));
    }
    if (t >= play.data.duration + 0.4) { RP.stop(); return; }
    var i = 0; while (i < F.length - 2 && F[i + 1].t < t) i++;
    var a = F[i], b = F[Math.min(i + 1, F.length - 1)];
    var k = b.t > a.t ? SC.util.clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
    SC.state.view = lerpFrame(a, b, k);
    SC.state.view.replay = true;
    return;
  }
  if (rec && rec.frames.length < 6000) rec.frames.push(snap(SC.clock.time - rec.t0));
};
