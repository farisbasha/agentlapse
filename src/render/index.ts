/**
 * Video renderer interface (MP4 / GIF / 9:16 vertical cut).
 *
 * OWNED BY THE RENDERER LANE. Lane 1 only defines the contract and a stub so
 * `agentlapse export` compiles and fails with a clear message until the
 * implementation lands. Inputs are always a validated `Timeline` whose paths
 * are already hashed unless the user passed --real-paths — the renderer must
 * never read session logs itself.
 *
 * Suggested implementation (see DESIGN.md "Renderer contract"): load the
 * self-contained viewer HTML from `buildViewerHtml()` in headless Chrome
 * (or draw with a node canvas), call the deterministic frame hook
 * `window.agentlapse.seek(progress)` per frame, screenshot the canvas, and pipe
 * the frames to ffmpeg.
 */
import type { Timeline } from '../timeline/schema.js';

export type RenderFormat = 'mp4' | 'gif' | 'webm';
export type RenderAspect = '16:9' | '9:16' | '1:1';
export type RenderTheme = 'dark' | 'light';

export interface RenderOptions {
  timeline: Timeline;
  /** Output file path, or a directory when several formats are requested. */
  out: string;
  /** One or more formats; default ['mp4']. */
  formats?: RenderFormat[];
  /** Default '16:9'. '9:16' is the vertical social cut. */
  aspect?: RenderAspect;
  /** Output width in px (height follows aspect). Default 1920 for 16:9, 1080 for 9:16. */
  width?: number;
  /** Frames per second. Default 30 (GIF: 15). */
  fps?: number;
  /** Target video length in seconds; idle gaps are compressed to fit. Default 30. */
  durationSec?: number;
  /** Default 'dark'. */
  theme?: RenderTheme;
  /** Optional title card text (user supplied, e.g. --title). */
  title?: string;
  /** Size budget for GIF output in bytes (README-sized). Default 8 MiB. */
  gifMaxBytes?: number;
  /** Progress callback, 0..1. */
  onProgress?: (progress: number, info: { frame: number; frames: number }) => void;
}

export interface RenderResult {
  /** Absolute paths of the files written. */
  files: string[];
  frames: number;
  elapsedMs: number;
}

export class RendererNotImplementedError extends Error {
  constructor() {
    super('agentlapse export: the video renderer is not available in this build yet. Use `agentlapse view` for the interactive HTML timelapse.');
    this.name = 'RendererNotImplementedError';
  }
}

/**
 * Render a Timeline to video/GIF files.
 * TODO(renderer lane): implement in src/render/ (keep this signature).
 */
export async function render(_options: RenderOptions): Promise<RenderResult> {
  throw new RendererNotImplementedError();
}
