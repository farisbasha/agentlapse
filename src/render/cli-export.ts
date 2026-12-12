/**
 * `agentlapse export`: flags -> render plans -> files, with a progress bar.
 * Called from src/cli.ts with an already loaded (and privacy-filtered) Timeline.
 */
import type { Timeline } from '../timeline/schema.js';
import { render } from './index.js';
import { type ExportFlagValues, resolveExportOptions } from './options.js';
import { createProgressBar } from './progress.js';

export interface ExportIO {
  out: (s: string) => void;
  err: (s: string) => void;
}

const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`;

export async function runExport(timeline: Timeline, values: ExportFlagValues & { quiet?: boolean }, io: ExportIO): Promise<number> {
  let plans: ReturnType<typeof resolveExportOptions>;
  try {
    plans = resolveExportOptions(values, timeline.meta.demo ? 'agentlapse-demo' : 'agentlapse');
  } catch (e) {
    io.err(`agentlapse: ${(e as Error).message}`);
    return 2;
  }
  for (const plan of plans) {
    const bar = values.quiet ? undefined : createProgressBar();
    if (!values.quiet)
      io.err(`agentlapse: ${plan.formats.join(' + ')} at ${plan.width}x${plan.height}${timeline.meta.privacy.hashedPaths ? ' · paths hashed' : ''}`);
    try {
      const res = await render({
        timeline,
        out: plan.out,
        formats: plan.formats,
        aspect: plan.aspect,
        width: plan.width,
        height: plan.height,
        theme: plan.theme,
        cards: plan.cards,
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
    } catch (e) {
      bar?.done();
      io.err(`agentlapse: ${(e as Error).message}`);
      return 1;
    }
  }
  return 0;
}
