/**
 * Export option parsing for `agentlapse export`, kept next to the renderer so
 * the CLI can stay thin:
 *
 *   import { EXPORT_FLAGS, resolveExportOptions } from './render/options.js';
 *   const { values } = parseArgs({ options: { ...EXPORT_FLAGS, ...common }, ... });
 *   const plans = resolveExportOptions(values);   // one RenderOptions-like plan per output
 *
 * Flags: --gif --mp4 --webm --poster --vertical, --size, --duration, --fps,
 * --theme, --title, --no-cards, --gif-max-mb, --out.
 */
import type { RenderAspect, RenderFormat, RenderTheme } from './index.js';

export interface Size {
  width: number;
  height: number;
  aspect: RenderAspect;
}

const PRESETS: Record<string, Size> = {
  '480p': { width: 854, height: 480, aspect: '16:9' },
  '720p': { width: 1280, height: 720, aspect: '16:9' },
  '1080p': { width: 1920, height: 1080, aspect: '16:9' },
  '1440p': { width: 2560, height: 1440, aspect: '16:9' },
  '4k': { width: 3840, height: 2160, aspect: '16:9' },
  vertical: { width: 1080, height: 1920, aspect: '9:16' },
  '9:16': { width: 1080, height: 1920, aspect: '9:16' },
  '16:9': { width: 1920, height: 1080, aspect: '16:9' },
  square: { width: 1080, height: 1080, aspect: '1:1' },
  '1:1': { width: 1080, height: 1080, aspect: '1:1' },
};

export const SIZE_PRESETS = Object.keys(PRESETS);

/** Even dimensions are required by yuv420p H.264. */
const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

export function aspectOf(width: number, height: number): RenderAspect {
  const r = width / height;
  if (Math.abs(r - 1) < 0.05) return '1:1';
  return r < 1 ? '9:16' : '16:9';
}

/** Default output size for an aspect, optionally overriding the width. */
export function sizeFor(aspect: RenderAspect = '16:9', width?: number): Size {
  const [aw, ah] = aspect.split(':').map(Number) as [number, number];
  const w = even(width ?? (aspect === '16:9' ? 1920 : 1080));
  return { width: w, height: even((w * ah) / aw), aspect };
}

/** Parse "1080p", "720p", "4k", "vertical", "square", "1280x720" or "1280". */
export function parseSize(input: string): Size {
  const s = input.trim().toLowerCase();
  const preset = PRESETS[s];
  if (preset) return { ...preset };
  const m = /^(\d{2,5})\s*[x×:]\s*(\d{2,5})$/.exec(s);
  if (m) {
    const width = even(Number(m[1]));
    const height = even(Number(m[2]));
    checkDims(width, height, input);
    return { width, height, aspect: aspectOf(width, height) };
  }
  if (/^\d{2,5}$/.test(s)) {
    const size = sizeFor('16:9', Number(s));
    checkDims(size.width, size.height, input);
    return size;
  }
  throw new RangeError(`--size: expected one of ${SIZE_PRESETS.join(', ')} or WIDTHxHEIGHT (got "${input}")`);
}

function checkDims(w: number, h: number, input: string): void {
  if (w < 160 || h < 160 || w > 4096 || h > 4096) {
    throw new RangeError(`--size: ${input} is out of range (160..4096 px per side)`);
  }
}

/** node:util parseArgs option config for the export flags. */
export const EXPORT_FLAGS = {
  gif: { type: 'boolean' },
  mp4: { type: 'boolean' },
  webm: { type: 'boolean' },
  poster: { type: 'boolean' },
  vertical: { type: 'boolean' },
  size: { type: 'string' },
  duration: { type: 'string' },
  fps: { type: 'string' },
  theme: { type: 'string' },
  title: { type: 'string' },
  'no-cards': { type: 'boolean' },
  'gif-max-mb': { type: 'string' },
  out: { type: 'string', short: 'o' },
} as const;

export interface ExportFlagValues {
  gif?: boolean;
  mp4?: boolean;
  webm?: boolean;
  poster?: boolean;
  vertical?: boolean;
  size?: string;
  duration?: string;
  fps?: string;
  theme?: string;
  title?: string;
  'no-cards'?: boolean;
  'gif-max-mb'?: string;
  out?: string;
  [k: string]: unknown;
}

export interface ExportPlan {
  out: string;
  formats: RenderFormat[];
  aspect: RenderAspect;
  width: number;
  height: number;
  fps?: number;
  durationSec?: number;
  theme: RenderTheme;
  title?: string;
  cards: boolean;
  gifMaxBytes?: number;
}

function num(flag: string, v: string | undefined, min: number, max: number): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(String(v).replace(/s$/i, ''));
  if (!Number.isFinite(n) || n < min || n > max) throw new RangeError(`--${flag}: expected a number between ${min} and ${max} (got "${v}")`);
  return n;
}

/**
 * Turn export flags into render plans. Default (no format flag): MP4 + poster.
 * `--vertical` adds a second 1080x1920 MP4 plan (`<name>-vertical.mp4`) unless
 * --size already asks for a vertical size.
 */
export function resolveExportOptions(values: ExportFlagValues, defaultOut = 'agentlapse'): ExportPlan[] {
  const theme = (values.theme ?? 'dark') as RenderTheme;
  if (theme !== 'dark' && theme !== 'light') throw new RangeError(`--theme: expected dark or light (got "${values.theme}")`);
  let formats: RenderFormat[] = [];
  if (values.mp4) formats.push('mp4');
  if (values.gif) formats.push('gif');
  if (values.webm) formats.push('webm');
  if (values.poster) formats.push('png');
  if (formats.length === 0) formats = values.vertical ? [] : ['mp4', 'png'];
  const size = values.size ? parseSize(values.size) : formats.length === 1 && formats[0] === 'gif' ? sizeFor('16:9', 1280) : sizeFor('16:9');
  const durationSec = num('duration', values.duration, 1, 600);
  const fps = num('fps', values.fps, 1, 60);
  const gifMb = num('gif-max-mb', values['gif-max-mb'], 0.5, 100);
  const common = {
    theme,
    cards: !values['no-cards'],
    ...(values.title ? { title: values.title } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(fps !== undefined ? { fps } : {}),
    ...(gifMb !== undefined ? { gifMaxBytes: Math.round(gifMb * 1024 * 1024) } : {}),
  };
  const out = values.out ?? defaultOut;
  const plans: ExportPlan[] = [];
  if (formats.length > 0) plans.push({ out, formats, ...size, ...common });
  if (values.vertical && size.aspect !== '9:16') {
    const v = sizeFor('9:16');
    plans.push({ out: withSuffix(out, '-vertical'), formats: ['mp4'], ...v, ...common });
  }
  return plans;
}

/** "out/demo.mp4" -> "out/demo-vertical.mp4"; "out/" stays a directory. */
export function withSuffix(out: string, suffix: string): string {
  if (out.endsWith('/') || out.endsWith('\\')) return `${out}agentlapse${suffix}`;
  const m = /^(.*?)(\.[a-z0-9]{2,4})?$/i.exec(out);
  return `${m?.[1] ?? out}${suffix}${m?.[2] ?? ''}`;
}
