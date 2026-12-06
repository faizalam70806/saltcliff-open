#!/usr/bin/env node
// tools/build.js — concatenates src/ into one self-contained page.
//   dist/index.html             three.js r128 from cdnjs (the artifact)
//   dist/saltcliff-offline.html three.js inlined (runs from disk, no network)
//   dist/bundle.js              the bundle alone (used by tools/sim.js and tools/smoke.js)
// For each module in the manifest, src/<name>.js is used if present, else src/stubs/<name>.js.
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.manifest.json'), 'utf8'));

function files() {
  const list = [];
  man.core.forEach(f => list.push({ name: f, rel: 'src/' + f, stub: false }));
  man.modules.forEach(m => {
    const real = 'src/' + m + '.js', stub = 'src/stubs/' + m + '.js';
    if (fs.existsSync(path.join(ROOT, real))) list.push({ name: m, rel: real, stub: false, module: m });
    else list.push({ name: m, rel: stub, stub: true, module: m });
  });
  man.tail.forEach(f => list.push({ name: f, rel: 'src/' + f, stub: false }));
  return list;
}
function wrap(rel, code) {
  return '\n/* ===== ' + rel + ' ===== */\n;(function (SC, THREE) {\'use strict\';\n' + code + '\n})(window.SC, window.THREE);\n';
}
function build() {
  const list = files();
  let bundle = '/* Saltcliff Open — built ' + new Date().toISOString() + ' */\n;(function (g) { g.SC = g.SC || {}; })(window);\n';
  list.forEach(f => { bundle += wrap(f.rel, fs.readFileSync(path.join(ROOT, f.rel), 'utf8')); });
  const boot = '\nwindow.SC.main.boot();\n';
  const tpl = fs.readFileSync(path.join(ROOT, 'src/index.template.html'), 'utf8');
  const safe = s => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  const bundleTag = '<script>\n' + safe(bundle + boot) + '</script>';
  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
  const cdn = tpl.replace('<!--THREE-->', '<script src="' + man.cdn + '"></script>').replace('<!--BUNDLE-->', () => bundleTag);
  const three = fs.readFileSync(path.join(ROOT, man.vendor), 'utf8');
  const off = tpl.replace('<!--THREE-->', () => '<script>\n' + safe(three) + '\n</script>').replace('<!--BUNDLE-->', () => bundleTag);
  fs.writeFileSync(path.join(ROOT, 'dist/index.html'), cdn);
  fs.writeFileSync(path.join(ROOT, 'dist/saltcliff-offline.html'), off);
  fs.writeFileSync(path.join(ROOT, 'dist/bundle.js'), bundle);
  const stubs = list.filter(f => f.stub).map(f => f.name);
  const kb = n => (n / 1024).toFixed(0) + ' KB';
  console.log('build: ' + list.length + ' files, bundle ' + kb(bundle.length) + ', index.html ' + kb(cdn.length) + ', offline ' + kb(off.length) +
    (stubs.length ? '\n       stubs in use: ' + stubs.join(', ') : '\n       all modules real (no stubs)'));
  return { list, bundle };
}
module.exports = { build, files, wrap };
if (require.main === module) build();
