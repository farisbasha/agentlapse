/**
 * Fast JSONL scanning: read a file in large chunks and decode only the lines
 * that contain one of a few byte needles, instead of splitting and decoding
 * every line (logs can be many GB, and almost all lines are irrelevant).
 */
import type { FileHandle } from 'node:fs/promises';

const CHUNK = 1 << 20;
const NL = 10;

export interface ScanHandlers {
  /** Needles that always select a line. */
  needles: Buffer[];
  /** Extra needle that selects a line only while `extraActive()` is true (checked before each search). */
  extra?: Buffer;
  extraActive?: () => boolean;
  /**
   * Called for each selected line, in file order, with its absolute byte offset and the raw bytes
   * (without the newline). `complete` is false only for a final line with no trailing newline.
   */
  onLine: (line: Buffer, offset: number, complete: boolean) => void;
}

/**
 * Scan `fh` from byte `start` to EOF. Returns the offset just past the last complete
 * line (the point a later scan of the same, appended file can resume from).
 */
export async function scanLines(fh: FileHandle, start: number, h: ScanHandlers): Promise<number> {
  let pos = start;
  // Bytes of an unfinished line carried over from earlier chunks, starting at `carryAt`.
  let carry: Buffer[] = [];
  let carryLen = 0;
  let carryAt = start;
  let resume = start;
  for (;;) {
    const chunk = Buffer.allocUnsafe(CHUNK);
    const { bytesRead } = await fh.read(chunk, 0, CHUNK, pos);
    if (bytesRead === 0) break;
    pos += bytesRead;
    const data = chunk.subarray(0, bytesRead);
    const lastNl = data.lastIndexOf(NL);
    if (lastNl === -1) {
      carry.push(data);
      carryLen += bytesRead;
      continue;
    }
    const region = carryLen ? Buffer.concat([...carry, data.subarray(0, lastNl + 1)], carryLen + lastNl + 1) : data.subarray(0, lastNl + 1);
    scanRegion(region, carryAt, h);
    resume = carryAt + region.length;
    carry = lastNl + 1 < bytesRead ? [Buffer.from(data.subarray(lastNl + 1))] : [];
    carryLen = bytesRead - lastNl - 1;
    carryAt = resume;
  }
  if (carryLen) {
    // A final line without a newline (possibly still being written): handle it now, like
    // readline does, but do not advance the resume point past it.
    const tail = Buffer.concat(carry, carryLen);
    if (selects(tail, 0, h)) h.onLine(tail, carryAt, false);
  }
  return resume;
}

function selects(line: Buffer, from: number, h: ScanHandlers): boolean {
  for (const n of h.needles) if (line.indexOf(n, from) !== -1) return true;
  return !!(h.extra && h.extraActive?.() && line.indexOf(h.extra, from) !== -1);
}

/** Find selected lines in `region` (whole lines, ending with "\n") and report them in order. */
function scanRegion(region: Buffer, base: number, h: ScanHandlers): void {
  let from = 0;
  const end = region.length;
  while (from < end) {
    let hit = -1;
    for (const n of h.needles) {
      const i = region.indexOf(n, from);
      if (i !== -1 && (hit === -1 || i < hit)) hit = i;
    }
    if (h.extra && h.extraActive?.()) {
      // Only look as far as the next needle hit: the state may change once that line is handled.
      const i = region.indexOf(h.extra, from);
      if (i !== -1 && (hit === -1 || i < hit)) hit = i;
    }
    if (hit === -1) return;
    const lineStart = hit === 0 ? 0 : region.lastIndexOf(NL, hit - 1) + 1;
    const nl = region.indexOf(NL, hit);
    const lineEnd = nl === -1 ? end : nl;
    // lineStart can fall before `from` only if a needle spans lines, which JSON lines never do.
    h.onLine(region.subarray(Math.max(lineStart, from), lineEnd), base + Math.max(lineStart, from), true);
    from = lineEnd + 1;
  }
}
