/**
 * `agentlapse export`: flags -> render plans -> files, with a progress bar.
 * Called from src/cli.ts with an already loaded (and privacy-filtered) Timeline.
 */
import path from 'node:path';
import type { Timeline } from '../timeline/schema.js';
import { render } from './index.js';
import { type ExportFlagValues, resolveExportOptions } from './options.js';
import { createProgressBar } from './progress.js';

export interface ExportIO {
  out: (s: string) => void;
  err: (s: string) => void;
}

const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * Lines telling the user how to embed what was just exported: a Markdown and an
 * HTML snippet for the first GIF or WebP, with its path relative to `cwd`.
 */
export function shareHint(files: string[], cwd: string, title?: string): string[] {
  const image = files.find((f) => f.toLowerCase().endsWith('.gif')) ?? files.find((f) => f.toLowerCase().endsWith('.webp'));
  if (!image) return [];
  let rel = path.relative(cwd, image);
  if (path.isAbsolute(rel)) rel = image; // another drive on Windows
  rel = rel.split(path.sep).join('/');
  const url = /[\s()<>]/.test(rel) ? `<${rel}>` : rel;
  const text = (title?.trim() || 'agentlapse timelapse').replace(/\s*\n\s*/g, ' ');
  const alt = text.replace(/[[\]]/g, ' ');
  const altAttr = text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const src = rel.replace(/"/g, '%22');
  return [
    'Share it: paste one of these into your README (paths relative to this folder):',
    `  ![${alt}](${url})`,
    `  <img src="${src}" width="800" alt="${altAttr}">`,
  ];
}

export async function runExport(
  timeline: Timeline,
  values: ExportFlagValues & { quiet?: boolean; title?: string },
  io: ExportIO,
  idleGapMs?: number,
  renderFn: typeof render = render,
): Promise<number> {
  let plans: ReturnType<typeof resolveExportOptions>;
  try {
    plans = resolveExportOptions(values, timeline.meta.demo ? 'agentlapse-demo' : 'agentlapse');
  } catch (e) {
    io.err(`agentlapse: ${(e as Error).message}`);
    return 2;
  }
  const written: string[] = [];
  for (const plan of plans) {
    const bar = values.quiet ? undefined : createProgressBar();
    if (!values.quiet)
      io.err(`agentlapse: ${plan.formats.join(' + ')} at ${plan.width}x${plan.height}${timeline.meta.privacy.hashedPaths ? ' · paths hashed' : ''}`);
    try {
      const res = await renderFn({
        timeline,
        out: plan.out,
        formats: plan.formats,
        aspect: plan.aspect,
        width: plan.width,
        height: plan.height,
        theme: plan.theme,
        cards: plan.cards,
        ...(idleGapMs !== undefined && { idleGapMs }),
        ...(plan.fps !== undefined && { fps: plan.fps }),
        ...(plan.durationSec !== undefined && { durationSec: plan.durationSec }),
        ...(plan.title !== undefined && { title: plan.title }),
        ...(plan.gifMaxBytes !== undefined && { gifMaxBytes: plan.gifMaxBytes }),
        ...(bar && { onProgress: bar.update }),
      });
      bar?.done();
      if (res.gif && !res.gif.fits)
        io.err(`agentlapse: warning: GIF is ${mb(res.gif.bytes)}, over the budget even at the smallest settings; try --duration 10`);
      for (const f of res.files) io.out(f);
      written.push(...res.files);
    } catch (e) {
      bar?.done();
      io.err(`agentlapse: ${(e as Error).message}`);
      return 1;
    }
  }
  // stderr, so stdout stays a plain list of written files.
  if (!values.quiet) for (const line of shareHint(written, process.cwd(), values.title)) io.err(line);
  return 0;
}
