#!/usr/bin/env node
// tools/sim.js — node equivalent of ?sim=N: N complete best-of-3 matches per surface, full speed,
// stats per surface vs the tour targets. Usage: node tools/sim.js [N=40] [--seed=x] [--format=bo3] [--surface=clay]
// Exit code 1 if any target fails (useful in CI); --nofail to always exit 0.
'use strict';
const fs = require('fs');
const path = require('path');
const { makeContext } = require('./headless-env');
const args = process.argv.slice(2);
const n = parseInt(args.find(a => /^\d+$/.test(a)) || '40', 10);
const opt = k => { const a = args.find(x => x.startsWith('--' + k + '=')); return a ? a.split('=')[1] : null; };
const bundle = fs.readFileSync(path.join(__dirname, '..', 'dist/bundle.js'), 'utf8');
const env = makeContext({ three: false, dom: false, boot: { sim: n, sync: true, seed: opt('seed') || 'calibration' } });
// Don't auto-run inside boot: load, then call runSim with options
env.ctx.SC.bootConfig.sim = 0; env.ctx.SC.bootConfig.headless = 1;
const t0 = Date.now();
env.run(bundle, 'bundle.js');
env.run('SC.main.boot();', 'boot');
const surfaces = opt('surface') ? [opt('surface')] : undefined;
const res = env.run('SC.main.runSim(' + n + ', { sync: true, format: ' + JSON.stringify(opt('format') || 'bo3') + (surfaces ? ', surfaces: ' + JSON.stringify(surfaces) : '') + ' })', 'sim');
console.log(res.text);
if (env.errors.length) { console.log('\nconsole.error x' + env.errors.length + ':\n' + env.errors.slice(0, 8).join('\n---\n')); }
if (env.warns.length) console.log('\nconsole.warn x' + env.warns.length + ' (first: ' + env.warns[0].slice(0, 200) + ')');
console.log('wall ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
if ((!res.pass || env.errors.length) && !args.includes('--nofail')) process.exit(1);
