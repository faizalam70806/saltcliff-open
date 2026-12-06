#!/usr/bin/env node
// tools/lint.js — project rules. Fails (exit 1) on:
//   1. syntax errors in any source file (as wrapped by the build)
//   2. globals outside SC.*: window./globalThis./self. assignments, plus a runtime diff of the global
//      object after loading + booting the bundle (only SC and THREE may appear)
//   3. namespace ownership: a file may only assign SC.<own module> (see ARCHITECTURE.md §3)
//   4. duplicate names: module names, top-level declarations within a file, DOM ids across files,
//      event catalogue keys, roster/sponsor ids and names
//   5. forbidden APIs: eval, new Function, storage, alert/confirm/prompt, network, external URLs,
//      Math.random, speechSynthesis, audio files, document.write, debugger, with
//   6. event names: every emitted/subscribed literal is in SC.bus.EVENTS and documented in ARCHITECTURE.md
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const { files, wrap } = require('./build');
const { makeContext } = require('./headless-env');
const errors = [], warnings = [];
const err = (f, m) => errors.push((f ? f + ': ' : '') + m);

const list = files().concat(fs.readdirSync(path.join(ROOT, 'src/stubs')).map(f => ({ name: f.replace('.js', ''), rel: 'src/stubs/' + f, stub: true, isStubFile: true })));
const seenRel = new Set();
const srcFiles = list.filter(f => { if (seenRel.has(f.rel)) return false; seenRel.add(f.rel); return true; });

function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
}
// Namespace write exceptions (documented in ARCHITECTURE.md §3)
const SHARED_WRITES = {
  'state.match': ['director'], 'state.view': ['replay', 'state'], 'state.live': ['state'],
  'cutaway.roofClosed': ['venue', 'cutaway'], 'cutaway.enabled': ['cutaway', 'ui']
};
const FORBIDDEN = [
  [/\beval\s*\(/, 'eval()'], [/\bnew\s+Function\b/, 'new Function'], [/(^|[^.\w])Function\s*\(/, 'Function()'],
  [/\blocalStorage\b/, 'localStorage'], [/\bsessionStorage\b/, 'sessionStorage'], [/\bindexedDB\b/, 'indexedDB'],
  [/(^|[^.\w$])alert\s*\(/, 'alert()'], [/(^|[^.\w$])confirm\s*\(/, 'confirm()'], [/(^|[^.\w$])prompt\s*\(/, 'prompt()'], [/window\.(alert|confirm|prompt)\b/, 'window.alert/confirm/prompt'],
  [/document\.write\b/, 'document.write'], [/(^|[^.\w$])fetch\s*\(/, 'fetch()'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'], [/\bEventSource\b/, 'EventSource'],
  [/\bimportScripts\b/, 'importScripts'], [/(^|[^.\w$])import\s*\(/, 'dynamic import()'], [/(^|[^.\w$])require\s*\(/, 'require()'],
  [/\bspeechSynthesis\b|\bSpeechSynthesisUtterance\b/, 'speech synthesis (sound must be WebAudio-synthesised)'], [/\bnew\s+Audio\s*\(/, 'new Audio() (no audio files)'],
  [/\bMath\.random\b/, 'Math.random (use SC.rng)'], [/https?:\/\//, 'external URL'], [/@import\b/, '@import'], [/\bsendBeacon\b/, 'sendBeacon'], [/window\.open\s*\(/, 'window.open'],
  [/(^|[^.\w$])debugger\b/, 'debugger'], [/(^|[^.\w$])with\s*\(/, 'with statement'], [/\.(woff2?|ttf|otf|mp3|wav|ogg|m4a|png|jpe?g|gif|webp)\b['"]/, 'asset file reference']
];

const bus = fs.readFileSync(path.join(ROOT, 'src/core/bus.js'), 'utf8');
const evKeys = [];
bus.replace(/^\s+'([a-z]+(?::[a-zA-Z]+)?)':\s+'/gm, (m, k) => { evKeys.push(k); return m; });
const EV = new Set(evKeys);
evKeys.forEach((k, i) => { if (evKeys.indexOf(k) !== i) err('src/core/bus.js', 'duplicate event name "' + k + '"'); });
const arch = fs.existsSync(path.join(ROOT, 'ARCHITECTURE.md')) ? fs.readFileSync(path.join(ROOT, 'ARCHITECTURE.md'), 'utf8') : '';
if (!arch) err('ARCHITECTURE.md', 'missing');
evKeys.forEach(k => { if (arch && arch.indexOf('`' + k + '`') < 0) err('ARCHITECTURE.md', 'event "' + k + '" is not documented'); });

const moduleOwner = {};       // module name -> file
const domIds = {};            // id -> file
srcFiles.forEach(f => {
  const abs = path.join(ROOT, f.rel);
  const code = fs.readFileSync(abs, 'utf8');
  // 1. syntax
  try { new vm.Script(wrap(f.rel, code), { filename: f.rel }); } catch (e) { err(f.rel, 'syntax: ' + e.message); return; }
  const c = stripComments(code);
  const lines = c.split('\n');
  // 3. module registration + ownership
  const own = [];
  c.replace(/SC\.module\(\s*'([\w$]+)'/g, (m, n) => { own.push(n); return m; });
  if (!f.isStubFile) own.forEach(n => { if (moduleOwner[n] && moduleOwner[n] !== f.rel) err(f.rel, 'duplicate module name "' + n + '" (also ' + moduleOwner[n] + ')'); moduleOwner[n] = f.rel; });
  if (f.module && own.indexOf(f.module) < 0) err(f.rel, 'must register SC.module(\'' + f.module + '\')');
  const core = /^src\/core\/ns\.js$/.test(f.rel) ? ['version', 'modules', 'module'] : [];
  lines.forEach((ln, i) => {
    let m;
    const re1 = /\bSC\.([A-Za-z_$][\w$]*)\s*=(?!=)/g;
    while ((m = re1.exec(ln))) if (own.indexOf(m[1]) < 0 && core.indexOf(m[1]) < 0) err(f.rel + ':' + (i + 1), 'assigns SC.' + m[1] + ' (only its own namespace may be written)');
    const re2 = /\bSC\.([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*=(?!=)/g;
    while ((m = re2.exec(ln))) {
      if (own.indexOf(m[1]) >= 0) continue;
      const key = m[1] + '.' + m[2], allowed = SHARED_WRITES[key] || [];
      if (!own.some(o => allowed.indexOf(o) >= 0)) err(f.rel + ':' + (i + 1), 'writes SC.' + key + ' (owned by SC.' + m[1] + ')');
    }
    if (f.rel !== 'src/core/ns.js' && /\bSC\s*\[/.test(ln) && /\]\s*=(?!=)/.test(ln)) err(f.rel + ':' + (i + 1), 'computed SC[...] assignment');
    // 2. static globals
    const g = /\b(window|globalThis|self)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*['"]([^'"]+)['"]\s*\])\s*=(?!=)/.exec(ln);
    if (g && (g[2] || g[3]) !== 'SC') err(f.rel + ':' + (i + 1), 'global assignment ' + g[1] + '.' + (g[2] || g[3]));
    // 5. forbidden APIs
    FORBIDDEN.forEach(([re, what]) => { if (re.test(ln)) err(f.rel + ':' + (i + 1), 'forbidden: ' + what); });
    // 6. events
    const re3 = /\b(?:emit|on|once|off)\(\s*'([^']+)'/g;
    while ((m = re3.exec(ln))) {
      if (!/bus\.(emit|on|once|off)\(/.test(ln.slice(Math.max(0, m.index - 12), m.index + 6)) && !/\bB\.(emit|on|once)\(/.test(ln)) continue;
      if (m[1] !== '*' && !EV.has(m[1])) err(f.rel + ':' + (i + 1), 'unknown event "' + m[1] + '" (add it to SC.bus.EVENTS and ARCHITECTURE.md)');
    }
    // DOM ids (literal)
    const re4 = /(?:\.id\s*=\s*|\bid\s*=\s*\\?["']|getElementById\(\s*)['"]?([A-Za-z][\w-]*)/g;
    while ((m = re4.exec(ln))) {
      if (/getElementById/.test(m[0])) continue;
      const id = m[1];
      if (domIds[id] && domIds[id] !== f.rel && !f.isStubFile) err(f.rel + ':' + (i + 1), 'duplicate DOM id "' + id + '" (also ' + domIds[id] + ')');
      if (!f.isStubFile) domIds[id] = domIds[id] || f.rel;
    }
  });
  // 4. duplicate top-level declarations (zero indentation)
  const decl = {};
  lines.forEach((ln, i) => {
    const d = /^(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:var|let|const)\s+([A-Za-z_$][\w$]*))/.exec(ln);
    if (!d) return;
    const n = d[1] || d[2];
    if (decl[n]) err(f.rel + ':' + (i + 1), 'duplicate top-level name "' + n + '" (line ' + decl[n] + ')');
    else decl[n] = i + 1;
  });
});

// 2b. runtime global diff + 4b. data duplicates
try {
  const bundle = fs.readFileSync(path.join(ROOT, 'dist/bundle.js'), 'utf8');
  const env = makeContext({ three: true, dom: true, boot: { smoke: 1 } });
  const before = new Set(Object.getOwnPropertyNames(env.ctx));
  env.run(bundle, 'bundle.js');
  env.run('(function () { SC.main.boot(); for (var k = 0; k < 30; k++) SC.main.frame(1/60); })();', 'boot');
  const added = Object.getOwnPropertyNames(env.ctx).filter(k => !before.has(k) && k !== 'SC' && k !== 'THREE');
  if (added.length) err('runtime', 'globals created outside SC.*: ' + added.join(', '));
  const SC = env.ctx.SC;
  const dupe = (arr, what) => arr.forEach((v, i) => { if (arr.indexOf(v) !== i) err('src/core/data.js', 'duplicate ' + what + ' "' + v + '"'); });
  dupe(SC.data.roster.map(p => p.id), 'roster id'); dupe(SC.data.roster.map(p => p.last), 'player surname'); dupe(SC.data.roster.map(p => p.code), 'player code');
  dupe(SC.data.sponsors.map(s => s.id), 'sponsor id'); dupe(SC.data.sponsors.map(s => s.name), 'sponsor name');
  const mods = SC.modules.map(m => m.name); dupe(mods, 'module');
  env.errors.forEach(e => err('runtime', 'console.error during boot: ' + e.split('\n')[0]));
} catch (e) { err('runtime', 'bundle failed to load/boot: ' + (e && e.message)); }

// 7. template: the only external script is three.js r128 from cdnjs
const html = fs.readFileSync(path.join(ROOT, 'dist/index.html'), 'utf8');
const ext = (html.match(/<script[^>]+src="([^"]+)"/g) || []);
if (ext.length !== 1 || ext[0].indexOf('cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js') < 0) err('dist/index.html', 'external scripts must be exactly three.js r128 from cdnjs: ' + ext.join(' '));
if (/<link[^>]+href=/i.test(html)) err('dist/index.html', 'no external stylesheets/fonts');
const off = fs.readFileSync(path.join(ROOT, 'dist/saltcliff-offline.html'), 'utf8');
if (/<script[^>]+src=/i.test(off)) err('dist/saltcliff-offline.html', 'offline build must not load external scripts');

warnings.forEach(w => console.log('warn: ' + w));
if (errors.length) { console.log(errors.map(e => 'lint: ' + e).join('\n')); console.log('LINT FAIL (' + errors.length + ')'); process.exit(1); }
console.log('LINT PASS (' + srcFiles.length + ' files, ' + evKeys.length + ' events)');
