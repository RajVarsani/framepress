#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, readFile, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { BACKDROPS } from './studio.mjs';
import { VIDEO_LOOK, listBackdrops } from './studio-video.mjs';
import { MAX_ZOOM } from './camera.mjs';

const run = promisify(execFile);
const local = (path) => fileURLToPath(new URL(path, import.meta.url));
const server = new McpServer({
  name: 'framepress-mcp-server',
  version: JSON.parse(await readFile(local('../package.json'), 'utf8')).version,
});
const recordings = new Map();
let closing = false;

async function captureBinary() {
  if (process.platform !== 'darwin') throw Error('Native capture requires macOS 14 or newer.');
  for (const candidate of ['../native/.build/release/framepress-capture', '../native/bin/framepress-capture']) {
    if (candidate.includes('/bin/') && process.arch !== 'arm64') continue;
    const path = local(candidate);
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  throw Error('Capture binary unavailable. In a Framepress checkout, run swift build -c release --package-path native.');
}

function launchRecording(binary, args, duration) {
  const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const lines = createInterface({ input: child.stderr });
  let diagnostics = '';
  let startError;
  child.once('error', (error) => { startError = error; });
  const closed = new Promise((done) => {
    child.once('close', (code, signal) => done({
      code,
      error: startError?.message || diagnostics.trim() || `Recorder exited with ${signal ?? code}.`,
    }));
  });
  const ready = new Promise((accept, reject) => {
    lines.on('line', (line) => {
      if (line === 'framepress-capture: ready') accept();
      else {
        diagnostics = `${diagnostics}${line}\n`.slice(-8192);
        process.stderr.write(`${line}\n`);
      }
    });
    closed.then(({ error }) => reject(Error(error)));
  });
  let stopping;
  return {
    ready,
    stop() {
      stopping ??= (async () => {
        // A timed recording ends by itself: wait for it, with a margin, before stopping it early.
        if (duration !== undefined && !closing) await Promise.race([closed, new Promise((done) => setTimeout(done, (duration + 30) * 1000))]);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);
        try {
          const result = await closed;
          if (result.code !== 0) throw Error(result.error);
        } finally {
          clearTimeout(timeout);
        }
      })();
      return stopping;
    },
  };
}

function tool(name, config, handler) {
  server.registerTool(name, config, async (input) => {
    try {
      const result = await handler(input);
      return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.stderr?.trim() || error.message }] };
    }
  });
}

const path = z.string().min(1);
const ASPECTS = ['16:9', '16:10', '4:5', '1:1'];
const LOOK = new RegExp(`^(auto|none|#[0-9a-fA-F]{6}|${Object.keys(BACKDROPS).join('|')})$`);
const ENERGY = z.enum(['calm', 'medium', 'loud']);
const size = z.object({ w: z.number(), h: z.number() });
const point = z.object({ x: z.number(), y: z.number() });

tool('list_displays', {
  description: 'List active macOS displays and their IDs, dimensions and origins.',
  inputSchema: {},
  outputSchema: {
    displays: z.array(z.object({
      id: z.number().int(), main: z.boolean(), width_px: z.number().int(), height_px: z.number().int(),
      display_points: size, origin_points: point,
    })),
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async () => {
  const { stdout } = await run(await captureBinary(), ['displays']);
  return { displays: JSON.parse(stdout) };
});

tool('start_recording', {
  description: 'Start native macOS capture of a display or of one app window. Window capture records only that window (no desktop, menu bar or shadow), which renders as a floating window on the backdrop. Returns as soon as capture is running. With duration, the recording stops on its own after that many seconds; call stop_recording right away and it waits for the end and returns the folder. Without duration, call stop_recording when the user is done.',
  inputSchema: {
    display: z.number().int().min(0).max(0xffffffff).optional().describe('Display ID from list_displays. Defaults to the main display.'),
    window: z.string().min(1).optional().describe('Record only this window: a visible window title, or an application bundle ID such as com.apple.finder (its frontmost window). Omit display when selecting a window.'),
    fps: z.number().int().min(1).max(120).optional().describe('Video frame rate. Defaults to 60.'),
    duration: z.number().positive().max(600).optional().describe('Seconds to record, then stop automatically. Use this for "record for 20 seconds". Omit to record until stop_recording.'),
  },
  outputSchema: { recording_id: z.string(), dir: path },
  annotations: { destructiveHint: false, openWorldHint: false },
}, async ({ display, window, fps, duration }) => {
  if (display !== undefined && window !== undefined) throw Error('Choose either display or window.');
  const binary = await captureBinary();
  const recordingId = randomUUID();
  const dir = join(tmpdir(), 'framepress', recordingId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const args = ['record', '--out', dir];
  if (display !== undefined) args.push('--display', String(display));
  if (window !== undefined) args.push('--window', window);
  if (fps !== undefined) args.push('--fps', String(fps));
  if (duration !== undefined) args.push('--duration', String(duration));
  if (closing) throw Error('The MCP session is closing.');
  const recording = launchRecording(binary, args, duration);
  recordings.set(recordingId, { dir, recording });
  try {
    await recording.ready;
  } catch (error) {
    recordings.delete(recordingId);
    await rmdir(dir).catch(() => {});
    const displays = await run(binary, ['displays']).then(({ stdout }) => JSON.parse(stdout), () => []);
    if (!displays.length) throw Error(`${error.message} macOS reports no active displays: the screen is locked or asleep, or Screen Recording is not allowed for the app running this agent (System Settings > Privacy & Security > Screen & System Audio Recording).`);
    throw error;
  }
  return { recording_id: recordingId, dir };
});

tool('stop_recording', {
  description: 'Stop a recording from this MCP session and wait for screen.mov, events.jsonl and meta.json. For a recording started with duration, this waits until that duration has elapsed instead of cutting it short.',
  inputSchema: { recording_id: z.string().min(1) },
  outputSchema: { dir: path, duration_s: z.number() },
  annotations: { destructiveHint: false, openWorldHint: false },
}, async ({ recording_id }) => {
  const entry = recordings.get(recording_id);
  if (!entry) throw Error('Unknown recording_id. Use the ID returned by start_recording in this session.');
  const { dir, recording } = entry;
  try {
    await recording.stop();
    const { duration_s } = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'));
    return { dir, duration_s };
  } finally {
    recordings.delete(recording_id);
  }
});

tool('render', {
  description: 'Render a native recording directory to a styled MP4 with the Framepress compositor: backdrop, auto zoom on clicks, drawn cursor, motion blur. Window captures render as a rounded window with a soft shadow on the backdrop, 9% padding. Needs Google Chrome.',
  inputSchema: {
    dir: path.describe('Capture directory from stop_recording (screen.mov, events.jsonl, meta.json).'),
    out: path.optional().describe('Output MP4 path. Defaults to render.mp4 in dir.'),
    look: z.string().regex(LOOK).optional().describe(`Backdrop: auto (picked from the capture's colours, brightness and busyness), none, #rrggbb or a preset from list_backdrops. Defaults to ${VIDEO_LOOK}.`),
    energy: ENERGY.optional().describe('With look auto: calm, medium or loud backdrop. Defaults from how busy the content is.'),
    seed: z.number().int().min(0).optional().describe("Backdrop seed: varies the pattern and auto's pick among near ties."),
    zoom: z.number().min(1).max(MAX_ZOOM).optional().describe(`Auto zoom on clicks, 1 to ${MAX_ZOOM}. 1 disables zoom. Defaults to 1.75.`),
    parallax: z.union([z.number().min(0).max(1), z.literal('off')]).optional().describe('Ratio the backdrop follows the camera, 0 to 1, or off to pin it. Defaults to 0.5.'),
    aspect: z.enum(ASPECTS).optional().describe('Output frame: 16:9 (1920x1080, default), 16:10, 4:5 or 1:1. Wide frames keep 8% padding; window captures 9%.'),
    trim: z.string().regex(/^\d*\.?\d*:\d*\.?\d*$/).optional().describe('Seconds of the recording to keep as start:end, e.g. 1.5:9 or 2: for start only.'),
    cursor: path.optional().describe('PNG arrow image in a 360 px box with the tip at 60,120, mirrored. Defaults to FRAMEPRESS_CURSOR if set, else the built-in arrow.'),
    sound: z.object({
      on: z.boolean().optional().describe('Synthesized sound. Defaults to true: press and release clicks, key taps, scroll ticks and a faint whoosh on camera moves.'),
      clicks: z.number().min(0).max(4).optional().describe('Click level, 1 default, 0 mutes.'),
      keys: z.number().min(0).max(4).optional().describe('Key tap level, 1 default, 0 mutes.'),
      scroll: z.number().min(0).max(4).optional().describe('Scroll tick level, 1 default, 0 mutes.'),
      whoosh: z.number().min(0).max(4).optional().describe('Camera whoosh level, 1 default, 0 mutes.'),
      music: z.string().optional().describe("Background bed: 'soft-keys' (warm electric piano) or 'pad' for a generated one, or a path to an audio file the user owns. Off by default."),
      music_level: z.number().min(0).max(4).optional().describe('Bed level, 1 default.'),
    }).optional().describe('Sound options. Audio is AAC 48 kHz, normalized toward -18 LUFS with a limiter.'),
    force: z.boolean().optional().describe('Replace an existing output file.'),
  },
  outputSchema: { video_path: path, look: z.string().optional() },
}, async ({ dir, out, look, energy, seed, zoom, parallax, aspect, trim, cursor, sound, force }) => {
  const video_path = resolve(out ?? join(dir, 'render.mp4'));
  const args = [local('./studio-video.mjs'), '--in', resolve(dir), '--out', video_path];
  if (look !== undefined) args.push('--look', look);
  if (energy !== undefined) args.push('--energy', energy);
  if (seed !== undefined) args.push('--seed', String(seed));
  if (zoom !== undefined) args.push('--zoom', String(zoom));
  if (parallax !== undefined) args.push('--parallax', String(parallax));
  if (aspect !== undefined) args.push('--aspect', aspect);
  if (trim !== undefined) args.push('--trim', trim);
  if (cursor !== undefined) args.push('--cursor', resolve(cursor));
  if (sound?.on === false) args.push('--sound', 'off');
  for (const [k, flag] of [['clicks', '--sound-clicks'], ['keys', '--sound-keys'], ['scroll', '--sound-scroll'], ['whoosh', '--sound-whoosh'], ['music_level', '--music-level']])
    if (sound?.[k] !== undefined) args.push(flag, String(sound[k]));
  if (sound?.music !== undefined) args.push('--music', ['pad', 'soft-keys'].includes(sound.music) ? sound.music : resolve(sound.music));
  if (force) args.push('--force');
  const { stdout } = await run(process.execPath, args, { maxBuffer: 16 << 20 });
  const auto = /auto look: .*/.exec(stdout)?.[0];
  return { video_path, ...(auto && { look: auto }) };
});

tool('list_backdrops', {
  description: 'List every backdrop preset with its family (gradient, print, material, solid, graphic, dark), energy (calm, medium, loud), measured brightness 0 to 1, dominant hues and the content it suits. Use it to pick a look by hand, or pass look auto to render.',
  inputSchema: {},
  outputSchema: { backdrops: z.array(z.object({ name: z.string(), family: z.string(), energy: z.string(), auto: z.boolean(), suits: z.array(z.string()),
    brightness: z.number().optional(), chroma: z.number().optional(), hues: z.array(z.string()) })) },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async () => ({ backdrops: await listBackdrops() }));

tool('preview_backdrops', {
  description: 'Render a contact sheet PNG: one frame of a capture on several backdrops, labelled, so you can compare looks before the full render. By default the top 8 auto candidates (at most two per family); or pass looks. Read the PNG before choosing. Needs Google Chrome.',
  inputSchema: {
    dir: path.describe('Capture directory (screen.mov, events.jsonl, meta.json).'),
    out: path.optional().describe('Output PNG path. Defaults to backdrops.png in dir.'),
    count: z.number().int().min(1).max(40).optional().describe('How many auto candidates. Defaults to 8.'),
    looks: z.array(z.enum(Object.keys(BACKDROPS))).optional().describe('Specific presets to show instead of auto candidates.'),
    energy: ENERGY.optional().describe('Rank candidates for this energy.'),
    seed: z.number().int().min(0).optional(),
    aspect: z.enum(ASPECTS).optional(),
  },
  outputSchema: { sheet_path: path, auto_pick: z.string() },
  annotations: { readOnlyHint: false, openWorldHint: false },
}, async ({ dir, out, count, looks, energy, seed, aspect }) => {
  const sheet_path = resolve(out ?? join(dir, 'backdrops.png'));
  const args = [local('./studio-video.mjs'), '--in', resolve(dir), '--out', sheet_path, '--force', '--preview', looks?.length ? looks.join(',') : String(count ?? 8)];
  if (energy !== undefined) args.push('--energy', energy);
  if (seed !== undefined) args.push('--seed', String(seed));
  if (aspect !== undefined) args.push('--aspect', aspect);
  const { stdout } = await run(process.execPath, args, { maxBuffer: 16 << 20 });
  return { sheet_path, auto_pick: /auto look: .*/.exec(stdout)?.[0] ?? '' };
});

tool('record_web_take', {
  description: 'Run a Framepress web take script in headless Chrome and return the rendered MP4 path.',
  inputSchema: {
    take: path.describe('Path to a .take file.'),
    out: path.optional().describe('Output MP4 path. Defaults to take.mp4 in the working directory.'),
    log: path.optional().describe('Optional output JSON path for the take timeline.'),
  },
  outputSchema: { video_path: path },
}, async ({ take, out, log }) => {
  const video_path = resolve(out ?? 'take.mp4');
  const args = [local('./record.mjs'), '--take', resolve(take), '--out', video_path];
  if (log !== undefined) args.push('--log', resolve(log));
  await run(process.execPath, args, { maxBuffer: 16 << 20 });
  return { video_path };
});

async function shutdown() {
  if (closing) return;
  closing = true;
  await Promise.allSettled([...recordings.values()].map(({ recording }) => recording.stop()));
  process.exit();
}

process.stdin.once('end', shutdown);
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
await server.connect(new StdioServerTransport());
