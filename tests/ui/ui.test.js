#!/usr/bin/env node
// tests/ui/ui.test.js — boots the bundle in the fake DOM and drives src/ui.js through every
// event it handles, every stats tab, the keyboard and the advise/aim/challenge flow.
// Run after a build:  npm run -s build && node tests/ui/ui.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('../../tools/headless-env');

const env = makeContext({ three: true, dom: true, boot: { smoke: 1, seed: 'ui-test' } });
env.run(fs.readFileSync(path.join(__dirname, '../../dist/bundle.js'), 'utf8'), 'bundle.js');
env.run('SC.main.boot();', 'boot');
const SC = env.ctx.SC;
let fails = 0;
function ok(cond, msg) { if (!cond) { fails++; console.log('FAIL: ' + msg); } }
const frames = (n, dt) => { for (let i = 0; i < n; i++) SC.main.frame(dt || 1 / 30); };

ok(SC.ui && typeof SC.ui.toast === 'function', 'SC.ui.toast exists');
const D = SC.ui.debug;
ok(D && D.dom.bug && D.dom.drawer, 'score bug and drawer built');

const said = [];
SC.bus.on('commentary', (e) => said.push(e));
const emitted = {};
['ui:newMatch', 'ui:skip', 'ui:challenge'].forEach((n) => SC.bus.on(n, (e) => { emitted[n] = e; }));

// open the drawer and every section, visit every stats tab
SC.ui.setDrawer(true);
Object.keys(D.dom.sec).forEach((k) => { D.dom.sec[k].open = true; });
['table', 'speed', 'momentum', 'heat', 'players'].forEach((t) => { D.st.statsTab = t; D.st.dirty.stats = D.st.dirty.board = D.st.dirty.momentum = D.st.dirty.heat = D.st.dirty.card = true; frames(4); });

// play some points at 8x
SC.settings.set('speed', 8);
frames(1500);
ok(SC.state.match && SC.state.match.pointIndex > 5, 'points were played');
ok(said.length > 0, 'commentary was emitted (' + said.length + ')');
ok(said.every((c) => (c.voice === 'pbp' || c.voice === 'color') && typeof c.text === 'string' && !/\{\w+\}/.test(c.text)), 'commentary payloads valid');

// replay events must not feed commentary
const before = D.queue.length;
SC.bus.emit('point:end', { replay: true, result: { winner: 0, ace: true }, context: {}, score: SC.state.match.score });
ok(D.queue.length === before, 'replay point:end ignored');

// flashes, captions, announcements, speed gun, rain, violation, challenge flow
['ACE', 'BREAK POINT', 'SET POINT', 'MATCH POINT', 'TIE-BREAK', 'BREAK', 'CHALLENGE', 'DOUBLE FAULT'].forEach((t, i) => SC.bus.emit('flash', { text: t, slot: i % 2, tone: ['gold', 'red', 'blue', 'white'][i % 4] }));
SC.bus.emit('caption', { who: 'announcer', text: 'Ladies and gentlemen...', dur: 3 });
SC.bus.emit('caption', { who: 'player1', text: 'Thank you Saltcliff!', dur: 3 });
SC.bus.emit('announce', { who: 'umpire', kind: 'score', text: 'Fifteen-love.' });
SC.bus.emit('serve:struck', { slot: 0, kind: 'flat', speedKmh: 207.4, target: 'T', serveNumber: 1 });
SC.bus.emit('rain:delay', { state: 'start', elapsed: 0 });
frames(30);
SC.bus.emit('rain:delay', { state: 'end', elapsed: 95 });
SC.bus.emit('violation', { slot: 1, kind: 'time', offence: 'time', penalty: 'warning' });
SC.bus.emit('ball:net', { cord: true, over: true, pos: { x: 0, y: 0.9, z: 0 }, speed: 10 });
SC.bus.emit('tiebreak:start', { target: 7, matchTiebreak: false });
SC.ui.toast('Hello', 'gold');
frames(60);

// advise slot 0: aim by clicking the opponent's half, cleared by that slot's next hit
SC.settings.set('adviseSide', 0);
const end0 = SC.scoring.endOf(SC.state.match.score, 0);
let aimed = null;
const origSetAim = SC.rally.setAim;
SC.rally.setAim = (slot, pt) => { aimed = pt; origSetAim(slot, pt); };
SC.bus.emit('cam:click', { clientX: 10, clientY: 10, ground: { x: 2, z: -end0 * 9 } });
ok(aimed && aimed.x === 2, 'aim sent to rally on a click in the opponent half');
SC.bus.emit('ball:hit', { slot: 0, stroke: 'fh', kind: 'ground', speed: 20, spin: { top: 0, side: 0 }, pos: { x: 0, y: 1, z: 0 }, shotIndex: 3 });
ok(aimed === null && D.st.aim === null, 'aim cleared after the advised slot hits');
aimed = 'untouched';
SC.bus.emit('cam:click', { clientX: 10, clientY: 10, ground: { x: 2, z: end0 * 9 } });
ok(aimed === 'untouched', 'click on own half ignored');
SC.rally.setAim = origSetAim;

SC.settings.set('paused', true);    // keep the director from closing the window
SC.bus.emit('challenge:open', { slot: 0, call: 'out', until: SC.clock.time + 5 });
frames(3);
ok(SC.ui.handleKey({ key: 'c', target: { tagName: 'CANVAS' }, preventDefault() {} }), 'C key handled');
ok(emitted['ui:challenge'] && emitted['ui:challenge'].slot === 0, 'ui:challenge emitted for the advised slot');
SC.bus.emit('challenge:request', { slot: 0, byUser: true });
SC.bus.emit('challenge:result', { slot: 0, overturned: true, called: 'out', truth: 'in', margin: 0.004, mark: { x: 1, z: 2 }, remaining: 3, outcome: 'replay' });
frames(10);
SC.settings.set('paused', false);

// keyboard
const k = (key, tag) => SC.ui.handleKey({ key, target: { tagName: tag || 'CANVAS' }, preventDefault() {} });
const sp = SC.settings.get('speed');
k('-'); ok(SC.settings.get('speed') === 4 && sp === 8, 'minus lowers speed');
k('+'); ok(SC.settings.get('speed') === 8, 'plus raises speed');
k(' '); ok(SC.settings.get('paused') === true, 'space pauses');
ok(k(' ', 'INPUT') === false && SC.settings.get('paused') === true, 'space ignored in inputs');
k(' '); ok(SC.settings.get('paused') === false, 'space resumes');
k('3'); ok(SC.cam.mode === 'overhead', '3 selects overhead camera');
const open = SC.ui.isDrawerOpen(); k('h'); ok(SC.ui.isDrawerOpen() === !open, 'H toggles the drawer'); k('h');

// a full match to the end (match:end, set:won commentary) then a new match from the UI
let ended = 0; SC.bus.on('match:end', () => ended++);
let guard = 0;
while (!ended && guard++ < 20000) SC.main.frame(1 / 30);
ok(ended > 0, 'match finished');
frames(40);
ok(said.some((c) => /title|champion|Saltcliff Open!|takes the title/i.test(c.text)), 'match end commentary');
['table', 'speed', 'momentum', 'heat', 'players'].forEach((t) => { D.st.statsTab = t; D.st.dirty.stats = D.st.dirty.board = D.st.dirty.momentum = D.st.dirty.heat = D.st.dirty.card = true; frames(4); });
SC.bus.emit('match:new', { match: SC.director.createMatch({ format: 'bo3mtb' }) });
frames(20);

if (env.errors.length) { fails++; console.log('console.error:\n' + env.errors.slice(0, 5).join('\n---\n')); }
if (Object.keys(SC.main.errors).length) { fails++; console.log('module update errors: ' + JSON.stringify(SC.main.errors)); }
console.log('commentary sample:\n  ' + said.slice(0, 8).map((c) => c.voice + ': ' + c.text).join('\n  '));
console.log(fails ? 'UI TEST FAIL (' + fails + ')' : 'UI TEST PASS (' + said.length + ' commentary lines)');
process.exit(fails ? 1 : 0);
