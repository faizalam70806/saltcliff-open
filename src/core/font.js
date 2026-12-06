// core/font.js — 5x7 pixel font for canvas textures (LED board, signage, clock, score boards).
// Writes: SC.font   (canvas 2D only; headless-safe to load)

var F = SC.module('font', { headless: true, order: 0 });
// Each glyph: 7 rows of 5 bits (MSB = left column)
F.GLYPHS = {
  'A': [14, 17, 17, 31, 17, 17, 17], 'B': [30, 17, 17, 30, 17, 17, 30], 'C': [14, 17, 16, 16, 16, 17, 14], 'D': [30, 17, 17, 17, 17, 17, 30],
  'E': [31, 16, 16, 30, 16, 16, 31], 'F': [31, 16, 16, 30, 16, 16, 16], 'G': [14, 17, 16, 23, 17, 17, 15], 'H': [17, 17, 17, 31, 17, 17, 17],
  'I': [14, 4, 4, 4, 4, 4, 14], 'J': [7, 2, 2, 2, 2, 18, 12], 'K': [17, 18, 20, 24, 20, 18, 17], 'L': [16, 16, 16, 16, 16, 16, 31],
  'M': [17, 27, 21, 21, 17, 17, 17], 'N': [17, 17, 25, 21, 19, 17, 17], 'O': [14, 17, 17, 17, 17, 17, 14], 'P': [30, 17, 17, 30, 16, 16, 16],
  'Q': [14, 17, 17, 17, 21, 18, 13], 'R': [30, 17, 17, 30, 20, 18, 17], 'S': [15, 16, 16, 14, 1, 1, 30], 'T': [31, 4, 4, 4, 4, 4, 4],
  'U': [17, 17, 17, 17, 17, 17, 14], 'V': [17, 17, 17, 17, 17, 10, 4], 'W': [17, 17, 17, 21, 21, 21, 10], 'X': [17, 17, 10, 4, 10, 17, 17],
  'Y': [17, 17, 10, 4, 4, 4, 4], 'Z': [31, 1, 2, 4, 8, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31], '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14], '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14], '9': [14, 17, 17, 15, 1, 2, 12],
  ' ': [0, 0, 0, 0, 0, 0, 0], '.': [0, 0, 0, 0, 0, 12, 12], ',': [0, 0, 0, 0, 12, 4, 8], ':': [0, 12, 12, 0, 12, 12, 0],
  ';': [0, 12, 12, 0, 12, 4, 8], '!': [4, 4, 4, 4, 4, 0, 4], '?': [14, 17, 1, 2, 4, 0, 4], '-': [0, 0, 0, 31, 0, 0, 0],
  '+': [0, 4, 4, 31, 4, 4, 0], '/': [1, 1, 2, 4, 8, 16, 16], "'": [4, 4, 8, 0, 0, 0, 0], '"': [10, 10, 0, 0, 0, 0, 0],
  '(': [2, 4, 8, 8, 8, 4, 2], ')': [8, 4, 2, 2, 2, 4, 8], '&': [12, 18, 20, 8, 21, 18, 13], '%': [24, 25, 2, 4, 8, 19, 3],
  '#': [10, 10, 31, 10, 31, 10, 10], '*': [0, 4, 21, 14, 21, 4, 0], '=': [0, 0, 31, 0, 31, 0, 0], '<': [2, 4, 8, 16, 8, 4, 2],
  '>': [8, 4, 2, 1, 2, 4, 8], '_': [0, 0, 0, 0, 0, 0, 31], '[': [14, 8, 8, 8, 8, 8, 14], ']': [14, 2, 2, 2, 2, 2, 14],
  '°': [12, 18, 18, 12, 0, 0, 0], '·': [0, 0, 0, 12, 12, 0, 0], '×': [0, 17, 10, 4, 10, 17, 0], '@': [14, 17, 23, 21, 23, 16, 14]
};
F.W = 5; F.H = 7;
function glyph(ch) {
  if (ch === '–' || ch === '—') ch = '-';
  var g = F.GLYPHS[ch] || F.GLYPHS[ch.toUpperCase()];
  return g || F.GLYPHS['?'];
}
// width in pixels at scale (1 px spacing between glyphs)
F.width = function (text, scale, spacing) {
  scale = scale || 1; spacing = spacing == null ? 1 : spacing;
  return text.length ? (text.length * (F.W + spacing) - spacing) * scale : 0;
};
// draw(ctx, text, x, y, { scale, color, align:'left'|'center'|'right', spacing, shadow })
F.draw = function (ctx, text, x, y, o) {
  o = o || {};
  var s = o.scale || 1, sp = o.spacing == null ? 1 : o.spacing;
  text = String(text);
  var w = F.width(text, s, sp);
  if (o.align === 'center') x -= Math.floor(w / 2); else if (o.align === 'right') x -= w;
  x = Math.round(x); y = Math.round(y);
  if (o.shadow) { var c0 = o.color; F.draw(ctx, text, x + s, y + s, { scale: s, color: o.shadow, spacing: sp }); o.color = c0; }
  ctx.fillStyle = o.color || '#fff';
  for (var i = 0; i < text.length; i++) {
    var g = glyph(text.charAt(i)), gx = x + i * (F.W + sp) * s;
    for (var r = 0; r < 7; r++) {
      var row = g[r];
      if (!row) continue;
      for (var cidx = 0; cidx < 5; cidx++) if (row & (16 >> cidx)) ctx.fillRect(gx + cidx * s, y + r * s, s, s);
    }
  }
  return w;
};
