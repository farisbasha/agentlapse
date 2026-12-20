import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AGENT_COLORS } from '../palette.js';
import { assertTimeline, type Timeline } from '../timeline/schema.js';

export interface ViewerOptions {
  /** Gaps longer than this are compressed (default: 20 minutes). */
  idleGapMs?: number;
  /** Initial theme. Default 'dark'. */
  theme?: 'dark' | 'light';
  /** Title shown in the HUD (default: meta.repo). User-supplied text only. */
  title?: string;
  /** Playback length at 1x in seconds (default: scales with event count, 30-150 s). */
  durationSec?: number;
  /** Show controls/legend (default true). false = clean frames for capture. */
  chrome?: boolean;
  /** Start playing on load (default true). */
  autoplay?: boolean;
}

// dist/src/view/build.js -> <pkg>/assets ; src/view/build.ts -> <pkg>/assets
const ASSETS = new URL('../../../assets/', import.meta.url);
const ASSETS_SRC = new URL('../../assets/', import.meta.url);

function readAsset(name: string): string {
  for (const base of [ASSETS, ASSETS_SRC]) {
    try {
      return readFileSync(fileURLToPath(new URL(name, base)), 'utf8');
    } catch {
      // try next location
    }
  }
  throw new Error(`agentlapse: viewer asset ${name} not found`);
}

/** JSON that is safe to inline inside a <script> element. */
export function inlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/** Build the self-contained, offline viewer HTML for a Timeline. */
export function buildViewerHtml(timeline: Timeline, opts: ViewerOptions = {}): string {
  assertTimeline(timeline);
  const template = readAsset('viewer.html');
  let script = readAsset('viewer.js');
  // Inject the shared agent palette (single source: src/palette.ts).
  const paletteMarker = '/*__AGENT_COLORS__*/ []';
  if (!script.includes(paletteMarker)) throw new Error('agentlapse: viewer asset viewer.js is missing the AGENT_COLORS placeholder');
  script = script.replace(paletteMarker, JSON.stringify(AGENT_COLORS));
  // The script lives inside an inline <script>; a literal "</script" would end it early.
  script = script.replace(/<\/script/gi, '<\\/script');
  const title = opts.title ?? timeline.meta.repo;
  const options: Record<string, unknown> = { theme: opts.theme ?? 'dark', title };
  if (opts.idleGapMs !== undefined) options.idleGapMs = opts.idleGapMs;
  if (opts.durationSec) options.durationSec = opts.durationSec;
  if (opts.chrome === false) options.chrome = false;
  if (opts.autoplay === false) options.autoplay = false;
  const values: Record<string, string> = {
    TITLE: `${escapeHtml(title)} · agentlapse`,
    OPTIONS: inlineJson(options),
    DATA: inlineJson(timeline),
    SCRIPT: script,
  };
  // Single pass so inserted values are never re-scanned for placeholders.
  return template.replace(/__(TITLE|OPTIONS|DATA|SCRIPT)__/g, (_m, key: string) => values[key] as string);
}
