// stubs/ui.js — stand-in for src/ui.js: one-line score readout.
var UI = SC.module('ui', { order: 80 });
UI.toast = function () {};
UI.initVisual = function () {
  var el = UI.el = document.createElement('div');
  el.id = 'sc-stub-score';
  el.style.cssText = 'position:fixed;left:12px;top:12px;padding:6px 10px;background:#0d0b14;color:#f2f0ea;font:14px/1.3 ui-monospace,monospace;z-index:5';
  document.body.appendChild(el);
};
UI.update = function () {
  var m = SC.state.match; if (!m || !UI.el) return;
  var d = SC.scoring.display(m.score);
  UI.el.textContent = m.players[0].last + ' ' + SC.scoring.setLine(m.score) + ' ' + m.players[1].last + '  [' + d[0] + '-' + d[1] + ']  ' + Math.round(SC.main.fps) + ' fps';
};
