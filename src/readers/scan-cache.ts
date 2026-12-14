/**
 * Scan cache: remembers, per transcript file, which byte ranges (lines) had to
 * be parsed for a given repo, so the next run re-reads only those lines, and
 * for a file that only grew, scans just the new bytes.
 *
 * The cache holds offsets and sizes only: no paths (file keys are hashed), no
 * session ids and no log content. It lives in the OS cache dir, one small JSON
 * file per repo, and is safe to delete at any time.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Bump when parsing changes which lines matter, to drop old caches. */
const CACHE_FORMAT = 1;
/** Bytes before the resume point that must be unchanged for an appended file to be resumed. */
export const TAIL_BYTES = 4096;
/** Entries not used for this long are dropped on save. */
const STALE_MS = 60 * 86_400_000;

export interface CacheEntry {
  size: number;
  mtimeMs: number;
  /** Offset just past the last complete line that was scanned. */
  scanned: number;
  /** sha256 (truncated) of the TAIL_BYTES before `scanned`. */
  tail: string;
  /** Selected lines as flat [offset, length, offset, length, ...]. */
  lines: number[];
  /** Last time this entry was used (epoch ms). */
  used: number;
}

interface CacheFile {
  format: number;
  key: string;
  files: Record<string, CacheEntry>;
}

/** Per-user cache dir: AGENTLAPSE_CACHE_DIR, else the platform's cache location. */
export function defaultCacheDir(): string {
  if (process.env.AGENTLAPSE_CACHE_DIR) return process.env.AGENTLAPSE_CACHE_DIR;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Caches', 'agentlapse');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agentlapse', 'Cache');
  return path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'agentlapse');
}

export const hashTail = (b: Buffer): string => createHash('sha256').update(b).digest('hex').slice(0, 32);

export class ScanCache {
  private readonly file: string;
  private readonly key: string;
  private data: CacheFile;
  private dirty = false;
  private readonly now = Date.now();

  /** `scope` identifies what was scanned for (reader name + repo root spellings). */
  constructor(dir: string, scope: string) {
    this.key = createHash('sha256').update(`${CACHE_FORMAT}\0${scope}`).digest('hex').slice(0, 24);
    this.file = path.join(dir, `scan-${this.key}.json`);
    this.data = { format: CACHE_FORMAT, key: this.key, files: {} };
    try {
      const d = JSON.parse(readFileSync(this.file, 'utf8')) as CacheFile;
      if (d && d.format === CACHE_FORMAT && d.key === this.key && d.files && typeof d.files === 'object') this.data = d;
    } catch {
      // missing or unreadable: start empty
    }
  }

  private static fileKey(file: string): string {
    return createHash('sha256').update(file).digest('hex').slice(0, 32);
  }

  get(file: string): CacheEntry | undefined {
    const e = this.data.files[ScanCache.fileKey(file)];
    if (!e || !Array.isArray(e.lines) || typeof e.scanned !== 'number' || typeof e.size !== 'number') return undefined;
    return e;
  }

  set(file: string, entry: Omit<CacheEntry, 'used'>): void {
    this.data.files[ScanCache.fileKey(file)] = { ...entry, used: this.now };
    this.dirty = true;
  }

  /** Mark an entry as used without changing it (keeps it from going stale). */
  touch(file: string): void {
    const e = this.data.files[ScanCache.fileKey(file)];
    if (e && this.now - e.used > 86_400_000) {
      e.used = this.now;
      this.dirty = true;
    }
  }

  /** Write the cache atomically. Failures are ignored: the cache is only an optimization. */
  save(): void {
    if (!this.dirty) return;
    for (const [k, e] of Object.entries(this.data.files)) if (this.now - (e.used ?? 0) > STALE_MS) delete this.data.files[k];
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
      renameSync(tmp, this.file);
      this.dirty = false;
    } catch {
      // read-only home, full disk, ...: carry on without a cache
    }
  }
}
