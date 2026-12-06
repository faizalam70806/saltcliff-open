// tools/headless-env.js — a vm context that can load the bundle in node.
//   makeContext({ three: bool, dom: bool, boot: {...SC.bootConfig} }) -> { ctx, errors, logs, run(code, file) }
// The fake DOM is permissive: unknown properties resolve to inert proxies so DOM-heavy UI code can
// run its init without a browser. It is a crash detector, not a renderer.
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');

function inert() {
  const fn = function () { return inert(); };
  return new Proxy(fn, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === Symbol.iterator) return function* () {};
      if (k === 'then') return undefined;
      if (k === 'length') return 0;
      if (k === 'toString' || k === 'valueOf') return () => '';
      return inert();
    },
    set() { return true; },
    apply() { return inert(); },
    construct() { return inert(); }
  });
}
function ctx2d(canvas) {
  const base = {
    canvas, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '10px sans-serif', textAlign: 'left', textBaseline: 'alphabetic', globalAlpha: 1, imageSmoothingEnabled: false, globalCompositeOperation: 'source-over',
    measureText: (t) => ({ width: String(t).length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 }),
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }), createPattern: () => ({}),
    getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }),
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }),
    putImageData() {}, drawImage() {}
  };
  return new Proxy(base, { get(t, k) { if (k in t) return t[k]; return function () {}; }, set(t, k, v) { t[k] = v; return true; } });
}
let idc = 0;
function makeElement(tag, doc) {
  const el = {
    tagName: String(tag).toUpperCase(), nodeName: String(tag).toUpperCase(), nodeType: 1, id: '', className: '', children: [], childNodes: [], parentNode: null, parentElement: null,
    style: new Proxy({}, { get(t, k) { return k in t ? t[k] : ''; }, set(t, k, v) { t[k] = v; return true; } }),
    dataset: {}, attributes: {}, textContent: '', innerHTML: '', innerText: '', value: '', checked: false, disabled: false, hidden: false, tabIndex: 0,
    width: 300, height: 150, clientWidth: 1280, clientHeight: 720, offsetWidth: 1280, offsetHeight: 720, scrollTop: 0, scrollHeight: 0, scrollLeft: 0,
    classList: { _s: new Set(), add(...c) { c.forEach(x => this._s.add(x)); }, remove(...c) { c.forEach(x => this._s.delete(x)); }, toggle(c, f) { const on = f === undefined ? !this._s.has(c) : !!f; on ? this._s.add(c) : this._s.delete(c); return on; }, contains(c) { return this._s.has(c); } },
    appendChild(c) { if (c && typeof c === 'object') { c.parentNode = el; c.parentElement = el; } el.children.push(c); el.childNodes.push(c); return c; },
    append(...cs) { cs.forEach(c => el.appendChild(c)); }, prepend(...cs) { cs.forEach(c => el.appendChild(c)); },
    insertBefore(c) { return el.appendChild(c); }, removeChild(c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); return c; },
    replaceChildren(...cs) { el.children = []; el.childNodes = []; cs.forEach(c => el.appendChild(c)); }, remove() {}, replaceWith() {},
    setAttribute(k, v) { el.attributes[k] = String(v); if (k === 'id') el.id = String(v); }, getAttribute(k) { return el.attributes[k] == null ? null : el.attributes[k]; },
    removeAttribute(k) { delete el.attributes[k]; }, hasAttribute(k) { return k in el.attributes; }, toggleAttribute() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
    querySelector() { return makeElement('div', doc); }, querySelectorAll() { return []; }, getElementsByTagName() { return []; }, getElementsByClassName() { return []; },
    closest() { return null; }, matches() { return false; }, contains() { return false; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720, x: 0, y: 0 }; },
    getContext(type) { if (type === '2d') return el._ctx || (el._ctx = ctx2d(el)); return null; },
    focus() {}, blur() {}, click() {}, scrollIntoView() {}, scrollTo() {}, setPointerCapture() {}, releasePointerCapture() {}, animate() { return { finished: Promise.resolve(), cancel() {} }; },
    cloneNode() { return makeElement(tag, doc); }, insertAdjacentHTML() {}, insertAdjacentElement(p, c) { return c; }, toDataURL() { return 'data:,'; }
  };
  el._uid = ++idc;
  return new Proxy(el, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'symbol') return undefined; return inert(); }, set(t, k, v) { t[k] = v; return true; } });
}
function makeDocument() {
  const byId = {};
  const doc = {
    readyState: 'complete', hidden: false, visibilityState: 'visible',
    createElement: (t) => makeElement(t, doc), createElementNS: (ns, t) => makeElement(t, doc), createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    createDocumentFragment: () => makeElement('fragment', doc),
    getElementById: (id) => byId[id] || (byId[id] = makeElement('div', doc)),
    querySelector: () => makeElement('div', doc), querySelectorAll: () => [], getElementsByTagName: () => [],
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; }
  };
  doc.body = makeElement('body', doc); doc.head = makeElement('head', doc); doc.documentElement = makeElement('html', doc);
  return doc;
}

function makeContext(opts) {
  opts = opts || {};
  const errors = [], logs = [], warns = [];
  const con = {
    log: (...a) => { logs.push(a.join(' ')); if (opts.echo) process.stdout.write(a.join(' ') + '\n'); },
    info: (...a) => logs.push(a.join(' ')),
    warn: (...a) => { warns.push(a.map(String).join(' ')); },
    error: (...a) => { errors.push(a.map(x => x && x.stack ? x.stack : String(x)).join(' ')); },
    debug() {}, table() {}, group() {}, groupEnd() {}, time() {}, timeEnd() {}
  };
  const sandbox = {
    console: con, Math, Date, JSON, Promise, Map, Set, WeakMap, WeakSet, Symbol, Proxy, Reflect, Array, Object, Number, String, Boolean, Error, TypeError, RangeError,
    Float32Array, Float64Array, Int8Array, Int16Array, Int32Array, Uint8Array, Uint16Array, Uint32Array, Uint8ClampedArray, ArrayBuffer, DataView,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, URLSearchParams,
    setTimeout: (f) => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    performance: { now: () => Number(process.hrtime.bigint()) / 1e6 },
    queueMicrotask: (f) => Promise.resolve().then(f)
  };
  if (opts.dom) {
    const doc = makeDocument();
    Object.assign(sandbox, {
      document: doc, navigator: { userAgent: 'node-smoke', maxTouchPoints: 0, hardwareConcurrency: 4, language: 'en' },
      location: { search: '', hash: '', href: 'file:///smoke', protocol: 'file:' },
      devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720,
      addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
      requestAnimationFrame: () => 0, cancelAnimationFrame() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
      getComputedStyle: () => new Proxy({}, { get: () => '' }),
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
      MutationObserver: class { observe() {} disconnect() {} },
      Image: class { constructor() { this.width = 1; this.height = 1; } },
      HTMLCanvasElement: class {}, HTMLElement: class {}, Event: class { constructor(t) { this.type = t; } }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
      Blob: class {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }
    });
  } else {
    sandbox.location = { search: '', hash: '' };
  }
  sandbox.SC = { bootConfig: opts.boot || {} };
  const ctx = vm.createContext(sandbox);
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  function run(code, file) { return vm.runInContext(code, ctx, { filename: file || 'bundle.js' }); }
  if (opts.three) run(fs.readFileSync(path.join(__dirname, '..', 'vendor/three.r128.min.js'), 'utf8'), 'three.min.js');
  return { ctx, errors, logs, warns, run };
}
module.exports = { makeContext };
