<div align="center">

# 🎾 Saltcliff Open

**A whole tennis final, from the ferry docking to the trophy, played out live in a 3D pixel-art diorama on a chalk cliff.**

[![Live demo](https://img.shields.io/badge/▶_live_demo-open_in_browser-2a9d5c?style=for-the-badge)](https://faizalam70806.github.io/saltcliff-open/)

![three.js r128](https://img.shields.io/badge/three.js-r128-000000?logo=threedotjs&logoColor=white)
![Single HTML file](https://img.shields.io/badge/ships_as-one_HTML_file-5fb4e8)
![No assets](https://img.shields.io/badge/images_·_fonts_·_audio_files-none-8bc34a)
![License: MIT](https://img.shields.io/badge/license-MIT-f4b400)

<a href="https://faizalam70806.github.io/saltcliff-open/"><img src="assets/hero.png" alt="The Saltcliff Lawn and Racquet Club seen from above: a packed grass-court stadium on a cliff top, with a clubhouse, a terrace of fans under parasols and a red and white lighthouse" width="820"></a>

</div>

Fans come up from the ferry, the players walk on, the umpire tosses a coin, and then two invented professionals play a real match: every serve, bounce and net cord is simulated, the line-calling system makes the calls, players challenge, it rains, the covers come on, and at the end somebody lifts a trophy. You watch it like a model railway, turning and zooming the little world while the match runs itself.

It ships as one HTML page. There are no image, font or sound files: every building, player, sign and sound is made in code when the page loads.

## Gallery

<table>
  <tr>
    <td><img src="assets/court.png" alt="Centre Court during a point, the near stands cut away to show the grass court, ball kids, line judges and a full crowd"></td>
    <td><img src="assets/night.png" alt="The same stadium at night under floodlights, with the lighthouse beam sweeping across"></td>
  </tr>
  <tr>
    <td colspan="2"><img src="assets/baseline.png" alt="Close view from behind the baseline: two players mid-rally, the umpire's chair, sponsor boards and the serve-speed display"></td>
  </tr>
</table>

## What happens

- **The whole event.** Ferry arrival, walk-on, coin toss, warm-up, play, changeovers and the trophy ceremony.
- **Real ball physics.** Spin, drag, surface-dependent bounce, net cords and let serves. Points are won and lost by where the ball actually lands.
- **Six invented pros** with their own serve, movement, nerves and favourite patterns, from six invented nations.
- **Officials.** A chair umpire, electronic line calling, and player challenges with a "TrueLine" replay of the ball mark.
- **Four surfaces.** Grass, clay, hard and indoor carpet (the roof closes), each changing how the match plays.
- **Weather and light.** Morning, golden hour and night under floodlights; breeze and showers with rain delays and covers.
- **Formats.** Fast4, one set, best of three, and best of three with a match tie-break.
- **Broadcast dressing.** Score bug, serve-speed readout, two-voice commentary captions, live stats, and instant replay on `R`.

## Controls

| | |
|---|---|
| **Drag** | Orbit the diorama |
| **Scroll / pinch** | Zoom |
| **Q / E** | Snap a quarter turn |
| **F** | Follow the ball |
| **H** | Show or hide the control drawer |
| **R** | Replay the last point |
| **+ / -** | Match speed |

The drawer has sections for the match, venue, a "player box" for coaching advice, camera modes, stats and commentary. On a phone it becomes a bottom sheet.

## How it's made

- **[three.js](https://threejs.org/) r128** is the only dependency. Everything else is plain JavaScript in one global namespace.
- **The pixel-art look** comes from rendering the scene to a low-resolution target, drawing outlines from the depth buffer, snapping colours to a 64-colour palette in OKLab space and applying a 4×4 ordered dither. The pixel size is adjustable.
- **A doll's-house cut-away** dissolves whichever stands and roof sit between you and the court, so the match is always visible.
- **The crowd** is a few thousand instanced figures that fill the stands as fans arrive and react to points.
- **Sound** is synthesised with WebAudio and stays muted until you switch it on.
- **About 12,800 lines** across a small core and ten feature modules, described in [ARCHITECTURE.md](ARCHITECTURE.md).

## Is the tennis believable?

The match engine is checked by a headless simulator that plays full matches at speed and compares the statistics with targets drawn from the professional game:

| Stat | Target |
|---|---|
| First serves in | 58–66% |
| Aces | 3–10% of points |
| Double faults | 2–4% |
| Average rally | 3.5–5 shots on grass and carpet, 5–7 on clay |
| Service holds | 65–85%, higher on fast courts |

Add `?sim=40` to the page address to run it in the browser, or use the command below.

## Run it yourself

You need Node.js 18 or later. There is nothing to install.

```bash
npm run build
```

That writes `dist/index.html` (loads three.js from a CDN) and `dist/saltcliff-offline.html` (three.js inlined, works with no connection). Open either in a browser.

```bash
npm run check
```

Runs the project lint and a smoke test that boots the whole page in Node and plays matches across surfaces, light and weather.

```bash
npm run sim -- 40
```

Plays 40 matches per surface and prints the statistics against the targets above.

## Credits

Built by [Faiz Alam](https://github.com/faizalam70806) with [Claude Code](https://claude.com/claude-code). Every player, nation, sponsor and place name is made up.

Released under the [MIT License](LICENSE).
