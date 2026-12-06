// core/cutaway.js — doll's-house cut-away. Stand / roof sections between the camera and the court
// dissolve with a screen-space 4x4 ordered-dither fade (no hard pop) and return when the view turns.
// Writes: SC.cutaway
//
// Usage (venue, people): SC.cutaway.attach(object3D, sectionId) — every mesh under object3D gets
// a per-section clone of its material patched with the dissolve. Section ids: SC.layout.CUT_SECTIONS
// ('W-N','W-S','E-N','E-S','N','NW','NE', '<id>:roof', 'ROOF'). Call attach after the meshes exist.

var CW = SC.module('cutaway', { order: 94 });
CW.sections = {};        // id -> { def, uniform:{value}, fade, target, objects:[] }
CW.roofClosed = false;   // set by venue (retractable roof over the court)
CW.enabled = true;
var matCache = {};

var CHUNK_DECL = 'uniform float uCut;\nfloat scCutB2(vec2 a){ a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }\nfloat scCutB4(vec2 a){ return scCutB2(0.5 * a) * 0.25 + scCutB2(a); }\n';
var CHUNK_TEST = '\nif (uCut > 0.001) { if (scCutB4(gl_FragCoord.xy) < uCut * 1.0001) discard; }\n';

function patch(material, uniform) {
  var m = material.clone();
  m.onBeforeCompile = function (shader) {
    shader.uniforms.uCut = uniform;
    shader.fragmentShader = CHUNK_DECL + shader.fragmentShader.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>' + CHUNK_TEST);
  };
  m.customProgramCacheKey = function () { return 'sc-cutaway'; };
  return m;
}
function section(id) {
  if (!CW.sections[id]) {
    var def = null;
    SC.layout.CUT_SECTIONS.forEach(function (s) { if (s.id === id) def = s; });
    if (!def) def = { id: id, kind: 'stand', outward: { x: 0, z: 0 } };
    CW.sections[id] = { def: def, uniform: { value: 0 }, fade: 0, target: 0, objects: [] };
  }
  return CW.sections[id];
}
CW.attach = function (obj, id) {
  var s = section(id);
  obj.traverse(function (o) {
    if (!o.isMesh && !o.isPoints && !o.isLine) return;
    var swap = function (mat) {
      if (!mat || mat.userData.scCut) return mat;
      var key = mat.uuid + '|' + id;
      if (!matCache[key]) { matCache[key] = patch(mat, s.uniform); matCache[key].userData.scCut = id; }
      return matCache[key];
    };
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
  });
  s.objects.push(obj);
  return obj;
};
CW.fadeOf = function (id) { return CW.sections[id] ? CW.sections[id].fade : 0; };

// Decide the target fade for each section from the horizontal view direction and elevation
CW.update = function (dt, info) {
  if (!SC.cam || !SC.cam.camera) return;
  var v = SC.cam.viewDir(), rdt = Math.min(info.realDt, 0.1);
  Object.keys(CW.sections).forEach(function (id) {
    var s = CW.sections[id], d = s.def, t = 0;
    if (CW.enabled) {
      if (d.kind === 'stand' || d.kind === 'roof') {
        var o = d.outward, dot = o.x * v.x + o.z * v.z;
        if (dot > 0.36 && v.elev < 80) t = 1;
        if (d.kind === 'roof') {
          var st = CW.sections[d.stand];
          var so = st ? st.def.outward : o, sdot = so.x * v.x + so.z * v.z;
          if ((sdot > 0.36 && v.elev < 80) || v.elev > 62) t = 1;
        }
      } else if (d.kind === 'bigroof') {
        t = v.elev > 14 ? 1 : 0;   // the roof frame + panels always dissolve in diorama views (open panels park over the stands)
      }
    }
    s.target = t;
    var speed = 2.6;   // full dissolve in ~0.4 s
    if (!CW._snapped) s.fade = t;   // first frame: start already cut away, no dissolve flicker on load
    if (s.fade < t) s.fade = Math.min(t, s.fade + rdt * speed); else if (s.fade > t) s.fade = Math.max(t, s.fade - rdt * speed);
    s.uniform.value = s.fade;
    var vis = s.fade < 0.999;
    for (var i = 0; i < s.objects.length; i++) if (s.objects[i].visible !== vis) s.objects[i].visible = vis;
  });
  CW._snapped = true;
};
