/**
 * ffmpeg detection and encoding (MP4 / WebM / WebP / GIF) from a numbered PNG frame
 * sequence. Output is byte-for-byte reproducible for the same frames and
 * ffmpeg build: bitexact flags, no metadata, fixed encoder settings.
 */
import { spawn, spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';

export class FfmpegMissingError extends Error {
  constructor(detail = '') {
    super(
      [
        `agentlapse export needs ffmpeg${detail ? ` (${detail})` : ''}, and it was not found.`,
        '',
        'Install it, then run the command again:',
        '  macOS:          brew install ffmpeg',
        '  Debian/Ubuntu:  sudo apt install ffmpeg',
        '  Fedora:         sudo dnf install ffmpeg',
        '  Windows:        winget install Gyan.FFmpeg',
        '',
        'Or point agentlapse at a binary: AGENTLAPSE_FFMPEG=/path/to/ffmpeg',
        'No ffmpeg? `agentlapse view` writes the interactive HTML timelapse without it.',
      ].join('\n'),
    );
    this.name = 'FfmpegMissingError';
  }
}

export interface FfmpegInfo {
  path: string;
  version: string;
  encoders: { libx264: boolean; libvpxVp9: boolean; libwebpAnim: boolean; gif: boolean };
}

let cached: FfmpegInfo | undefined;

/** Find ffmpeg ($AGENTLAPSE_FFMPEG, $FFMPEG_PATH, then PATH) and its encoders. */
export function findFfmpeg(env: NodeJS.ProcessEnv = process.env): FfmpegInfo {
  if (cached && env === process.env) return cached;
  const candidates = [env.AGENTLAPSE_FFMPEG, env.FFMPEG_PATH, 'ffmpeg'].filter((x): x is string => !!x);
  for (const path of candidates) {
    const v = spawnSync(path, ['-hide_banner', '-version'], { encoding: 'utf8' });
    if (v.status !== 0 || !v.stdout) continue;
    const version = /ffmpeg version (\S+)/.exec(v.stdout)?.[1] ?? 'unknown';
    const e = spawnSync(path, ['-hide_banner', '-encoders'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    const list = e.stdout ?? '';
    const info: FfmpegInfo = {
      path,
      version,
      encoders: {
        libx264: /\slibx264\s/.test(list),
        libvpxVp9: /\slibvpx-vp9\s/.test(list),
        libwebpAnim: /\slibwebp_anim\s/.test(list),
        gif: /\sgif\s/.test(list),
      },
    };
    if (env === process.env) cached = info;
    return info;
  }
  throw new FfmpegMissingError();
}

const BITEXACT = ['-fflags', '+bitexact', '-flags:v', '+bitexact', '-map_metadata', '-1'];

/** Input args for a frame directory written as 00000.png, 00001.png, ... */
export function frameInput(dir: string, fps: number): string[] {
  return ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', join(dir, '%05d.png')];
}

export function mp4Args(dir: string, fps: number, out: string, opts: { crf?: number; scaleWidth?: number } = {}): string[] {
  const vf = opts.scaleWidth ? ['-vf', `scale=${opts.scaleWidth}:-2:flags=lanczos`] : [];
  return [
    ...frameInput(dir, fps),
    ...vf,
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    String(opts.crf ?? 18),
    '-tune',
    'animation',
    '-pix_fmt',
    'yuv420p',
    '-profile:v',
    'high',
    '-movflags',
    '+faststart',
    ...BITEXACT,
    out,
  ];
}

export function webmArgs(dir: string, fps: number, out: string): string[] {
  return [...frameInput(dir, fps), '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-row-mt', '1', '-pix_fmt', 'yuv420p', ...BITEXACT, out];
}

export function webpArgs(dir: string, fps: number, out: string): string[] {
  return [...frameInput(dir, fps), '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', '70', '-loop', '0', ...BITEXACT, out];
}

/** One rung of the GIF size ladder. */
export interface GifStep {
  fps: number;
  width: number;
  colors: number;
}

/**
 * GIF size ladder: try the nicest settings first, then trade frame rate,
 * colours and width until the file fits the budget.
 */
export function gifLadder(maxWidth = 800, maxFps = 15): GifStep[] {
  const w = (k: number) => Math.min(maxWidth, Math.round((maxWidth * k) / 2) * 2);
  const f = (x: number) => Math.min(maxFps, x);
  const steps: GifStep[] = [
    { fps: f(15), width: w(1), colors: 256 },
    { fps: f(12), width: w(1), colors: 192 },
    { fps: f(10), width: w(1), colors: 128 },
    { fps: f(10), width: w(0.9), colors: 96 },
    { fps: f(8), width: w(0.8), colors: 64 },
    { fps: f(6), width: w(0.7), colors: 48 },
  ];
  const seen = new Set<string>();
  return steps.filter((s) => {
    const k = `${s.fps}/${s.width}/${s.colors}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Single-command two-pass GIF: palettegen over the whole clip (diff mode so
 * colours go to what moves), then paletteuse with a light ordered dither,
 * which compresses far better than error diffusion on glowing particles.
 */
export function gifArgs(dir: string, inputFps: number, out: string, step: GifStep): string[] {
  const filter = [
    `fps=${step.fps},scale=${step.width}:-2:flags=lanczos,split[a][b]`,
    `[a]palettegen=max_colors=${step.colors}:stats_mode=diff:reserve_transparent=0[p]`,
    '[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
  ].join(';');
  return [...frameInput(dir, inputFps), '-filter_complex', filter, '-loop', '0', ...BITEXACT, out];
}

export function runFfmpeg(ffmpeg: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString()).slice(-4000);
    });
    p.on('error', (e) => reject(e));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}\n${err.trim()}`))));
  });
}

/** Encode a GIF under `maxBytes`, walking the ladder. Returns the step used. */
export async function encodeGif(
  ffmpeg: string,
  dir: string,
  inputFps: number,
  out: string,
  maxBytes: number,
  maxWidth = 800,
): Promise<{ step: GifStep; bytes: number; fits: boolean }> {
  const ladder = gifLadder(maxWidth, Math.min(15, inputFps));
  let last: { step: GifStep; bytes: number } | undefined;
  for (const step of ladder) {
    await runFfmpeg(ffmpeg, gifArgs(dir, inputFps, out, step));
    const bytes = statSync(out).size;
    last = { step, bytes };
    if (bytes <= maxBytes) return { ...last, fits: true };
  }
  // biome-ignore lint/style/noNonNullAssertion: ladder is never empty
  return { ...last!, fits: false };
}
