# Framepress

Export a WebGL page to a silent H.264 MP4, advancing the animation one frame at a time. Comes with three original shader studies. Ember is the default.

![Ember shader](media/ember.png)

[Watch the six-second Ember render](media/ember.mp4)

## Run

Requires Node 22+ and installed Google Chrome. FFmpeg downloads automatically with the dependencies.

```sh
npx framepress --demo --out ember.mp4
```

Record your own local page:

```sh
npx framepress http://localhost:3000 --seconds 8 --fps 60 --out demo.mp4
```

Install globally if you prefer:

```sh
npm install -g framepress
framepress --demo
```

## Develop locally

```sh
git clone https://github.com/RajVarsani/framepress.git
cd framepress
npm ci
npm run demo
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

## Takes

A take is a short script for recording a real page. Camera cues can wait for what the page shows, so a shot lands on the frame the state appears, however long the app takes to get there.

```sh
npx framepress --take examples/time-circuits.take --log take.json --out take.mp4
```

```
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

## Native macOS capture

Native capture requires macOS 14+ and Apple silicon for the included binary. In a checkout, build it with SwiftPM:

```sh
swift build -c release --package-path native
native/.build/release/framepress-capture displays
native/.build/release/framepress-capture record --out ./capture --duration 5
```

Use `--display <id>` for a secondary display or `--window <title or bundle id>` for a visible app window. The default is the main display at 60 fps. Omit `--duration` to record until Ctrl+C or SIGTERM. For window capture, keep the window size and display scale fixed during the take.

In **System Settings → Privacy & Security → Screen & System Audio Recording**, allow the `framepress-capture` binary or the terminal macOS identifies as its host, then relaunch it. For clicks, drags and scrolls, also allow it under **Input Monitoring**. Cursor position is sampled even when Input Monitoring is unavailable.

The output directory contains a cursor-free HEVC `screen.mov`, `events.jsonl` and `meta.json`. Input timestamps start at the first video frame. Coordinates use points from the top-left of the captured display or window. Unknown cursor shapes are recorded as null.

## MCP server

After installing Framepress globally, add its local stdio server:

```sh
claude mcp add --transport stdio framepress -- framepress-mcp
codex mcp add framepress -- framepress-mcp
```

While developing, replace `framepress-mcp` with `node /absolute/path/to/framepress/bin/mcp.mjs`. The server uses a local SwiftPM release build when present and otherwise uses the bundled arm64 binary. For release builds from source, refresh the bundled binary on Apple silicon with `swift build -c release --package-path native && cp native/.build/release/framepress-capture native/bin/framepress-capture`.

| Tool | Purpose |
| --- | --- |
| `list_displays` | Return active display IDs and dimensions. |
| `start_recording` | Start native capture, optionally with a display, window or frame rate. Returns a recording ID and a local temporary directory. |
| `stop_recording` | Finalize the recording by ID in the same MCP session. Returns the directory and duration. |
| `render` | Pass the capture directory and optional look, zoom and parallax to the native video compositor. Returns the MP4 path. |
| `record_web_take` | Run an existing web take from its `take` file, with optional `out` and `log` paths. Returns the MP4 path. |

## Screen recordings

`bin/studio-video.mjs` gives a capture folder (`screen.mov`, `meta.json`, `events.jsonl` from the native recorder) the same studio look as takes: clicks zoom and pan the camera, the cursor is drawn from the event path with its shape, every frame is 32 blurred subframes, the backdrop follows with parallax.

```sh
node bin/studio-video.mjs --in capture/ --out clip.mp4 [--look cutting-mat] [--zoom 1.75] [--parallax 0.5] [--aspect 4:5|16:10|1:1|16:9] [--trim 1.5:9]
```

`examples/synthetic-desktop/make.mjs <dir>` writes a synthetic capture for testing; `--probe --log` plus `check-alignment.mjs` measures the cursor against click points.

## Frame control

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

## Included art

- **Ember:** warm luminous stipples, sparse engraved contours and bloom.
- **Indexed:** quarter-resolution, four-colour ordered dithering.
- **Phosphor:** green surface contours with a moving illumination pulse and bloom.

Original ribbon geometry and shaders. Technical background: [Maxime Heckel's dithering and retro-shading article](https://blog.maximeheckel.com/posts/the-art-of-dithering-and-retro-shading-web/).

## Licence

MIT for this source. Dependencies and the downloaded FFmpeg binary retain their own licences; `ffmpeg-static` provides the binary's licence alongside it.

## Publishing from GitHub Actions

The manual `publish.yml` workflow uses npm trusted publishing with OIDC. Once the package exists on npm, configure its trusted publisher as GitHub user `RajVarsani`, repository `framepress`, workflow `publish.yml`. Then bump the version, push the commit and run the workflow. No npm token is stored in GitHub.
