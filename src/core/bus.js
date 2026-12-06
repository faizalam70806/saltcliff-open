// core/bus.js — synchronous event bus + the event catalogue (the only legal event names).
// Writes: SC.bus
// Every literal passed to SC.bus.emit() must be a key of EVENTS (lint) and appear in ARCHITECTURE.md §6.

var B = SC.module('bus', { headless: true, order: 0 });

B.EVENTS = {
  // lifecycle / settings
  'boot:ready':        '{}',
  'setting:changed':   '{key, value, prev}',
  // match flow (director)
  'match:new':         '{match}',
  'match:phase':       '{phase, prev}',
  'match:end':         '{match, winner, stats}',
  'announce':          '{who:"umpire"|"announcer", kind, text}',
  'caption':           '{who, text, dur}',
  'toss:result':       '{winner, choice:"serve"|"receive"}',
  'point:start':       '{server, receiver, serveNumber, side, pointIndex}',
  'point:end':         '{pointIndex, result, context, scoreBefore, score, replay?}',
  'score:changed':     '{score, label, info}',
  'game:won':          '{winner, server, isBreak, tiebreak, setIndex, games}',
  'set:won':           '{winner, setIndex, games, tb}',
  'tiebreak:start':    '{target, matchTiebreak}',
  'changeover:start':  '{duration, setBreak}',
  'changeover:end':    '{}',
  'ends:changed':      '{north}',
  'flash':             '{text, slot?, tone:"gold"|"red"|"blue"|"white"}',
  'violation':         '{slot, kind:"time"|"code", offence, penalty}',
  'challenge:open':    '{slot, call, until}',
  'challenge:request': '{slot, byUser}',
  'challenge:result':  '{slot, overturned, called, truth, margin, mark:{x,z}, remaining, outcome}',
  'rain:delay':        '{state:"start"|"end", elapsed}',
  'ceremony:step':     '{step, slot?}',
  'crowd:react':       '{kind:"ooh"|"applause"|"cheer"|"gasp"|"murmur"|"hush"|"laugh"|"groan", intensity, slot?}',
  'commentary':        '{voice:"pbp"|"color", text}',
  // rally / ball
  'serve:routine':     '{slot, phase:"bounce"|"toss"|"trophy", n}',
  'serve:struck':      '{slot, kind:"flat"|"slice"|"kick", speedKmh, target:"T"|"body"|"wide", serveNumber}',
  'ball:hit':          '{slot, stroke, kind, speed, spin:{top,side}, pos, shotIndex, replay?}',
  'ball:bounce':       '{pos, vel, speed, surface, shotIndex, call:"in"|"out"|null, margin, replay?}',
  'ball:net':          '{pos, cord, over, speed, replay?}',
  'call':              '{kind:"out"|"fault"|"let"|"footfault", pos, margin, slot, replay?}',
  'point:let':         '{slot}',
  // weather / venue
  'weather:changed':   '{mode}',
  'rain:start':        '{intensity}',
  'rain:stop':         '{}',
  'covers':            '{state:"on"|"off"|"moving", progress}',
  'wind:gust':         '{speed}',
  'ferry:docked':      '{pos, fans}',
  'ferry:depart':      '{}',
  // camera / render / replay / ui
  'cam:mode':          '{mode}',
  'cam:rotate':        '{quarter}',
  'cam:click':         '{clientX, clientY, ground:{x,z}|null}',
  'render:resize':     '{w, h, lowW, lowH, scale}',
  'lighting:changed':  '{mode}',
  'replay:start':      '{}',
  'replay:end':        '{}',
  'ui:newMatch':       '{opts}',
  'ui:skip':           '{what:"intro"|"ceremony"}',
  'ui:challenge':      '{slot}',
  'audio:toggle':      '{on}'
};

var handlers = Object.create(null);
var errored = Object.create(null);

// on(name, fn) -> unsubscribe function. name '*' receives (name, payload) for every event.
B.on = function (name, fn) {
  (handlers[name] || (handlers[name] = [])).push(fn);
  return function () { B.off(name, fn); };
};
B.once = function (name, fn) {
  var off = B.on(name, function (p, n) { off(); fn(p, n); });
  return off;
};
B.off = function (name, fn) {
  var list = handlers[name];
  if (!list) return;
  var i = list.indexOf(fn);
  if (i >= 0) list.splice(i, 1);
};
B.emit = function (name, payload) {
  if (SC.config.debug && !B.EVENTS[name]) console.warn('[bus] unknown event', name);
  payload = payload || {};
  var list = handlers[name], i;
  if (list) {
    list = list.slice();
    for (i = 0; i < list.length; i++) call(list[i], name, payload, name);
  }
  var all = handlers['*'];
  if (all) {
    all = all.slice();
    for (i = 0; i < all.length; i++) call(all[i], name, name, payload);
  }
};
function call(fn, name, a, b) {
  try { fn(a, b); }
  catch (e) {
    // Log each failing handler once so a broken listener can't flood the console or stall the match.
    var key = name + '|' + (fn.name || String(fn).slice(0, 60));
    if (!errored[key]) { errored[key] = 1; console.error('[bus] handler for "' + name + '" threw:', e); }
  }
}
B.count = function (name) { return (handlers[name] || []).length; };
