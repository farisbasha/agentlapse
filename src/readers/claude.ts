/**
 * Claude Code transcript reader.
 *
 * Layout (verified against real transcripts, structure only):
 *   <projects>/<encoded-cwd>/<sessionId>.jsonl                      main session
 *   <projects>/<encoded-cwd>/<sessionId>/subagents/agent-<id>.jsonl  subagent
 *   <projects>/<encoded-cwd>/<sessionId>/subagents/agent-<id>.meta.json {agentType, ...}
 * Each line: {type, timestamp, sessionId, cwd, isSidechain, agentId?, message, toolUseResult?}
 */
import { type FileHandle, open, readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { EventKind } from '../timeline/schema.js';
import { encodeClaudeProjectDir, extOf, isInside, prefilterNeedles, toRepoPath } from '../util/paths.js';
import { VERSION } from '../version.js';
import { scanLines } from './linescan.js';
import { hashTail, ScanCache, TAIL_BYTES } from './scan-cache.js';
import { countHunks, lineCount, rmTargets } from './shell.js';
import { emptyResult, type RawAgent, type RawEvent, type ReaderContext, type ReaderResult } from './types.js';

export function defaultClaudeProjectsDir(): string {
  const base = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(base, 'projects');
}

export interface SessionFile {
  file: string;
  sessionId: string;
  /** set for subagent files */
  agentId?: string;
  metaFile?: string;
}

/** Project dirs related to the repo: same cwd, an ancestor cwd, or a descendant (worktrees, subdirs). */
export function isRelatedProjectDir(dirName: string, roots: string[]): boolean {
  return roots.some((r) => {
    const enc = encodeClaudeProjectDir(r);
    return dirName === enc || enc.startsWith(`${dirName}-`) || dirName.startsWith(`${enc}-`);
  });
}

async function listSessionFiles(projectDir: string, notBefore?: number): Promise<SessionFile[]> {
  const out: SessionFile[] = [];
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(projectDir, { withFileTypes: true });
  } catch {
    return out;
  }
  const fresh = async (f: string): Promise<boolean> => {
    if (notBefore === undefined) return true;
    try {
      return (await stat(f)).mtimeMs >= notBefore;
    } catch {
      return false;
    }
  };
  for (const e of entries) {
    const full = path.join(projectDir, e.name);
    if (e.isFile() && e.name.endsWith('.jsonl')) {
      if (await fresh(full)) out.push({ file: full, sessionId: e.name.slice(0, -'.jsonl'.length) });
    } else if (e.isDirectory()) {
      // <sessionId>/subagents/**.jsonl
      const stack: Array<{ dir: string; depth: number }> = [{ dir: path.join(full, 'subagents'), depth: 0 }];
      while (stack.length) {
        const { dir, depth } = stack.pop() as { dir: string; depth: number };
        let sub: import('node:fs').Dirent[];
        try {
          sub = await readdir(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const s of sub) {
          const sp = path.join(dir, s.name);
          if (s.isDirectory() && depth < 3) stack.push({ dir: sp, depth: depth + 1 });
          else if (s.isFile() && s.name.endsWith('.jsonl') && (await fresh(sp))) {
            const agentId = s.name.replace(/^agent-/, '').replace(/\.jsonl$/, '');
            out.push({ file: sp, sessionId: e.name, agentId, metaFile: sp.replace(/\.jsonl$/, '.meta.json') });
          }
        }
      }
    }
  }
  return out;
}

async function readSubagentType(metaFile?: string): Promise<{ type: string; builtIn: boolean } | undefined> {
  if (!metaFile) return undefined;
  try {
    const meta = JSON.parse(await readFile(metaFile, 'utf8')) as { agentType?: unknown; isBuiltIn?: unknown };
    const t = meta.agentType;
    // agentType is a short identifier ("Explore", "general-purpose"); guard against anything long.
    return typeof t === 'string' && t.length <= 60 && !/\s{2,}|\n/.test(t) ? { type: t, builtIn: meta.isBuiltIn === true } : undefined;
  } catch {
    return undefined;
  }
}

const PATH_TOOLS: Record<string, { key: string; kind: EventKind }> = {
  Read: { key: 'file_path', kind: 'read' },
  Edit: { key: 'file_path', kind: 'edit' },
  MultiEdit: { key: 'file_path', kind: 'edit' },
  Write: { key: 'file_path', kind: 'create' },
  NotebookEdit: { key: 'notebook_path', kind: 'edit' },
  NotebookRead: { key: 'notebook_path', kind: 'read' },
  Grep: { key: 'path', kind: 'read' },
  Glob: { key: 'path', kind: 'read' },
};

interface Line {
  type?: string;
  timestamp?: string;
  cwd?: string;
  isSidechain?: boolean;
  agentId?: string;
  message?: { content?: unknown };
  toolUseResult?: unknown;
}

interface ToolUse {
  type: 'tool_use';
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

interface ToolResult {
  type: 'tool_result';
  tool_use_id?: string;
  is_error?: boolean;
}

const TOOL_USE = Buffer.from('"tool_use"');
const TOOL_RESULT = Buffer.from('"tool_result"');
/** Files scanned at once. Reads are disk-bound; a few in flight is enough to keep the disk busy. */
const SCAN_CONCURRENCY = 4;

/**
 * What one transcript file contributes, before cross-file dedupe. Parsing a file
 * depends on that file alone, so files can be read in parallel and merged in a
 * fixed order afterwards.
 */
export interface ClaudeFileParse {
  events: RawEvent[];
  /** Tool use id of each event (same index as `events`). */
  eventIds: Array<string | undefined>;
  /** Events whose tool result was an error. */
  dropped: Set<RawEvent>;
  /** Every tool use id seen in a parsed line, in order. */
  toolIds: string[];
  agents: Map<string, RawAgent>;
}

/** Line-by-line state machine for one transcript file. */
class ClaudeFileParser {
  readonly r: ClaudeFileParse = { events: [], eventIds: [], dropped: new Set(), toolIds: [], agents: new Map() };
  private readonly pending = new Map<string, RawEvent[]>();
  private readonly ids = new Set<string>();
  private readonly sessionKey: string;
  private readonly ownKey: string;

  constructor(
    private readonly sf: SessionFile,
    private readonly ctx: ReaderContext,
    private readonly subType: { type: string; builtIn: boolean } | undefined,
  ) {
    this.sessionKey = `claude:${sf.sessionId}`;
    this.ownKey = sf.agentId ? `${this.sessionKey}/${sf.agentId}` : this.sessionKey;
  }

  get hasPending(): boolean {
    return this.pending.size > 0;
  }

  /**
   * Handle one raw line that mentions the repo (or may carry a pending tool result).
   * Returns false when the line cannot matter (no tool use or result in it), so callers
   * need not remember it.
   */
  feed(raw: Buffer): boolean {
    if (raw.indexOf(TOOL_USE) === -1 && raw.indexOf(TOOL_RESULT) === -1) return false;
    let line: Line;
    try {
      line = JSON.parse(raw.toString('utf8')) as Line;
    } catch {
      return true; // malformed / truncated line
    }
    if (line && typeof line === 'object') this.handle(line);
    return true;
  }

  private agentFor(line: Line): string {
    let key = this.ownKey;
    let role: RawAgent['role'] = this.sf.agentId ? 'subagent' : 'session';
    // Older transcripts inlined sidechains into the main file.
    if (!this.sf.agentId && line.isSidechain && typeof line.agentId === 'string') {
      key = `${this.sessionKey}/${line.agentId}`;
      role = 'subagent';
    }
    if (!this.r.agents.has(key)) {
      const a: RawAgent = { key, source: 'claude', role };
      if (role === 'subagent') {
        a.parentKey = this.sessionKey;
        if (key === this.ownKey && this.subType) {
          a.type = this.subType.type;
          a.typeBuiltIn = this.subType.builtIn;
        }
      }
      this.r.agents.set(key, a);
    }
    return key;
  }

  private handle(line: Line): void {
    const { ctx, r, pending } = this;
    const content = line.message?.content;
    if (!Array.isArray(content)) return;
    const t = Date.parse(line.timestamp ?? '');

    if (line.type === 'assistant' && Number.isFinite(t)) {
      for (const c of content as ToolUse[]) {
        if (c?.type !== 'tool_use' || typeof c.name !== 'string') continue;
        if (typeof c.id === 'string') {
          if (this.ids.has(c.id)) continue;
          this.ids.add(c.id);
          r.toolIds.push(c.id);
        }
        const input = c.input && typeof c.input === 'object' ? c.input : {};
        const evs: RawEvent[] = [];
        const spec = PATH_TOOLS[c.name];
        if (spec) {
          const p = input[spec.key];
          let rel = typeof p === 'string' ? toRepoPath(p, ctx.roots, line.cwd) : undefined;
          // Grep/Glob paths are usually directories; only keep ones that look like files.
          if (rel && (c.name === 'Grep' || c.name === 'Glob') && !extOf(rel)) rel = undefined;
          if (rel) {
            const ev: RawEvent = { t, agentKey: this.agentFor(line), kind: spec.kind, path: rel };
            if (c.name === 'Edit') {
              ev.add = lineCount(input.new_string);
              ev.del = lineCount(input.old_string);
            } else if (c.name === 'MultiEdit' && Array.isArray(input.edits)) {
              ev.add = 0;
              ev.del = 0;
              for (const e of input.edits as Array<Record<string, unknown>>) {
                ev.add += lineCount(e?.new_string);
                ev.del += lineCount(e?.old_string);
              }
            } else if (c.name === 'Write') {
              ev.add = lineCount(input.content);
            } else if (c.name === 'NotebookEdit') {
              // {notebook_path, new_source, cell_id?, cell_type?, edit_mode?: replace|insert|delete}.
              // The old cell source is not in the input, so only additions are known.
              const mode = input.edit_mode ?? 'replace';
              if (mode === 'insert' || mode === 'replace') ev.add = lineCount(input.new_source);
            }
            evs.push(ev);
          }
        } else if (c.name === 'Bash' && typeof input.command === 'string') {
          const cmd = input.command;
          for (const target of rmTargets(cmd)) {
            const rel = toRepoPath(target, ctx.roots, line.cwd);
            if (rel) evs.push({ t, agentKey: this.agentFor(line), kind: 'delete', path: rel });
          }
          if (evs.length === 0 && (isInside(line.cwd, ctx.roots) || ctx.roots.some((root) => cmd.includes(root)))) {
            evs.push({ t, agentKey: this.agentFor(line), kind: 'bash' });
          }
        }
        if (evs.length) {
          for (const ev of evs) {
            r.events.push(ev);
            r.eventIds.push(typeof c.id === 'string' ? c.id : undefined);
          }
          if (typeof c.id === 'string') pending.set(c.id, evs);
        }
      }
    } else if (line.type === 'user') {
      for (const c of content as ToolResult[]) {
        if (c?.type !== 'tool_result' || typeof c.tool_use_id !== 'string') continue;
        const evs = pending.get(c.tool_use_id);
        if (!evs) continue;
        pending.delete(c.tool_use_id);
        if (c.is_error) {
          for (const ev of evs) r.dropped.add(ev);
          continue;
        }
        const res = line.toolUseResult;
        if (!res || typeof res !== 'object' || evs.length !== 1) continue;
        const ev = evs[0] as RawEvent;
        const tr = res as { type?: unknown; structuredPatch?: unknown };
        if (ev.kind === 'create' || ev.kind === 'edit') {
          if (tr.type === 'update') ev.kind = 'edit';
          if (tr.type === 'create') ev.kind = 'create';
          // Write/create results carry no hunks: keep the input line count.
          const counts = ev.kind === 'edit' ? countHunks(tr.structuredPatch) : undefined;
          if (counts) {
            ev.add = counts.add;
            ev.del = counts.del;
          }
        }
      }
    }
  }
}

/** Read the given [offset, length] ranges, coalescing nearby ones into one read. */
async function readRanges(fh: FileHandle, flat: number[], each: (line: Buffer, offset: number) => void): Promise<void> {
  const GAP = 64 * 1024;
  const MAX = 8 * 1024 * 1024;
  for (let i = 0; i < flat.length; ) {
    const start = flat[i] as number;
    let end = start + (flat[i + 1] as number);
    let j = i + 2;
    while (j < flat.length && (flat[j] as number) - end <= GAP && (flat[j] as number) + (flat[j + 1] as number) - start <= MAX) {
      end = (flat[j] as number) + (flat[j + 1] as number);
      j += 2;
    }
    const buf = Buffer.allocUnsafe(end - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    for (let k = i; k < j; k += 2) {
      const off = (flat[k] as number) - start;
      const len = flat[k + 1] as number;
      if (off + len > bytesRead) return; // file shrank under us
      each(buf.subarray(off, off + len), flat[k] as number);
    }
    i = j;
  }
}

async function tailHash(fh: FileHandle, at: number): Promise<string> {
  const from = Math.max(0, at - TAIL_BYTES);
  const buf = Buffer.alloc(at - from);
  const { bytesRead } = await fh.read(buf, 0, buf.length, from);
  return hashTail(buf.subarray(0, bytesRead));
}

/**
 * Parse one transcript file on its own. With a cache, an unchanged file re-reads
 * only the lines that mattered last time, and a file that only grew is resumed
 * from where the last scan stopped. Exported for tests.
 */
export async function parseClaudeFile(sf: SessionFile, ctx: ReaderContext, cache?: ScanCache): Promise<ClaudeFileParse> {
  const subType = sf.agentId ? await readSubagentType(sf.metaFile) : undefined;
  const parser = new ClaudeFileParser(sf, ctx, subType);
  let fh: FileHandle;
  try {
    fh = await open(sf.file, 'r');
  } catch {
    return parser.r;
  }
  try {
    const st = await fh.stat();
    const lines: number[] = [];
    let start = 0;
    const entry = cache?.get(sf.file);
    let unchanged = false;
    if (entry && entry.scanned <= st.size) {
      unchanged = entry.size === st.size && entry.mtimeMs === st.mtimeMs;
      if (unchanged || (st.size > entry.size && (await tailHash(fh, entry.scanned)) === entry.tail)) {
        await readRanges(fh, entry.lines, (buf, off) => {
          if (parser.feed(buf)) lines.push(off, buf.length);
        });
        start = entry.scanned;
      } else unchanged = false;
    }
    let resume = start;
    if (!unchanged || entry?.scanned !== st.size) {
      const needles = prefilterNeedles(ctx.roots).map((n) => Buffer.from(n));
      resume = await scanLines(fh, start, {
        needles,
        extra: TOOL_RESULT,
        extraActive: () => parser.hasPending,
        onLine: (buf, off, complete) => {
          if (parser.feed(buf) && complete) lines.push(off, buf.length);
        },
      });
    }
    if (cache) {
      if (unchanged && resume === entry?.scanned) cache.touch(sf.file);
      else cache.set(sf.file, { size: st.size, mtimeMs: st.mtimeMs, scanned: resume, tail: await tailHash(fh, resume), lines });
    }
  } finally {
    await fh.close();
  }
  return parser.r;
}

/** Add one file's parse to the result, skipping tool uses already counted from an earlier file. */
function mergeClaudeFile(p: ClaudeFileParse, out: ReaderResult, seenToolIds: Set<string>): void {
  const kept: RawEvent[] = [];
  p.events.forEach((e, i) => {
    const id = p.eventIds[i];
    if (!p.dropped.has(e) && !(id !== undefined && seenToolIds.has(id))) kept.push(e);
  });
  for (const id of p.toolIds) seenToolIds.add(id);
  if (kept.length === 0) return;
  out.events.push(...kept);
  const used = new Set(kept.map((e) => e.agentKey));
  for (const a of p.agents.values()) if (used.has(a.key)) out.agents.push(a);
  // Make sure the parent session exists so subagents can attach to it even if it never touched the repo.
  for (const a of p.agents.values()) {
    if (used.has(a.key) && a.parentKey && !out.agents.some((x) => x.key === a.parentKey)) {
      out.agents.push({ key: a.parentKey, source: 'claude', role: 'session' });
    }
  }
}

/**
 * Parse one transcript file into `out`. `seenToolIds` dedupes tool uses that
 * resumed or forked sessions copy into several files. Exported for tests.
 */
export async function readClaudeFile(sf: SessionFile, ctx: ReaderContext, out: ReaderResult, seenToolIds = new Set<string>()): Promise<void> {
  mergeClaudeFile(await parseClaudeFile(sf, ctx), out, seenToolIds);
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the input order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>, onDone?: (done: number) => void): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
      onDone?.(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function readClaude(ctx: ReaderContext): Promise<ReaderResult> {
  const out = emptyResult();
  const projectsDir = ctx.claudeProjectsDir ?? defaultClaudeProjectsDir();
  let dirs: string[];
  try {
    dirs = (await readdir(projectsDir, { withFileTypes: true })).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name);
  } catch {
    out.notes.push('claude: no transcripts directory found');
    return out;
  }
  // Sessions started in the home directory often work in repos elsewhere, so include it too.
  const home = encodeClaudeProjectDir(os.homedir());
  const selected = ctx.allProjects ? dirs : dirs.filter((d) => d === home || isRelatedProjectDir(d, ctx.roots));
  const all: SessionFile[] = [];
  for (const d of selected) {
    const list = await listSessionFiles(path.join(projectsDir, d), ctx.notBefore);
    // Main sessions first: forked subagents replay their parent's tool uses, which belong to the parent.
    list.sort((x, y) => Number(!!x.agentId) - Number(!!y.agentId) || (x.file < y.file ? -1 : 1));
    all.push(...list);
  }
  const files = all.length;
  const cache = ctx.cacheDir ? new ScanCache(ctx.cacheDir, `claude\0${VERSION}\0${ctx.roots.join('\0')}`) : undefined;
  const parses = await mapLimit(
    all,
    SCAN_CONCURRENCY,
    (sf) => parseClaudeFile(sf, ctx, cache),
    (done) => {
      if (ctx.onProgress && (done % 25 === 0 || done === files)) ctx.onProgress('claude', done, files);
    },
  );
  cache?.save();
  // Merge in the sorted order, so dedupe attributes copied tool uses the same way every run.
  const seenToolIds = new Set<string>();
  for (const p of parses) mergeClaudeFile(p, out, seenToolIds);
  // A session may appear twice (parent pushed for a subagent, then its own file); dedupe.
  const seen = new Map<string, RawAgent>();
  for (const a of out.agents) if (!seen.has(a.key) || (a.type && !seen.get(a.key)?.type)) seen.set(a.key, a);
  out.agents = [...seen.values()];
  out.notes.push(`claude: scanned ${files} transcript file(s) in ${selected.length} project dir(s), ${out.events.length} event(s) in this repo`);
  return out;
}
