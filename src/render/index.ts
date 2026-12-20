/**
 * Video renderer: Timeline -> MP4 (H.264) / WebM / animated WebP / README-sized GIF / PNG poster.
 *
 * How it works:
 *  1. Build the self-contained viewer HTML (`buildViewerHtml`) and open it in
 *     the system's headless Chrome over the DevTools pipe (src/render/chrome.ts,
 *     no npm dependencies, nothing downloaded).
 *  2. For every frame in the schedule (src/render/schedule.ts) call the
 *     viewer's deterministic hook `window.agentlapse.seek(progress)`, set the
 *     title/end card opacity, and screenshot the viewport to a numbered PNG.
 *     Identical frames (card holds) are captured once and copied.
 *  3. Close Chrome, then encode with ffmpeg one output at a time
 *     (src/render/ffmpeg.ts). Only one heavy process runs at any moment.
 *
 * The renderer never reads session logs: it only sees the validated Timeline,
 * whose paths are already hashed unless the user passed --real-paths.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertTimeline, type Timeline } from '../timeline/schema.js';
import { cardOverlayScript, cardStats } from './cards.js';
import { Chrome } from './chrome.js';
import { encodeGif, FfmpegMissingError, findFfmpeg, mp4Args, runFfmpeg, webmArgs, webpArgs } from './ffmpeg.js';
import { sizeFor } from './options.js';
import { planFrames } from './schedule.js';

export type RenderFormat = 'mp4' | 'gif' | 'webm' | 'webp' | 'png';
export type RenderAspect = '16:9' | '9:16' | '1:1';
export type RenderTheme = 'dark' | 'light';

export interface RenderOptions {
  timeline: Timeline;
  /** Output file path, or a directory when several formats are requested. */
  out: string;
  /** One or more formats; default ['mp4']. 'png' writes a poster frame. */
  formats?: RenderFormat[];
  /** Default '16:9'. '9:16' is the vertical social cut. */
  aspect?: RenderAspect;
  /** Output width in px (height follows aspect). Default 1920 for 16:9, 1080 for 9:16 and 1:1. */
  width?: number;
  /** Output height in px; overrides the aspect-derived height. */
  height?: number;
  /** Frames per second. Default 30 (GIF-only: 15). */
  fps?: number;
  /** Target video length in seconds; idle gaps are compressed to fit. Default 30. */
  durationSec?: number;
  idleGapMs?: number;
  /** Default 'dark'. */
  theme?: RenderTheme;
  /** Optional title card text (user supplied, e.g. --title). */
  title?: string;
  /** Title and end cards. Default true. */
  cards?: boolean;
  /** Size budget for GIF output in bytes (README-sized). Default 8 MiB. */
  gifMaxBytes?: number;
  /** GIF width in px. Default 800. */
  gifWidth?: number;
  /**
   * UI scale: the scene is laid out at (width / uiScale) CSS px and captured at
   * device scale uiScale, so the HUD and cards stay readable on big or
   * vertical outputs. Default: auto (1080p: 1, vertical/square: 1.5, 4K: 2).
   */
  uiScale?: number;
  /** Scene position (0..1) of the poster frame. Default 0.8. */
  posterAt?: number;
  /** Where temporary frames and the Chrome profile go. Default: $AGENTLAPSE_TMP or the OS temp dir. */
  tmpDir?: string;
  /** Browser executable; default: auto-detect (or $AGENTLAPSE_CHROME). */
  chromePath?: string;
  /** Use this HTML instead of the built-in viewer (tests, custom scenes). Must implement window.agentlapse. */
  viewerHtml?: string;
  /** Progress callback, 0..1. */
  onProgress?: (progress: number, info: { frame: number; frames: number; phase: RenderPhase }) => void;
}

export type RenderPhase = 'setup' | 'capture' | 'encode' | 'done';

export interface RenderResult {
  /** Absolute paths of the files written. */
  files: string[];
  frames: number;
  /** Distinct frames captured (the rest were copies of card holds). */
  captured: number;
  width: number;
  height: number;
  fps: number;
  elapsedMs: number;
  /** GIF encode details when a GIF was written. */
  gif?: { fps: number; width: number; colors: number; bytes: number; fits: boolean };
}

/** Kept for callers that checked for the old stub. */
export class RendererNotImplementedError extends Error {
  constructor() {
    super('agentlapse export: the video renderer is not available in this build.');
    this.name = 'RendererNotImplementedError';
  }
}

export { ChromeMissingError } from './chrome.js';
export { FfmpegMissingError } from './ffmpeg.js';

const KNOWN_EXT = new Set(['.mp4', '.gif', '.webm', '.webp', '.png']);

const SCALES = [3, 2, 1.5, 1.25, 1];

/**
 * Pick a UI scale that divides the output size exactly (so the capture is
 * pixel-exact), no larger than the requested or automatic target.
 */
export function pickUiScale(width: number, height: number, requested?: number): number {
  const short = Math.min(width, height);
  const target = requested ?? (width > height ? short / 1080 : short / 720);
  for (const s of SCALES) {
    if (s > target + 1e-9) continue;
    if (Number.isInteger(width / s) && Number.isInteger(height / s)) return s;
  }
  return 1;
}

/** Map `out` + formats to one file per format. */
export function outputPaths(out: string, formats: RenderFormat[]): Record<RenderFormat, string> {
  let base: string;
  const abs = resolve(out);
  if (out.endsWith('/') || out.endsWith('\\') || (existsSync(abs) && statSync(abs).isDirectory())) base = join(abs, 'agentlapse');
  else if (KNOWN_EXT.has(extname(abs).toLowerCase())) base = abs.slice(0, -extname(abs).length);
  else base = abs;
  const res = {} as Record<RenderFormat, string>;
  for (const f of formats) res[f] = `${base}.${f}`;
  return res;
}

async function loadViewerHtml(timeline: Timeline, theme: RenderTheme, idleGapMs?: number): Promise<string> {
  // Resolved at runtime so the renderer has no compile-time edge into the viewer.
  const mod = (await import(new URL('../view/build.js', import.meta.url).href)) as {
    buildViewerHtml: (tl: Timeline, opts?: Record<string, unknown>) => string;
  };
  return mod.buildViewerHtml(timeline, { theme, chrome: false, autoplay: false, idleGapMs });
}

export async function render(options: RenderOptions): Promise<RenderResult> {
  const t0 = Date.now();
  assertTimeline(options.timeline);
  const formats: RenderFormat[] = options.formats?.length ? [...new Set(options.formats)] : ['mp4'];
  const videoFormats = formats.filter((f) => f !== 'png');
  const gifOnly = videoFormats.length === 1 && videoFormats[0] === 'gif';
  const aspect = options.aspect ?? '16:9';
  const base = sizeFor(aspect, options.width);
  const width = base.width;
  const height = options.height ? Math.max(2, Math.round(options.height / 2) * 2) : base.height;
  const fps = options.fps ?? (gifOnly ? 15 : 30);
  const durationSec = options.durationSec ?? 30;
  const theme = options.theme ?? 'dark';
  const report = options.onProgress ?? (() => {});

  // Fail fast, before Chrome starts, if ffmpeg or an encoder is missing.
  const ff = videoFormats.length ? findFfmpeg() : undefined;
  if (ff && formats.includes('mp4') && !ff.encoders.libx264) throw new FfmpegMissingError('with libx264 for MP4');
  if (ff && formats.includes('webm') && !ff.encoders.libvpxVp9) throw new FfmpegMissingError('with libvpx-vp9 for WebM');
  if (ff && formats.includes('webp') && !ff.encoders.libwebpAnim) throw new FfmpegMissingError('with libwebp_anim for animated WebP');
  if (ff && formats.includes('gif') && !ff.encoders.gif) throw new FfmpegMissingError('with the gif encoder');

  const schedule = planFrames({ durationSec, fps, cards: options.cards !== false });
  const paths = outputPaths(options.out, formats);
  for (const p of Object.values(paths)) mkdirSync(dirname(p), { recursive: true });

  const tmpRoot = options.tmpDir ?? process.env.AGENTLAPSE_TMP ?? tmpdir();
  mkdirSync(tmpRoot, { recursive: true });
  const work = mkdtempSync(join(tmpRoot, 'agentlapse-render-'));
  const framesDir = join(work, 'frames');
  mkdirSync(framesDir);
  const total = schedule.frames.length;
  const files: string[] = [];
  let captured = 0;
  let gifInfo: RenderResult['gif'];

  try {
    report(0, { frame: 0, frames: total, phase: 'setup' });
    const html = options.viewerHtml ?? (await loadViewerHtml(options.timeline, theme, options.idleGapMs));
    const htmlPath = join(work, 'scene.html');
    writeFileSync(htmlPath, html);

    const chrome = await Chrome.launch({ ...(options.chromePath ? { executable: options.chromePath } : {}), tmpRoot: work });
    try {
      const ui = pickUiScale(width, height, options.uiScale);
      const cssW = width / ui;
      const cssH = height / ui;
      const page = await chrome.newPage(cssW, cssH, ui);
      await page.goto(pathToFileURL(htmlPath).href);
      const hasApi = await page.evaluate<boolean>(
        `(async () => { for (let i = 0; i < 200 && !window.agentlapse; i++) await new Promise(r => setTimeout(r, 25)); if (!window.agentlapse) return false; await window.agentlapse.ready; return true; })()`,
      );
      if (!hasApi) throw new Error('renderer: the scene page does not expose window.agentlapse');
      await page.evaluate(
        `(() => { const a = window.agentlapse; a.setChrome && a.setChrome(false); a.setTheme && a.setTheme(${JSON.stringify(theme)}); a.setSize && a.setSize(${cssW}, ${cssH}, ${ui}); return true; })()`,
      );
      await page.evaluate(cardOverlayScript(cardStats(options.timeline, schedule.sceneSec, options.title), theme));
      // Let layout and fonts settle once before the first capture.
      await page.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');

      const shoot = async (progress: number, card: string | null, opacity: number): Promise<Buffer> => {
        await page.evaluate(`(() => { window.agentlapse.seek(${progress}); window.__alCard(${JSON.stringify(card)}, ${opacity}); return true; })()`);
        return page.screenshot();
      };

      if (videoFormats.length) {
        const seen = new Map<string, string>();
        for (const fr of schedule.frames) {
          const file = join(framesDir, `${String(fr.index).padStart(5, '0')}.png`);
          const prev = seen.get(fr.key);
          if (prev) copyFileSync(prev, file);
          else {
            writeFileSync(file, await shoot(fr.progress, fr.card, fr.cardOpacity));
            seen.set(fr.key, file);
            captured++;
          }
          if (fr.index % 3 === 0 || fr.index === total - 1) {
            report(((fr.index + 1) / total) * 0.85, { frame: fr.index + 1, frames: total, phase: 'capture' });
          }
        }
      }
      if (paths.png) {
        writeFileSync(paths.png, await shoot(options.posterAt ?? 0.8, null, 0));
        files.push(paths.png);
      }
    } finally {
      await chrome.close();
    }

    // Encode one output at a time.
    const encodeSteps = videoFormats.length;
    let step = 0;
    const enc = () => report(0.85 + (0.15 * step) / Math.max(1, encodeSteps), { frame: total, frames: total, phase: 'encode' });
    for (const f of videoFormats) {
      enc();
      const out = paths[f];
      // biome-ignore lint/style/noNonNullAssertion: ff exists when there are video formats
      const bin = ff!.path;
      if (f === 'mp4') await runFfmpeg(bin, mp4Args(framesDir, fps, out));
      else if (f === 'webm') await runFfmpeg(bin, webmArgs(framesDir, fps, out));
      else if (f === 'webp') await runFfmpeg(bin, webpArgs(framesDir, fps, out));
      else if (f === 'gif') {
        const r = await encodeGif(bin, framesDir, fps, out, options.gifMaxBytes ?? 8 * 1024 * 1024, Math.min(options.gifWidth ?? 800, width));
        gifInfo = { ...r.step, bytes: r.bytes, fits: r.fits };
      }
      files.push(out);
      step++;
    }
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
  report(1, { frame: total, frames: total, phase: 'done' });
  return {
    files: files.sort(),
    frames: videoFormats.length ? total : 0,
    captured,
    width,
    height,
    fps,
    elapsedMs: Date.now() - t0,
    ...(gifInfo ? { gif: gifInfo } : {}),
  };
}
