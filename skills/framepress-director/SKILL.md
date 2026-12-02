---
name: framepress-director
description: Direct a Framepress screen recording well. Use when recording or rendering a demo with the framepress MCP tools or framepress-video: choosing the backdrop (auto or by hand), energy, aspect ratio, padding, zoom, sound and music, and checking a preview sheet before the final render.
---

# Framepress director

You are making a short demo video someone will post or embed. Decide the look on purpose, show a preview, then render once.

## Workflow

1. Record: `start_recording` with `window` when one app is the subject (cleaner than a full display), and a `duration`. Then `stop_recording`.
2. Preview: `preview_backdrops` on the capture folder. Read the PNG. It shows the top auto candidates, labelled with family, energy and rank. Pass `looks` to compare specific presets.
3. Choose: keep the auto pick unless something on the sheet is clearly better for the audience. Say in one line why.
4. Render: `render` with the chosen `look` (or `auto`), plus the settings below. Check one frame or the MP4 before you hand it over.

## Auto or by hand

- `look: "auto"` measures the capture (brightness at the window edge, dominant hues, how busy it is, dark mode) and picks a preset with strong luminance contrast, an opposed hue, and a calmer texture for busy content. The render log says why.
- Pick by hand when the user names a mood or brand colour, when the video sits next to others that should match (reuse one look across a series), or when auto's pick fights the content on the sheet.
- `seed` reshuffles near ties and the pattern itself; use it for a fresh variant, not to fix a bad match.
- `list_backdrops` gives every preset with family, energy, brightness, hues and what it suits.

## Energy for the audience

| Audience | energy | Typical looks |
| --- | --- | --- |
| Launch post, X, a reel | `loud` | halftone, sunburst, riso, checker, acid-forest, safety-orange |
| Product update, changelog, README hero | `medium` | cutting-mat, gradients, topo, terracotta, ink-ember |
| Docs, tutorials, long walkthroughs, dense UI | `calm` | walnut, felt, concrete, deep-green, oxblood, bone |

Busy content (dense tables, code, dashboards) wants calm even for a launch: the UI is the show.

## Frame

- Aspect: `16:9` for X, YouTube and desktop embeds (default). `16:10` for a Mac display capture that should fill the frame. `4:5` only for vertical feeds and only when the content is narrow (a phone-width window, a sidebar); a wide window in 4:5 ends up tiny. `1:1` rarely.
- Padding: leave the defaults (8% wide frames, 9% window captures). Go to 0.05 for dense UI that must stay readable on a phone; 0.12 or more when the backdrop is the point.
- Zoom: 1.75 default. 1.4 to 1.5 for fast, many-click sessions so the camera does not seasick; 2 for small targets (menus, toggles); 1 for a static overview.
- Trim dead time at both ends with `trim`.

## Sound

- Clicks and keys on by default; they make silent autoplay feel alive when unmuted.
- Music off for docs and anything with a voiceover. `soft-keys` for launch and social clips. A user's own track only if they own it.

## Do not

- Do not render the final video before showing or reading a preview sheet.
- Do not pick a backdrop whose hue matches the app's main accent (an orange app on safety-orange); the window edge disappears.
- Do not use dark backdrops behind a dark-mode app, or near-white ones behind a white page.
