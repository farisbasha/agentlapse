/**
 * Terminal progress bar for `agentlapse export`. On a TTY it redraws one line;
 * otherwise (CI, pipes) it prints a line every 10%.
 */
import type { RenderPhase } from './index.js';

const LABEL: Record<RenderPhase, string> = { setup: 'starting', capture: 'rendering frames', encode: 'encoding', done: 'done' };

export function formatBar(progress: number, width = 24): string {
  const p = Math.min(1, Math.max(0, progress));
  const full = Math.round(p * width);
  return `${'█'.repeat(full)}${'░'.repeat(width - full)} ${String(Math.round(p * 100)).padStart(3)}%`;
}

export function createProgressBar(stream: NodeJS.WriteStream = process.stderr, now: () => number = Date.now) {
  const tty = !!stream.isTTY;
  const start = now();
  let lastBucket = -1;
  let lastLine = '';
  return {
    update(progress: number, info: { frame: number; frames: number; phase: RenderPhase }): void {
      const elapsed = (now() - start) / 1000;
      const eta = progress > 0.02 && progress < 1 ? Math.round((elapsed * (1 - progress)) / progress) : 0;
      const frames = info.phase === 'capture' ? ` ${info.frame}/${info.frames}` : '';
      const line = `${formatBar(progress)}  ${LABEL[info.phase]}${frames}${eta ? `  ~${eta}s left` : ''}`;
      if (tty) {
        if (line !== lastLine) stream.write(`\r\x1b[2K${line}`);
        lastLine = line;
      } else {
        const bucket = Math.floor(progress * 10);
        if (bucket !== lastBucket) {
          stream.write(`${line}\n`);
          lastBucket = bucket;
        }
      }
    },
    done(): void {
      if (tty && lastLine) stream.write('\n');
    },
  };
}
