# Saltcliff Open — Architecture

A real-time 3D pixel-art diorama of a tennis final, shipped as ONE self-contained HTML page.
three.js **r128** (cdnjs) is the only external resource. No web fonts, images, audio files,
`localStorage`, `eval`, `alert`/`prompt`/`confirm`, network calls or `Math.random`.

This document is the contract every module is built against. When code and this document
disagree, fix the code (or bring the change back to the foundation owner).

---

## 1. Build, files, tools

```
src/core/*.js        foundation (render, camera, cutaway, lighting, layout, walk grid, rig, rng, bus,
                     scoring, stats, replay, state/settings, palette, font, geo, data, main)
src/<module>.js      the ten feature modules (one file each, see §3)
src/stubs/<m>.js     minimal stand-ins; the build uses src/<m>.js when it exists, else the stub
src/index.template.html   page shell (stage div, boot text, script slots)
build.manifest.json  load order
tools/build.js       -> dist/index.html (three.js from cdnjs), dist/saltcliff-offline.html (three.js
                        inlined), dist/bundle.js
tools/lint.js        project rules (§12)
tools/sim.js         node twin of ?sim=N: N matches per surface at full speed, stats vs targets
tools/smoke.js       boots the whole page in node (three.js + fake DOM, no WebGL), plays matches at 8x
                     across surfaces/time/weather/cameras; fails on any console.error or stall
```

`npm run build | lint | sim -- 40 | smoke | check`. `sim`/`smoke` are wrapped in `flock` so only
one heavy node process runs at a time on this machine.

Every source file is wrapped by the build as
`;(function (SC, THREE) {'use strict'; <file> })(window.SC, window.THREE);`
so top-level `var/let/const/function` are file-local. Write plain ES2017 (no modules, no imports).
**Load-time code must not touch `THREE`, `document` or `window`** (definitions only); do that work in
`init()`/`initVisual()`. This lets the bundle load in node for the sim and lint.

## 2. Units, axes, conventions

* 1 unit = 1 metre; time in seconds; speeds in m/s (UI shows km/h); spin in rad/s.
* Right-handed, **+Y up**. Origin = centre of the net at court level.
* **Court long axis = Z.** North = −Z, South = +Z (the sea and the open end of the horseshoe).
  East = +X, West = −X. Court surface at y = 0.
* End sign: −1 = north end (z < 0), +1 = south end. `SC.scoring.endOf(score, slot)`.
* Yaw: rotation about +Y; yaw 0 faces +Z, positive yaw turns toward +X (THREE's `rotation.y`).
  forward = (sin yaw, 0, cos yaw). `SC.util.yawTo(from, to)`, `SC.util.rotYaw(localOffset, yaw)`.
* Character local frame: +Z forward, +Y up, **+X = the character's LEFT** (right hand is at −X).
* Plain vectors `{x, y, z}` everywhere outside THREE objects (headless code never uses THREE).
* Colours: hex numbers or `SC.palette.c.<name>`. The post pass snaps everything to the 64-colour
  palette, so build with palette colours to keep intent.
* Player slots: `0` = player A (`settings.playerA`), `1` = player B. Slots never swap; ends do.

## 3. Modules, files and the namespace each may write

Exactly one global exists: `window.SC`. A file may assign only its own namespace(s)
(`SC.<name> = ...` happens through `SC.module(name, opts)`), and may mutate only its own objects,
except the shared writes in the last table.

| module | file | namespace | headless | update order |
|---|---|---|---|---|
| namespace, util, config, clock | core/ns.js | `SC.version` `SC.modules` `SC.module` `SC.util` `SC.config` `SC.clock` | yes | – |
| rng | core/rng.js | `SC.rng` | yes | – |
| bus | core/bus.js | `SC.bus` | yes | – |
| palette | core/palette.js | `SC.palette` | yes | – |
| data | core/data.js | `SC.data` | yes | – |
| layout | core/layout.js | `SC.layout` | yes | – |
| walk grid | core/walk.js | `SC.walk` | yes | – |
| rig | core/rig.js | `SC.rig` | yes | – |
| scoring | core/scoring.js | `SC.scoring` | yes | – |
| state + settings | core/state.js | `SC.state` `SC.settings` | yes | – |
| stats | core/stats.js | `SC.stats` | yes | – |
| replay | core/replay.js | `SC.replay` | no | 25 |
| font | core/font.js | `SC.font` | yes | – |
| geo | core/geo.js | `SC.geo` | no | – |
| render | core/render.js | `SC.render` | no | 100 (draw) |
| camera | core/camera.js | `SC.cam` | no | 90 |
| cutaway | core/cutaway.js | `SC.cutaway` | no | 94 |
| lighting | core/lighting.js | `SC.lighting` | no | 92 |
| main | core/main.js | `SC.main` | yes | – |
| **strokes** (stroke & serve kinematics) | strokes.js | `SC.strokes` | yes | 55 |
| **ball** (physics, line calls, trail, TrueLine) | ball.js | `SC.ball` | yes | 40 |
| **weather** (wind, rain, covers, effects) | weather.js | `SC.weather` | yes | 30 |
| **rally** (point / rally AI) | rally.js | `SC.rally` | yes | 20 |
| **director** (match director, scheduler) | director.js | `SC.director` | yes | 10 |
| **court** (court, net, signage) | court.js | `SC.court` | no | 60 |
| **venue** (cliff, sea, buildings, stands, LED board…) | venue.js | `SC.venue` | no | 62 |
| **people** (rigs, animation, everyone) | people.js | `SC.people` | no | 50 |
| **audio** | audio.js | `SC.audio` | no | 70 |
| **ui** (drawer, score bug, stats, commentary) | ui.js | `SC.ui` | no | 80 |

Shared writes (the only cross-namespace assignments allowed; lint enforces the top level):

| field | writer |
|---|---|
| `SC.state.match` (and fields of the Match object) | director |
| `SC.state.live.players[i].*`, `SC.state.live.point.*` | rally while `driver === 'rally'`; people while `driver === 'people'`; director sets `driver` |
| `SC.state.live.ball.*` | rally (through `SC.ball` physics) — director may hide it between phases |
| `SC.state.view` | replay |
| `SC.cutaway.roofClosed` | venue |
| `SC.settings` values | anyone via `SC.settings.set(key, value)` (mostly ui) |

### Module lifecycle

`SC.module(name, {headless, order})` returns the namespace object; fill in:

* `init()` — called once at boot for every module in load order. In sim mode only modules flagged
  `headless: true` are initialised, and their `init` must not touch THREE/DOM. Non-headless modules
  can build scenery here: `SC.render.scene` and `SC.cam.camera` already exist.
* `initVisual()` — visual mode only, after every `init()`. Renderer, canvas and input are ready.
* `update(dt, info)` — visual mode, every frame, in `order`. `dt` = simulation seconds (real × speed;
  0 when paused or during a replay). `info = {realDt, simDt, t (sim time), rt (real time), replay, frame}`.
  Ambient motion that should continue while paused (sea, flags, idle crowd) may use `info.realDt`.

Errors in an `update` are caught by `SC.main`, logged once per module, and the frame continues.
A failing bus handler is logged once and does not stop the emitter.

## 4. Foundation APIs (summary — read the source headers for details)

* `SC.util` — clamp, lerp, damp, dampAngle, wrapAngle, ease, v3 helpers, `yawTo`, `rotYaw`, `forward`,
  `kmh`, `fmtClock`, `ordinal`, `task(name)`/`doneTask()` (**Task** = `{done, cancelled, result, finish(r), cancel()}`,
  the unit of waiting shared by people/weather/director).
* `SC.config` — URL/boot parameters: `?sim=N` or `#sim-N`, `seed`, `surface`, `tod`, `weather`, `format`,
  `speed`, `pixel`, `p1`, `p2`, `cam`, `fast` (skip intro + ceremony), `noad`, `debug`. Hash tokens use
  `#key-value` (e.g. `#sim-20`, `#surface-clay`) because artifact links only carry a plain hash.
* `SC.rng` — `create(seed)` → R {next, float, int, chance, sign, pick, weighted, normal, shuffle, fork};
  `stream(name)` (cached, derived from the master seed). Match logic uses the match's own R
  (`match.rng`, `fork('p'+pointIndex)` per point) so a seed replays the same match.
* `SC.bus` — `on(name, fn) → off`, `once`, `off`, `emit(name, payload)`; `'*'` gets `(name, payload)`.
  Only names in `SC.bus.EVENTS` (§6).
* `SC.settings` — `get(k)`, `set(k, v)` (emits `setting:changed`), `values`, `advice(slot)`,
  `setAdvice(slot, key, value)`. Keys: `format noAd playerA playerB surface tod weather speed paused
  autoplay skipIntro skipCeremony pixelSize dither outlines palette sound volume camMode follow
  adviseSide advice showFps`.
* `SC.layout` — all coordinates (§5). `SC.walk` — walk grid (§5.3). `SC.rig` — skeleton (§8).
* `SC.geo` — `builder()` (merged vertex-coloured voxel meshes: `box(cx,y0,cz,w,h,d,color,{ry,top,faces,bottom})`,
  `boxMinMax`, `flat`, `panel`, `cyl`, `gable`, `merge`, `mesh({material,cast,receive})`), material caches
  `vc()`, `mat(color,opts)`, `phong(color)` (per-pixel lit; use for big floors under floodlights),
  `basic(color,opts)`, `canvasTex(w,h,draw)` → `{tex, canvas, ctx, redraw()}` (nearest filtered),
  `texPanel(texObj,w,h,opts)`, `add(obj)`.
* `SC.font` — 5×7 pixel font for canvas textures: `draw(ctx, text, x, y, {scale,color,align,shadow})`, `width()`.
* `SC.render` — `scene`, `renderer`, `canvas`, `add(obj)`, `lowW/lowH/viewW/viewH/scale`,
  `texelWorld(zoom)`, `stats {calls, tris}`, `setSky(top, bottom)` (lighting owns it).
* `SC.cam` — `camera` (THREE.OrthographicCamera), `mode`, `setMode(m)`, `rotate(±1)`, `reset()`,
  `setFollow(bool)`, `cinematic({target,yaw,elev,zoom})`, `endCinematic()`, `shake(a)`,
  `screenToGround(clientX, clientY, y)`, `project({x,y,z}) → {x,y,visible}` (CSS px), `viewDir()`,
  `target`, `yaw`, `elev`, `zoom`. Emits `cam:click` for clicks that are not drags.
* `SC.cutaway` — `attach(object3D, sectionId)`, `fadeOf(id)`, `roofClosed`, `enabled`.
  Do not toggle `.visible` on an object you attached (cutaway owns it) — toggle a child instead.
* `SC.lighting` — `mode`, `set(mode)`, `current` (blended preset: sky/sea/foam colours…), `night` 0..1,
  `flood` 0..1, `sunDir`, `overcast`, `setOvercast(v)` (weather), `towers[]`.
* `SC.scoring` — pure: `create(format, {noAd, firstServer, north})`, `award(score, slot) → info`,
  `side(score)`, `endOf(score, slot)`, `context(score)`, `pressure(score)`, `display(score)`,
  `setLine(score)`, `callText(score, info, surnames)`, `preview`, `clone`, `FORMATS`.
* `SC.stats` — `current`, `history`, `serveBoard`, `derive(ms)`, `aggregate(list)`, `meanRally(ms)`.
* `SC.replay` — `available()`, `play(speed)`, `stop()`, `active`, `last`. R key plays the last point.
* `SC.main` — `boot()`, `frame(realDt)`, `fps`, `frameMs`, `runSim(n, opts)`, `simResult`, `TARGETS`.

## 5. World layout

### 5.1 Court (ITF, singles matches)
`SC.layout.COURT`: baseline |z| = 11.885, singles sideline |x| = 4.115, doubles |x| = 5.485,
service line |z| = 6.40, line width 0.05 (baseline 0.10), all lines lie inside the court.
Net: 0.914 m at the centre strap, 1.07 m at the singles sticks (|x| = 5.029), posts at |x| = 6.40;
`SC.layout.netHeight(x)`. Playing surface incl. run-off: |x| ≤ 9.2, |z| ≤ 18.3.
`serviceBox(receiverEnd, side)` (deuce box is on the receiver's right; `netSide` marks the open edge),
`serveSpot(serverEnd, side)`, `receiveSpot(receiverEnd, side, depth)`, `netYaw(end)`, `singles`.

### 5.2 Club (plateau y = 0, beach y = −20, sea y = −22, plinth bottom y = −40)
| thing | where |
|---|---|
| voxel base footprint | x −96..96, z −80..96 (`WORLD`) |
| plateau (land at y 0) | `PLATEAU` rects; chalk cliff south face z 50→56 (`CLIFF_SOUTH`); headland x 54..82 z 30..62 |
| beach / boardwalk / pier | `BEACH` z 56..76; `BOARDWALK` x −58..44 z 62..66 (y −19.4); `PIER` x 38..42 z 66..92 |
| ferry | berth (46.5, −22, 86), arrives from x = 140 (`FERRY`) |
| cliff stair | `STAIR` x 8..36 on the cliff face, z 50..56, rising eastward from −19.6 to 0 |
| food stalls | `STALLS` (6, on the beach north of the boardwalk) — names in `SC.data.stalls` |
| beach practice court | `PRACTICE` centre (−76, −20, 66), 16×8, long axis X |
| clubhouse "The Chalk House" | `CLUBHOUSE` x −62..−38, z −22..−2, 2 floors × 4 m, balcony on the east face at y 4 |
| players' tunnel | `TUNNEL` from the clubhouse door (−38.5, −14) under the west stand to the mouth (−9.6, 0, −14) |
| lighthouse + clock | `LIGHTHOUSE` (66, 0, 46), r 3.4, h 26, clock faces at y 18 |
| LED board | `LED_BOARD` centre (0, −35), 22 wide, y 9..20, faces +Z |
| media tent | `MEDIA_TENT` x 28..44, z −46..−34 |
| terrace "The Bluff" | `TERRACE` x −20..20, z 21..46 (standing fans at the open end) |
| floodlight towers | `FLOOD_TOWERS` (±26, −34), (±26, 24), height 30 (built by lighting) |
| retractable roof | `ROOF` x ±22.4, z −31.8..20.5, y 15.5 — closed when the surface is Indoor Carpet |
| umpire chair | `UMPIRE` (−7.6, 0), seat y 2.3, faces +X; `BENCHES[slot]` (−7.7, ∓2.6) |
| ball kids | `BALLKIDS` (2 at the net posts, 4 at the back corners); `LINESTAFF` (4 seated review officials) |
| covers | `COVERS` x ±6.6, z ±13.6, rolled at z 16.8; ground staff home `GROUNDSTAFF_HOME` |
| ceremony | `CEREMONY.stage` (0, 8.5) facing +Z, trophy table (2.2, 7.2); coin toss `COIN_TOSS` (−1.2, 0) |
| speed boards | `SPEED_BOARDS` behind each baseline corner |

**Stands (horseshoe open to the south).** `SC.layout.SECTIONS` = W-N, W-S, E-N, E-S (straight,
inner edge |x| = 10.5), N (inner edge z = −19.9, x −9..9), NW and NE (quarter arcs centred on
(∓9, −18.4), inner radius 1.5). `STAND`: 14 rows, row depth 0.85, rise 0.5, front wall
`baseY` 1.2, so `stepY(r) = 1.2 + 0.5 r`; back wall 11.9 m behind the inner edge. Seats every 0.62 m
with an aisle gap every 12th slot: `SC.layout.seats()` → `[{x, y, z, yaw, section, row, i}]`
(≈ 2,300 seats, y = seat surface). Venue builds the stands from these same numbers; people seats the
crowd from `seats()`. `ENTRANCES[section]` are the doors at ground level behind each section.
`CUT_SECTIONS` lists cut-away ids: each section id, `<id>:roof` (stand roof) and `ROOF`.

### 5.3 Walk grid (`SC.walk`)
1 m cells over the base. `grid {x0, z0, w, h, height: Float32Array, zone: Uint8Array}`.
Zones: 0 blocked, 1 plaza, 2 beach, 3 boardwalk, 4 pier, 5 stair, 6 court, 7 tunnel, 8 terrace,
9 entrance, 10 practice court. Court/tunnel cells need `{allowCourt: true}` (players/staff only).
`path(from, to, opts) → [{x,y,z}]|null` (8-connected A*, max step 0.9 m, string-pulled),
`heightAt(x,z)`, `zoneAt`, `walkable`, `randomIn(zone, rng)`, `ANCHORS` (pier end, stair, tunnel…).
Fans' route: pier end → pier → boardwalk → stair bottom (7, 57) → stair → plaza → section entrance.

### 5.4 Cameras
Orthographic. `yaw` 0 = camera south of the target looking north, 45 = from the south-east;
`elev` degrees; `zoom` = visible world height (m). Presets `SC.layout.CAMERA_PRESETS`:
broadcast (behind the south baseline, elev 23), baseline (elev 9), overhead (89.4), club (whole
diorama), free (the default dimetric 30°/45° diorama view = Reset view). Q/E rotate 90°, wheel zooms,
left-drag orbits, right-drag pans, F toggles follow (tracks the ball / players), R replays.

## 6. Events (`SC.bus.EVENTS` is canonical)

Payload objects are never mutated by listeners. Events re-emitted by a replay carry `replay: true`
— anything that keeps score, stats or commentary must ignore them.

| event | emitter | payload |
|---|---|---|
| `boot:ready` | main | `{}` |
| `setting:changed` | settings | `{key, value, prev}` |
| `match:new` | director | `{match}` |
| `match:phase` | director | `{phase, prev}` phases: `idle arrival walkon toss warmup play changeover setbreak rain challenge ceremony done` |
| `match:end` | director | `{match, winner, stats}` |
| `announce` | director | `{who:'umpire'|'announcer', kind:'score'|'let'|'fault'|'violation'|'intro'|'time'|'challenge'|'info'|'toss', text}` |
| `caption` | director | `{who, text, dur}` speeches and narration |
| `toss:result` | director | `{winner, choice:'serve'|'receive'}` |
| `point:start` | director | `{server, receiver, serveNumber, side, pointIndex}` |
| `point:end` | director | `{pointIndex, result (§9), context (SC.scoring.context before the point), scoreBefore, score}` |
| `score:changed` | director | `{score, label (umpire call), info (award info)}` |
| `game:won` | director | `{winner, server, isBreak, tiebreak, setIndex, games}` |
| `set:won` | director | `{winner, setIndex, games, tb}` |
| `tiebreak:start` | director | `{target, matchTiebreak}` |
| `changeover:start` / `changeover:end` | director | `{duration, setBreak}` / `{}` |
| `ends:changed` | director | `{north}` (slot now at the north end) |
| `flash` | director | `{text, slot?, tone:'gold'|'red'|'blue'|'white'}` e.g. ACE, DOUBLE FAULT, BREAK POINT, SET POINT, MATCH POINT, TIE-BREAK, BREAK, CHALLENGE |
| `violation` | director | `{slot, kind:'time'|'code', offence, penalty:'warning'|'point'|'first serve'}` |
| `challenge:open` | director | `{slot, call, until}` a challenge window is open for slot |
| `challenge:request` | director | `{slot, byUser}` |
| `challenge:result` | director | `{slot, overturned, called, truth, margin, mark:{x,z}, remaining, outcome:'replay'|'award'|'stands'}` |
| `rain:delay` | director | `{state:'start'|'end', elapsed}` |
| `ceremony:step` | director | `{step:'handshake'|'umpire'|'stage'|'runnerup'|'trophy'|'speech'|'streamers'|'done', slot?}` |
| `crowd:react` | director, rally | `{kind:'ooh'|'applause'|'cheer'|'gasp'|'murmur'|'hush'|'laugh'|'groan', intensity 0..1, slot?}` |
| `commentary` | ui | `{voice:'pbp'|'color', text}` |
| `serve:routine` | rally | `{slot, phase:'bounce'|'toss'|'trophy', n}` |
| `serve:struck` | rally | `{slot, kind:'flat'|'slice'|'kick', speedKmh, target:'T'|'body'|'wide', serveNumber}` |
| `ball:hit` | rally | `{slot, stroke, kind:'serve'|'return'|'ground'|'volley'|'smash'|'drop'|'lob', speed (m/s), spin:{top,side}, pos, shotIndex}` |
| `ball:bounce` | rally | `{pos, vel, speed, surface, shotIndex, call:'in'|'out'|null, margin}` (call only for the first bounce of a shot) |
| `ball:net` | rally | `{pos, cord, over, speed}` |
| `call` | rally | `{kind:'out'|'fault'|'let'|'footfault', pos, margin, slot (hitter)}` — TrueLine Live voice call |
| `point:let` | rally | `{slot}` serve let (net cord, landed in) — the serve is replayed |
| `weather:changed` | weather | `{mode}` |
| `rain:start` / `rain:stop` | weather | `{intensity}` / `{}` |
| `covers` | weather | `{state:'on'|'off'|'moving', progress}` |
| `wind:gust` | weather | `{speed}` |
| `ferry:docked` / `ferry:depart` | venue | `{pos, fans}` / `{}` |
| `cam:mode` / `cam:rotate` / `cam:click` | cam | `{mode}` / `{quarter}` / `{clientX, clientY, ground:{x,z}|null}` |
| `render:resize` | render | `{w, h, lowW, lowH, scale}` |
| `lighting:changed` | lighting | `{mode}` |
| `replay:start` / `replay:end` | replay | `{}` |
| `ui:newMatch` | ui | `{opts:{format, players:[idA,idB], surface, noAd}}` |
| `ui:skip` | ui | `{what:'intro'|'ceremony'}` |
| `ui:challenge` | ui | `{slot}` (the director decides whether it is allowed) |
| `audio:toggle` | audio | `{on}` |

Adding an event: add it to `SC.bus.EVENTS` and to this table (lint checks both).

## 7. Match data model (`SC.state.match`, owned by director)

```js
Match = {
  id, seed, rng,                 // rng: SC.rng R for this match (deterministic per seed)
  format: 'fast4'|'oneset'|'bo3'|'bo3mtb', noAd, surface: 'grass'|'clay'|'hard'|'carpet',
  players: [RosterEntry, RosterEntry],   // SC.data.roster objects, slot 0 / 1
  phase,                         // see match:phase
  score,                         // SC.scoring object: {fmt, noAd, noLet, sets[], g[2], p[2], tb, server, north, setsWon, winner, ...}
  challenges: [3, 3],            // remaining this set (+1 in a tie-break), reset each set
  violations: [{time, code}, {time, code}],
  pointIndex, delay: null | {start, elapsed},   // rain delay counter (sim seconds)
  toss: {winner, choice}, winner: null|0|1, log: [], startedAt, fast: bool
}
```
`SC.data.roster` entries: `{id, first, last, code, nation, gender, style, styleLabel, hand:'R'|'L',
backhand:'one'|'two', height, age, rank, titles, turnedPro, kit:{shirt, lower:'skirt'|'shorts'|'dress',
lowerColor, trim, shoes, band, headwear:'visor'|'cap'|'band'|'none', headColor}, skin, hair:{color, style},
serve:{bounces, tossHeight, quirk, flatKmh, kick}, ratings:{serve, return, forehand, backhand, volley,
movement, consistency, power, spin, touch, net, mental, stamina} (0..100), tactics:{aggression, netRush,
dropShot, lob, slice} (0..1), signature, bio}`. Styles: bigServer, counterpuncher, shotMaker,
clayGrinder, serveVolley, allCourt. Every name/brand/sponsor is invented (`SC.data`).

## 8. Live state, rig and animation

`SC.state.live` (and `SC.state.view`, what renderers read):
```js
{ ball: { pos, vel, spin (ω vector rad/s), visible, inPlay, held: null|slot, speedKmh, shotIndex, lastHitBy },
  players: [ { slot, pos, vel, facing (yaw), anim, driver: 'rally'|'people', visible, item } x2 ],
  point: { active, server, receiver, serveNumber, shotIndex, phase } }
```
**Anim descriptor** `anim = {name, t, ...}` — `t` = seconds since the anim started, except
`stroke` where `t` = seconds relative to ball contact (negative before). Writers advance `t`.
* rally writes: `idle ready split run shuffle walk stroke serve celebrate dejected`
  * `{name:'stroke', stroke, t}` strokes: `fh bh fhSlice bhSlice fhVolley bhVolley smash fhDrop bhDrop
    fhLob bhLob fhBlock bhBlock` (`fh*` = dominant side)
  * `{name:'serve', t, serveKind:'flat'|'slice'|'kick', bounces}` (t since the routine began)
  * `{name:'run'|'shuffle', speed}`
* people (scripted scenes) also: `sit stand wave clap cheer towel drink shake trophy plate speech climb
  crouch roll pull umbrella point coin bow stretch bounce`.

`SC.strokes.pose(anim, profile)` returns a Pose for `stroke`/`serve` (and may for `ready`,
`split`), else `null` and people animates it. **Rig** (`SC.rig`): joints `hips spine head shoulderR
elbowR wristR shoulderL elbowL wristL hipR kneeR ankleR hipL kneeL ankleL racket` with rest offsets for a
1.80 m person (scale by height/1.8). Rest = standing, arms down, racket hanging from the dominant
wrist (shaft −Y, sweet spot (0, −0.50, 0), face normal ±X). Pose = `{y, joints:{name:[rx,ry,rz]},
ballInHand}` — Euler XYZ in the parent frame relative to rest. `SC.rig.mirror(pose)` turns a
right-handed pose into a left-handed one (swap R/L, negate ry & rz). `SC.rig.fk(pose, {hand, height})`
returns joint positions and the racket sweet spot in the character's local frame — people's mesh
hierarchy uses exactly `SC.rig.JOINTS`, so a pose looks the same as `fk` computes.

## 9. Point engine contract (rally ↔ director ↔ strokes ↔ ball)

`SC.rally.createPoint(ctx) → Point`, `Point.step(dt)`, `Point.done`, `Point.result`.
```js
ctx = { match, server, receiver, serveNumber (1|2, usually 1), side: 'deuce'|'ad', serverEnd: -1|+1,
        surface, noLet, pressure (0..1), rng (match.rng.fork('p'+i)), fast (sim: skip walking/routine),
        advice: [SC.settings.advice(0), advice(1)] }
```
The point covers setup (players walk to their spots), the serve routine, first and second serve,
lets, the rally and ~1 s of dead ball (fast mode skips walking/routine/dead time). It sets both
players' `driver = 'rally'`, writes `SC.state.live`, emits the rally events (§6) and uses
`SC.weather.wind(pos, t)` and `SC.ball.*` physics. It never touches the score.
```js
result = { winner, server, serveNumber (serve in play or 2 on a DF), firstServeIn, secondServeIn (null if not needed),
  ace, serviceWinner, doubleFault, serveKind, serveTarget, firstServeKmh, secondServeKmh,
  shots (strokes incl. the serve that went in; 0 for a DF), type: 'ace'|'serviceWinner'|'doubleFault'|'winner'|'forcedError'|'unforcedError',
  endingStroke, endingBy (slot of the last hitter), error: null|'net'|'long'|'wide',
  netApproach: [bool,bool], placements: [{by, x, z, stroke, inCourt}], lets, duration,
  closeCall: null | { by (hitter), pos:{x,z}, margin (true signed m, + inside), called:'in'|'out', truth:'in'|'out',
                      kind:'serve'|'rally', challenger (slot who lost the point on that call), reachable (could the
                      opponent have returned it), path:[{x,y,z}...] (last ~1 s of flight), footprint:{rx, rz} } }
```
Other rally API: `warmup(ctx) → Point-like` (endless casual rally until `.stop()`), `setAim(slot, {x,z}|null)`,
`aim[slot]`, `wantsChallenge(closeCall, slot, match) → bool`, `tune` (calibration constants).
Strokes API used by rally: `contact(stroke, profile) → local {x,y,z}` (sweet spot at contact,
character frame), `timing(stroke) → {windup, follow}`, `reach(stroke, profile)`,
`serveRoutine(profile, kind) → {bounces:[t…], tossStart, trophy, contact, end, tossHeight}`,
`tossBall(profile, t, routine) → local {x,y,z} | null`, `STROKES`, `forehandSide(stroke)`.
Ball API used by rally: `step(state, dt, env) → events[]` (state `{pos, vel, spin}`, env `{surface, wind}`,
events `{type:'bounce'|'net', ...}`), `simulate(state, opts) → {path, bounces, net}`,
`solve(from, target, {speed, top, side, env, lob, clearance}) → {vel, spin, flightTime, ok, net}`,
`spinVector(vel, top, side)`, `lineCall(pos, rect, {speed}) → {in, margin}`, `speedKmh(vel)`, `R`,
`surfaceParams`. Visual: `trueLine.show(closeCall) → Task`, `trueLine.hide()`.

**Physics model.** g = 9.81, ρ = 1.21 kg/m³, ball m = 0.0577 kg, r = 0.0335 m. Drag
F = −½ρAC_d|v_r|v_r (C_d ≈ 0.55), Magnus F = ½ρAC_L|v_r|²(ω̂×v̂_r) with C_L ≈ 1/(2 + |v_r|/(r|ω|)),
v_r relative to the wind. Topspin ω = top·norm(ŷ×v), sidespin ω_y = side (positive curves the ball to
the hitter's left). Bounce: vertical COR e and sliding friction μ per surface with slide-vs-grip
(skid vs kick) and spin update; starting values (court pace rating ≈ 100(1−μ)+150(0.81−e)):
grass e .72 μ .55 (fast, low skid), carpet e .74 μ .57, hard e .80 μ .63, clay e .82 μ .75 (slow, high kick).
Net: a ball crossing z = 0 below `netHeight(x)` is a net; within one radius of the tape it is a
net cord (slows, deflects, may roll over). Line calls include the ball's contact patch; margin > 0 is in.

**Calibration targets** (`tools/sim.js`, `?sim=N`): first serves in 58–66 %, aces 3–10 % of service
points (highest on grass), double faults 2–4 %, mean rally 3.5–5 shots on grass/carpet and 5–7 on clay
(hard in between), service holds 65–85 % and higher on fast courts.

## 10. Director (scheduler, flow)

Generator-based scheduler. A scene is `function*` that yields waitables; the scheduler resumes it
when the wait is satisfied **or its timeout expires** (default timeouts on everything; a watchdog
force-advances a phase that makes no progress), so nothing can stall:
`wait(sec)`, `waitTask(task, timeout)`, `waitFor(pred, timeout)`, `waitPoint(point, timeout)`, `all([...])`.
Flow: arrival (ferry docks, fans walk in) → walk-on through the tunnel with announcer intros →
coin toss at the net → warm-up → play (points, between-point routines, changeovers with towel/drinks
on the benches, set breaks, tie-breaks, challenges with a TrueLine replay, time/code violations,
rain delays with covers and a delay counter) → match point → handshake at the net, thanking the
umpire → ceremony (runner-up plate, trophy, speeches as captions, streamers) → done → auto-play next.
API: `newMatch(opts)`, `skip('intro'|'ceremony')`, `challenge(slot) → bool`, `playMatchFast(opts) →
{match, stats}` (sim: no scenes, no waits), `createMatch(opts)`, `phase`, `running`.
Skip intro/ceremony settings jump straight to play / the next match.

## 11. Visual & performance rules

* Low-res target, nearest upscale, palette quantisation and dithering happen in the post pass — don't
  add your own. Edges come from depth discontinuities and depth creases (no outline meshes needed).
* Keep draw calls low: merge static scenery per builder (and per cut-away section), use InstancedMesh
  for crowds and repeated props. Budget: total ≤ ~250 draw calls, ≤ ~400k triangles. No per-frame
  geometry allocation; reuse objects.
* Shadows: one sun shadow map (follows the camera). Set `castShadow` only where it reads well.
* Night: `SC.lighting.night` drives emissive windows, lamps, the lighthouse beam; floodlights are lit
  by lighting (`flood`). Indoor Carpet closes the roof (venue) and switches floodlights on.
* Text in the world: canvas textures with `SC.font` (5×7 pixel font) — no web fonts.
* UI is DOM over the canvas. Drawer on the right; ≤ 640 px wide it becomes a bottom sheet.
  Must work at 390 px wide.

## 12. Lint rules (`npm run lint`)
Fails on: syntax errors; any global other than `SC`/`THREE` (static + runtime diff); assigning another
module's namespace (shared writes in §3 excepted); duplicate module names, top-level names in a file,
literal DOM ids across files, event names, roster/sponsor ids and names; forbidden APIs (`eval`,
`new Function`, `localStorage`/`sessionStorage`/`indexedDB`, `alert`/`confirm`/`prompt`, `fetch`/XHR/
WebSocket, `import()`/`require`, `document.write`, `Math.random`, `speechSynthesis`, `new Audio`,
external URLs, asset files, `debugger`, `with`); unknown or undocumented event names; external scripts
other than three.js r128 from cdnjs.

## 13. Cross-module APIs (what the stubs promise; real modules must keep these signatures)

Every module may add more, but these are what other modules call. A function returning a **Task**
must always finish (or be cancellable) — never leave a director scene waiting forever; headless/sim
versions return `SC.util.doneTask()`.

**people** (`SC.people`, visual only — the director guards calls with `if (SC.people.goto)` in sim)
* Entity ids: `player0` `player1` (slots), `umpire`, `announcer`, `ballkid0..5`, `line0..3`, `ground0..5`
  (covers crew), `sponsorRep`, `tournamentDirector`, `coinKid`. `ids()`, `get(id) → {id,pos,facing,anim,item,visible}`.
* `place(id, pos, facing?)`, `goto(id, dest, {run?, allowCourt?}) → Task` (walk-grid path; players/staff
  use allowCourt), `act(id, animName, {dur?, loop?}) → Task` (finishes after `dur`; looping anims finish
  immediately and keep playing), `face(id, yaw|point)`, `hold(id, item|null)` (items: `towel bottle
  trophy plate coin umbrella mic racketBag flag`), `show(id, bool)`.
* When `SC.state.live.players[i].driver === 'people'` people writes that player's live state from its
  entity; when it is `'rally'` it only reads it (and poses it with `SC.strokes.pose`).
* `crowd.react(kind, intensity, slot?)` (also driven by `crowd:react`), `crowd.umbrellas(bool)`,
  `crowd.fill(0..1)` (seated fraction; arrival fills it), `crowd.stand(bool)` (ovation).
* Ball kids chase dead balls and feed balls to the server on their own from rally/point events.

**weather** (`SC.weather`, headless) — `mode`, `raining`, `rain` 0..1, `indoor`, `windNow {x,z,speed,dir}`,
`wind(pos, t) → {x,y,z}` m/s (gusty; zero indoors; deterministic for a given seed+t), `set(mode)`,
`pullCovers(on) → Task`, `covers {progress, moving}`, `fx.chalk(pos)`, `fx.puff(pos, surface)`,
`fx.splash(pos)`, `fx.streamers(pos)`, `fx.confetti()`, `fx.sparkle(pos)`, `fx.divot(pos)`,
`fx.coin(pos) → Task` (result `'heads'|'tails'`). Rain is decided by weather (showers mode) and
announced with `rain:start`/`rain:stop`; the director reacts (delay, covers, resume).
In sim mode rain never starts (sim stats must be rain-free).

**venue** (`SC.venue`) — `roof {closed, progress}`, `setRoof(closed)` (also sets `SC.cutaway.roofClosed`;
carpet ⇒ closed), `ferry {state:'away'|'arriving'|'docked'|'leaving', pos}`, `ferryArrive() → Task`
(emits `ferry:docked`), `board.show({kind:'score'|'text'|'replay'|'speed', text?})` (giant LED board),
`clock` (lighthouse clock follows sim time of day).

**court** (`SC.court`) — `setSurface(id)` (colours, textures, bounce marks), `addMark(pos, {kind})`
(clay keeps marks; others fade), `clearMarks()`, `wear` 0..1 (grass wear behind baselines grows with
points), `netHit(pos, cord)` (net shake), `aimMarker(slot, {x,z}|null)`.

**audio** (`SC.audio`) — `enabled`, `enable(on)` (the only way sound starts; needs a user gesture),
`say(who, text)` (a short synthesised blip/chime cue — no speech synthesis), `play(name, opts)`.
Reacts to bus events by itself (hits, bounces, calls, crowd, announcements).

**ui** (`SC.ui`) — `toast(text, tone?)`. Owns all DOM except the canvas and the boot text.

**director** (`SC.director`) — see §10. `phase`, `running`, `point` (current Point or null).

**rally** — see §9. **strokes** — see §8/§9. **ball** — see §9.
