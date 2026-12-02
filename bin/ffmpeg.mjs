// Finds an FFmpeg binary: FFMPEG_BIN, then the ffmpeg-static download, then ffmpeg on PATH
// (plus the Homebrew prefixes, which GUI-launched agents often leave off PATH).
// npm 12 blocks ffmpeg-static's install script unless it is allowed, so the download can be missing.
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';

const runnable = (p) => { try { accessSync(p, constants.X_OK); return true; } catch { return false; } };
let found;

export function ffmpegPath() {
  if (found) return found;
  const dirs = [...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean);
  const candidates = [process.env.FFMPEG_BIN, ffmpegStatic, ...dirs.map((d) => join(d, 'ffmpeg'))];
  found = candidates.find((p) => p && runnable(p));
  if (!found) throw Error([
    'FFmpeg not found. Framepress needs it to encode video. Any one of these fixes it:',
    '  npm install -g framepress --allow-scripts=ffmpeg-static   (npm 12 blocks the FFmpeg download without it)',
    '  brew install ffmpeg                                         (or put any ffmpeg on PATH)',
    '  export FFMPEG_BIN=/path/to/ffmpeg',
  ].join('\n'));
  return found;
}
