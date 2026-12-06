// core/palette.js — the fixed, hand-picked 64-colour palette + OKLab conversion.
// Writes: SC.palette
// The post pass snaps every pixel to the nearest of these colours in OKLab. Build with these
// colours (SC.palette.c.<name>) so the art keeps its intent after quantisation.

var P = SC.module('palette', { headless: true, order: 0 });

// name: hex. Grouped as ramps (dark -> light). Exactly 64 entries.
P.c = {
  // neutrals
  ink: 0x0d0b14, coal: 0x1d1a2b, slate4: 0x2f2c3f, slate3: 0x4a4759, slate2: 0x6b6878, slate1: 0x918e9c, mist: 0xbdbac4, chalk: 0xf2f0ea,
  // chalk cliff / sand
  white: 0xfffdf6, chalk2: 0xe9e2cf, chalkShade: 0xcfc3a6, sandLight: 0xecd9a0, sand: 0xcfae6c, sandWet: 0x9c7f4c,
  // wood
  woodDark: 0x3f2a1e, wood3: 0x6e4a2f, wood2: 0x8f5f3a, wood1: 0xb07d4f, woodLight: 0xd6a874,
  // skin
  skin1: 0xf6d2b4, skin2: 0xe3aa84, skin3: 0xc17f59, skin4: 0x8d5537, skin5: 0x5c3523,
  // reds / clay
  maroon: 0x5a1720, crimson: 0x9b2335, red: 0xd8413b, orange: 0xf07c4a, clayDark: 0xb5512b, clay: 0xd9693a, clayLight: 0xf2a36b,
  // yellows
  goldDark: 0xb8862c, gold: 0xf2c14e, yellow: 0xffe066, ball: 0xd9f04a,
  // greens
  greenInk: 0x0f2b1d, green4: 0x1d4a2c, green3: 0x2f6b35, grass: 0x4a8f3c, grassLight: 0x6aad45, lime: 0x9bd15a, teal: 0x2a6e5b, jade: 0x3f9e7a,
  // blues: night, sea, sky
  night: 0x0b1a3a, navy: 0x142a5c, seaDeep: 0x1e4486, sea: 0x2a63b8, blue: 0x3b8fd6, sky: 0x6ec1ee, skyLight: 0xa6dcf7, foam: 0xd6f0fb, seaTeal: 0x1a6f8f, shallow: 0x2fa3a6,
  // purples / pinks
  plum: 0x2b1a40, purple2: 0x4b2f6e, purple: 0x7a4da8, lilac: 0xb07ad6, pink: 0xe88ab8, coral: 0xff6f91,
  // accents
  amber: 0xff9f1c, cyan: 0x34d1bf, glow: 0xfff3b0, silver: 0xc0c8d0, steel: 0x8aa1b1
};

P.names = Object.keys(P.c);
P.hexes = P.names.map(function (n) { return P.c[n]; });
if (P.hexes.length !== 64) throw new Error('palette must have 64 colours, has ' + P.hexes.length);

function srgbToLinear(v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
// [r,g,b] in 0..1 sRGB -> [L,a,b]
P.toOKLab = function (rgb) {
  var r = srgbToLinear(rgb[0]), g = srgbToLinear(rgb[1]), b = srgbToLinear(rgb[2]);
  var l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  var m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  var s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  l = Math.cbrt(l); m = Math.cbrt(m); s = Math.cbrt(s);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  ];
};
P.rgb = function (hex) { return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]; };
P.rgbList = P.hexes.map(P.rgb);
P.labList = P.rgbList.map(P.toOKLab);
// Resolve a colour given as hex number, palette name or CSS-ish '#rrggbb'
P.hex = function (c) {
  if (typeof c === 'number') return c;
  if (typeof c === 'string') {
    if (P.c[c] != null) return P.c[c];
    if (c.charAt(0) === '#') return parseInt(c.slice(1), 16);
  }
  return 0xff00ff;
};
P.css = function (c) { return SC.util.hex(P.hex(c)); };
// Nearest palette entry (CPU) — for UI swatches and canvas textures
P.nearest = function (c) {
  var lab = P.toOKLab(P.rgb(P.hex(c))), best = 0, bd = 1e9;
  for (var i = 0; i < 64; i++) {
    var d0 = (lab[0] - P.labList[i][0]) * 1.4, d1 = lab[1] - P.labList[i][1], d2 = lab[2] - P.labList[i][2];
    var d = d0 * d0 + d1 * d1 + d2 * d2;
    if (d < bd) { bd = d; best = i; }
  }
  return P.hexes[best];
};
// Linear blend of two colours (hex), returns hex
P.mix = function (a, b, t) {
  a = P.rgb(P.hex(a)); b = P.rgb(P.hex(b));
  var r = Math.round((a[0] + (b[0] - a[0]) * t) * 255), g = Math.round((a[1] + (b[1] - a[1]) * t) * 255), bl = Math.round((a[2] + (b[2] - a[2]) * t) * 255);
  return (r << 16) | (g << 8) | bl;
};
