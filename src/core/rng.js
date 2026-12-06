// core/rng.js — seeded RNG (mulberry32 + string hash). Math.random is forbidden in src/ (lint).
// Writes: SC.rng

var RNG = SC.module('rng', { headless: true, order: 0 });

function hashStr(str) {
  str = String(str);
  var h1 = 0xdeadbeef ^ str.length, h2 = 0x41c6ce57 ^ str.length;
  for (var i = 0; i < str.length; i++) {
    var ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h1 ^ h2) >>> 0;
}
RNG.hash = hashStr;

// R = SC.rng.create(seed): an independent deterministic stream
RNG.create = function (seed) {
  var label = seed == null ? 'seed' : String(seed);
  var a = hashStr(label) || 1;
  var spare = null;
  var R = {
    seed: label,
    next: function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    float: function (lo, hi) { return lo + (hi - lo) * R.next(); },
    int: function (lo, hi) { return lo + Math.floor(R.next() * (hi - lo + 1)); },   // inclusive
    chance: function (p) { return R.next() < p; },
    sign: function () { return R.next() < 0.5 ? -1 : 1; },
    pick: function (arr) { return arr[Math.floor(R.next() * arr.length)]; },
    weighted: function (items, weights) {
      var tot = 0, i; for (i = 0; i < weights.length; i++) tot += Math.max(0, weights[i]);
      var r = R.next() * tot;
      for (i = 0; i < items.length; i++) { r -= Math.max(0, weights[i]); if (r <= 0) return items[i]; }
      return items[items.length - 1];
    },
    normal: function (mu, sd) {
      if (spare !== null) { var s0 = spare; spare = null; return (mu || 0) + (sd == null ? 1 : sd) * s0; }
      var u = 0, v = 0; while (u === 0) u = R.next(); v = R.next();
      var mag = Math.sqrt(-2 * Math.log(u));
      spare = mag * Math.sin(2 * Math.PI * v);
      return (mu || 0) + (sd == null ? 1 : sd) * mag * Math.cos(2 * Math.PI * v);
    },
    shuffle: function (arr) {
      for (var i = arr.length - 1; i > 0; i--) { var j = Math.floor(R.next() * (i + 1)); var t = arr[i]; arr[i] = arr[j]; arr[j] = t; }
      return arr;
    },
    fork: function (sub) { return RNG.create(label + '/' + sub); }
  };
  return R;
};

// Master seed: ?seed= / #seed-xyz, else derived from the date (stable for a day)
RNG.setSeed = function (s) {
  RNG.seed = String(s);
  RNG.main = RNG.create(RNG.seed);
  RNG._streams = {};
};
RNG.stream = function (name) {
  if (!RNG._streams[name]) RNG._streams[name] = RNG.create(RNG.seed + ':' + name);
  return RNG._streams[name];
};
RNG.setSeed(SC.config.seed || ('saltcliff-' + (typeof Date !== 'undefined' ? new Date().toISOString().slice(0, 10) : 'x')));
