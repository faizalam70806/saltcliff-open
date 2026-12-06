// people.js — everyone in the diorama: rigged voxel characters (players, umpire, announcer, ball kids,
// review officials, ground crew, VIPs), the director's task API, ball-kid autonomy, the seated crowd
// (instanced), terrace fans, beach strollers and the arrival stream.
// Writes: SC.people, and SC.state.live.players[i].* while that player's driver === 'people'.
//
// Rigs: one THREE.SkinnedMesh per group of characters. Each character owns a root bone (world position +
// facing) whose child hierarchy is exactly SC.rig.JOINTS / SC.rig.ORDER (rest offsets scaled by
// height/1.8, Euler XYZ joint rotations), so a Pose renders exactly as SC.rig.fk computes it.
// Players are one group each (rebuilt when the match kit changes); staff share one group (groups of 3
// when the GPU has no float vertex textures). Every box is rigidly skinned to one bone.
//
// API (ARCHITECTURE.md §13, additions marked +):
//   ids(), get(id), place(id, pos, facing?), goto(id, dest, {run, speed+, allowCourt, straight+}) → Task,
//   act(id, anim, {dur, loop}) → Task, face(id, yaw|point), hold(id, item|null), show(id, bool),
//   umpireToChair() → Task (+), home(id) → Task (+, back to the home spot and default posture),
//   crowd.react(kind, intensity, slot?), crowd.umbrellas(bool), crowd.fill(0..1), crowd.stand(bool),
//   crowd.state() (+), crowd.level (+, current fill 0..1), ANIMS (+), ITEMS (+).

var PE = SC.module('people', { order: 50 });
var PU = SC.util, LY = SC.layout, RG = SC.rig, PC = SC.palette.c;

// ------------------------------------------------------------------ joints / pose arrays
var JN = RG.ORDER, NJ = JN.length, PSZ = NJ * 3 + 1, YI = NJ * 3;
var JIX = {};
JN.forEach(function (n, i) { JIX[n] = i; });
var HP = JIX.hips, SP = JIX.spine, HD = JIX.head, SR = JIX.shoulderR, ER = JIX.elbowR, WR = JIX.wristR,
  SL = JIX.shoulderL, EL = JIX.elbowL, WL = JIX.wristL, HR = JIX.hipR, KR = JIX.kneeR, AR = JIX.ankleR,
  HL = JIX.hipL, KL = JIX.kneeL, AL = JIX.ankleL, RK = JIX.racket;
var MIRJ = JN.map(function (n) {
  var last = n.charAt(n.length - 1), b = n.slice(0, -1);
  if (last === 'R' && RG.JOINTS[b + 'L']) return JIX[b + 'L'];
  if (last === 'L' && RG.JOINTS[b + 'R']) return JIX[b + 'R'];
  return JIX[n];
});
var BLEND = 0.12, TAU = Math.PI * 2;

PE.ANIMS = ['idle', 'ready', 'split', 'run', 'shuffle', 'walk', 'stroke', 'serve', 'celebrate', 'dejected', 'sit', 'stand',
  'wave', 'clap', 'cheer', 'towel', 'drink', 'shake', 'trophy', 'plate', 'speech', 'climb', 'crouch', 'roll', 'pull',
  'umbrella', 'point', 'coin', 'bow', 'stretch', 'bounce'];
PE.ITEMS = ['towel', 'bottle', 'trophy', 'plate', 'coin', 'umbrella', 'mic', 'racketBag', 'flag'];
var ANIM_DUR = { stand: 0.7, wave: 2, clap: 2.5, cheer: 2.5, towel: 3, drink: 3, shake: 1.6, trophy: 4, plate: 4, speech: 5,
  climb: 2, crouch: 0.6, roll: 0.8, pull: 2, umbrella: 2, point: 1.5, coin: 1.6, bow: 1.6, stretch: 4, bounce: 2,
  celebrate: 2, dejected: 2.5, sit: 0.8 };
var POSTURE = { sit: 1, crouch: 1, pull: 1, umbrella: 1 };            // stay after their duration
var REPLACES_RACKET = { trophy: 1, plate: 1, umbrella: 1, mic: 1, flag: 1, racketBag: 1 };

var ents = {}, entOrder = [], inited = false, built = false, rng = null;
var staffGroups = [], playerGroups = [null, null];
var lookPt = { x: 0, y: 1, z: 0, on: false };

// ------------------------------------------------------------------ specs (appearance)
function playerSpec(p) {
  var k = p.kit || {};
  return {
    height: p.height || 1.8, hand: p.hand === 'L' ? 'L' : 'R', skin: p.skin || PC.skin2,
    hair: p.hair || { color: PC.woodDark, style: 'short' }, shirt: k.shirt || PC.white, sleeve: 'short',
    lower: k.lower || 'shorts', lowerColor: k.lowerColor || PC.white, trim: k.trim || PC.navy, shoes: k.shoes || PC.white,
    sock: PC.white, band: k.band || null, headwear: k.headwear || 'none', headColor: k.headColor || PC.white,
    racket: true, frame: k.trim && k.trim !== PC.white ? k.trim : PC.crimson, grip: k.band || PC.ink, id: p.id
  };
}
var SKINS = ['skin1', 'skin2', 'skin2', 'skin3', 'skin3', 'skin4', 'skin5'];
var HAIRC = ['ink', 'woodDark', 'wood3', 'wood2', 'sand', 'gold', 'slate1', 'coal'];
function staffSpec(role, R) {
  var sk = PC[R.pick(SKINS)], hc = PC[R.pick(HAIRC)], st = R.pick(['short', 'short', 'buzz', 'curly', 'ponytail', 'bun']);
  var base = { height: 1.76, hand: 'R', skin: sk, hair: { color: hc, style: st }, shirt: PC.navy, sleeve: 'short', lower: 'trousers',
    lowerColor: PC.slate4, trim: PC.white, shoes: PC.ink, sock: null, band: null, headwear: 'none', headColor: PC.white, racket: false, tie: null };
  if (role === 'umpire') return Object.assign(base, { height: 1.75, sleeve: 'long', lowerColor: PC.mist, trim: PC.gold, tie: PC.crimson, headwear: 'hat', headColor: PC.chalk });
  if (role === 'announcer') return Object.assign(base, { height: 1.8, shirt: PC.maroon, sleeve: 'long', trim: PC.gold, tie: PC.navy, hair: { color: hc, style: 'short' } });
  if (role === 'ballkid') return Object.assign(base, { height: R.float(1.42, 1.58), shirt: PC.jade, trim: PC.white, lower: R.chance(0.4) ? 'skirt' : 'shorts', lowerColor: PC.green4, shoes: PC.white, sock: PC.white, headwear: 'cap', headColor: PC.white });
  if (role === 'line') return Object.assign(base, { shirt: PC.navy, sleeve: 'long', trim: PC.white, lowerColor: PC.white, headwear: 'cap', headColor: PC.navy });
  if (role === 'ground') return Object.assign(base, { height: R.float(1.7, 1.88), shirt: PC.green3, trim: PC.lime, lowerColor: PC.slate4, shoes: PC.woodDark, headwear: 'cap', headColor: PC.green3 });
  if (role === 'sponsorRep') return Object.assign(base, { height: 1.82, shirt: PC.coal, sleeve: 'long', lowerColor: PC.coal, trim: PC.chalk, tie: PC.gold, hair: { color: PC.slate1, style: 'short' } });
  if (role === 'tournamentDirector') return Object.assign(base, { height: 1.7, shirt: PC.navy, sleeve: 'long', lower: 'skirt', lowerColor: PC.navy, trim: PC.gold, shoes: PC.navy, hair: { color: PC.woodDark, style: 'long' } });
  if (role === 'coinKid') return Object.assign(base, { height: 1.32, shirt: PC.white, trim: PC.jade, lower: 'shorts', lowerColor: PC.jade, shoes: PC.white, sock: PC.white, hair: { color: hc, style: 'curly' } });
  return base;
}

// ------------------------------------------------------------------ entities
function mkEnt(id, kind, o) {
  var e = {
    id: id, kind: kind, pos: { x: o.x || 0, y: o.y || 0, z: o.z || 0 }, facing: o.yaw || 0, anim: { name: 'idle', t: 0 },
    item: o.item || null, visible: o.visible !== false,
    role: o.role || kind, spec: o.spec || null, home: { x: o.x || 0, y: o.y || 0, z: o.z || 0 }, homeYaw: o.yaw || 0,
    posture: o.posture || null, idleStyle: o.idleStyle || 'rest', look: !!o.look, kid: o.kid != null ? o.kid : -1,
    mv: null, act: null, seq: null, rig: null, seed: rng.float(0, 10),
    // visual state
    akey: '', aclock: 0, bw: 1, cyc: rng.float(0, TAU), spd: 0, dispYaw: o.yaw || 0, headYaw: 0,
    lx: o.x || 0, lz: o.z || 0, racketVis: false, ballHeld: false, handBall: false,
    tgt: new Float32Array(PSZ), from: new Float32Array(PSZ), disp: new Float32Array(PSZ)
  };
  ents[id] = e; entOrder.push(id);
  return e;
}
function ent(id) { return Object.prototype.hasOwnProperty.call(ents, id) ? ents[id] : null; }
function playerSlot(e) { return e && e.kind === 'player' ? (e.id === 'player1' ? 1 : 0) : -1; }
function liveOf(e) { var s = playerSlot(e); return s < 0 ? null : SC.state.live.players[s]; }
function peopleDriven(e) { var p = liveOf(e); return !!p && p.driver === 'people'; }
function normItem(it) {
  if (!it || it === 'racket') return null;
  if (it === 'microphone') return 'mic';
  return String(it);
}
function groundY(x, z, fb) {
  var h = SC.walk.grid ? SC.walk.heightAt(x, z) : 0;
  return h < -21.5 ? (fb == null ? 0 : fb) : h;
}

// ------------------------------------------------------------------ movement / acts / sequences
function endMove(e, r) { var m = e.mv; e.mv = null; if (m && m.task) m.task.finish(r); }
function segInit(e, m) {
  if (m.i >= m.pts.length) return;
  var t = m.pts[m.i];
  m.sx = e.pos.x; m.sz = e.pos.z; m.sy = e.pos.y;
  m.sl = Math.max(1e-4, Math.sqrt((t.x - m.sx) * (t.x - m.sx) + (t.z - m.sz) * (t.z - m.sz)));
}
function moveTo(e, dest, opts) {
  opts = opts || {};
  var task = PU.task('goto');
  if (e.mv) endMove(e, 'interrupted');
  if (!dest || !isFinite(dest.x) || !isFinite(dest.z)) return task.finish('bad');
  var dy = typeof dest.y === 'number' && isFinite(dest.y) ? dest.y : null, pts = null, k;
  if (opts.path) pts = opts.path.map(function (p) { return { x: p.x, y: p.y != null ? p.y : groundY(p.x, p.z, e.pos.y), z: p.z }; });
  else if (!opts.straight && SC.walk.grid) {
    try { pts = SC.walk.path(e.pos, dest, { allowCourt: opts.allowCourt !== false }); } catch (err) { pts = null; }
  }
  if (pts && pts.length > 1 && PU.dist2d(pts[0], e.pos) < 1.0) pts.shift();
  if (!pts || !pts.length) pts = [{ x: dest.x, y: dy != null ? dy : groundY(dest.x, dest.z, e.pos.y), z: dest.z }];
  var lp = pts[pts.length - 1]; lp.x = dest.x; lp.z = dest.z; if (dy != null) lp.y = dy;
  var tot = 0, px = e.pos.x, pz = e.pos.z;
  for (k = 0; k < pts.length; k++) { tot += Math.sqrt((pts[k].x - px) * (pts[k].x - px) + (pts[k].z - pz) * (pts[k].z - pz)); px = pts[k].x; pz = pts[k].z; }
  var speed = opts.speed || (opts.run ? 4.6 : 1.45);
  var m = { task: task, pts: pts, i: 0, speed: speed, run: !!opts.run || speed > 2.6, time: 0, timeout: tot / speed * 1.6 + 3, pre: null };
  // step down from a perch (umpire chair) before walking
  var gy = groundY(e.pos.x, e.pos.z, 0);
  if (e.pos.y - gy > 0.6) {
    var f = PU.forward(e.facing);
    m.pre = { x0: e.pos.x, y0: e.pos.y, z0: e.pos.z, x1: e.pos.x - f.x * 0.65, y1: gy, z1: e.pos.z - f.z * 0.65, t: 0, dur: 1.4 };
    m.timeout += 2;
  }
  e.mv = m;
  if (!m.pre) segInit(e, m);
  return task;
}
function climbTo(e, to, dur) {
  var task = PU.task('climb');
  if (e.mv) endMove(e, 'interrupted');
  var p = { x: to.x, y: to.y, z: to.z };
  e.mv = { task: task, pts: [p], i: 1, speed: 1, run: false, time: 0, timeout: dur + 3,
    pre: { x0: e.pos.x, y0: e.pos.y, z0: e.pos.z, x1: p.x, y1: p.y, z1: p.z, t: 0, dur: dur } };
  return task;
}
function stepMove(e, dt) {
  var m = e.mv;
  m.time += dt;
  if (m.time > m.timeout) {
    if (m.pre) { e.pos.x = m.pre.x1; e.pos.y = m.pre.y1; e.pos.z = m.pre.z1; }
    var last = m.pts[m.pts.length - 1];
    if (m.i < m.pts.length) PU.vcopy(e.pos, last);
    endMove(e, 'timeout'); return;
  }
  if (m.pre) {
    var q = m.pre; q.t += dt;
    var k = PU.clamp(q.t / q.dur, 0, 1);
    e.pos.x = PU.lerp(q.x0, q.x1, k); e.pos.y = PU.lerp(q.y0, q.y1, k); e.pos.z = PU.lerp(q.z0, q.z1, k);
    if (k < 1) return;
    m.pre = null; segInit(e, m);
  }
  var rem = m.speed * dt, guard = 0;
  while (rem > 0 && m.i < m.pts.length && guard++ < 64) {
    var t = m.pts[m.i], dx = t.x - e.pos.x, dz = t.z - e.pos.z, d = Math.sqrt(dx * dx + dz * dz);
    if (d > 1e-4) e.facing = Math.atan2(dx, dz);
    if (d <= rem) {
      e.pos.x = t.x; e.pos.z = t.z; e.pos.y = t.y; rem -= d; m.i++; segInit(e, m); continue;
    }
    var f = rem / d;
    e.pos.x += dx * f; e.pos.z += dz * f;
    e.pos.y = PU.lerp(m.sy, t.y, PU.clamp(1 - (d - rem) / m.sl, 0, 1));
    rem = 0;
  }
  if (m.i >= m.pts.length) endMove(e, 'arrived');
}
function doAct(e, name, opts) {
  opts = opts || {};
  name = String(name || 'idle');
  var task = PU.task('act:' + name);
  if (e.act && e.act.task && !e.act.task.done) e.act.task.finish('interrupted');
  var loop = !!opts.loop, dur = opts.dur != null ? Math.max(0, +opts.dur || 0) : (ANIM_DUR[name] || 1.5);
  if (name === 'idle') { e.act = null; return task.finish('done'); }
  e.act = { name: name, t: 0, dur: dur, loop: loop, task: loop ? null : task };
  if (loop) task.finish('looping');
  if (name === 'sit') seatAt(e);
  return task;
}
function seatAt(e) {
  var U0 = LY.UMPIRE, s = e.spec ? e.spec.height / RG.BASE_HEIGHT : 1;
  if (PU.dist2d(e.pos, U0) < 1.0 && e.pos.y < U0.seatY - 0.2) {
    e.pos.x = U0.x; e.pos.z = U0.z; e.pos.y = U0.seatY - 0.46 * s; e.facing = U0.yaw;
  }
}
function tickAct(e, dt) {
  var a = e.act;
  if (!a) return;
  a.t += dt;
  if (!a.loop && a.t >= a.dur) {
    if (a.task && !a.task.done) a.task.finish('done');
    if (!POSTURE[a.name]) e.act = null;
  }
}
function seq(e, steps) {
  cancelSeq(e);
  var done = PU.task('seq');
  e.seq = { steps: steps, i: 0, task: null, wait: 0, done: done };
  return done;
}
function cancelSeq(e) { if (e.seq) { var d = e.seq.done; e.seq = null; if (d) d.finish('cancelled'); } }
function runSeq(e, dt) {
  var q = e.seq, guard = 0;
  if (q.wait > 0) { q.wait -= dt; if (q.wait > 0) return; }
  while (e.seq === q && (!q.task || q.task.done) && guard++ < 10) {
    if (q.i >= q.steps.length) { e.seq = null; q.done.finish('done'); return; }
    var r = q.steps[q.i++](e);
    if (typeof r === 'number') { q.task = null; q.wait = r; return; }
    q.task = r || null;
  }
}
function tickEnt(e, dt) {
  if (e.seq) runSeq(e, dt);
  if (e.mv) stepMove(e, dt);
  tickAct(e, dt);
  var name = e.mv ? (e.mv.pre ? 'climb' : e.mv.run ? 'run' : 'walk') : e.act ? e.act.name : 'idle';
  if (!e.anim || e.anim.name !== name) e.anim = { name: name, t: 0 };
  else e.anim.t += dt;
  if (e.mv) e.anim.speed = e.mv.speed;
}
function writeLive(e, p, dt) {
  if (dt > 0) { p.vel.x = (e.pos.x - p.pos.x) / dt; p.vel.y = (e.pos.y - p.pos.y) / dt; p.vel.z = (e.pos.z - p.pos.z) / dt; }
  PU.vcopy(p.pos, e.pos); p.facing = e.facing; p.anim = e.anim; p.item = e.item; p.visible = e.visible;
}
function syncNow(e) { var p = liveOf(e); if (p && p.driver === 'people') writeLive(e, p, 0); }
function goHome(e, run) {
  return seq(e, [
    function () { return moveTo(e, e.home, { run: !!run, speed: run ? 6.2 : undefined }); },
    function () { e.facing = e.homeYaw; if (e.posture) return doAct(e, e.posture, { loop: true }); e.act = null; return null; }
  ]);
}

// ------------------------------------------------------------------ public task API
PE.ids = function () { return entOrder.slice(); };
PE.get = function (id) { return ent(id); };
PE.place = function (id, pos, facing) {
  var e = ent(id);
  if (!e || !pos) return;
  cancelSeq(e); if (e.mv) endMove(e, 'interrupted');
  e.pos.x = +pos.x || 0; e.pos.z = +pos.z || 0;
  e.pos.y = typeof pos.y === 'number' ? pos.y : groundY(e.pos.x, e.pos.z, 0);
  if (facing != null && isFinite(facing)) { e.facing = facing; e.dispYaw = facing; }
  e.lx = e.pos.x; e.lz = e.pos.z;
  syncNow(e);
};
PE.goto = function (id, dest, opts) {
  var e = ent(id);
  if (!inited || !e) return PU.doneTask('goto');
  if (playerSlot(e) >= 0 && !peopleDriven(e)) return PU.doneTask('goto');
  cancelSeq(e);
  if (e.act && !e.act.loop && !POSTURE[e.act.name]) { if (e.act.task) e.act.task.finish('interrupted'); e.act = null; }
  if (e.act && POSTURE[e.act.name]) e.act = null;      // stand up and walk
  return moveTo(e, dest, opts);
};
PE.act = function (id, name, opts) {
  var e = ent(id);
  if (!inited || !e) return PU.doneTask('act');
  if (playerSlot(e) >= 0 && !peopleDriven(e)) return PU.doneTask('act');
  cancelSeq(e);
  var t = doAct(e, name, opts);
  syncNow(e);
  return t;
};
PE.face = function (id, yawOrPoint) {
  var e = ent(id);
  if (!e || yawOrPoint == null) return;
  e.facing = typeof yawOrPoint === 'number' ? yawOrPoint : PU.yawTo(e.pos, yawOrPoint);
  syncNow(e);
};
PE.hold = function (id, item) { var e = ent(id); if (!e) return; e.item = item == null ? null : item; syncNow(e); };
PE.show = function (id, on) { var e = ent(id); if (!e) return; e.visible = !!on; syncNow(e); };
PE.umpireToChair = function () {
  var e = ent('umpire');
  if (!inited || !e) return PU.doneTask('chair');
  var U0 = LY.UMPIRE, s = e.spec.height / RG.BASE_HEIGHT;
  if (PU.dist2d(e.pos, U0) < 0.3 && e.pos.y > 1) { doAct(e, 'sit', { loop: true }); return PU.doneTask('chair'); }
  return seq(e, [
    function () { return moveTo(e, { x: U0.x - 0.75, z: U0.z }, {}); },
    function () { e.facing = U0.yaw; return 0.2; },
    function () { return climbTo(e, { x: U0.x, y: U0.seatY - 0.46 * s, z: U0.z }, 2.0); },
    function () { e.facing = U0.yaw; return doAct(e, 'sit', { loop: true }); }
  ]);
};
PE.home = function (id) {
  var e = ent(id);
  if (!inited || !e || e.kind === 'player') return PU.doneTask('home');
  if (id === 'umpire') return PE.umpireToChair();
  return goHome(e, false);
};

// ------------------------------------------------------------------ ball kids (autonomous)
function kidEnt(k) { return ents['ballkid' + k]; }
function nextServe(score) {
  try {
    var srv = score.server, end = SC.scoring.endOf(score, srv), side = SC.scoring.side(score);
    return { end: end, spot: LY.serveSpot(end, side) };
  } catch (err) { return null; }
}
function kidRoute(e, to) {
  // run around the net post instead of through the net
  if ((e.pos.z < 0) !== (to.z < 0) && Math.abs(e.pos.z) > 0.2 && Math.abs(to.z) > 0.2) {
    var sx = (e.pos.x + to.x) >= 0 ? 1 : -1;
    return [{ x: sx * 6.9, z: e.pos.z < 0 ? -0.9 : 0.9 }, { x: sx * 6.9, z: to.z < 0 ? -0.9 : 0.9 }, { x: to.x, z: to.z }];
  }
  return [{ x: to.x, z: to.z }];
}
function onPointEnd(ev) {
  if (!inited || (ev && ev.replay)) return;
  var b = SC.state.live.ball, bx = b && b.pos ? b.pos.x : 0, bz = b && b.pos ? b.pos.z : 0;
  if (!isFinite(bx) || !isFinite(bz)) return;
  var bp = { x: PU.clamp(bx, -8.6, 8.6), z: PU.clamp(bz, -17.6, 17.6) };
  var ns = ev && ev.score ? nextServe(ev.score) : null;
  var best = -1, bd = 1e9, k, e;
  for (k = 0; k < 6; k++) {
    e = kidEnt(k);
    if (!e || e.seq || e.mv) continue;
    var d = PU.dist2d(e.pos, bp) + ((e.pos.z < 0) !== (bp.z < 0) ? 8 : 0);
    if (d < bd) { bd = d; best = k; }
  }
  var feeder = -1;
  if (ns) for (k = 2; k < 6; k++) { var h = LY.BALLKIDS[k]; if ((h.z < 0 ? -1 : 1) === ns.end && (h.x < 0 ? -1 : 1) === (ns.spot.x < 0 ? -1 : 1)) feeder = k; }
  if (best >= 0 && best !== feeder) kidFetch(best, bp, ns);
  if (feeder >= 0) kidFeed(feeder, ns);
}
function kidFetch(k, bp, ns) {
  var e = kidEnt(k), target = null, j, bd = 1e9;
  if (ns) for (j = 2; j < 6; j++) {
    var h = LY.BALLKIDS[j];
    if ((h.z < 0 ? -1 : 1) !== ns.end) continue;
    var d = PU.dist2d(h, bp);
    if (d < bd) { bd = d; target = j; }
  }
  seq(e, [
    function () { return moveTo(e, bp, { path: kidRoute(e, bp), speed: 5.2 }); },
    function () { return doAct(e, 'crouch', { dur: 0.3 }); },
    function () {
      e.ballHeld = true;
      if (target == null || target === k) return null;
      e.facing = PU.yawTo(e.pos, LY.BALLKIDS[target]);
      return doAct(e, 'roll', { dur: 0.3 });
    },
    function () {
      if (target != null && target !== k) { e.ballHeld = false; launchProp('roll', handPos(e), { x: LY.BALLKIDS[target].x, y: 0.034, z: LY.BALLKIDS[target].z }); return doAct(e, 'roll', { dur: 0.3 }); }
      return null;
    },
    function () { e.ballHeld = false; return moveTo(e, e.home, { path: kidRoute(e, e.home), speed: 5.2 }); },
    function () { e.facing = e.homeYaw; return doAct(e, 'crouch', { loop: true }); }
  ]);
}
function kidFeed(k, ns) {
  var e = kidEnt(k);
  if (!e || e.seq) return;
  seq(e, [
    function () { e.ballHeld = true; return 0.35; },
    function () { e.facing = PU.yawTo(e.pos, ns.spot); return doAct(e, 'roll', { dur: 0.25 }); },
    function () {
      e.ballHeld = false;
      launchProp('feed', handPos(e), { x: ns.spot.x, y: 1.0, z: ns.spot.z - ns.end * 0.3 });
      return doAct(e, 'roll', { dur: 0.35 });
    },
    function () { e.facing = e.homeYaw; return doAct(e, 'crouch', { loop: true }); }
  ]);
}
function onPointStart(ev) {
  if (!inited || (ev && ev.replay)) return;
  for (var k = 0; k < 6; k++) {
    var e = kidEnt(k);
    if (!e) continue;
    e.ballHeld = false;
    if (!e.seq && !e.mv) continue;
    cancelSeq(e);
    if (PU.dist2d(e.pos, e.home) > 0.3) {
      (function (kid) {
        seq(kid, [
          function () { return moveTo(kid, kid.home, { path: kidRoute(kid, kid.home), speed: 6.8 }); },
          function () { kid.facing = kid.homeYaw; return doAct(kid, 'crouch', { loop: true }); }
        ]);
      })(e);
    } else { if (e.mv) endMove(e, 'interrupted'); e.facing = e.homeYaw; doAct(e, 'crouch', { loop: true }); }
  }
}

// ------------------------------------------------------------------ ground crew follow the covers
var CVS = { prev: 0, was: false };
function coversCtl(dt) {
  var W = SC.weather;
  if (!W || !W.covers) return;
  var C = W.covers, p = +C.progress || 0, moving = !!C.moving || Math.abs(p - CVS.prev) > 1e-5, k, e;
  if (moving && dt > 0) {
    var CO = LY.COVERS, edge = typeof C.edgeZ === 'number' ? C.edgeZ : CO.rollZ + (CO.z0 - CO.rollZ) * p;
    for (k = 0; k < 6; k++) {
      e = ents['ground' + k];
      if (!e) continue;
      cancelSeq(e); if (e.mv) endMove(e, 'interrupted');
      var tx = -6.9 + k * 2.76, tz = edge - 0.55, dx = tx - e.pos.x, dz = tz - e.pos.z, d = Math.sqrt(dx * dx + dz * dz);
      var stepL = Math.min(d, 6.5 * dt);
      if (d > 1e-4) { e.pos.x += dx / d * stepL; e.pos.z += dz / d * stepL; }
      e.pos.y = 0;
      var far = d > 0.6;
      e.facing = far ? Math.atan2(dx, dz) : 0;
      var want = far ? 'run' : 'pull';
      if (!e.act || e.act.name !== want) doAct(e, want, { loop: true });
    }
  } else if (CVS.was && !moving) {
    for (k = 0; k < 6; k++) {
      e = ents['ground' + k];
      if (!e) continue;
      e.act = null;
      if (p > 0.5) {
        (function (g, spot) {
          seq(g, [function () { return moveTo(g, spot, {}); }, function () { g.facing = -Math.PI / 2; return null; }]);
        })(e, { x: 8.4, z: -10 + k * 4 });
      } else goHome(e, false);
    }
  }
  CVS.prev = p; CVS.was = moving;
}

// ------------------------------------------------------------------ procedural poses (right-handed)
var TMP = new Float32Array(PSZ);
function J(P, j, rx, ry, rz) { var o = j * 3; P[o] = rx; P[o + 1] = ry || 0; P[o + 2] = rz || 0; }
function legDrop(h, k, z) { var cz = Math.cos(z); return 0.88 - 0.44 * Math.cos(h) * cz - 0.44 * Math.cos(h + k) * cz; }
function armsRest(P) { J(P, SR, 0.03, 0, -0.07); J(P, ER, -0.12); J(P, SL, 0.03, 0, 0.07); J(P, EL, -0.12); }
function readyArms(P) { J(P, SR, -0.6, 0, 0.12); J(P, ER, -1.15); J(P, RK, -1.25, 0, 0.15); J(P, SL, -0.62, 0, -0.3); J(P, EL, -1.15); }
function idlePose(P, t, e) {
  var br = Math.sin(t * 2.1 + e.seed);
  J(P, SP, 0.03 + 0.012 * br, 0, 0);
  J(P, HD, -0.02 - 0.01 * br, 0.12 * Math.sin(t * 0.37 + e.seed), 0);
  J(P, HR, 0, 0, -0.05); J(P, HL, -0.06, 0, 0.07); J(P, KL, 0.12 + 0.04 * Math.sin(t * 0.5 + e.seed));
  if (e.racketVis) {
    J(P, SR, -0.22, 0, -0.08); J(P, ER, -0.6); J(P, RK, -0.95); J(P, SL, 0.04, 0, 0.08); J(P, EL, -0.15);
    var c = (t + e.seed * 3) % 9;
    if (c > 3 && c < 4.4) P[RK * 3 + 1] = (c - 3) / 1.4 * TAU * 2;          // racket twirl
    else if (c > 6 && c < 8.4) {                                               // fiddling with the strings
      J(P, SR, -0.55, 0.15, 0.05); J(P, ER, -1.05); J(P, RK, -1.45, 0.3, 0);
      J(P, SL, -0.62, 0, -0.32); J(P, EL, -1.2 + 0.08 * Math.sin(t * 9)); J(P, HD, 0.32, 0, 0);
    }
  } else if (e.idleStyle === 'cross') { J(P, SR, -0.45, 0, 0.38); J(P, ER, -1.85); J(P, SL, -0.45, 0, -0.38); J(P, EL, -1.85); }
  else if (e.idleStyle === 'behind') { J(P, SR, 0.35, 0, 0.1); J(P, ER, -0.5); J(P, SL, 0.35, 0, -0.1); J(P, EL, -0.5); }
  else armsRest(P);
}
function readyPose(P, t, split) {
  J(P, SP, 0.3, 0.05 * Math.sin(t * 2.7), 0); J(P, HD, -0.22);
  var w = split ? 0.2 : 0.13;
  J(P, HR, -0.5, 0, -w); J(P, KR, 0.95); J(P, HL, -0.5, 0, w); J(P, KL, 0.95);
  readyArms(P);
  P[YI] = split ? 0.11 * Math.max(0, Math.sin(Math.min(t, 0.32) / 0.32 * Math.PI)) : 0.012 * Math.sin(t * 7);
}
function gait(P, e, run) {
  var a = Math.sin(e.cyc), c = Math.cos(e.cyc), sp = Math.min(e.spd, 8);
  var A = run ? 0.5 + 0.05 * sp : 0.38, K0 = run ? 0.3 : 0.08, K1 = run ? 1.1 : 0.55, arm = run ? 0.75 : 0.32;
  J(P, HR, -A * a, 0, -0.03); J(P, KR, K0 + K1 * Math.max(0, c)); J(P, HL, A * a, 0, 0.03); J(P, KL, K0 + K1 * Math.max(0, -c));
  J(P, SR, arm * a, 0, -0.06); J(P, ER, run ? -1.35 : -0.25); J(P, SL, -arm * a, 0, 0.06); J(P, EL, run ? -1.35 : -0.25);
  if (e.racketVis) { J(P, SR, -0.3 + 0.3 * a, 0, -0.1); J(P, ER, -1.0); J(P, RK, -1.15); }
  J(P, SP, run ? 0.1 + 0.025 * sp : 0.03, (run ? 0.12 : 0.06) * a, 0);
  J(P, HD, run ? -0.1 : 0, -(run ? 0.1 : 0.05) * a, 0);
  P[YI] = run ? 0.045 * Math.abs(c) : 0.015 * Math.abs(c);
}
function carryArms(P, item) {
  if (item === 'trophy' || item === 'plate') { J(P, SR, -1.15, 0, 0.18); J(P, ER, -1.95); J(P, SL, -1.15, 0, -0.18); J(P, EL, -1.95); }
  else if (item === 'umbrella' || item === 'flag') { J(P, SR, -1.9, 0, 0.12); J(P, ER, -1.3); }
  else if (item === 'mic') { J(P, SR, -0.9, 0, 0.25); J(P, ER, -1.9); }
}
function sitPose(P, t, e) {
  var br = Math.sin(t * 2 + e.seed);
  J(P, HR, -1.52, 0, -0.06); J(P, KR, 1.52); J(P, HL, -1.52, 0, 0.06); J(P, KL, 1.52);
  J(P, SP, 0.08 + 0.01 * br); J(P, SR, -0.55, 0, 0.06); J(P, ER, -0.75); J(P, SL, -0.55, 0, -0.06); J(P, EL, -0.75);
  if (e.racketVis) J(P, RK, -1.6, 0.4, 0);
}
function crouchPose(P, t) {
  J(P, HR, -1.65, 0, -0.18); J(P, KR, 2.2); J(P, HL, -1.65, 0, 0.18); J(P, KL, 2.2);
  J(P, SP, 0.55 + 0.02 * Math.sin(t * 2)); J(P, HD, -0.45);
  J(P, SR, -1.1, 0, 0.1); J(P, ER, -0.4); J(P, SL, -1.1, 0, -0.1); J(P, EL, -0.4);
}
function procCore(P, name, t, e) {
  var a, k;
  switch (name) {
    case 'ready': readyPose(P, t, 0); break;
    case 'split': readyPose(P, t, 1); break;
    case 'run': gait(P, e, 1); break;
    case 'walk': gait(P, e, 0); break;
    case 'shuffle':
      a = Math.sin(e.cyc);
      J(P, SP, 0.26); J(P, HD, -0.2);
      J(P, HR, -0.45, 0, -(0.18 + 0.1 * a)); J(P, KR, 0.85); J(P, HL, -0.45, 0, 0.18 + 0.1 * a); J(P, KL, 0.85);
      readyArms(P); P[YI] = 0.03 * Math.abs(a); break;
    case 'celebrate':
      J(P, SR, -2.7, 0, -0.25); J(P, ER, -0.3 - 0.4 * Math.abs(Math.sin(t * 7))); J(P, RK, -0.3);
      J(P, SL, -1.3, 0, 0.2); J(P, EL, -1.7 - 0.5 * Math.max(0, Math.sin(t * 9)));
      J(P, SP, -0.12); J(P, HD, -0.35); J(P, KR, 0.1); J(P, KL, 0.1);
      P[YI] = t < 1.4 ? 0.08 * Math.max(0, Math.sin(t * 9)) : 0; break;
    case 'dejected':
      J(P, SP, 0.3); J(P, HD, 0.55, 0.15 * Math.sin(t * 0.8), 0);
      J(P, SR, 0.05, 0, -0.02); J(P, ER, -0.05); J(P, RK, 0.15); J(P, SL, 0.2, 0, 0.5); J(P, EL, -1.5); break;
    case 'sit': sitPose(P, t, e); break;
    case 'crouch': crouchPose(P, t); break;
    case 'wave':
      idlePose(P, t, e); J(P, SR, -2.6, 0, -0.45); J(P, ER, -0.5 + 0.45 * Math.sin(t * 9)); J(P, HD, -0.1, 0.15 * Math.sin(t * 1.3), 0); break;
    case 'clap':
      idlePose(P, t, e); a = 0.16 * Math.sin(t * 15);
      J(P, SR, -1.05, 0, 0.32 + a); J(P, ER, -1.0); J(P, SL, -1.05, 0, -0.32 - a); J(P, EL, -1.0); break;
    case 'cheer':
      J(P, SR, -2.85, 0, -0.35); J(P, SL, -2.85, 0, 0.35); J(P, ER, -0.25); J(P, EL, -0.25); J(P, HD, -0.3);
      P[YI] = 0.07 * Math.abs(Math.sin(t * 6)); break;
    case 'towel':
      J(P, SR, -1.75, 0, 0.42); J(P, ER, -1.95 + 0.15 * Math.sin(t * 5)); J(P, SL, -1.75, 0, -0.42); J(P, EL, -1.95 - 0.15 * Math.sin(t * 5));
      J(P, HD, 0.2, 0.25 * Math.sin(t * 2.5), 0); J(P, SP, 0.15); break;
    case 'drink':
      idlePose(P, t, e); k = t % 2.4; a = PU.smoothstep(0.3, 0.6, k) * (1 - PU.smoothstep(1.6, 1.9, k));
      J(P, SR, -1.3 - 0.25 * a, 0, 0.3); J(P, ER, -2.2); J(P, HD, -0.45 * a); break;
    case 'shake':
      idlePose(P, t, e); J(P, SR, -0.95 + 0.08 * Math.sin(t * 11), 0, 0.12); J(P, ER, -0.45); J(P, SP, 0.12); J(P, HD, 0.1 * Math.sin(t * 4)); break;
    case 'trophy':
      if (t % 5 > 3.2) { J(P, SR, -1.6, 0, 0.2); J(P, ER, -1.3); J(P, SL, -1.6, 0, -0.2); J(P, EL, -1.3); J(P, HD, 0.2); }
      else { J(P, SR, -2.95, 0, 0.2); J(P, SL, -2.95, 0, -0.2); J(P, ER, -0.35); J(P, EL, -0.35); J(P, HD, -0.3); P[YI] = 0.04 * Math.abs(Math.sin(t * 3)); }
      break;
    case 'plate':
      carryArms(P, 'plate'); J(P, SP, 0.02, 0.35 * Math.sin(t * 0.6), 0); break;
    case 'speech':
      J(P, SR, -1.05, 0, 0.3); J(P, ER, -2.15); J(P, SL, -0.6 - 0.25 * Math.max(0, Math.sin(t * 1.7)), 0, 0.1); J(P, EL, -0.9);
      J(P, HD, 0, 0.25 * Math.sin(t * 0.5), 0); break;
    case 'climb':
      a = Math.sin(t * 4);
      J(P, SR, -2.5 + 0.35 * a); J(P, SL, -2.5 - 0.35 * a); J(P, ER, -0.5); J(P, EL, -0.5);
      J(P, HR, -0.9 - 0.45 * a); J(P, KR, 1.2 + 0.4 * a); J(P, HL, -0.9 + 0.45 * a); J(P, KL, 1.2 - 0.4 * a); J(P, SP, 0.12); break;
    case 'roll':
      k = PU.ease(PU.clamp(t / 0.5, 0, 1));
      J(P, HR, -1.2, 0, -0.1); J(P, KR, 1.4); J(P, HL, 0.2, 0, 0.1); J(P, KL, 0.8); J(P, SP, 0.7); J(P, HD, -0.5);
      J(P, SR, 0.7 - 1.6 * k, 0, -0.05); J(P, ER, -0.1); J(P, SL, -0.6); J(P, EL, -0.6); break;
    case 'pull':
      gait(P, e, 0); J(P, SP, -0.18); J(P, SR, -0.9, 0, 0.1); J(P, ER, -0.25); J(P, SL, -0.9, 0, -0.1); J(P, EL, -0.25);
      J(P, KR, P[KR * 3] + 0.25); J(P, KL, P[KL * 3] + 0.25); break;
    case 'umbrella': idlePose(P, t, e); carryArms(P, 'umbrella'); break;
    case 'point': idlePose(P, t, e); J(P, SR, -1.55, 0, -0.25); J(P, ER, -0.05); J(P, HD, 0, -0.2, 0); break;
    case 'coin':
      idlePose(P, t, e);
      if (t < 0.35) { J(P, SR, -0.9, 0, 0.15); J(P, ER, -1.4); }
      else if (t < 0.6) { J(P, SR, -1.2, 0, 0.15); J(P, ER, -1.0); J(P, HD, -0.4); }
      else { J(P, SR, -0.8, 0, 0.15); J(P, ER, -1.2); J(P, HD, -0.2 + 0.3 * PU.clamp(t - 0.6, 0, 0.6)); }
      if (t > 1.0) { J(P, SL, -0.9, 0, -0.2); J(P, EL, -1.3); }
      break;
    case 'bow':
      armsRest(P); k = Math.sin(Math.PI * PU.clamp(t / 1.6, 0, 1));
      J(P, SP, 0.75 * k); J(P, HD, 0.3 * k); break;
    case 'stretch':
      if (t % 4 < 2) { J(P, SR, -2.9, 0, -0.1); J(P, SL, -2.9, 0, 0.1); J(P, ER, -0.1); J(P, EL, -0.1); J(P, SP, 0, 0, 0.3 * Math.sin(t * 1.6)); }
      else { armsRest(P); J(P, HL, 0.3); J(P, KL, 2.2); J(P, SL, 0.6, 0, 0.1); J(P, EL, -0.3); if (e.racketVis) { J(P, SR, -0.22, 0, -0.08); J(P, ER, -0.6); J(P, RK, -0.95); } }
      break;
    case 'bounce':
      J(P, SR, -0.15, 0, -0.12 - 0.05 * Math.sin(t * 11)); J(P, SL, -0.15, 0, 0.12 + 0.05 * Math.sin(t * 11)); J(P, ER, -0.3); J(P, EL, -0.3);
      J(P, KR, 0.12); J(P, KL, 0.12); if (e.racketVis) J(P, RK, -0.9);
      P[YI] = 0.06 * Math.abs(Math.sin(t * 5.5)); break;
    case 'serve': case 'stroke': readyPose(P, t, 0); break;
    default: idlePose(P, t, e);
  }
}
function procPose(P, name, t, e) {
  P.fill(0);
  var s = e.rig ? e.rig.s : 1;
  if (name === 'stand') {
    procPose(TMP, 'sit', 1, e);
    P.fill(0); procCore(P, 'idle', t, e); grounded(P, s);
    var k = PU.ease(PU.clamp(t / 0.7, 0, 1));
    for (var i = 0; i < PSZ; i++) P[i] = TMP[i] + (P[i] - TMP[i]) * k;
    return;
  }
  procCore(P, name, t, e);
  var it = normItem(e.item);
  if (it && (name === 'idle' || name === 'walk' || name === 'run') && (REPLACES_RACKET[it])) carryArms(P, it);
  grounded(P, s);
}
function grounded(P, s) {
  var dR = legDrop(P[HR * 3], P[KR * 3], P[HR * 3 + 2]), dL = legDrop(P[HL * 3], P[KL * 3], P[HL * 3 + 2]);
  P[AR * 3] -= P[HR * 3] + P[KR * 3];
  P[AL * 3] -= P[HL * 3] + P[KL * 3];
  P[YI] = (P[YI] - Math.min(dR, dL)) * s;
}
function mirrorPose(P) {
  for (var k = 0; k < NJ; k++) {
    var m = MIRJ[k];
    if (m > k) for (var c = 0; c < 3; c++) { var tv = P[k * 3 + c]; P[k * 3 + c] = P[m * 3 + c]; P[m * 3 + c] = tv; }
  }
  for (k = 0; k < NJ; k++) { P[k * 3 + 1] = -P[k * 3 + 1]; P[k * 3 + 2] = -P[k * 3 + 2]; }
}
function copyStrokePose(P, sp) {
  P.fill(0);
  var J0 = sp.joints || {};
  for (var k = 0; k < NJ; k++) {
    var r = J0[JN[k]];
    if (r) { P[k * 3] = +r[0] || 0; P[k * 3 + 1] = +r[1] || 0; P[k * 3 + 2] = +r[2] || 0; }
  }
  P[YI] = +sp.y || 0;
}

// ------------------------------------------------------------------ rig geometry (skinned, rigid)
var skinMatC = null;
function skinMat() {
  if (!skinMatC) skinMatC = fillLit(new THREE.MeshLambertMaterial({ vertexColors: true, skinning: true }), FILL.body, 'body');
  return skinMatC;
}
// Self-fill: floodlights sit high overhead, so upright figures catch little of them and sink to
// silhouettes against the bright court. Add a fraction of each figure's own colour back in.
var FILL = { body: { value: 0 }, crowd: { value: 0 } };
function fillLit(mat, uniform, tag) {
  mat.onBeforeCompile = function (shader) {
    shader.uniforms.uFill = uniform;
    shader.fragmentShader = 'uniform float uFill;\n' + shader.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uFill;');
  };
  mat.customProgramCacheKey = function () { return 'sc-fill-' + tag; };
  return mat;
}
var BOT = { bottom: true };
function buildBody(b, si, base, spec, pv, s) {
  function part(jn, cx, y0, cz, w, h, d, col) {
    var j = JIX[jn], p = pv[j], v0 = b.v;
    b.box(p[0] + cx * s, p[1] + y0 * s, p[2] + cz * s, w * s, h * s, d * s, col, BOT);
    for (var v = v0; v < b.v; v++) si.push(base + j);
  }
  var low = spec.lower, lc = spec.lowerColor, shirt = low === 'dress' ? lc : spec.shirt, skin = spec.skin;
  var longS = spec.sleeve === 'long', trousers = low === 'trousers', hc = spec.hair.color, hs = spec.hair.style;
  // hips / skirt
  part('hips', 0, -0.1, 0, 0.34, 0.17, 0.2, low === 'skirt' || low === 'dress' ? lc : lc);
  if (low === 'skirt' || low === 'dress') { part('hips', 0, -0.26, 0, 0.4, 0.22, 0.27, lc); part('hips', 0, -0.27, 0, 0.41, 0.03, 0.28, spec.trim); }
  // torso
  part('spine', 0, 0.03, 0, 0.38, 0.5, 0.22, shirt);
  part('spine', 0, 0.48, 0, 0.2, 0.04, 0.235, spec.trim);
  part('spine', 0.08, 0.34, 0.105, 0.07, 0.06, 0.02, spec.trim);
  if (spec.tie) part('spine', 0, 0.16, 0.105, 0.05, 0.3, 0.02, spec.tie);
  // head + hair + headwear
  part('head', 0, -0.02, 0, 0.1, 0.06, 0.1, skin);
  part('head', 0, 0.03, 0.005, 0.22, 0.24, 0.23, skin);
  if (hs === 'buzz') { part('head', 0, 0.255, 0, 0.225, 0.025, 0.235, hc); part('head', 0, 0.08, -0.11, 0.225, 0.16, 0.02, hc); }
  else if (hs !== 'none') {
    if (hs === 'curly') part('head', 0, 0.19, -0.01, 0.27, 0.11, 0.28, hc);
    else part('head', 0, 0.22, -0.01, 0.235, 0.06, 0.25, hc);
    part('head', 0, 0.06, -0.105, 0.235, 0.18, 0.04, hc);
    if (hs === 'ponytail') part('head', 0, -0.08, -0.15, 0.07, 0.22, 0.07, hc);
    if (hs === 'bun') part('head', 0, 0.2, -0.13, 0.1, 0.1, 0.09, hc);
    if (hs === 'long') { part('head', 0, -0.14, -0.11, 0.25, 0.38, 0.05, hc); part('head', 0.12, -0.02, -0.03, 0.03, 0.24, 0.16, hc); part('head', -0.12, -0.02, -0.03, 0.03, 0.24, 0.16, hc); }
  }
  var hw = spec.headwear, hcol = spec.headColor;
  if (hw === 'visor') { part('head', 0, 0.17, 0.005, 0.24, 0.05, 0.25, hcol); part('head', 0, 0.17, 0.17, 0.22, 0.025, 0.12, hcol); }
  else if (hw === 'cap') { part('head', 0, 0.18, 0, 0.245, 0.09, 0.255, hcol); part('head', 0, 0.18, 0.17, 0.2, 0.025, 0.13, hcol); }
  else if (hw === 'band') part('head', 0, 0.16, 0.005, 0.24, 0.04, 0.25, hcol);
  else if (hw === 'hat') { part('head', 0, 0.2, 0, 0.26, 0.1, 0.27, hcol); part('head', 0, 0.2, 0, 0.38, 0.02, 0.39, hcol); part('head', 0, 0.22, 0, 0.265, 0.025, 0.275, PC.navy); }
  // arms, legs (both sides)
  ['R', 'L'].forEach(function (sd) {
    part('shoulder' + sd, 0, -0.13, 0, 0.11, 0.16, 0.11, shirt);
    part('shoulder' + sd, 0, -0.29, 0, 0.085, 0.17, 0.085, longS ? shirt : skin);
    part('elbow' + sd, 0, -0.26, 0, 0.08, 0.26, 0.08, longS ? shirt : skin);
    if (spec.band) part('elbow' + sd, 0, -0.26, 0, 0.09, 0.06, 0.09, spec.band);
    part('wrist' + sd, 0, -0.09, 0, 0.075, 0.09, 0.075, skin);
    if (trousers) part('hip' + sd, 0, -0.44, 0, 0.14, 0.44, 0.15, lc);
    else if (low === 'shorts') { part('hip' + sd, 0, -0.22, 0, 0.14, 0.24, 0.15, lc); part('hip' + sd, 0, -0.44, 0, 0.125, 0.23, 0.135, skin); }
    else part('hip' + sd, 0, -0.44, 0, 0.13, 0.44, 0.14, skin);
    part('knee' + sd, 0, -0.44, 0, 0.11, 0.44, 0.12, trousers ? lc : skin);
    if (spec.sock && !trousers) part('knee' + sd, 0, -0.44, 0, 0.115, 0.1, 0.125, spec.sock);
    part('ankle' + sd, 0, -0.06, 0.045, 0.12, 0.08, 0.27, spec.shoes);
  });
  if (spec.racket) {
    var fr = spec.frame || PC.crimson;
    part('racket', 0, -0.18, 0, 0.035, 0.19, 0.035, spec.grip || PC.ink);
    part('racket', 0, -0.34, 0, 0.025, 0.17, 0.025, fr);
    part('racket', 0, -0.64, 0.12, 0.03, 0.26, 0.03, fr);
    part('racket', 0, -0.64, -0.12, 0.03, 0.26, 0.03, fr);
    part('racket', 0, -0.685, 0, 0.03, 0.045, 0.2, fr);
    part('racket', 0, -0.385, 0, 0.03, 0.04, 0.2, fr);
    part('racket', 0, -0.645, 0, 0.008, 0.26, 0.21, PC.chalk);
  }
}
function buildGroup(list) {
  var b = SC.geo.builder(), si = [], bones = [];
  list.forEach(function (e) {
    var spec = e.spec, s = spec.height / RG.BASE_HEIGHT, hand = spec.hand === 'L' ? 'L' : 'R';
    var root = new THREE.Bone(); root.name = e.id; bones.push(root);
    var base = bones.length, bj = [], pv = [], k;
    for (k = 0; k < NJ; k++) { var bn = new THREE.Bone(); bn.name = JN[k]; bones.push(bn); bj.push(bn); }
    for (k = 0; k < NJ; k++) {
      var n = JN[k], def = RG.JOINTS[n], par = def[0];
      if (n === 'racket') par = hand === 'L' ? 'wristL' : 'wristR';
      bj[k].position.set(def[1][0] * s, def[1][1] * s, def[1][2] * s);
      (par ? bj[JIX[par]] : root).add(bj[k]);
      var pp = par ? pv[JIX[par]] : [0, 0, 0];
      pv[k] = [pp[0] + def[1][0] * s, pp[1] + def[1][1] * s, pp[2] + def[1][2] * s];
    }
    buildBody(b, si, base, spec, pv, s);
    e.rig = { root: root, bones: bj, s: s, hand: hand, items: {}, itemOn: null, racketOn: true, vis: true };
  });
  var g = b.geometry(), nv = b.v, sIdx = new Uint16Array(nv * 4), sW = new Float32Array(nv * 4);
  for (var v = 0; v < nv; v++) { sIdx[v * 4] = si[v]; sW[v * 4] = 1; }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(sIdx, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sW, 4));
  var mesh = new THREE.SkinnedMesh(g, skinMat());
  list.forEach(function (e) { mesh.add(e.rig.root); });
  mesh.bind(new THREE.Skeleton(bones));
  mesh.frustumCulled = false; mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.name = 'people:' + list.map(function (e) { return e.id; }).join(',');
  SC.render.add(mesh);
  return { mesh: mesh, list: list };
}
function disposeGroup(grp) {
  if (!grp) return;
  SC.render.scene.remove(grp.mesh);
  grp.mesh.geometry.dispose();
  if (grp.mesh.skeleton && grp.mesh.skeleton.dispose) grp.mesh.skeleton.dispose();
  grp.list.forEach(function (e) { e.rig = null; });
}

// ------------------------------------------------------------------ hand-held items
var itemGeoC = {};
function itemGeo(name) {
  if (itemGeoC[name]) return itemGeoC[name];
  var b = SC.geo.builder();
  switch (name) {
    case 'towel': b.box(0, -0.42, 0.03, 0.2, 0.36, 0.04, PC.white, BOT); b.box(0, -0.4, 0.03, 0.205, 0.04, 0.045, PC.skyLight, BOT); break;
    case 'bottle': b.cyl(0, -0.24, 0.03, 0.035, 0.22, 6, PC.skyLight); b.box(0, -0.27, 0.03, 0.04, 0.03, 0.04, PC.seaDeep, BOT); break;
    case 'trophy':
      b.box(0, -0.16, 0, 0.12, 0.04, 0.12, PC.goldDark, BOT); b.box(0, -0.26, 0, 0.04, 0.1, 0.04, PC.gold, BOT);
      b.box(0, -0.46, 0, 0.2, 0.2, 0.2, PC.gold, BOT); b.box(0.13, -0.43, 0, 0.04, 0.12, 0.04, PC.gold, BOT);
      b.box(-0.13, -0.43, 0, 0.04, 0.12, 0.04, PC.gold, BOT); b.box(0, -0.52, 0, 0.1, 0.06, 0.1, PC.goldDark, BOT); break;
    case 'plate': b.box(0, -0.42, -0.04, 0.36, 0.36, 0.025, PC.silver, BOT); b.box(0, -0.36, -0.06, 0.24, 0.24, 0.012, PC.gold, BOT); break;
    case 'coin': b.box(0, -0.12, 0.04, 0.05, 0.012, 0.05, PC.gold, BOT); break;
    case 'umbrella':
      b.box(0, -0.95, 0, 0.025, 0.95, 0.025, PC.ink, BOT); b.box(0, -1.05, 0, 1.0, 0.08, 1.0, PC.navy, BOT);
      b.box(0, -1.12, 0, 0.7, 0.07, 0.7, PC.white, BOT); b.box(0, -1.17, 0, 0.3, 0.05, 0.3, PC.navy, BOT); break;
    case 'mic': b.box(0, -0.26, 0.02, 0.035, 0.2, 0.035, PC.ink, BOT); b.box(0, -0.32, 0.02, 0.055, 0.06, 0.055, PC.slate2, BOT); break;
    case 'racketBag': b.box(0, -0.42, 0, 0.14, 0.3, 0.8, PC.crimson, BOT); b.box(0, -0.15, 0, 0.03, 0.27, 0.03, PC.ink, BOT); break;
    case 'flag': b.box(0, -0.9, 0, 0.025, 0.95, 0.025, PC.woodLight, BOT); b.box(0, -0.9, 0.22, 0.012, 0.28, 0.42, PC.red, BOT); b.box(0, -0.8, 0.22, 0.014, 0.06, 0.42, PC.white, BOT); break;
    default: b.box(0, -0.2, 0.03, 0.12, 0.12, 0.12, PC.slate3, BOT);
  }
  itemGeoC[name] = b.geometry();
  return itemGeoC[name];
}
function setItem(e, item) {
  var r = e.rig;
  if (!r) return;
  var racketShown = !!e.spec.racket && !(item && REPLACES_RACKET[item]);
  if (racketShown !== r.racketOn) { r.racketOn = racketShown; r.bones[RK].scale.setScalar(racketShown ? 1 : 1e-4); }
  e.racketVis = racketShown;
  if (item === r.itemOn) return;
  if (r.itemOn && r.items[r.itemOn]) r.items[r.itemOn].visible = false;
  r.itemOn = item;
  if (!item) return;
  if (!r.items[item]) {
    var m = new THREE.Mesh(itemGeo(item), SC.geo.vc());
    m.castShadow = true; m.frustumCulled = false;
    var dom = r.hand === 'L' ? WL : WR, off = r.hand === 'L' ? WR : WL;
    r.bones[racketShown ? off : dom].add(m);
    r.items[item] = m;
  }
  r.items[item].visible = true;
}

// ------------------------------------------------------------------ posing a rig each frame
function poseRig(e, anim, vdt, profile) {
  var name = anim && anim.name ? anim.name : 'idle';
  var key = name === 'stroke' ? 'stroke:' + anim.stroke : name;
  if (key !== e.akey) { e.akey = key; e.aclock = 0; e.bw = 0; e.from.set(e.disp); }
  else e.aclock += vdt;
  e.bw += vdt;
  var spd = anim && typeof anim.speed === 'number' && anim.speed > 0 ? anim.speed : e.spd;
  var rate = name === 'run' ? 0.85 + 0.2 * Math.min(spd, 8) : (name === 'walk' || name === 'pull') ? 0.5 + 0.32 * Math.min(spd, 3) : name === 'shuffle' ? 1.5 + 0.15 * spd : 0.9;
  e.cyc = (e.cyc + vdt * rate * TAU) % (TAU * 64);
  var P = e.tgt, got = false, ball = false;
  if (profile && (name === 'stroke' || name === 'serve' || name === 'ready' || name === 'split') && SC.strokes && SC.strokes.pose) {
    var sp = null;
    try { sp = SC.strokes.pose(anim, profile); } catch (err) { sp = null; }
    if (sp && sp.joints) { copyStrokePose(P, sp); ball = !!sp.ballInHand; got = true; }
  }
  if (!got) { procPose(P, name, e.aclock, e); if (e.rig.hand === 'L') mirrorPose(P); }
  if (e.look) {
    var want = 0;
    if (lookPt.on) want = PU.clamp(PU.wrapAngle(Math.atan2(lookPt.x - e.pos.x, lookPt.z - e.pos.z) - e.dispYaw), -1.2, 1.2);
    e.headYaw = PU.damp(e.headYaw, want, 7, vdt);
    P[HD * 3 + 1] += e.headYaw;
  }
  var w = e.bw >= BLEND ? 1 : PU.ease(e.bw / BLEND), D = e.disp, F = e.from, k;
  for (k = 0; k < PSZ; k++) D[k] = F[k] + (P[k] - F[k]) * w;
  var bn = e.rig.bones;
  for (k = 0; k < NJ; k++) bn[k].rotation.set(D[k * 3], D[k * 3 + 1], D[k * 3 + 2]);
  bn[HP].position.y = RG.JOINTS.hips[1][1] * e.rig.s + D[YI];
  return ball;
}
function placeRoot(e, pos, vis, vdt, facing) {
  var r = e.rig;
  var dx = pos.x - e.lx, dz = pos.z - e.lz, d = Math.sqrt(dx * dx + dz * dz);
  if (d > 3) e.dispYaw = facing;
  else if (vdt > 0) { e.spd = PU.damp(e.spd, d / vdt, 8, vdt); e.dispYaw = PU.dampAngle(e.dispYaw, facing, 14, vdt); }
  e.lx = pos.x; e.lz = pos.z;
  r.root.position.set(pos.x, pos.y || 0, pos.z);
  r.root.rotation.y = e.dispYaw;
  if (vis !== r.vis) { r.vis = vis; r.root.scale.setScalar(vis ? 1 : 1e-4); }
}
var tmpV = null;
function handPos(e) {
  var r = e.rig;
  if (!r || !tmpV) return { x: e.pos.x, y: e.pos.y + 0.6, z: e.pos.z };
  r.root.updateMatrixWorld(true);
  var bone = r.bones[r.hand === 'L' ? WL : WR];
  if (e.kind === 'player') bone = r.bones[r.hand === 'L' ? WR : WL];   // ball sits in the toss hand
  tmpV.set(0, -0.1 * r.s, 0.035 * r.s).applyMatrix4(bone.matrixWorld);
  return { x: tmpV.x, y: tmpV.y, z: tmpV.z };
}

function profileOf(i) {
  var m = SC.state.match;
  if (m && m.players && m.players[i]) return m.players[i];
  return SC.data.player(SC.settings.get(i ? 'playerB' : 'playerA'));
}
function ensurePlayerRigs() {
  for (var i = 0; i < 2; i++) {
    var prof = profileOf(i), e = ents['player' + i];
    if (playerGroups[i] && e.profileId === prof.id) continue;
    disposeGroup(playerGroups[i]);
    e.spec = playerSpec(prof); e.profileId = prof.id; e.akey = '';
    playerGroups[i] = buildGroup([e]);
    e.rig.root.position.set(e.pos.x, e.pos.y, e.pos.z);
  }
}

// ------------------------------------------------------------------ props: balls in hands / rolled / fed
var PROPS = { mesh: null, n: 16, fly: [], hand: [] };
function launchProp(kind, from, to) {
  var f = PROPS.fly;
  for (var i = 0; i < f.length; i++) if (!f[i].on) {
    var p = f[i], d = PU.dist2d(from, to);
    p.on = true; p.kind = kind; p.t = 0; p.dur = kind === 'roll' ? Math.max(0.6, d / 7) : Math.max(0.7, d / 11);
    p.x0 = from.x; p.y0 = from.y; p.z0 = from.z; p.x1 = to.x; p.y1 = to.y; p.z1 = to.z;
    return;
  }
}
function writeT(arr, i, x, y, z, s) {
  var o = i * 16;
  arr[o] = s; arr[o + 1] = 0; arr[o + 2] = 0; arr[o + 3] = 0; arr[o + 4] = 0; arr[o + 5] = s; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = 0; arr[o + 9] = 0; arr[o + 10] = s; arr[o + 11] = 0; arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
}
function updateProps(dt) {
  if (!PROPS.mesh) return;
  var arr = PROPS.mesh.instanceMatrix.array, i, slot = 0;
  for (i = 0; i < PROPS.hand.length; i++) {
    var e = PROPS.hand[i];
    if (e && e.rig && e.visible && (e.ballHeld || e.handBall)) { var h = handPos(e); writeT(arr, slot, h.x, h.y, h.z, 1); }
    else writeT(arr, slot, 0, -60, 0, 0);
    slot++;
  }
  for (i = 0; i < PROPS.fly.length; i++, slot++) {
    var p = PROPS.fly[i];
    if (!p.on) { writeT(arr, slot, 0, -60, 0, 0); continue; }
    p.t += dt;
    var k = PU.clamp(p.t / p.dur, 0, 1), x, y, z;
    if (p.kind === 'roll') {
      var kr = 1 - (1 - k) * (1 - k);
      x = PU.lerp(p.x0, p.x1, kr); z = PU.lerp(p.z0, p.z1, kr);
      y = k < 0.15 ? PU.lerp(p.y0, 0.034, k / 0.15) : 0.034;
    } else {
      x = PU.lerp(p.x0, p.x1, k); z = PU.lerp(p.z0, p.z1, k);
      var kb = 0.5;
      if (k < kb) { var u = k / kb; y = PU.lerp(p.y0, 0.034, u) + 0.35 * 4 * u * (1 - u); }
      else { var u2 = (k - kb) / (1 - kb); y = PU.lerp(0.034, p.y1, u2) + 0.6 * 4 * u2 * (1 - u2); }
    }
    writeT(arr, slot, x, y, z, 1);
    if (k >= 1) p.on = false;
  }
  PROPS.mesh.instanceMatrix.needsUpdate = true;
}

// ------------------------------------------------------------------ instanced helpers
function wm(arr, i, x, y, z, yaw, rx, s) {   // M = T · Ry(yaw) · Rx(rx) · S(s)
  var o = i * 16, c = Math.cos(yaw), sn = Math.sin(yaw), cx = Math.cos(rx), sx = Math.sin(rx);
  arr[o] = c * s; arr[o + 1] = 0; arr[o + 2] = -sn * s; arr[o + 3] = 0;
  arr[o + 4] = sn * sx * s; arr[o + 5] = cx * s; arr[o + 6] = c * sx * s; arr[o + 7] = 0;
  arr[o + 8] = sn * cx * s; arr[o + 9] = -sx * s; arr[o + 10] = c * cx * s; arr[o + 11] = 0;
  arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
}
function wz(arr, i) { var o = i * 16; for (var k = 0; k < 16; k++) arr[o + k] = 0; }
var colTmp = null, instMat = null;
function inst(builder, count, cast) {
  // own material: r128 reuses a shared material's instancing program even when it was compiled
  // without per-instance colour (another module's InstancedMesh), which would leave every fan white
  if (!instMat) instMat = fillLit(SC.geo.vc().clone(), FILL.crowd, 'crowd');
  var m = new THREE.InstancedMesh(builder.geometry(), instMat, Math.max(1, count));
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.frustumCulled = false; m.castShadow = !!cast; m.receiveShadow = true;
  var arr = m.instanceMatrix.array;
  var white = new THREE.Color(1, 1, 1);
  for (var i = 0; i < Math.max(1, count); i++) { wz(arr, i); m.setColorAt(i, white); }
  SC.render.add(m);
  return m;
}
function setCol(m, i, hex) { colTmp.setHex(hex); m.setColorAt(i, colTmp); }

// ------------------------------------------------------------------ seated crowd
var SHIRTS = ['white', 'sky', 'blue', 'navy', 'red', 'coral', 'yellow', 'gold', 'lime', 'jade', 'teal', 'blue', 'red',
  'lilac', 'pink', 'orange', 'crimson', 'purple', 'cyan', 'amber', 'navy', 'seaTeal', 'maroon', 'green3', 'plum'];
var HATS = ['white', 'chalk2', 'sandLight', 'navy', 'red', 'yellow', 'sky', 'woodLight', 'white'];
var UMBS = ['red', 'navy', 'yellow', 'white', 'jade', 'coral', 'blue', 'purple', 'teal', 'orange', 'gold', 'pink'];
var TROUS = ['navy', 'slate3', 'slate4', 'sand', 'chalk2', 'woodDark', 'blue', 'white', 'green4', 'sandWet'];
var CR = { n: 0, fill: 1, standAll: false, umbOn: false, umbClock: 99, time: 0, cursor: 0, batch: 640, built: false,
  react: { kind: null, I: 0, age: 0, dur: 0, slot: null }, secIds: [], secFade: null };
var CRA = null;   // typed arrays

PE.crowd = {
  react: function (kind, intensity, slot) {
    var R = CR.react, I = PU.clamp(intensity == null ? 0.6 : +intensity || 0, 0, 1);
    if (R.kind && R.age < R.dur && R.I > I + 0.2 && kind !== 'hush') return;   // keep a bigger reaction going
    R.kind = String(kind || 'applause'); R.I = I; R.age = 0; R.slot = slot == null ? null : slot;
    R.dur = R.kind === 'hush' ? 3 : 1.4 + 2.6 * I;
    terraceKick = I;
  },
  umbrellas: function (on) {
    on = !!on;
    if (on === CR.umbOn) return;
    CR.umbOn = on; CR.umbClock = 0;
    if (on && CR.built) { var a = CRA.umbM.instanceMatrix.array; for (var i = 0; i < CRA.umbN; i++) wz(a, i); CRA.umbM.instanceMatrix.needsUpdate = true; CRA.umbM.visible = true; }
  },
  fill: function (f) { if (f != null && isFinite(f)) { CR.fill = PU.clamp(+f, 0, 1); ARR.manual = true; } return CR.fill; },
  stand: function (on) { CR.standAll = !!on; },
  state: function () { return { fill: CR.fill, standing: CR.standAll, umbrellas: CR.umbOn, reaction: CR.react.kind, seats: CR.n }; }
};
// crowd.level: current seated fraction 0..1 (read by audio for the murmur level)
Object.defineProperty(PE.crowd, 'level', { enumerable: true, get: function () { return CR.fill; } });

function buildCrowd() {
  var seats = LY.seats(), N = seats.length, R = rng, i;
  CR.n = N;
  CR.secIds = LY.SECTIONS.map(function (s) { return s.id; });
  CR.secFade = new Float32Array(CR.secIds.length);
  var A = CRA = {
    x: new Float32Array(N), y: new Float32Array(N), z: new Float32Array(N), yaw: new Float32Array(N), sec: new Uint8Array(N),
    rank: new Uint16Array(N), ex: new Float32Array(N), ph: new Float32Array(N), fav: new Int8Array(N), hat: new Int32Array(N),
    umb: new Int32Array(N), st: new Float32Array(N), lt: new Float32Array(N), hy: new Float32Array(N), vis: new Uint8Array(N)
  };
  var perm = []; for (i = 0; i < N; i++) perm.push(i);
  R.shuffle(perm);
  for (i = 0; i < N; i++) A.rank[perm[i]] = i;
  var hats = 0, umbs = 0;
  for (i = 0; i < N; i++) {
    var s = seats[i];
    A.x[i] = s.x; A.y[i] = s.y; A.z[i] = s.z; A.yaw[i] = s.yaw; A.sec[i] = Math.max(0, CR.secIds.indexOf(s.section));
    A.ex[i] = R.next(); A.ph[i] = R.next(); A.fav[i] = R.chance(0.55) ? R.int(0, 1) : -1;
    A.hat[i] = R.chance(0.27) ? hats++ : -1;
    A.umb[i] = s.row <= 8 && R.chance(0.6) ? umbs++ : -1;
  }
  CRA.umbN = umbs;
  // geometry (local: origin at seat-surface centre, facing +Z)
  var gb = SC.geo.builder();
  gb.box(0, 0, 0.1, 0.5, 0.15, 0.4, PC.slate2); gb.box(0, -0.4, 0.27, 0.46, 0.4, 0.16, PC.slate2); gb.box(0, 0.08, -0.02, 0.52, 0.5, 0.3, PC.white);
  var gh = SC.geo.builder();     // relative to the neck pivot
  gh.box(0, 0, 0, 0.14, 0.05, 0.14, PC.white); gh.box(0, 0.04, 0, 0.34, 0.32, 0.34, PC.white);
  gh.box(0, 0.3, -0.01, 0.36, 0.09, 0.36, PC.slate3); gh.box(0, 0.08, -0.165, 0.36, 0.24, 0.04, PC.slate3);
  var ga = SC.geo.builder();     // relative to the shoulder line
  ga.box(0.3, -0.4, 0, 0.12, 0.42, 0.13, PC.white, BOT); ga.box(-0.3, -0.4, 0, 0.12, 0.42, 0.13, PC.white, BOT);
  var gt = SC.geo.builder();     // hat, relative to the neck pivot
  gt.box(0, 0.33, 0, 0.37, 0.1, 0.37, PC.white); gt.box(0, 0.33, 0, 0.5, 0.03, 0.5, PC.white);
  var gu = SC.geo.builder();     // umbrella, relative to its base
  gu.box(0, 0, 0, 0.03, 0.6, 0.03, PC.slate3); gu.box(0, 0.55, 0, 0.9, 0.06, 0.9, PC.white, BOT);
  gu.box(0, 0.61, 0, 0.6, 0.06, 0.6, PC.white); gu.box(0, 0.67, 0, 0.3, 0.05, 0.3, PC.white);
  A.bodyM = inst(gb, N); A.headM = inst(gh, N); A.armM = inst(ga, N); A.hatM = inst(gt, hats); A.umbM = inst(gu, umbs);
  A.umbM.visible = false;
  for (i = 0; i < N; i++) {
    var skin = PC[R.pick(['skin1', 'skin1', 'skin2', 'skin2', 'skin3', 'skin3', 'skin4', 'skin5'])];
    setCol(A.bodyM, i, PC[R.pick(SHIRTS)]); setCol(A.headM, i, skin); setCol(A.armM, i, skin);
    if (A.hat[i] >= 0) setCol(A.hatM, A.hat[i], PC[R.pick(HATS)]);
    if (A.umb[i] >= 0) setCol(A.umbM, A.umb[i], PC[R.pick(UMBS)]);
  }
  if (!hats) setCol(A.hatM, 0, PC.white);
  if (!umbs) setCol(A.umbM, 0, PC.white);
  CR.built = true;
  for (i = 0; i < CR.secIds.length; i++) CR.secFade[i] = SC.cutaway.fadeOf(CR.secIds[i]);
  for (i = 0; i < N; i++) fanUpdate(i, 0);
  [A.bodyM, A.headM, A.armM, A.hatM, A.umbM].forEach(function (m) { m.instanceMatrix.needsUpdate = true; });
}
function fanUpdate(i, T) {
  var A = CRA, bA = A.bodyM.instanceMatrix.array, hA = A.headM.instanceMatrix.array, aA = A.armM.instanceMatrix.array;
  var hat = A.hat[i], umb = A.umb[i], ph = A.ph[i];
  var occ = A.rank[i] < CR.fill * CR.n && CR.secFade[A.sec[i]] < 0.15 + 0.7 * ph;
  if (!occ) {
    if (A.vis[i]) { wz(bA, i); wz(hA, i); wz(aA, i); if (hat >= 0) wz(A.hatM.instanceMatrix.array, hat); if (umb >= 0) wz(A.umbM.instanceMatrix.array, umb); A.vis[i] = 0; }
    return;
  }
  A.vis[i] = 1;
  var dtl = PU.clamp(T - A.lt[i], 0, 0.5); A.lt[i] = T;
  var R = CR.react, ex = A.ex[i], st = 0, arm = -0.35, nod = 0.08, bob = 0, lean = 0, hx = 0, still = false;
  if (R.kind && R.age < R.dur && R.age > ph * 0.3 && ex < R.I * 1.1 + 0.08) {
    var supp = R.slot == null || A.fav[i] < 0 || A.fav[i] === R.slot;
    switch (R.kind) {
      case 'applause': arm = -1.25 + 0.22 * Math.sin(T * 15 + ph * 40); if (R.I > 0.75 && ex < R.I - 0.45) st = 1; break;
      case 'cheer':
        if (supp) { arm = -2.75 + 0.2 * Math.sin(T * 9 + ph * 40); if (ex < R.I * 0.9) st = 1; bob = 0.04 * Math.abs(Math.sin(T * 8 + ph * 20)); }
        else arm = -1.25 + 0.22 * Math.sin(T * 15 + ph * 40);
        break;
      case 'ooh': arm = -2.3; lean = 0.12; break;
      case 'gasp': arm = -2.5; lean = -0.1; break;
      case 'murmur': hx = 0.8 * Math.sin(ph * 37); break;
      case 'hush': still = true; arm = -0.3; break;
      case 'laugh': bob = 0.025 * Math.abs(Math.sin(T * 22 + ph * 30)); lean = -0.12; break;
      case 'groan': arm = -0.2; nod = 0.4; lean = 0.1; break;
    }
  }
  if (CR.standAll) { st = 1; if (arm > -1) arm = -1.25 + 0.22 * Math.sin(T * 15 + ph * 40); }
  A.st[i] += (st - A.st[i]) * Math.min(1, dtl * 7);
  var up = A.st[i] * 0.42 + bob, yaw = A.yaw[i] + (still ? 0 : 0.05 * Math.sin(T * 0.6 + ph * TAU));
  var x = A.x[i], y = A.y[i] + up, z = A.z[i];
  var want = PU.clamp(PU.wrapAngle(Math.atan2(lookPt.x - x, lookPt.z - z) - A.yaw[i]), -1.15, 1.15) + hx;
  A.hy[i] += (want - A.hy[i]) * Math.min(1, dtl * 5);
  var c = Math.cos(yaw), s = Math.sin(yaw);
  wm(bA, i, x, y, z, yaw, lean, 1);
  var hz = -0.02 + lean * 0.5, hpx = x + s * hz, hpz = z + c * hz;
  wm(hA, i, hpx, y + 0.57, hpz, yaw + A.hy[i], nod, 1);
  wm(aA, i, x + s * (hz + 0.01), y + 0.5, z + c * (hz + 0.01), yaw, arm, 1);
  if (hat >= 0) { var ha = A.hatM.instanceMatrix.array, o = hat * 16, oh = i * 16; for (var k = 0; k < 16; k++) ha[o + k] = hA[oh + k]; }
  if (umb >= 0 && A.umbM.visible) {
    var kk = PU.clamp((CR.umbClock - ph * 1.2) / 0.35, 0, 1), sc = CR.umbOn ? kk : 1 - kk;
    if (sc > 0.01) wm(A.umbM.instanceMatrix.array, umb, x - s * 0.05, y + 0.84, z - c * 0.05, yaw + ph * 3, 0, sc);
    else wz(A.umbM.instanceMatrix.array, umb);
  }
}
function crowdUpdate(dt, info) {
  if (!CR.built) return;
  var A = CRA, i;
  CR.time += info.realDt;
  var R = CR.react;
  if (R.kind) { R.age += dt; if (R.age > R.dur + 1) R.kind = null; }
  CR.umbClock += dt > 0 ? dt : info.realDt;
  if (CR.umbOn && ((SC.venue && SC.venue.roof && SC.venue.roof.closed) || (SC.weather && SC.weather.indoor))) PE.crowd.umbrellas(false);
  if (!CR.umbOn && A.umbM.visible && CR.umbClock > 2) { A.umbM.visible = false; }
  for (i = 0; i < CR.secIds.length; i++) CR.secFade[i] = SC.cutaway.fadeOf(CR.secIds[i]);
  var start = CR.cursor, end = Math.min(CR.n, start + CR.batch), T = CR.time;
  for (i = start; i < end; i++) fanUpdate(i, T);
  CR.cursor = end >= CR.n ? 0 : end;
  [A.bodyM, A.headM, A.armM].forEach(function (m) {
    var a = m.instanceMatrix;
    a.updateRange.offset = start * 16; a.updateRange.count = (end - start) * 16; a.needsUpdate = true;
  });
  A.hatM.instanceMatrix.needsUpdate = true;
  if (A.umbM.visible) A.umbM.instanceMatrix.needsUpdate = true;
}

// ------------------------------------------------------------------ walkers: terrace, strollers, pier, arrival
var WKN = 170, WK = null, terraceKick = 0;
var ARR = { active: false, spawned: 0, arrived: 0, total: 120, timer: 0, queue: 0, manual: false, paths: {}, ramp: false };
function buildWalkers() {
  var R = rng, i;
  WK = [];
  var gb = SC.geo.builder();
  gb.box(0, 0.8, 0, 0.5, 0.12, 0.3, PC.slate2); gb.box(0, 0.88, 0, 0.54, 0.54, 0.32, PC.white);
  gb.box(0.335, 0.9, 0, 0.13, 0.5, 0.14, PC.mist, BOT); gb.box(-0.335, 0.9, 0, 0.13, 0.5, 0.14, PC.mist, BOT);
  var gh = SC.geo.builder();
  gh.box(0, 0, 0, 0.14, 0.05, 0.14, PC.white); gh.box(0, 0.04, 0, 0.34, 0.32, 0.34, PC.white);
  gh.box(0, 0.3, -0.01, 0.36, 0.09, 0.36, PC.slate3); gh.box(0, 0.08, -0.165, 0.36, 0.24, 0.04, PC.slate3);
  var gl = SC.geo.builder();
  gl.box(0, -0.86, 0, 0.21, 0.84, 0.22, PC.white, BOT); gl.box(0, -0.86, 0.05, 0.21, 0.09, 0.32, PC.slate3, BOT);
  WK.bodyM = inst(gb, WKN, true); WK.headM = inst(gh, WKN, true); WK.legM = inst(gl, WKN * 2, true);
  for (i = 0; i < WKN; i++) {
    var w = { on: false, kind: 0, x: 0, y: 0, z: 0, yaw: 0, spd: 1.3, ph: R.float(0, TAU), sc: R.float(0.86, 1.04), moving: false,
      path: null, pi: 0, sx: 0, sy: 0, sz: 0, sl: 1, off: R.float(-0.7, 0.7), tx: 0, ty: 0, tz: 0, wait: 0, zone: 0, sec: 0, jump: 0, dirty: true };
    WK.push(w);
    setCol(WK.bodyM, i, PC[R.pick(SHIRTS)]);
    setCol(WK.headM, i, PC[R.pick(['skin1', 'skin2', 'skin3', 'skin4', 'skin5'])]);
    var tr = PC[R.pick(TROUS)];
    setCol(WK.legM, i * 2, tr); setCol(WK.legM, i * 2 + 1, tr);
  }
  var n = 0;
  // terrace standing fans (30): front of The Bluff, facing the court
  for (i = 0; i < 30; i++, n++) {
    var t = WK[n];
    t.on = true; t.kind = 0; t.x = -14 + (i % 10) * 3.1 + R.float(-0.5, 0.5); t.z = 24.2 + Math.floor(i / 10) * 1.9 + R.float(-0.6, 0.6);
    t.y = 0; t.yaw = Math.PI + R.float(-0.25, 0.25);
  }
  // strollers (24): boardwalk and beach
  for (i = 0; i < 24; i++, n++) { var s = WK[n]; s.on = true; s.kind = 1; s.zone = R.chance(0.6) ? 0 : 1; strollTarget(s, true); }
  // pier anglers (4)
  var PZ = [78, 82.5, 86, 90];
  for (i = 0; i < 4; i++, n++) { var p = WK[n]; p.on = true; p.kind = 2; p.x = 38.45; p.z = PZ[i]; p.y = LY.PIER.y; p.yaw = -Math.PI / 2; }
  WK.firstFree = n;
}
function strollTarget(w, place) {
  var R = rng;
  if (w.zone === 0) { w.tx = R.float(-56, 42); w.tz = R.float(62.6, 65.4); w.ty = LY.BOARDWALK.y; }
  else { w.tx = R.float(-50, 34); w.tz = R.float(67, 75); w.ty = LY.BEACH.y; }
  if (place) { w.x = w.tx; w.z = w.tz; w.y = w.ty; w.wait = R.float(0, 4); w.yaw = R.float(-Math.PI, Math.PI); strollTarget(w, false); }
  w.spd = R.float(0.9, 1.4);
}
function arrivalPath(secIdx) {
  if (ARR.paths[secIdx]) return ARR.paths[secIdx];
  var id = LY.SECTIONS[secIdx].id, ent0 = LY.ENTRANCES[id], A = SC.walk.ANCHORS, pts = null;
  try { pts = SC.walk.path({ x: A.pierEnd.x, z: A.pierEnd.z }, ent0, {}); } catch (err) { pts = null; }
  if (pts) for (var q = 0; q < pts.length; q++) if (Math.abs(pts[q].x) < 12 && Math.abs(pts[q].z) < 21) { pts = null; break; }
  if (!pts || pts.length < 2) {
    // hand-laid route: up from the pier to the south plaza, then round the OUTSIDE of the bowl to the
    // section's own gate — never a straight line across the court
    var ring = [], RX = 27.5, RN = -37, RS = 30.5;
    if (ent0.x > 21) ring = [{ x: RX, z: ent0.z }];
    else if (ent0.x < -21) ring = [{ x: -RX, z: RS }, { x: -RX, z: ent0.z }];
    else if (ent0.x > 1) ring = [{ x: RX, z: RN + 4 }];
    else if (ent0.x < -1) ring = [{ x: -RX, z: RS }, { x: -RX, z: RN + 4 }];
    else ring = [{ x: RX, z: RN }, { x: 0, z: RN }];
    pts = [A.pierEnd, A.pierRoot, A.stairBottom, A.stairTop, A.plazaSouth].concat(ring, [ent0]).map(function (p) { return { x: p.x, y: groundY(p.x, p.z, 0), z: p.z }; });
  }
  ARR.paths[secIdx] = pts;
  return pts;
}
function spawnArrival() {
  for (var i = WK.firstFree; i < WKN; i++) {
    var w = WK[i];
    if (w.on) continue;
    w.on = true; w.hurry = false; w.kind = 3; w.sec = rng.int(0, LY.SECTIONS.length - 1);
    w.path = arrivalPath(w.sec); w.pi = 1;
    var p0 = w.path[0];
    w.x = p0.x; w.y = p0.y; w.z = p0.z; w.sx = p0.x; w.sy = p0.y; w.sz = p0.z;
    w.sl = Math.max(1e-3, PU.dist2d(p0, w.path[1] || p0)); w.spd = rng.float(1.2, 1.7); w.dirty = true;
    return true;
  }
  return false;
}
function onPhase(e) {
  if (!e) return;
  if (e.phase === 'arrival') {
    ARR.active = true; ARR.spawned = 0; ARR.arrived = 0; ARR.timer = 0; ARR.manual = false; ARR.ramp = false;
    CR.fill = 0.12;
  } else if (ARR.active) { ARR.active = false; ARR.ramp = true; }
  // nobody walks to a seat once the players are hitting: latecomers hurry during the walk-on and toss,
  // and anyone still on the way when the warm-up starts is seated at once
  if (WK && e.phase !== 'arrival') {
    var settle = e.phase !== 'walkon' && e.phase !== 'toss';
    for (var i = WK.firstFree; i < WKN; i++) {
      var w = WK[i];
      if (!w.on || w.kind !== 3) continue;
      if (settle) { w.on = false; w.tr = 0; ARR.arrived++; } else if (!w.hurry) { w.hurry = true; w.spd *= 2.6; }
    }
    if (settle) ARR.ramp = true;
  }
  if (e.phase === 'toss' || e.phase === 'warmup') {
    var u = ents.umpire;
    if (u && !u.seq && !u.mv && !(PU.dist2d(u.pos, LY.UMPIRE) < 0.3 && u.pos.y > 1)) PE.umpireToChair();
  }
}
function walkersUpdate(dt, info) {
  if (!WK) return;
  var i, w, T = CR.time;
  if (ARR.active && dt > 0) {
    ARR.timer -= dt;
    var cap = ARR.total + ARR.queue;
    while (ARR.timer <= 0 && ARR.spawned < cap) {
      ARR.timer += ARR.queue > 0 ? 0.12 : 0.35;
      if (!spawnArrival()) break;
      ARR.spawned++; if (ARR.queue > 0) ARR.queue--;
    }
  }
  if (ARR.ramp && dt > 0) { CR.fill = Math.min(1, CR.fill + dt * 0.35); if (CR.fill >= 1) ARR.ramp = false; }
  terraceKick = Math.max(0, terraceKick - dt * 0.4);
  var bA = WK.bodyM.instanceMatrix.array, hA = WK.headM.instanceMatrix.array, lA = WK.legM.instanceMatrix.array;
  for (i = 0; i < WKN; i++) {
    w = WK[i];
    if (!w.on) { if (w.dirty) { wz(bA, i); wz(hA, i); wz(lA, i * 2); wz(lA, i * 2 + 1); w.dirty = false; } continue; }
    w.dirty = true; w.moving = false;
    if (w.kind === 1 && dt > 0) {
      if (w.wait > 0) w.wait -= dt;
      else {
        var dx = w.tx - w.x, dz = w.tz - w.z, d = Math.sqrt(dx * dx + dz * dz), st = w.spd * dt;
        if (d <= st) { w.x = w.tx; w.z = w.tz; w.y = w.ty; w.wait = rng.float(1, 5); strollTarget(w, false); }
        else { w.x += dx / d * st; w.z += dz / d * st; w.yaw = Math.atan2(dx, dz); w.y = PU.lerp(w.y, w.ty, Math.min(1, dt)); w.moving = true; }
      }
    } else if (w.kind === 3 && dt > 0) {
      var rem = w.spd * dt, g = 0;
      while (rem > 0 && w.pi < w.path.length && g++ < 32) {
        var tp = w.path[w.pi], ex = tp.x - w.sx, ez = tp.z - w.sz, dd = Math.sqrt(ex * ex + ez * ez);
        var tr = w.tr || 0;
        tr += rem;
        if (tr >= dd) { rem = tr - dd; w.tr = 0; w.sx = tp.x; w.sy = tp.y; w.sz = tp.z; w.pi++; w.x = tp.x; w.y = tp.y; w.z = tp.z; continue; }
        w.tr = tr; rem = 0;
        var k = tr / Math.max(dd, 1e-3), px = -ez / Math.max(dd, 1e-3), pz = ex / Math.max(dd, 1e-3);
        w.x = w.sx + ex * k + px * w.off; w.z = w.sz + ez * k + pz * w.off; w.y = PU.lerp(w.sy, tp.y, k);
        w.yaw = Math.atan2(ex, ez); w.moving = true;
      }
      if (w.pi >= w.path.length) {
        w.on = false; w.tr = 0; ARR.arrived++;
        if (ARR.active || ARR.ramp) CR.fill = Math.min(1, Math.max(CR.fill, 0.12 + 0.88 * ARR.arrived / ARR.total));
        continue;
      }
    }
    if (w.moving) w.ph += dt * w.spd * 4.4;
    var sw = w.moving ? 0.5 * Math.sin(w.ph) : 0, bob = w.moving ? 0.03 * Math.abs(Math.cos(w.ph)) : 0;
    if (w.kind === 0) {
      var ex2 = Math.abs(Math.sin(w.ph * 7)) < 0.4 ? 1 : 0;
      bob = terraceKick > 0.2 && ex2 ? 0.12 * terraceKick * Math.abs(Math.sin(T * 7 + w.ph)) : 0.01 * Math.sin(T * 1.3 + w.ph);
    }
    var s = w.sc, yaw = w.yaw + (w.kind === 0 || w.kind === 2 ? 0.06 * Math.sin(T * 0.5 + w.ph) : 0), c = Math.cos(yaw), sn = Math.sin(yaw);
    wm(bA, i, w.x, w.y + bob, w.z, yaw, 0, s);
    wm(hA, i, w.x, w.y + bob + 1.42 * s, w.z, yaw + (w.kind === 2 ? 0 : 0.2 * Math.sin(T * 0.4 + w.ph * 3)), 0, s);
    var hx = 0.135 * s;
    wm(lA, i * 2, w.x - c * hx, w.y + bob + 0.86 * s, w.z + sn * hx, yaw, sw, s);
    wm(lA, i * 2 + 1, w.x + c * hx, w.y + bob + 0.86 * s, w.z - sn * hx, yaw, -sw, s);
  }
  WK.bodyM.instanceMatrix.needsUpdate = true; WK.headM.instanceMatrix.needsUpdate = true; WK.legM.instanceMatrix.needsUpdate = true;
}

// ------------------------------------------------------------------ lifecycle
PE.init = function () {
  if (SC.config.headless) return;
  rng = SC.rng.stream('people');
  var R = rng, live = SC.state.live, i, k;
  for (i = 0; i < 2; i++) {
    var lp = live.players[i];
    mkEnt('player' + i, 'player', { x: lp.pos.x, y: lp.pos.y, z: lp.pos.z, yaw: lp.facing, look: false });
  }
  var U0 = LY.UMPIRE, us = staffSpec('umpire', R);
  mkEnt('umpire', 'staff', { role: 'umpire', spec: us, x: U0.x, y: U0.seatY - 0.46 * us.height / RG.BASE_HEIGHT, z: U0.z, yaw: U0.yaw, posture: 'sit', look: true, idleStyle: 'behind' });
  mkEnt('announcer', 'staff', { role: 'announcer', spec: staffSpec('announcer', R), x: -9.55, z: -8.6, yaw: Math.PI / 2, item: 'mic' });
  for (k = 0; k < 6; k++) { var bk = LY.BALLKIDS[k]; mkEnt('ballkid' + k, 'staff', { role: 'ballkid', spec: staffSpec('ballkid', R), x: bk.x, z: bk.z, yaw: bk.yaw, posture: 'crouch', look: true, kid: k }); }
  for (k = 0; k < 4; k++) { var ls = LY.LINESTAFF[k]; mkEnt('line' + k, 'staff', { role: 'line', spec: staffSpec('line', R), x: ls.x, z: ls.z, yaw: ls.yaw, posture: 'sit', look: true }); }
  var GH = LY.GROUNDSTAFF_HOME;
  for (k = 0; k < 6; k++) mkEnt('ground' + k, 'staff', { role: 'ground', spec: staffSpec('ground', R), x: GH.x - (k % 2) * 0.75, z: GH.z - 0.9 + Math.floor(k / 2) * 0.9, yaw: Math.PI / 2, idleStyle: 'cross' });
  mkEnt('sponsorRep', 'staff', { role: 'sponsorRep', spec: staffSpec('sponsorRep', R), x: -11.4, z: -13.2, yaw: Math.PI / 2, idleStyle: 'behind' });
  mkEnt('tournamentDirector', 'staff', { role: 'tournamentDirector', spec: staffSpec('tournamentDirector', R), x: -11.4, z: -14.7, yaw: Math.PI / 2, idleStyle: 'behind' });
  mkEnt('coinKid', 'staff', { role: 'coinKid', spec: staffSpec('coinKid', R), x: -12.3, z: -13.95, yaw: Math.PI / 2 });
  entOrder.forEach(function (id) { var e = ents[id]; if (e.posture) doAct(e, e.posture, { loop: true }); });
  inited = true;
  SC.bus.on('point:end', onPointEnd);
  SC.bus.on('point:start', onPointStart);
  SC.bus.on('match:phase', onPhase);
  SC.bus.on('crowd:react', function (e) { if (e && !e.replay) PE.crowd.react(e.kind, e.intensity, e.slot); });
  SC.bus.on('rain:start', function () { PE.crowd.umbrellas(true); });
  SC.bus.on('rain:stop', function () { PE.crowd.umbrellas(false); });
  SC.bus.on('match:end', function () { PE.crowd.react('cheer', 1); });
  SC.bus.on('ferry:docked', function (e) { if (ARR.active) ARR.queue += Math.min(60, (e && e.fans) | 0); });
  SC.bus.on('announce', function (e) {
    var a = ents.announcer;
    if (e && e.who === 'announcer' && a && !a.seq && !a.mv) doAct(a, 'speech', { dur: 3 });
  });
  SC.bus.on('match:new', function () {
    for (var j = 0; j < 6; j++) { var kd = kidEnt(j); if (kd) { cancelSeq(kd); kd.ballHeld = false; } }
  });
};
PE.initVisual = function () {
  if (!inited) return;
  tmpV = new THREE.Vector3(); colTmp = new THREE.Color();
  var rnd = SC.render.renderer, floatVT = !rnd || !rnd.capabilities || rnd.capabilities.floatVertexTextures !== false;
  var staff = entOrder.filter(function (id) { return ents[id].kind === 'staff'; }).map(function (id) { return ents[id]; });
  var per = floatVT ? 32 : 3;
  for (var i = 0; i < staff.length; i += per) staffGroups.push(buildGroup(staff.slice(i, i + per)));
  ensurePlayerRigs();
  var pb = SC.geo.builder(); pb.box(0, -0.034, 0, 0.068, 0.068, 0.068, PC.ball, BOT);
  PROPS.mesh = inst(pb, PROPS.n, true);
  PROPS.hand = [ents.player0, ents.player1];
  for (var k = 0; k < 6; k++) PROPS.hand.push(ents['ballkid' + k]);
  for (k = PROPS.hand.length; k < PROPS.n; k++) PROPS.fly.push({ on: false, kind: 'roll', t: 0, dur: 1, x0: 0, y0: 0, z0: 0, x1: 0, y1: 0, z1: 0 });
  buildCrowd();
  buildWalkers();
  built = true;
};

PE.update = function (dt, info) {
  if (!inited) return;
  var vdt = info && info.replay ? info.realDt : dt, live = SC.state.live, i, e, id;
  // logic: players (people-driven only) and staff
  for (i = 0; i < 2; i++) {
    e = ents['player' + i];
    var p = live.players[i];
    if (!p) continue;
    if (p.driver !== 'people') {
      if (e.mv) endMove(e, 'interrupted');
      if (e.act && e.act.task && !e.act.task.done) e.act.task.finish('interrupted');
      e.act = null; cancelSeq(e);
      PU.vcopy(e.pos, p.pos); e.facing = p.facing; e.anim = p.anim; e.item = p.item; e.visible = p.visible !== false;
    } else { tickEnt(e, dt); writeLive(e, p, dt); }
  }
  for (i = 0; i < entOrder.length; i++) { e = ents[entOrder[i]]; if (e.kind === 'staff') tickEnt(e, dt); }
  coversCtl(dt);
  if (!built) return;
  // what everyone looks at
  var vb = SC.state.view.ball, vp = SC.state.view.players;
  if (vb && vb.visible && vb.pos && vb.pos.y > -5) { lookPt.x = vb.pos.x; lookPt.y = vb.pos.y; lookPt.z = vb.pos.z; lookPt.on = true; }
  else if (vp && vp[0] && vp[1]) { lookPt.x = (vp[0].pos.x + vp[1].pos.x) / 2; lookPt.z = (vp[0].pos.z + vp[1].pos.z) / 2; lookPt.y = 1; lookPt.on = true; }
  // players render from the view (live or replay frame)
  ensurePlayerRigs();
  for (i = 0; i < 2; i++) {
    e = ents['player' + i];
    var v = vp && vp[i];
    if (!v || !e.rig) continue;
    var itP = normItem(v.item);
    e.item = v.item;
    setItem(e, itP);
    var prof = profileOf(i);
    var ball = poseRig(e, v.anim, vdt, prof);
    placeRoot(e, v.pos, v.visible !== false, vdt, typeof v.facing === 'number' ? v.facing : e.dispYaw);
    e.handBall = ball;
  }
  for (i = 0; i < entOrder.length; i++) {
    id = entOrder[i]; e = ents[id];
    if (e.kind !== 'staff' || !e.rig) continue;
    setItem(e, normItem(e.item));
    poseRig(e, e.anim, vdt, null);
    placeRoot(e, e.pos, e.visible, vdt, e.facing);
  }
  updateProps(dt);
  crowdUpdate(dt, info);
  var LIg = SC.lighting, ngt = LIg ? (LIg.night || 0) : 0, fl = LIg ? (LIg.flood || 0) : 0;
  FILL.body.value = 0.42 * ngt * fl; FILL.crowd.value = 0.08 + 0.26 * ngt * fl;
  walkersUpdate(dt, info);
};
