// core/layout.js — world layout, court geometry and every shared anchor position.
// Writes: SC.layout   (read-only for everyone else)
// Units: metres. Axes: right-handed, +Y up. Court centre (net centre, ground) = origin.
// Court long axis = Z. North = -Z, South = +Z (sea side), East = +X, West = -X.

var L = SC.module('layout', { headless: true, order: 0 });

// ------------------------------------------------------------ court (ITF dimensions)
L.COURT = {
  halfL: 11.885,        // baseline outer edge |z|
  halfWD: 5.485,        // doubles sideline outer edge |x|
  halfWS: 4.115,        // singles sideline outer edge |x|  (matches are singles)
  serviceZ: 6.40,       // service line outer edge |z|
  lineW: 0.05,          // line width (inside the court)
  baselineW: 0.10,      // baseline width
  centreMark: 0.10,     // centre mark length
  netHCentre: 0.914,
  netHPost: 1.07,
  postX: 6.40,          // net posts (doubles)
  stickX: 5.029,        // singles sticks: net is held at 1.07 here
  runX: 9.2,            // playing surface incl. run-off, half extents
  runZ: 18.3
};
var CT = L.COURT;
// Height of the net top at x (singles sticks). Linear sag to the centre strap.
L.netHeight = function (x) {
  var ax = Math.min(1, Math.abs(x) / CT.stickX);
  return CT.netHCentre + (CT.netHPost - CT.netHCentre) * ax;
};
// End sign: -1 = north end (z<0), +1 = south end (z>0)
// Singles court rectangle (outer edges of lines)
L.singles = { x0: -CT.halfWS, x1: CT.halfWS, z0: -CT.halfL, z1: CT.halfL };
// Service box the serve must land in. receiverEnd: -1|+1, side: 'deuce'|'ad'.
// Receiver's deuce court is on the receiver's right: north receiver (faces +z) -> x<0; south -> x>0.
L.serviceBox = function (receiverEnd, side) {
  var s = receiverEnd;
  var deuceSign = s;                     // sign of x for the deuce box
  var xs = side === 'deuce' ? deuceSign : -deuceSign;
  var x0 = xs > 0 ? 0 : -CT.halfWS, x1 = xs > 0 ? CT.halfWS : 0;
  var z0 = s > 0 ? 0 : -CT.serviceZ, z1 = s > 0 ? CT.serviceZ : 0;
  // netSide marks the edge that is the net (not a line): 'z0' or 'z1'
  return { x0: x0, x1: x1, z0: z0, z1: z1, netSide: s > 0 ? 'z0' : 'z1' };
};
// Where the server stands (feet). serverEnd -1|+1, side 'deuce'|'ad'
L.serveSpot = function (serverEnd, side) {
  var xs = side === 'deuce' ? serverEnd : -serverEnd;
  return { x: xs * 0.75, y: 0, z: serverEnd * (CT.halfL + 0.2) };
};
// Where the receiver waits. depth = metres behind the baseline (0.5 .. 3.5)
L.receiveSpot = function (receiverEnd, side, depth) {
  var xs = side === 'deuce' ? receiverEnd : -receiverEnd;
  return { x: xs * 2.7, y: 0, z: receiverEnd * (CT.halfL + (depth == null ? 1.2 : depth)) };
};
// Facing toward the net from an end: north end faces +z (yaw 0), south end faces -z (yaw PI)
L.netYaw = function (end) { return end < 0 ? 0 : Math.PI; };

// ------------------------------------------------------------ world / diorama
L.WORLD = {
  x0: -96, x1: 96, z0: -80, z1: 96,     // voxel base footprint
  baseBottom: -40,                        // underside of the diorama plinth
  plateauY: 0,                            // club level (court surface)
  beachY: -20,                            // beach shelf
  seaY: -22                               // sea surface
};
// Land at plateau level (union of rects). Everything else inside WORLD is cliff/beach/sea.
L.PLATEAU = [
  { x0: -96, x1: 70, z0: -80, z1: 50 },
  { x0: 54, x1: 82, z0: 30, z1: 62 }      // lighthouse headland
];
L.CLIFF_SOUTH = { x0: -96, x1: 54, zTop: 50, zFoot: 56 };   // chalk face falls from y=0 to beachY
L.BEACH = { x0: -96, x1: 52, z0: 56, z1: 76, y: -20 };
L.BOARDWALK = { x0: -58, x1: 44, z0: 62, z1: 66, y: -19.4 };
L.PIER = { x0: 38, x1: 42, z0: 66, z1: 92, y: -19.4 };
L.FERRY = { berth: { x: 46.5, y: -22, z: 86, yaw: Math.PI }, approachFrom: { x: 140, z: 86 } };
// Stair cut into the south cliff face: climbs eastward from the beach to the plateau
L.STAIR = { x0: 8, x1: 36, z0: 50, z1: 56, yBottom: -19.6, yTop: 0 };
L.STALLS = [
  { x: -52, z: 59, w: 6, d: 4 }, { x: -40, z: 59, w: 6, d: 4 }, { x: -28, z: 59, w: 6, d: 4 },
  { x: -16, z: 59, w: 6, d: 4 }, { x: -4, z: 59, w: 6, d: 4 }, { x: 20, z: 59, w: 6, d: 4 }
];   // centre x/z, footprint w (x) d (z); index matches SC.data.stalls
L.PRACTICE = { x: -76, y: -20, z: 66, halfL: 8, halfW: 4, axis: 'x' };   // beach practice court (sand)
L.CLUBHOUSE = { x0: -62, x1: -38, z0: -22, z1: -2, floors: 2, floorH: 4, balcony: { side: 'east', y: 4, depth: 2.5 }, door: { x: -38, z: -14 } };
L.TUNNEL = { x0: -38, x1: -9.6, z0: -15.5, z1: -12.5, mouth: { x: -9.6, z: -14 }, clubDoor: { x: -38.5, z: -14 } };
L.LIGHTHOUSE = { x: 66, z: 46, r: 3.4, h: 26, clockY: 18 };
L.LED_BOARD = { x: 0, z: -35, w: 22, y0: 9, y1: 20, yaw: 0 };   // faces +z (the court)
L.MEDIA_TENT = { x0: 28, x1: 44, z0: -46, z1: -34 };
L.TERRACE = { x0: -20, x1: 20, z0: 21, z1: 46 };       // standing lawn at the open (sea) end
L.FLOOD_TOWERS = [ { x: -26, z: -34 }, { x: 26, z: -34 }, { x: -26, z: 24 }, { x: 26, z: 24 } ];
L.FLOOD_TOWER_H = 30;
L.ROOF = { x0: -22.4, x1: 22.4, z0: -31.8, z1: 20.5, y: 15.5 };  // retractable roof (closed on carpet)

// ------------------------------------------------------------ court-side anchors
L.UMPIRE = { x: -7.6, z: 0, seatY: 2.3, yaw: Math.PI / 2 };         // faces +x
L.BENCHES = [ { x: -7.7, z: -2.6, yaw: Math.PI / 2 }, { x: -7.7, z: 2.6, yaw: Math.PI / 2 } ];  // slot 0, slot 1
L.BALLKIDS = [
  { x: -6.7, z: -0.7, yaw: Math.PI / 2, post: 'net' }, { x: 6.7, z: 0.7, yaw: -Math.PI / 2, post: 'net' },
  { x: -7.4, z: -17.4, yaw: 0, post: 'back' }, { x: 7.4, z: -17.4, yaw: 0, post: 'back' },
  { x: -7.4, z: 17.4, yaw: Math.PI, post: 'back' }, { x: 7.4, z: 17.4, yaw: Math.PI, post: 'back' }
];
L.LINESTAFF = [
  { x: -8.6, z: -11.9, yaw: Math.PI / 2 }, { x: 8.6, z: 11.9, yaw: -Math.PI / 2 },
  { x: 8.6, z: -6.4, yaw: -Math.PI / 2 }, { x: -8.6, z: 6.4, yaw: Math.PI / 2 }
];   // seated TrueLine review officials
L.COVERS = { x0: -6.6, x1: 6.6, z0: -13.6, z1: 13.6, rollZ: 16.8, y: 0.02 };   // rolled at the south end, pulled north
L.GROUNDSTAFF_HOME = { x: -11.6, z: 20.1 };   // off the playing area, by the south-west gate
L.CEREMONY = { stage: { x: 0, z: 8.5 }, yaw: 0, trophyTable: { x: 2.2, z: 7.2 } };  // winners face +z (south, sea)
L.COIN_TOSS = { x: -1.2, z: 0 };
L.SPEED_BOARDS = [ { x: -8.9, z: -18.25 }, { x: 8.9, z: 18.25 } ];

// ------------------------------------------------------------ stands (horseshoe open to the south)
// kind 'straight': inner edge line from a to b; rows step outward along `outward`.
// kind 'arc': centre c, inner radius r0, angles a0->a1 (radians, point = c + r*(cos a, sin a) in x/z).
var ST = { rows: 14, rowDepth: 0.85, rowRise: 0.5, baseY: 1.2, seatPitch: 0.62, aisleEvery: 12, seatH: 0.45 };
L.STAND = ST;
L.SECTIONS = [
  { id: 'W-N', kind: 'straight', a: { x: -10.5, z: -18.4 }, b: { x: -10.5, z: 0 }, outward: { x: -1, z: 0 } },
  { id: 'W-S', kind: 'straight', a: { x: -10.5, z: 0 }, b: { x: -10.5, z: 18.4 }, outward: { x: -1, z: 0 } },
  { id: 'E-N', kind: 'straight', a: { x: 10.5, z: -18.4 }, b: { x: 10.5, z: 0 }, outward: { x: 1, z: 0 } },
  { id: 'E-S', kind: 'straight', a: { x: 10.5, z: 0 }, b: { x: 10.5, z: 18.4 }, outward: { x: 1, z: 0 } },
  { id: 'N',   kind: 'straight', a: { x: -9, z: -19.9 }, b: { x: 9, z: -19.9 }, outward: { x: 0, z: -1 } },
  { id: 'NW',  kind: 'arc', c: { x: -9, z: -18.4 }, r0: 1.5, a0: Math.PI, a1: 1.5 * Math.PI, outward: { x: -Math.SQRT1_2, z: -Math.SQRT1_2 } },
  { id: 'NE',  kind: 'arc', c: { x: 9, z: -18.4 }, r0: 1.5, a0: 1.5 * Math.PI, a1: 2 * Math.PI, outward: { x: Math.SQRT1_2, z: -Math.SQRT1_2 } }
];
L.STAND_OUTER = ST.rows * ST.rowDepth;   // 11.9 m from inner edge to back wall
L.stepY = function (row) { return ST.baseY + row * ST.rowRise; };  // top of the step for row r
// Entrance (ground level, outside the back wall) for each section
L.ENTRANCES = {
  'W-N': { x: -23.6, z: -7 }, 'W-S': { x: -23.6, z: 9 }, 'E-N': { x: 23.6, z: -7 }, 'E-S': { x: 23.6, z: 9 },
  'N': { x: 0, z: -33.2 }, 'NW': { x: -19.6, z: -29 }, 'NE': { x: 19.6, z: -29 }
};
// Cut-away sections (stands + their roofs + the retractable roof). outward is the unit x/z
// normal pointing away from the court; a stand fades when the camera is on its outward side.
L.CUT_SECTIONS = L.SECTIONS.map(function (s) {
  var centre = s.kind === 'arc'
    ? { x: s.c.x + (s.r0 + 6) * Math.cos((s.a0 + s.a1) / 2), z: s.c.z + (s.r0 + 6) * Math.sin((s.a0 + s.a1) / 2) }
    : { x: (s.a.x + s.b.x) / 2 + s.outward.x * 6, z: (s.a.z + s.b.z) / 2 + s.outward.z * 6 };
  return { id: s.id, kind: 'stand', outward: s.outward, centre: centre };
}).concat(L.SECTIONS.map(function (s) {
  return { id: s.id + ':roof', kind: 'roof', stand: s.id, outward: s.outward };
})).concat([{ id: 'ROOF', kind: 'bigroof', outward: { x: 0, z: 0 } }]).concat(L.FLOOD_TOWERS.map(function (t, i) {
  var n = Math.sqrt(t.x * t.x + t.z * t.z) || 1;   // floodlight towers fade like stands when in front of the court
  return { id: 'TOWER-' + i, kind: 'stand', outward: { x: t.x / n, z: t.z / n } };
}));

// Seats: [{x, y (seat surface), z, yaw (faces the court), section, row, i}] — deterministic order.
// Aisles: every aisleEvery-th seat slot along a row is left empty (venue draws aisle steps there).
L.seats = function () {
  if (L._seats) return L._seats;
  var out = [];
  L.SECTIONS.forEach(function (s) {
    for (var r = 0; r < ST.rows; r++) {
      var d = r * ST.rowDepth + ST.rowDepth * 0.55;        // distance from inner edge to seat centre
      var y = L.stepY(r) + ST.seatH;
      if (s.kind === 'straight') {
        var dx = s.b.x - s.a.x, dz = s.b.z - s.a.z, len = Math.sqrt(dx * dx + dz * dz);
        var n = Math.floor(len / ST.seatPitch);
        var yawS = Math.atan2(-s.outward.x, -s.outward.z);
        for (var i = 0; i < n; i++) {
          if (i % ST.aisleEvery === ST.aisleEvery - 1) continue;
          var t = (i + 0.5) / n;
          out.push({ x: s.a.x + dx * t + s.outward.x * d, y: y, z: s.a.z + dz * t + s.outward.z * d, yaw: yawS, section: s.id, row: r, i: i });
        }
      } else {
        var R = s.r0 + d, arc = R * Math.abs(s.a1 - s.a0), m = Math.max(1, Math.floor(arc / ST.seatPitch));
        for (var j = 0; j < m; j++) {
          if (j % ST.aisleEvery === ST.aisleEvery - 1) continue;
          var a = s.a0 + (s.a1 - s.a0) * (j + 0.5) / m;
          var cx = Math.cos(a), cz = Math.sin(a);
          out.push({ x: s.c.x + R * cx, y: y, z: s.c.z + R * cz, yaw: Math.atan2(-cx, -cz), section: s.id, row: r, i: j });
        }
      }
    }
  });
  L._seats = out;
  return out;
};

// Camera presets (orthographic). yaw: 0 = camera south of target looking north; 45 = from south-east.
// elev in degrees, zoom = visible world height in metres.
L.CAMERA_PRESETS = {
  broadcast: { target: { x: 0, y: 0.6, z: 1.2 }, yaw: 0, elev: 23, zoom: 25 },
  baseline:  { target: { x: 0, y: 1.0, z: -2.5 }, yaw: 0, elev: 9, zoom: 14 },
  overhead:  { target: { x: 0, y: 0, z: 0 }, yaw: 0, elev: 89.4, zoom: 33 },
  club:      { target: { x: -4, y: -9, z: 8 }, yaw: 45, elev: 30, zoom: 172 },
  free:      { target: { x: 0, y: 0, z: 2 }, yaw: 45, elev: 30, zoom: 64 }    // default diorama view
};
