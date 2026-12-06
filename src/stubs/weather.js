// stubs/weather.js — stand-in for src/weather.js: calm wind, no rain, no-op effects.
var WE = SC.module('weather', { headless: true, order: 30 });
WE.mode = 'clear'; WE.raining = false; WE.rain = 0; WE.indoor = false;
WE.covers = { progress: 0, moving: false };
WE.windNow = { x: 0, z: 0, speed: 0, dir: 0 };
WE.wind = function (pos, t) { return { x: 0, y: 0, z: 0 }; };
WE.set = function (mode) { WE.mode = mode; SC.bus.emit('weather:changed', { mode: mode }); };
WE.pullCovers = function (on) { WE.covers.progress = on ? 1 : 0; return SC.util.doneTask('covers'); };
WE.fx = {};
['chalk', 'puff', 'splash', 'streamers', 'confetti', 'sparkle', 'divot'].forEach(function (k) { WE.fx[k] = function () {}; });
WE.fx.coin = function () { return SC.util.doneTask('coin'); };
WE.init = function () { WE.mode = SC.settings.get('weather'); WE.indoor = SC.settings.get('surface') === 'carpet'; };
