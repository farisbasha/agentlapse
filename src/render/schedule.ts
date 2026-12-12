/**
 * Frame scheduling for the video renderer.
 *
 * A render is a fixed number of frames (`durationSec * fps`). Each frame shows
 * the scene at some playback position (0..1 of the viewer's compressed
 * playback; the viewer compresses idle gaps itself) with an optional card
 * (title or end) layered on top at some opacity.
 *
 *   |-- title hold --|-- fade --|------------ scene ------------|-- fade --|-- end hold --|
 *   card=title 1.0    title 1..0  scene 0 -> 1                    end 0..1   end 1.0
 *
 * The scene runs from progress 0 while the title fades out, reaches 1 as the
 * end card starts to fade in, and holds at 1 underneath the end card. Frames
 * that look identical (same scene position, same card, same opacity) share a
 * `key`, so the renderer captures each distinct image once.
 *
 * Pure and deterministic: no clocks, no randomness.
 */

export type CardKind = 'title' | 'end';

export interface ScheduleOptions {
  /** Total video length in seconds (cards included). */
  durationSec: number;
  fps: number;
  /** Show title and end cards. Default true. */
  cards?: boolean;
  /** Title card length in seconds (hold + fade). Default: min(2.2, 12% of duration). */
  titleSec?: number;
  /** End card length in seconds (fade + hold). Default: min(3, 16% of duration). */
  endSec?: number;
  /** Crossfade length in seconds, taken from inside each card. Default: min(0.5, card/3). */
  fadeSec?: number;
}

export interface FramePlan {
  index: number;
  /** Scene playback position, 0..1. */
  progress: number;
  /** Card on top of the scene, if any. */
  card: CardKind | null;
  /** Card opacity, 0..1 (0 when card is null). */
  cardOpacity: number;
  /** Frames with the same key render to the same image. */
  key: string;
}

export interface Schedule {
  fps: number;
  frames: FramePlan[];
  /** Seconds of scene playback (excludes the card holds). */
  sceneSec: number;
  titleSec: number;
  endSec: number;
  /** Number of distinct images to capture. */
  uniqueFrames: number;
}

export const MIN_DURATION_SEC = 1;
export const MAX_DURATION_SEC = 600;
export const MIN_FPS = 1;
export const MAX_FPS = 60;

const round4 = (x: number): number => Math.round(x * 10_000) / 10_000;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** Smooth ease for fades so the cards do not pop. */
export function smoothstep(x: number): number {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

export function frameCount(durationSec: number, fps: number): number {
  return Math.max(1, Math.round(durationSec * fps));
}

export function planFrames(opts: ScheduleOptions): Schedule {
  const { durationSec, fps } = opts;
  if (!Number.isFinite(durationSec) || durationSec < MIN_DURATION_SEC || durationSec > MAX_DURATION_SEC) {
    throw new RangeError(`duration must be between ${MIN_DURATION_SEC} and ${MAX_DURATION_SEC} seconds (got ${durationSec})`);
  }
  if (!Number.isFinite(fps) || fps < MIN_FPS || fps > MAX_FPS) {
    throw new RangeError(`fps must be between ${MIN_FPS} and ${MAX_FPS} (got ${fps})`);
  }
  const n = frameCount(durationSec, fps);
  const cards = opts.cards !== false;
  let titleSec = cards ? (opts.titleSec ?? Math.min(2.2, durationSec * 0.12)) : 0;
  let endSec = cards ? (opts.endSec ?? Math.min(3, durationSec * 0.16)) : 0;
  // Cards may never eat more than half of the video.
  const cardTotal = titleSec + endSec;
  if (cardTotal > durationSec * 0.5) {
    const k = (durationSec * 0.5) / cardTotal;
    titleSec *= k;
    endSec *= k;
  }
  const titleFade = cards ? (opts.fadeSec ?? Math.min(0.5, titleSec / 3)) : 0;
  const endFade = cards ? (opts.fadeSec ?? Math.min(0.5, endSec / 3)) : 0;

  // Scene runs from the start of the title fade to the start of the end hold.
  const sceneStart = titleSec - titleFade;
  const sceneEnd = durationSec - endSec + endFade;
  const sceneSec = Math.max(1e-6, sceneEnd - sceneStart);

  const frames: FramePlan[] = [];
  const keys = new Set<string>();
  for (let i = 0; i < n; i++) {
    // Sample at the frame's start time; the last frame lands on the end hold.
    const t = n === 1 ? 0 : (i / (n - 1)) * durationSec;
    let progress = clamp01((t - sceneStart) / sceneSec);
    let card: CardKind | null = null;
    let cardOpacity = 0;
    if (cards && t < titleSec) {
      card = 'title';
      cardOpacity = t < sceneStart ? 1 : 1 - smoothstep((t - sceneStart) / titleFade);
    } else if (cards && t > durationSec - endSec) {
      card = 'end';
      const fadeStart = durationSec - endSec;
      cardOpacity = t >= sceneEnd ? 1 : smoothstep((t - fadeStart) / endFade);
    }
    if (card && cardOpacity <= 0) {
      card = null;
      cardOpacity = 0;
    }
    progress = round4(progress);
    cardOpacity = round4(cardOpacity);
    // A fully opaque card hides the scene, so the scene position does not matter.
    const key = card && cardOpacity >= 1 ? `${card}:1` : `${progress}|${card ?? '-'}:${cardOpacity}`;
    keys.add(key);
    frames.push({ index: i, progress, card, cardOpacity, key });
  }
  return { fps, frames, sceneSec: round4(sceneSec), titleSec: round4(titleSec), endSec: round4(endSec), uniqueFrames: keys.size };
}

/**
 * How much real time one second of scene playback covers, for the end card
 * ("9 days -> 15 s"). Uses real elapsed time, not active time.
 */
export function compressionRatio(realMs: number, sceneSec: number): number {
  if (!(realMs > 0) || !(sceneSec > 0)) return 0;
  return realMs / 1000 / sceneSec;
}

/** Human-friendly span: "45 min", "6 h", "9 days", "3 months". */
export function formatSpan(ms: number): string {
  const min = ms / 60_000;
  if (min < 1) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (min < 90) return `${Math.round(min)} min`;
  const h = min / 60;
  if (h < 36) return `${Math.round(h)} h`;
  const d = h / 24;
  if (d < 60) return `${Math.round(d)} day${Math.round(d) === 1 ? '' : 's'}`;
  const mo = d / 30.44;
  if (mo < 24) return `${Math.round(mo)} months`;
  return `${Math.round(d / 365.25)} years`;
}
