// core/lighting.js — time of day (Morning / Golden hour / Night), sun/moon with shadows that
// follow the camera, hemisphere fill, sky gradient, four floodlight towers with spotlights and
// visible light cones. Smooth transitions between modes.
// Writes: SC.lighting
// Read by others: SC.lighting.current (blended colours), .night (0..1: windows, lamps, lighthouse
// beam), .flood (0..1 floodlight level), .mode, .sunDir ({x,y,z} toward the sun).

var LI = SC.module('lighting', { order: 92 });
var P = SC.palette.c, U = SC.util;
LI.PRESETS = {
  morning: { sunDir: [0.55, 0.62, 0.56], sun: 0xfff0d2, sunI: 1.0, hemiSky: 0xc4e6ff, hemiGround: 0x8f8466, hemiI: 0.62,
    skyTop: P.sky, skyBottom: P.foam, sea: P.sea, seaDeep: P.seaDeep, seaShallow: P.shallow, foam: P.foam, flood: 0, night: 0 },
  golden: { sunDir: [-0.72, 0.30, 0.62], sun: 0xffb36a, sunI: 1.15, hemiSky: 0xffcfa0, hemiGround: 0x5e4a5e, hemiI: 0.5,
    skyTop: P.purple, skyBottom: P.clayLight, sea: P.seaTeal, seaDeep: P.purple2, seaShallow: P.clayLight, foam: P.glow, flood: 0.35, night: 0.3 },
  night: { sunDir: [0.35, 0.78, -0.52], sun: 0x8394c8, sunI: 0.3, hemiSky: 0x2c3b70, hemiGround: 0x0d0b14, hemiI: 0.36,
    skyTop: P.night, skyBottom: P.navy, sea: P.navy, seaDeep: P.night, seaShallow: P.seaDeep, foam: P.steel, flood: 1, night: 1 }
};
LI.mode = 'morning';
LI.night = 0; LI.flood = 0; LI.overcast = 0;
LI.current = null;
LI.sunDir = { x: 0.5, y: 0.6, z: 0.5 };
var from = null, to = null, blend = 1, overcastGoal = 0;

function snapshot(p) { return JSON.parse(JSON.stringify(p)); }
function mixHex(a, b, t) { return SC.palette.mix(a, b, t); }
function mixPreset(a, b, t) {
  var o = {};
  Object.keys(b).forEach(function (k) {
    if (Array.isArray(b[k])) o[k] = b[k].map(function (v, i) { return U.lerp(a[k][i], v, t); });
    else if (/^(sun|hemiSky|hemiGround|skyTop|skyBottom|sea|seaDeep|seaShallow|foam)$/.test(k)) o[k] = mixHex(a[k], b[k], t);
    else o[k] = U.lerp(a[k], b[k], t);
  });
  return o;
}
LI.set = function (mode, instant) {
  if (!LI.PRESETS[mode]) return;
  from = LI.current ? snapshot(LI.current) : snapshot(LI.PRESETS[mode]);
  to = snapshot(LI.PRESETS[mode]);
  blend = instant ? 1 : 0;
  LI.mode = mode;
  SC.bus.emit('lighting:changed', { mode: mode });
};
LI.setOvercast = function (v) { overcastGoal = U.clamp(v, 0, 1); };

LI.initVisual = function () {
  var scene = SC.render.scene;
  LI.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.6);
  scene.add(LI.hemi);
  LI.sun = new THREE.DirectionalLight(0xffffff, 1);
  LI.sun.castShadow = true;
  LI.sun.shadow.mapSize.set(2048, 2048);
  LI.sun.shadow.bias = -0.0006;
  LI.sun.shadow.normalBias = 0.03;
  var sc = LI.sun.shadow.camera; sc.near = 1; sc.far = 500;
  scene.add(LI.sun); scene.add(LI.sun.target);
  buildTowers(scene);
  LI.set(SC.settings.get('tod') || 'morning', true);
  SC.bus.on('setting:changed', function (e) {
    if (e.key === 'tod') LI.set(e.value);
  });
};

function buildTowers(scene) {
  var L = SC.layout, H = L.FLOOD_TOWER_H;
  LI.towers = [];
  LI.spots = [];
  LI.cones = [];
  var lampMat = SC.geo.basic(P.glow);
  var lampOff = SC.geo.mat(P.slate2);
  LI.lampMeshes = [];
  L.FLOOD_TOWERS.forEach(function (t, i) {
    var b = SC.geo.builder();
    // lattice mast: four legs + cross braces
    var legs = [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]];
    legs.forEach(function (l) { b.box(t.x + l[0], 0, t.z + l[1], 0.22, H, 0.22, P.slate3); });
    for (var y = 2; y < H - 1; y += 3) {
      b.box(t.x, y, t.z - 0.7, 1.5, 0.12, 0.12, P.slate2); b.box(t.x, y, t.z + 0.7, 1.5, 0.12, 0.12, P.slate2);
      b.box(t.x - 0.7, y, t.z, 0.12, 0.12, 1.5, P.slate2); b.box(t.x + 0.7, y, t.z, 0.12, 0.12, 1.5, P.slate2);
    }
    b.box(t.x, 0, t.z, 2.2, 0.4, 2.2, P.slate4);
    // head: a lamp bank facing the court centre
    var yaw = Math.atan2(-t.x, -t.z);
    b.box(t.x, H, t.z, 4.6, 0.3, 1.0, P.slate4, { ry: yaw });
    b.box(t.x, H + 0.3, t.z, 4.6, 2.2, 0.4, P.slate3, { ry: yaw });
    // lamp faces (separate mesh: emissive when on)
    var lamps = SC.geo.builder();
    for (var r = 0; r < 2; r++) for (var c = 0; c < 4; c++) {
      var lx = -1.65 + c * 1.1, ly = H + 0.55 + r * 0.95;
      var o = U.rotYaw({ x: lx, y: 0, z: 0.23 }, yaw);
      lamps.box(t.x + o.x, ly, t.z + o.z, 0.8, 0.7, 0.08, P.glow, { ry: yaw });
    }
    var lm = lamps.mesh({ material: lampOff, cast: false });
    scene.add(lm); LI.lampMeshes.push(lm);
    // spotlight
    var sp = new THREE.SpotLight(0xfff4dc, 0, 0, 0.42, 0.55, 1);
    sp.position.set(t.x, H + 1.2, t.z);
    sp.target.position.set(t.x * 0.18, 0, t.z * 0.12);
    sp.castShadow = false;
    scene.add(sp); scene.add(sp.target);
    LI.spots.push(sp);
    // visible cone (additive, no depth write) from the head to the court
    var dx = sp.target.position.x - sp.position.x, dy = sp.target.position.y - sp.position.y, dz = sp.target.position.z - sp.position.z;
    var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    var geo = new THREE.CylinderGeometry(0.6, Math.tan(0.36) * len, len, 14, 1, true);
    geo.translate(0, -len / 2, 0);
    var mat = new THREE.MeshBasicMaterial({ color: 0xfff1c8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    var cone = new THREE.Mesh(geo, mat);
    cone.position.copy(sp.position);
    cone.lookAt(sp.target.position);
    cone.rotateX(-Math.PI / 2);
    cone.renderOrder = 10;
    scene.add(cone);
    LI.cones.push(cone);
    var mast = b.mesh({ cast: true });
    scene.add(mast);
    SC.cutaway.attach(mast, 'TOWER-' + i);   // fades when it stands between the camera and the court
    LI.towers.push({ x: t.x, z: t.z, yaw: yaw, spot: sp, cone: cone, lamps: lm, cut: 'TOWER-' + i });
  });
  LI._lampOn = lampMat; LI._lampOff = lampOff;
}

LI.update = function (dt, info) {
  var rdt = Math.min(info.realDt, 0.1);
  if (blend < 1) blend = Math.min(1, blend + rdt / 2.5);
  var cur = LI.current = (from && to) ? mixPreset(from, to, U.ease(blend)) : snapshot(LI.PRESETS[LI.mode]);
  LI.overcast = U.damp(LI.overcast, overcastGoal, 0.8, rdt);
  var oc = LI.overcast;
  var indoor = SC.settings.get('surface') === 'carpet';
  LI.night = cur.night;
  LI.flood = U.clamp(Math.max(cur.flood, indoor ? 0.85 : 0, oc * 0.6), 0, 1);
  var d = cur.sunDir, l = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
  LI.sunDir = { x: d[0] / l, y: d[1] / l, z: d[2] / l };
  if (!LI.sun) return;
  // shadow frustum follows the camera target, sized to the zoom, snapped to shadow texels
  var cam = SC.cam, size = U.clamp(cam.zoom * 0.95, 26, 190), half = size / 2;
  var tx = cam.target.x, tz = cam.target.z, texel = size / 2048;
  tx = Math.round(tx / texel) * texel; tz = Math.round(tz / texel) * texel;
  LI.sun.position.set(tx + LI.sunDir.x * 200, LI.sunDir.y * 200, tz + LI.sunDir.z * 200);
  LI.sun.target.position.set(tx, 0, tz);
  var sc = LI.sun.shadow.camera;
  if (sc.right !== half) { sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.updateProjectionMatrix(); }
  var gray = 0x8a8f9a;
  LI.sun.color.setHex(mixHex(cur.sun, gray, oc * 0.6));
  LI.sun.intensity = cur.sunI * (1 - oc * 0.55);
  LI.hemi.color.setHex(mixHex(cur.hemiSky, gray, oc * 0.5));
  LI.hemi.groundColor.setHex(cur.hemiGround);
  LI.hemi.intensity = cur.hemiI * (1 - oc * 0.15);
  var skyTop = mixHex(cur.skyTop, P.slate2, oc * 0.7), skyBot = mixHex(cur.skyBottom, P.mist, oc * 0.6);
  if (skyTop !== LI._skyTop || skyBot !== LI._skyBot) { LI._skyTop = skyTop; LI._skyBot = skyBot; SC.render.setSky(skyTop, skyBot); }
  var f = LI.flood;
  LI.spots.forEach(function (sp) { sp.intensity = f * 0.45; sp.visible = f > 0.02; });
  LI.cones.forEach(function (c, i) { c.material.opacity = f * (indoor ? 0.04 : 0.075) * (0.4 + 0.6 * LI.night); c.visible = f > 0.05 && LI.night > 0.2 && SC.cutaway.fadeOf(LI.towers[i].cut) < 0.5; });
  var on = f > 0.3;
  LI.lampMeshes.forEach(function (m, i) { m.material = on ? LI._lampOn : LI._lampOff; m.visible = SC.cutaway.fadeOf(LI.towers[i].cut) < 0.5; });
};
