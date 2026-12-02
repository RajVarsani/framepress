# Framepress

Record your Mac's screen from an AI agent and get back a polished MP4: a backdrop, auto zoom and pan on clicks, a drawn cursor, motion blur and synthesized click sounds. A native ScreenCaptureKit recorder and a bundled MCP server do the work, so you can ask Claude Code or Codex to "record my screen for 20 seconds, then render it".

Framepress also exports WebGL pages and scripted web takes to MP4, frame by frame. See [Web takes and WebGL export](#web-takes-and-webgl-export).

Free and MIT licensed.

## Screen recordings on macOS

Requires macOS 14+, Apple silicon, Node 22+ and Google Chrome (the compositor renders in headless Chrome).

### 1. Install

```sh
npm install -g framepress --allow-scripts=ffmpeg-static
```

`ffmpeg-static` downloads FFmpeg in an install script. npm 12 blocks dependency install scripts unless you allow them (npm 11 warns and still runs it). Without `--allow-scripts=ffmpeg-static` the install still works and Framepress uses `ffmpeg` from your PATH instead (`brew install ffmpeg`). `FFMPEG_BIN=/path/to/ffmpeg` overrides both. Older npm versions ignore the flag.

### 2. Add the MCP server

Claude Code:

```sh
claude mcp add --transport stdio framepress -- framepress-mcp
```

Codex:

```sh
codex mcp add framepress -- framepress-mcp
```

### 3. Grant permissions

In **System Settings → Privacy & Security**:

- **Screen & System Audio Recording**: allow the app that runs your agent (Terminal, iTerm, Ghostty, the Codex app). macOS attributes the capture to that host app; if it asks about `framepress-capture` itself, allow that.
- **Input Monitoring**: allow the same app. Without it, clicks, drags, scrolls and keys are not logged, so the camera has nothing to zoom on. The cursor path is still recorded.

Quit and reopen the app after changing either setting. If `list_displays` returns an empty list, the display is asleep or locked, or Screen Recording is not granted.

### 4. Ask

> Record my screen for 20 seconds, then render it.

The agent calls `start_recording` with `duration: 20`, then `stop_recording`, which waits for the recording to end, and passes the capture folder to `render`. You get an MP4 path. Recordings go to a private temporary folder; `render` writes `render.mp4` there unless you name an output.

> Record the Finder window for 15 seconds and render it on the halftone look with the soft-keys music.

| Tool | Purpose |
| --- | --- |
| `list_displays` | Active display IDs, sizes and origins. |
| `start_recording` | Start capture. Optional `display`, `window` (title or bundle ID), `fps` (default 60) and `duration` (seconds, then it stops on its own). Returns a recording ID and folder. |
| `stop_recording` | Finish a recording from the same session, or wait for a timed one to end. Returns the folder and duration. |
| `render` | Render a capture folder to MP4. Optional `out`, `look` (a preset or `auto`), `energy`, `seed`, `zoom`, `parallax`, `aspect`, `trim`, `cursor`, `sound` (`on`, `clicks`, `keys`, `scroll`, `whoosh`, `music`, `music_level`), `force`. |
| `list_backdrops` | Every backdrop preset with family, energy, measured brightness, hues and what it suits. |
| `preview_backdrops` | A labelled contact sheet PNG of one frame on the top auto candidates, or on named `looks`. |
| `record_web_take` | Run a web take file (see Takes). Optional `out` and `log`. |

Codex users can also add the server in `~/.codex/config.toml`:

```toml
[mcp_servers.framepress]
command = "framepress-mcp"
```

### Backdrops

![Forty backdrop presets on one Finder capture](docs/backdrops.jpg)

Forty presets in six families: grainy gradients mixed in OKLab, print (halftone, riso, ordered dither, duotone screenprint), materials (cutting mat, walnut, cork, linoleum, anodised aluminium, concrete, graph paper, felt, pegboard), solid inks with grain and falloff, graphic (sunburst, giant type, stripes, checker, topographic lines) and dark ones. Each is built from five seeded generators in `bin/backdrops/grain.mjs` (film grain, riso plate, halftone and dither, grainy gradient, fabric) and drawn once per render into an oversized texture the camera pans across, so a backdrop costs one draw, not one per subframe.

`--look auto` (MCP `look: "auto"`) samples twelve frames of the capture, measures the window's edge brightness, dominant hues, saturation, busyness and whether it is a dark-mode app, and scores every preset on luminance contrast with the window edge, hue opposition, energy and texture (busy content gets a calmer backdrop). The pick is deterministic and the render prints why:

```
auto look: mustard-oxide (gradient, medium). Window edge L 0.94, backdrop L 0.50 (contrast 0.44); content violet 255°, backdrop orange (150° apart); light UI, busyness 0.36 so energy medium; seed 1.
```

`--energy calm|medium|loud` overrides the energy, `--seed` varies the patterns and auto's choice among near ties. `--preview 8 --out sheet.png` writes a contact sheet of the top candidates instead of a video (`--preview all`, or `--preview halftone,walnut`). `--list-looks` prints the presets as JSON.

### Directing a recording (skill for agents)

[`skills/framepress-director/SKILL.md`](skills/framepress-director/SKILL.md) tells an agent how to direct a recording: auto or a hand pick, energy for the audience (loud for a launch post, calm for docs), aspect per platform, padding, zoom, music, and to check a preview sheet before the final render. Copy it into your agent's skills folder (for Claude Code, `~/.claude/skills/framepress-director/`); it also ships in the npm package.

### Without an agent

```sh
framepress-video --in capture/ --out clip.mp4 --look acid-forest --trim 1.5:9
```

| Option | Default / behavior |
| --- | --- |
| `--look` | `acid-forest`; `auto`, `none`, `#rrggbb` or any preset (`--list-looks`). |
| `--energy`, `--seed` | With `auto`: calm, medium or loud; and a whole-number seed for patterns and near ties. |
| `--preview` | `8`, `all` or `a,b,c`: write a contact sheet PNG to `--out` instead of a video. |
| `--zoom` | `1.75`; auto zoom on clicks, up to 2. `1` keeps the full frame. |
| `--parallax` | `0.5`; how far the backdrop follows the camera, 0 to 1, or `off`. |
| `--aspect` | `16:9` (1920 × 1080); also `16:10`, `4:5`, `1:1`. |
| `--pad` | Fraction of the short side kept around the recording: `0.08` for wide frames, `0.09` for window captures. |
| `--trim` | `start:end` seconds of the recording, e.g. `1.5:9` or `2:`. |
| `--cursor` | Built-in arrow. A PNG arrow in a 360 px box with the tip at 60,120 replaces it; `FRAMEPRESS_CURSOR` sets one for every render. |
| `--sound` | `on`; synthesized sound (below). `off` renders a silent MP4. |
| `--sound-clicks`, `--sound-keys`, `--sound-scroll`, `--sound-whoosh` | `1` each; level of that layer, `0` mutes it, up to `4`. |
| `--music` | Off. `soft-keys` adds a generated warm electric piano bed (76 BPM, four-chord loop, soft bass, slow pad, light room); `pad` a plain chord bed; a file path adds your own track, looped and faded. Framepress ships no music. |
| `--music-level` | `1`; level of the bed. At 1 the bed sits 14 LU under the effects' integrated loudness (about 17 dB under the loudest clicks), felt more than heard. |
| `--force` | Replace an existing output. |

#### Sound

Every sound is synthesized in `bin/sound.mjs` from the event log and the camera track; no samples ship with Framepress. Onsets land on the event sample, on the trimmed output timeline.

| Layer | Sound |
| --- | --- |
| Clicks | Press: a short bright transient (damped modes of a plastic shell, a band of noise) over a small low thump. Release: quieter, higher, shorter. Drag start and drop are a press and a release. Pitch, decay and level vary per click; slight pan follows the cursor. |
| Keys | A softer, lower tap per key event with a quieter key return 60 to 90 ms later, level humanized by up to 2.5 dB. |
| Scroll | A tiny tick every 28 points of scroll travel, very quiet. |
| Whoosh | Band-passed brown noise whose level and pitch follow camera speed (zoom rate plus pan speed). |
| Music | Optional, under the effects, 0.5 s fade in and 1 s fade out. |

The mix is normalized toward -18 LUFS integrated (BS.1770 gating) under a lookahead limiter at -1.5 dBFS, and the limiter never takes more than 6 dB. Sparse clicks alone therefore land quieter, around -22 LUFS, instead of being crushed. A quiet bed adds gated blocks and lowers the integrated figure further (about -26 LUFS on the synthetic demo); only a bed within about 10 LU of the effects reaches the target. Audio is AAC 48 kHz stereo. `examples/synthetic-desktop/check-sound.mjs render.mp4 run.json [waveform.png]` decodes the audio back, finds onsets blind, matches them to the cues in a `--log` run, reports loudness and true peak, and draws a waveform with the cue times on top.

`--debug` draws a crosshair on each click, `--probe` draws the cursor as a dot on its hotspot, and `--log run.json` writes the camera track. `examples/synthetic-desktop/make.mjs <dir> [--window]` writes a synthetic display or window capture for testing, and `check-alignment.mjs` measures the cursor against the click points from a `--probe --log` run.

### The recorder

The capture binary is `native/bin/framepress-capture` (arm64, ad hoc signed). Run it directly:

```sh
framepress-capture() { "$(npm root -g)/framepress/native/bin/framepress-capture" "$@"; }
framepress-capture displays
framepress-capture record --out ./capture --duration 5
```

Use `--display <id>` for a secondary display or `--window <title or bundle id>` for one app window. A bundle ID picks that app's frontmost window. Omit `--duration` to record until Ctrl+C or SIGTERM.

A window capture holds only that window: no wallpaper, menu bar, other windows or system shadow. `render` draws it with its own rounded corners and a soft shadow on the backdrop, so there is one background, like Screen Studio's window recordings. The window may move during the take: events stay relative to it and `window.jsonl` logs its frame. Keep its size fixed; the movie keeps the size it had at the first frame.

A capture folder holds a cursor-free HEVC `screen.mov`, `events.jsonl` and `meta.json`, plus `window.jsonl` for window captures. Event times start at the first video frame. Coordinates are points from the top left of the captured display or window, at the time of the event; the cursor can leave a window, so window coordinates can be negative or past its size. `meta.json` has `source` (`display` or `window`); window captures add `window` (title, app, bundle ID), `corner_radius_points` and `corner_radius_source` (`measured` from the window's transparent corner, or `default` 10 pt). `window.jsonl` lines are `{t, x, y, w, h}` in global points, one at the start and one per change. Unknown cursor shapes are recorded as null.

## Web takes and WebGL export

Export a WebGL page to a silent H.264 MP4, advancing the animation one frame at a time. Comes with three original shader studies. Ember is the default.

![Ember shader](media/ember.png)

[Watch the six-second Ember render](media/ember.mp4)

Requires Node 22+ and Google Chrome.

```sh
npx framepress --demo --out ember.mp4
```

Record your own local page:

```sh
npx framepress http://localhost:3000 --seconds 8 --fps 60 --out demo.mp4
```

| Option | Default / behavior |
| --- | --- |
| `--demo` | Render a bundled shader study. No server required. |
| `--style` | `ember`; also `indexed` and `phosphor`. Applies to `--demo`. |
| `--out` | `demo.mp4`; existing files protected unless `--force`. |
| `--seconds` | `6`; up to 600, rounded to whole frames. |
| `--fps` | `60`; accepts 1–120. |
| `--width`, `--height` | `1280`, `720`; even dimensions required. |
| `--ready` | Wait for a visible CSS selector, e.g. `--ready canvas`. |
| `--browser` | Chromium executable path. Also accepts `CHROME_PATH`. |

### Takes

A take is a short script for recording a real page. Camera cues can wait for what the page shows, so a shot lands on the frame the state appears, however long the app takes to get there.

```sh
npx framepress --take shot.take --log take.json --out take.mp4
```

```
open http://localhost:3000
viewport 864x1080 scale 1.25
type 21102015 on .keys button
hold #accelerator
wait until #message reads "Arrived"
camera on .glass pad 14 over 0.7s
```

| Step | Behavior |
| --- | --- |
| `open <url or path>` | Page to record. Paths resolve from the take file. |
| `viewport 864x1080 scale 1.25` | CSS size and device scale; output is the scaled size. |
| `fps 60`, `cursor arrow.png` | Frame rate; optional pointer image drawn into the frame. |
| `camera on <selector> [pad 24] [over 0.6s]` | Frame an element, eased. `camera wide` returns to the full page. |
| `type <keys> on <selector>` | Click the matching button for each character, with travel time from real distance. |
| `click <selector>`, `hold <selector> [for 0.5s]`, `release` | Pointer input. |
| `wait until <selector> reads "<text>"` | Block until the element's text matches. `wait until js <expression>` takes any predicate. `timeout 15s` by default. |
| `pause 1s` | Hold. |

Steps run in order. A wait is checked every frame after the clock advances; when it passes, the next step starts on that same frame. `--log` writes each step's frame, plus a MutationObserver's independent frame for each wait. In take mode, CSS transitions and Web Animations also follow the virtual clock. `--seconds` becomes a safety limit (default 120). Steps act on the main frame only; iframes are not entered.

### Frame control

Before loading the page, the recorder replaces main-window `requestAnimationFrame` and `performance.now()`. Every captured frame gets its output timestamp, independent of how long rendering takes. Frames stream into FFmpeg without creating a frame folder. The CLI reports measured rendering speed.

For a scene you own, expose an explicit render hook:

```js
window.__demoRender = (seconds) => {
  mesh.rotation.y = seconds * Math.PI / 3;
  renderer.render(scene, camera);
};
```

The hook may return a promise. It replaces animation callback stepping. Wait for your assets before rendering or use `--ready` with an element your app reveals when loaded. Fonts are awaited automatically.

CSS/Web Animations, native timers, Date, workers, video playback, audio and XR loops are outside the controlled clock. Network data and randomness are not seeded. This is a frame exporter for compatible scenes, not a universal browser-time simulator. Existing page cursors are captured; no pointer is injected.

### Included art

- **Ember:** warm luminous stipples, sparse engraved contours and bloom.
- **Indexed:** quarter-resolution, four-colour ordered dithering.
- **Phosphor:** green surface contours with a moving illumination pulse and bloom.

Original ribbon geometry and shaders. Technical background: [Maxime Heckel's dithering and retro-shading article](https://blog.maximeheckel.com/posts/the-art-of-dithering-and-retro-shading-web/).

## Develop locally

```sh
git clone https://github.com/RajVarsani/framepress.git
cd framepress
npm ci
npm run demo
```

For the MCP server from a checkout, use `node /absolute/path/to/framepress/bin/mcp.mjs` in place of `framepress-mcp`. It prefers a local SwiftPM build of the recorder over the bundled binary. To rebuild the bundled binary on Apple silicon:

```sh
swift build -c release --package-path native
cp native/.build/release/framepress-capture native/bin/framepress-capture
```

## Licence

MIT for this source. Dependencies and the downloaded FFmpeg binary retain their own licences; `ffmpeg-static` provides the binary's licence alongside it.

## Publishing from GitHub Actions

The manual `publish.yml` workflow uses npm trusted publishing with OIDC. Once the package exists on npm, configure its trusted publisher as GitHub user `RajVarsani`, repository `framepress`, workflow `publish.yml`. Then bump the version, push the commit and run the workflow. No npm token is stored in GitHub.
