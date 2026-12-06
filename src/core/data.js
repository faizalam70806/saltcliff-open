// core/data.js — every invented name: roster, nations, sponsors, staff, surfaces, formats.
// Writes: SC.data   (read-only for everyone else)

var D = SC.module('data', { headless: true, order: 0 });
var c = SC.palette.c;

D.event = { name: 'Saltcliff Open', short: 'SALTCLIFF OPEN', year: 2026, round: 'Final', venue: 'Saltcliff Lawn & Racquet Club', court: 'Centre Court', town: 'Saltcliff Haven' };

// Fictional nations (code used on the score bug)
D.nations = {
  ALD: { name: 'Aldmere', colors: [c.navy, c.white] },
  TMI: { name: 'Tamsen Isles', colors: [c.coral, c.shallow] },
  COR: { name: 'Corvany', colors: [c.purple, c.gold] },
  KES: { name: 'Kesterland', colors: [c.orange, c.slate4] },
  NOV: { name: 'Norvale', colors: [c.green3, c.chalk] },
  BRI: { name: 'Brisca', colors: [c.blue, c.red] }
};

// Ratings are 0..100. tactics are 0..1 tendencies. serve.bounces = ball bounces before the toss.
// kit.lower: 'skirt' | 'shorts' | 'dress'. hair.style: 'ponytail'|'bun'|'short'|'buzz'|'curly'|'long'.
D.roster = [
  {
    id: 'vellacourt', first: 'Mara', last: 'Vellacourt', code: 'VEL', nation: 'ALD', gender: 'W',
    style: 'bigServer', styleLabel: 'Big server', hand: 'R', backhand: 'two', height: 1.86, age: 24, rank: 3, titles: 9, turnedPro: 2019,
    kit: { shirt: c.shallow, lower: 'skirt', lowerColor: c.white, trim: c.navy, shoes: c.white, band: c.navy, headwear: 'visor', headColor: c.white },
    skin: c.skin2, hair: { color: c.woodDark, style: 'ponytail' },
    serve: { bounces: 2, tossHeight: 0.85, quirk: 'two quick bounces, a glance at the T', flatKmh: 196, kick: 0.25 },
    ratings: { serve: 94, return: 68, forehand: 84, backhand: 76, volley: 72, movement: 70, consistency: 66, power: 91, spin: 66, touch: 58, net: 60, mental: 77, stamina: 78 },
    tactics: { aggression: 0.75, netRush: 0.22, dropShot: 0.06, lob: 0.04, slice: 0.12 },
    signature: 'The Haven Hammer — flat first serve down the T',
    bio: 'Grew up hitting against the sea wall at Aldmere harbour. Leads the tour in aces two years running.'
  },
  {
    id: 'tamsin', first: 'Juno', last: 'Tamsin', code: 'TAM', nation: 'TMI', gender: 'W',
    style: 'counterpuncher', styleLabel: 'Counterpuncher', hand: 'R', backhand: 'two', height: 1.68, age: 27, rank: 5, titles: 6, turnedPro: 2016,
    kit: { shirt: c.coral, lower: 'skirt', lowerColor: c.navy, trim: c.white, shoes: c.coral, band: c.white, headwear: 'none', headColor: c.white },
    skin: c.skin4, hair: { color: c.ink, style: 'bun' },
    serve: { bounces: 5, tossHeight: 0.7, quirk: 'five bounces, then a tug of the skirt pocket', flatKmh: 168, kick: 0.45 },
    ratings: { serve: 66, return: 92, forehand: 78, backhand: 86, volley: 62, movement: 95, consistency: 94, power: 62, spin: 74, touch: 70, net: 40, mental: 88, stamina: 95 },
    tactics: { aggression: 0.32, netRush: 0.08, dropShot: 0.08, lob: 0.14, slice: 0.18 },
    signature: 'Retrieves everything; the passing shot on the run',
    bio: 'The Tamsen Isles\' first top-ten player. Once played a 61-shot rally in a junior final.'
  },
  {
    id: 'brennick', first: 'Sasha', last: 'Brennick', code: 'BRE', nation: 'COR', gender: 'W',
    style: 'shotMaker', styleLabel: 'Shot-maker', hand: 'L', backhand: 'one', height: 1.75, age: 22, rank: 8, titles: 3, turnedPro: 2021,
    kit: { shirt: c.lilac, lower: 'dress', lowerColor: c.lilac, trim: c.plum, shoes: c.white, band: c.plum, headwear: 'band', headColor: c.plum },
    skin: c.skin1, hair: { color: c.gold, style: 'long' },
    serve: { bounces: 3, tossHeight: 0.8, quirk: 'three bounces and a spin of the racket', flatKmh: 180, kick: 0.35 },
    ratings: { serve: 78, return: 76, forehand: 90, backhand: 84, volley: 76, movement: 78, consistency: 62, power: 84, spin: 82, touch: 90, net: 55, mental: 66, stamina: 74 },
    tactics: { aggression: 0.66, netRush: 0.18, dropShot: 0.16, lob: 0.07, slice: 0.2 },
    signature: 'Lefty one-hander; the inside-out forehand and the disguised drop',
    bio: 'Corvany\'s left-handed artist. Equally likely to hit a 40-metre winner or a 4-metre drop shot.'
  },
  {
    id: 'kask', first: 'Teodor', last: 'Kask', code: 'KAS', nation: 'KES', gender: 'M',
    style: 'clayGrinder', styleLabel: 'Clay grinder', hand: 'R', backhand: 'two', height: 1.85, age: 29, rank: 6, titles: 12, turnedPro: 2014,
    kit: { shirt: c.orange, lower: 'shorts', lowerColor: c.slate4, trim: c.slate4, shoes: c.slate3, band: c.orange, headwear: 'band', headColor: c.slate4 },
    skin: c.skin2, hair: { color: c.wood3, style: 'curly' },
    serve: { bounces: 7, tossHeight: 0.75, quirk: 'seven bounces, wipes the brow, tugs the sleeve', flatKmh: 198, kick: 0.6 },
    ratings: { serve: 74, return: 84, forehand: 90, backhand: 80, volley: 60, movement: 88, consistency: 92, power: 80, spin: 96, touch: 64, net: 35, mental: 86, stamina: 98 },
    tactics: { aggression: 0.45, netRush: 0.08, dropShot: 0.1, lob: 0.08, slice: 0.1 },
    signature: 'Heavy topspin forehand that leaps off the clay',
    bio: 'Twelve titles, ten of them on clay. Practises in the dunes of Kesterland to build his legs.'
  },
  {
    id: 'moncrieff', first: 'Rafe', last: 'Moncrieff', code: 'MON', nation: 'NOV', gender: 'M',
    style: 'serveVolley', styleLabel: 'Serve-and-volleyer', hand: 'R', backhand: 'one', height: 1.93, age: 31, rank: 11, titles: 8, turnedPro: 2013,
    kit: { shirt: c.white, lower: 'shorts', lowerColor: c.white, trim: c.green3, shoes: c.white, band: c.green3, headwear: 'cap', headColor: c.white },
    skin: c.skin1, hair: { color: c.sand, style: 'short' },
    serve: { bounces: 1, tossHeight: 0.95, quirk: 'one bounce, rocks back, goes', flatKmh: 214, kick: 0.4 },
    ratings: { serve: 92, return: 62, forehand: 76, backhand: 72, volley: 94, movement: 72, consistency: 64, power: 86, spin: 62, touch: 86, net: 96, mental: 74, stamina: 70 },
    tactics: { aggression: 0.7, netRush: 0.78, dropShot: 0.06, lob: 0.03, slice: 0.32 },
    signature: 'Serves, charges, and closes out with a stab volley',
    bio: 'A throwback from Norvale\'s grass clubs. Has never met a net he did not want to rush.'
  },
  {
    id: 'halloran', first: 'Nico', last: 'Halloran', code: 'HAL', nation: 'BRI', gender: 'M',
    style: 'allCourt', styleLabel: 'All-courter', hand: 'L', backhand: 'two', height: 1.88, age: 25, rank: 2, titles: 15, turnedPro: 2018,
    kit: { shirt: c.blue, lower: 'shorts', lowerColor: c.navy, trim: c.white, shoes: c.navy, band: c.white, headwear: 'none', headColor: c.white },
    skin: c.skin3, hair: { color: c.ink, style: 'buzz' },
    serve: { bounces: 4, tossHeight: 0.8, quirk: 'four bounces, a look up at the lighthouse clock', flatKmh: 205, kick: 0.45 },
    ratings: { serve: 86, return: 84, forehand: 88, backhand: 86, volley: 82, movement: 86, consistency: 82, power: 84, spin: 80, touch: 78, net: 64, mental: 84, stamina: 86 },
    tactics: { aggression: 0.56, netRush: 0.3, dropShot: 0.08, lob: 0.06, slice: 0.16 },
    signature: 'Left-handed slice serve out wide, then anything',
    bio: 'World No. 2 from Brisca. Equally at home at the baseline or the net; the complete package.'
  }
];
D.byId = {};
D.roster.forEach(function (p) { D.byId[p.id] = p; });
D.player = function (id) { return D.byId[id] || D.roster[0]; };
D.fullName = function (p) { return p.first + ' ' + p.last; };
D.title = function (p) { return p.gender === 'W' ? 'Ms.' : 'Mr.'; };

// Officials, presenters, media (all invented)
D.staff = {
  umpire: { first: 'Ada', last: 'Renwick', title: 'Ms.' },
  announcer: { first: 'Cal', last: 'Brightman' },
  pbp: { first: 'Gil', last: 'Farrow', role: 'Play-by-play' },
  color: { first: 'Petra', last: 'Lund', role: 'Analyst' },
  director: { first: 'Harriet', last: 'Coombe', role: 'Tournament Director' },
  sponsorRep: { first: 'Oren', last: 'Pike', role: 'Chief Executive, Gullwing Timepieces' }
};

// Sponsors & brands. role is informative; color/ink pairs are palette hexes for signage.
D.sponsors = [
  { id: 'gullwing', name: 'Gullwing', tag: 'Timepieces', role: 'Official timekeeper', color: c.navy, ink: c.gold },
  { id: 'saltrise', name: 'Saltrise', tag: 'Mineral Water', role: 'Official water', color: c.skyLight, ink: c.seaDeep },
  { id: 'tidewell', name: 'Tidewell', tag: 'Assurance', role: 'Presenting partner', color: c.teal, ink: c.white },
  { id: 'corvanne', name: 'Corvanne', tag: 'Motors', role: 'Official car', color: c.slate4, ink: c.silver },
  { id: 'kittiwake', name: 'Kittiwake Air', tag: 'Airline', role: 'Official airline', color: c.white, ink: c.red },
  { id: 'ospra', name: 'Ospra', tag: 'Sportswear', role: 'Official outfitter', color: c.purple2, ink: c.lime },
  { id: 'pellow', name: 'Pellow', tag: 'Racquets', role: 'Official racquet', color: c.crimson, ink: c.white },
  { id: 'halyard', name: 'Halyard', tag: 'Telecom', role: 'Connectivity partner', color: c.amber, ink: c.ink },
  { id: 'mizzen', name: 'Mizzen', tag: 'Coffee', role: 'Official coffee', color: c.woodDark, ink: c.woodLight },
  { id: 'puffin', name: 'Puffin Pro', tag: 'Balls', role: 'Official ball', color: c.ball, ink: c.ink }
];
D.sponsor = function (id) { for (var i = 0; i < D.sponsors.length; i++) if (D.sponsors[i].id === id) return D.sponsors[i]; return D.sponsors[0]; };
D.brands = { review: 'TrueLine', lineCalling: 'TrueLine Live', speedGun: 'Gullwing Speed', ferry: 'MV Gannet', clubhouse: 'The Chalk House', terrace: 'The Bluff', lighthouse: 'Saltcliff Light' };
D.stalls = [
  { name: 'Crab Shack', color: c.red }, { name: 'Strawberry Barrow', color: c.coral },
  { name: 'Chips & Gulls', color: c.amber }, { name: 'Mizzen Coffee', color: c.woodDark },
  { name: 'Saltrise Bar', color: c.skyLight }, { name: 'Whippy Whale Ices', color: c.lilac }
];

// Surfaces (display only — physics lives in SC.ball). ids: grass, clay, hard, carpet
D.surfaces = {
  grass:  { id: 'grass', label: 'Grass', pace: 'Fast', indoor: false, inner: c.grass, innerAlt: c.grassLight, outer: c.green3, line: c.white, worn: c.sand },
  clay:   { id: 'clay', label: 'Red Clay', pace: 'Slow', indoor: false, inner: c.clay, innerAlt: c.clayLight, outer: c.clayDark, line: c.white, worn: c.clayDark },
  hard:   { id: 'hard', label: 'Acrylic Hard', pace: 'Medium', indoor: false, inner: c.sea, innerAlt: c.blue, outer: c.jade, line: c.white, worn: c.seaDeep },
  carpet: { id: 'carpet', label: 'Indoor Carpet', pace: 'Fast', indoor: true, inner: c.purple2, innerAlt: c.purple, outer: c.navy, line: c.white, worn: c.plum }
};
D.surfaceIds = ['grass', 'clay', 'hard', 'carpet'];

D.formats = {
  fast4:  { id: 'fast4', label: 'Fast4 set' },
  oneset: { id: 'oneset', label: 'One set' },
  bo3:    { id: 'bo3', label: 'Best of 3' },
  bo3mtb: { id: 'bo3mtb', label: 'Best of 3, match tie-break' }
};
D.formatIds = ['fast4', 'oneset', 'bo3', 'bo3mtb'];
D.todIds = ['morning', 'golden', 'night'];
D.todLabels = { morning: 'Morning', golden: 'Golden hour', night: 'Night' };
D.weatherIds = ['clear', 'breezy', 'showers'];
D.weatherLabels = { clear: 'Clear', breezy: 'Breezy', showers: 'Showers' };
D.cameraIds = ['broadcast', 'baseline', 'overhead', 'club', 'free'];
D.cameraLabels = { broadcast: 'Broadcast', baseline: 'Baseline', overhead: 'Overhead', club: 'Whole club', free: 'Free' };
