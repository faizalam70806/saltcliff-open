// core/state.js — shared runtime state containers and the settings store.
// Writes: SC.state, SC.settings
//
// SC.state.match  — the current Match (see ARCHITECTURE.md §7). Owner: director.
// SC.state.live   — authoritative point state. Owners: rally (players[*], point), ball physics via rally (ball).
// SC.state.view   — what renderers draw: === live, or a replay frame while SC.replay.active. Owner: replay.
// Renderers (ball, people) must read SC.state.view every frame and never cache it.

var ST = SC.module('state', { headless: true, order: 0 });

function mkPlayer(slot) {
  return {
    slot: slot,
    pos: { x: 0, y: 0, z: slot === 0 ? -14 : 14 },
    vel: { x: 0, y: 0, z: 0 },
    facing: slot === 0 ? 0 : Math.PI,
    anim: { name: 'idle', t: 0 },     // see ARCHITECTURE.md §8 for names/fields
    driver: 'people',                 // 'rally' during points, 'people' for scripted scenes
    visible: true,
    item: null                         // 'racket'|'towel'|'bottle'|'trophy'|'plate'|'umbrella'|'microphone'|null
  };
}
ST.resetLive = function () {
  ST.live = {
    ball: { pos: { x: 0, y: -50, z: 0 }, vel: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 }, visible: false, inPlay: false, held: null, speedKmh: 0, shotIndex: 0, lastHitBy: null },
    players: [mkPlayer(0), mkPlayer(1)],
    point: { active: false, server: 0, receiver: 1, serveNumber: 1, shotIndex: 0, phase: 'idle' }
  };
  ST.view = ST.live;
  return ST.live;
};
ST.match = null;
ST.resetLive();

// ---------------------------------------------------------------- settings
var SET = SC.module('settings', { headless: true, order: 0 });
function defaultAdvice() { return { aggression: 0.5, rushNet: 0, dropShot: 0, lob: 0, serveTarget: 'auto' }; }
SET.defaults = {
  format: 'bo3', noAd: false, playerA: 'halloran', playerB: 'kask',
  surface: 'grass', tod: 'morning', weather: 'breezy',
  speed: 1, paused: false, autoplay: true, skipIntro: false, skipCeremony: false,
  pixelSize: 3, dither: 0.55, outlines: true, palette: true,
  sound: false, volume: 0.8,
  camMode: 'free', follow: false,
  adviseSide: null, advice: [defaultAdvice(), defaultAdvice()],
  showFps: false
};
SET.values = JSON.parse(JSON.stringify(SET.defaults));
// apply URL overrides (e.g. #surface-clay, ?tod=night, #p1-kask)
(function () {
  var q = SC.config.params || {};
  var map = { surface: 'surface', tod: 'tod', weather: 'weather', format: 'format', speed: 'speed', pixel: 'pixelSize', p1: 'playerA', p2: 'playerB', cam: 'camMode' };
  Object.keys(map).forEach(function (k) {
    if (q[k] == null) return;
    var v = q[k];
    if (k === 'speed' || k === 'pixel') v = parseFloat(v);
    SET.values[map[k]] = v;
  });
  if (q.fast || q.skip) { SET.values.skipIntro = true; SET.values.skipCeremony = true; }
  if (q.noad) SET.values.noAd = true;
})();
SET.get = function (k) { return SET.values[k]; };
SET.set = function (k, v) {
  var prev = SET.values[k];
  if (prev === v && typeof v !== 'object') return;
  SET.values[k] = v;
  SC.bus.emit('setting:changed', { key: k, value: v, prev: prev });
};
SET.advice = function (slot) { return SET.values.advice[slot] || defaultAdvice(); };
SET.setAdvice = function (slot, key, value) {
  var a = SET.values.advice.slice();
  a[slot] = Object.assign({}, a[slot]); a[slot][key] = value;
  SET.set('advice', a);
};
SET.defaultAdvice = defaultAdvice;
