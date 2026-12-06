// stubs/audio.js — stand-in for src/audio.js: silent.
var AU = SC.module('audio', { order: 70 });
AU.enabled = false;
AU.enable = function (on) { AU.enabled = !!on; SC.bus.emit('audio:toggle', { on: AU.enabled }); };
AU.say = function () {};
AU.play = function () {};
