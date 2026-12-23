/**
 * Gemini CLI session reader.
 *
 * Built from the public source (google-gemini/gemini-cli, commit 2c4e541 on main, after
 * v0.74.1) and spot-checked against older release tags; no real session was used. See
 * DESIGN.md ("Gemini CLI") for the full notes. In short:
 *
 *   <geminiDir>/tmp/<project>/chats/session-<YYYY-MM-DDTHH-MM>-<id8>.jsonl     (v0.33+)
 *   <geminiDir>/tmp/<project>/chats/session-<YYYY-MM-DDTHH-MM>-<id8>.json      (before v0.33)
 *   <geminiDir>/tmp/<project>/chats/<parentSessionId>/<sessionId>.jsonl        (subagents)
 *
 *   <geminiDir> is $GEMINI_CLI_HOME/.gemini or ~/.gemini.
 *   <project> is a short slug (v0.30+, with a `.project_root` marker file holding the
 *   absolute project path) or sha256(projectRoot) in hex (older versions, and what each
 *   record's `projectHash` always holds).
 *
 * A session is a ConversationRecord {sessionId, projectHash, startTime, lastUpdated,
 * messages[], kind?, subagentMetadata?}. The JSONL form is one record per line: a metadata
 * record, MessageRecords ({id, timestamp, type: user|gemini|info|error|warning, content,
 * toolCalls?}), and `$set` / `$patch` / `$rewindTo` update records. A later record with the
 * same message id replaces the earlier one. Tool calls live in `gemini` messages:
 *   toolCalls[] {id, name, args, status, timestamp, ...}
 * Only name, args (paths and line counts), status and timestamps are read. User messages,
 * model text, thoughts and tool results are never parsed into anything stored.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { isInside, toRepoPath, toSlash } from '../util/paths.js';
import { lineCount, rmTargets } from './shell.js';
import { emptyResult, type RawAgent, type RawEvent, type ReaderContext, type ReaderResult } from './types.js';

export function defaultGeminiDir(): string {
  return path.join(process.env.GEMINI_CLI_HOME || os.homedir(), '.gemini');
}

/** Built-in subagents of Gemini CLI (packages/core/src/agents/*.ts). Other names are custom. */
const BUILT_IN_AGENTS = new Set(['codebase_investigator', 'cli_help', 'generalist']);
const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;
/** Whole-file `.json` sessions are read into memory; skip absurd ones. */
const MAX_JSON_BYTES = 256 * 1024 * 1024;
const GLOB_CHARS = /[*?[\]{}!]/;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const typeName = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= 60 && !/\s/.test(v) ? v : undefined);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const sameDir = (a: string, b: string) => (/^[a-zA-Z]:\//.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);

/** sha256 of the repo root and of every ancestor directory (Gemini's project root is where it was started). */
function hashCandidates(roots: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const root of roots) {
    let cur = root;
    for (let i = 0; i < 64 && cur && cur !== '/' && !/^[a-zA-Z]:\/?$/.test(cur); i++) {
      out.set(sha256(cur), cur);
      if (/^[a-zA-Z]:\//.test(cur)) out.set(sha256(cur.replace(/\//g, '\\')), cur);
      const up = path.posix.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return out;
}

interface ProjectDir {
  chatsDir: string;
  /** Directory Gemini was started in, for resolving relative paths; unknown for unmatched hash dirs. */
  base?: string;
  /** No ownership marker and no hash match on the dir name: check each file's `projectHash`. */
  checkHeader: boolean;
}

async function findProjects(geminiDir: string, ctx: ReaderContext): Promise<ProjectDir[]> {
  const tmp = path.join(geminiDir, 'tmp');
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(tmp, { withFileTypes: true });
  } catch {
    return [];
  }
  const hashes = hashCandidates(ctx.roots);
  const out: ProjectDir[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(tmp, e.name);
    const chatsDir = path.join(dir, 'chats');
    try {
      if (!(await stat(chatsDir)).isDirectory()) continue;
    } catch {
      continue;
    }
    let marker: string | undefined;
    try {
      marker = toSlash((await readFile(path.join(dir, '.project_root'), 'utf8')).trim());
    } catch {
      marker = undefined;
    }
    if (marker) {
      // Related when Gemini was started in the repo, below it, or above it (e.g. in ~).
      const related = ctx.allProjects || isInside(marker, ctx.roots) || ctx.roots.some((r) => r === marker || r.startsWith(`${marker}/`) || sameDir(r, marker));
      if (related) out.push({ chatsDir, base: marker, checkHeader: false });
      continue;
    }
    const byName = hashes.get(e.name);
    if (byName) out.push({ chatsDir, base: byName, checkHeader: false });
    else if (ctx.allProjects) out.push({ chatsDir, checkHeader: false });
    else if (!/^[0-9a-f]{64}$/.test(e.name)) out.push({ chatsDir, checkHeader: true });
  }
  return out;
}

async function listSessionFiles(chatsDir: string, notBefore: number | undefined): Promise<string[]> {
  const files: string[] = [];
  const take = async (dir: string, depth: number) => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth === 0) await take(full, 1);
      else if (e.isFile() && (e.name.endsWith('.jsonl') || e.name.endsWith('.json'))) {
        if (notBefore !== undefined) {
          try {
            if ((await stat(full)).mtimeMs < notBefore) continue;
          } catch {
            continue;
          }
        }
        files.push(full);
      }
    }
  };
  await take(chatsDir, 0);
  return files;
}

interface SessionHeader {
  sessionId?: string;
  projectHash?: string;
  kind?: string;
  agentName?: string;
  parentSessionId?: string;
}

interface ToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
  status?: string;
  timestamp?: string;
}

interface Parsed {
  header: SessionHeader;
  /** Tool calls by id (a later record of the same call wins); calls without an id are kept as-is. */
  calls: Map<string, { call: ToolCall; fallbackTs: string | undefined }>;
}

function takeHeader(h: SessionHeader, rec: Record<string, unknown>): void {
  const id = str(rec.sessionId);
  if (id && !h.sessionId) h.sessionId = id;
  const ph = str(rec.projectHash);
  if (ph && !h.projectHash) h.projectHash = ph;
  const kind = str(rec.kind);
  if (kind && !h.kind) h.kind = kind;
  const sub = obj(rec.subagentMetadata);
  if (sub) {
    h.agentName ??= typeName(sub.agentName);
    h.parentSessionId ??= str(sub.parentSessionId);
  }
}

let anon = 0;
function takeMessage(p: Parsed, msg: Record<string, unknown>): void {
  if (msg.type !== 'gemini' || !Array.isArray(msg.toolCalls)) return;
  for (const raw of msg.toolCalls) {
    const c = obj(raw);
    if (!c || typeof c.name !== 'string') continue;
    const call: ToolCall = { name: c.name, ...(obj(c.args) && { args: obj(c.args) }) };
    const id = str(c.id);
    if (id) call.id = id;
    const status = str(c.status);
    if (status) call.status = status;
    const ts = str(c.timestamp);
    if (ts) call.timestamp = ts;
    p.calls.set(id ?? `anon:${anon++}`, { call, fallbackTs: str(msg.timestamp) });
  }
}

function takeRecord(p: Parsed, rec: Record<string, unknown>): void {
  const set = obj(rec.$set);
  if (set) {
    takeHeader(p.header, set);
    if (Array.isArray(set.messages)) for (const m of set.messages) if (obj(m)) takeMessage(p, obj(m) as Record<string, unknown>);
    return;
  }
  if ('$patch' in rec || '$rewindTo' in rec) return;
  if (typeof rec.sessionId === 'string' && typeof rec.projectHash === 'string') takeHeader(p.header, rec);
  if (typeof rec.id === 'string' && typeof rec.type === 'string') takeMessage(p, rec);
}

async function parseSession(file: string): Promise<Parsed | undefined> {
  const p: Parsed = { header: {}, calls: new Map() };
  if (file.endsWith('.json')) {
    try {
      if ((await stat(file)).size > MAX_JSON_BYTES) return undefined;
      const rec = obj(JSON.parse(await readFile(file, 'utf8')) as unknown);
      if (!rec) return undefined;
      takeHeader(p.header, rec);
      if (Array.isArray(rec.messages)) for (const m of rec.messages) if (obj(m)) takeMessage(p, obj(m) as Record<string, unknown>);
    } catch {
      return undefined;
    }
    return p;
  }
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Number.POSITIVE_INFINITY });
  for await (const raw of rl) {
    // Cheap prefilter: only metadata and tool-call lines matter (user prompts stay unparsed).
    if (!raw.includes('"toolCalls"') && !raw.includes('"projectHash"') && !raw.includes('"$set"')) continue;
    try {
      const rec = obj(JSON.parse(raw) as unknown);
      if (rec) takeRecord(p, rec);
    } catch {
      // a half-written last line
    }
  }
  return p;
}

const strArg = (args: Record<string, unknown>, ...keys: string[]): string | undefined => {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
};

/** Events for one tool call. Exported for tests. */
export function geminiToolEvents(call: ToolCall, t: number, ctx: ReaderContext, base: string | undefined): Array<Omit<RawEvent, 'agentKey'>> {
  const args = call.args ?? {};
  const rel = (p: string | undefined) => (p ? toRepoPath(p, ctx.roots, base) : undefined);
  const out: Array<Omit<RawEvent, 'agentKey'>> = [];
  switch (call.name) {
    case 'read_file': {
      // `file_path` since v0.14, `absolute_path` before.
      const p = rel(strArg(args, 'file_path', 'absolute_path'));
      if (p) out.push({ t, kind: 'read', path: p });
      break;
    }
    case 'write_file': {
      const p = rel(strArg(args, 'file_path'));
      if (p) out.push({ t, kind: 'create', path: p, add: lineCount(args.content) });
      break;
    }
    case 'replace': {
      const p = rel(strArg(args, 'file_path'));
      if (p) {
        // An empty old_string creates the file.
        const create = args.old_string === '';
        out.push({ t, kind: create ? 'create' : 'edit', path: p, add: lineCount(args.new_string), del: lineCount(args.old_string) });
      }
      break;
    }
    case 'read_many_files': {
      // `include` holds paths or globs; only plain file paths are attributable.
      if (Array.isArray(args.include)) {
        for (const g of args.include) {
          if (typeof g !== 'string' || GLOB_CHARS.test(g)) continue;
          const p = rel(g);
          if (p && /\.[a-zA-Z0-9]{1,8}$/.test(p)) out.push({ t, kind: 'read', path: p });
        }
      }
      break;
    }
    case 'run_shell_command': {
      const cmd = strArg(args, 'command');
      if (!cmd) break;
      const dirArg = strArg(args, 'dir_path');
      const dir = dirArg ? (base ? toSlash(path.isAbsolute(dirArg) || /^[a-zA-Z]:[\\/]/.test(dirArg) ? dirArg : `${base}/${dirArg}`) : dirArg) : base;
      let deleted = false;
      for (const target of rmTargets(cmd)) {
        const p = toRepoPath(target, ctx.roots, dir);
        if (p) {
          out.push({ t, kind: 'delete', path: p });
          deleted = true;
        }
      }
      if (!deleted && (isInside(dir, ctx.roots) || ctx.roots.some((r) => cmd.includes(r)))) out.push({ t, kind: 'bash' });
      break;
    }
    default:
      break;
  }
  return out;
}

/** Parse one session file into `out`. Exported for tests. */
export async function readGeminiFile(
  file: string,
  project: ProjectDir,
  hashes: Map<string, string>,
  ctx: ReaderContext,
  out: ReaderResult,
  seenCallIds = new Set<string>(),
): Promise<boolean> {
  const parsed = await parseSession(file);
  if (!parsed) return false;
  const { header } = parsed;
  let base = project.base;
  if (project.checkHeader) {
    const owner = header.projectHash ? hashes.get(header.projectHash) : undefined;
    if (!owner) return true;
    base = owner;
  }
  const rawId = header.sessionId && SESSION_ID.test(header.sessionId) ? header.sessionId : undefined;
  const key = `gemini:${rawId ?? path.basename(file).replace(/\.jsonl?$/, '')}`;
  const events: RawEvent[] = [];
  for (const [id, { call, fallbackTs }] of parsed.calls) {
    if (call.status === 'error' || call.status === 'cancelled') continue;
    if (!id.startsWith('anon:')) {
      if (seenCallIds.has(id)) continue;
      seenCallIds.add(id);
    }
    const t = Date.parse(call.timestamp ?? fallbackTs ?? '');
    if (!Number.isFinite(t)) continue;
    for (const ev of geminiToolEvents(call, t, ctx, base)) events.push({ ...ev, agentKey: key });
  }
  if (events.length) {
    events.sort((a, b) => a.t - b.t);
    out.events.push(...events);
    const subagent = header.kind === 'subagent';
    const agent: RawAgent = { key, source: 'gemini', role: subagent ? 'subagent' : 'session' };
    const parent = header.parentSessionId && SESSION_ID.test(header.parentSessionId) ? header.parentSessionId : undefined;
    if (subagent && parent && `gemini:${parent}` !== key) agent.parentKey = `gemini:${parent}`;
    if (subagent && header.agentName) {
      agent.type = header.agentName;
      agent.typeBuiltIn = BUILT_IN_AGENTS.has(header.agentName);
    }
    out.agents.push(agent);
  }
  return true;
}

export async function readGemini(ctx: ReaderContext): Promise<ReaderResult> {
  const out = emptyResult();
  const geminiDir = ctx.geminiDir ?? defaultGeminiDir();
  const projects = await findProjects(geminiDir, ctx);
  const hashes = hashCandidates(ctx.roots);
  const work: Array<{ file: string; project: ProjectDir }> = [];
  for (const project of projects) {
    for (const file of await listSessionFiles(project.chatsDir, ctx.notBefore)) work.push({ file, project });
  }
  if (work.length === 0) {
    out.notes.push('gemini: no session files in range');
    return out;
  }
  // Parent sessions first (they sit directly in chats/, subagents one level below), then by
  // name (which starts with the creation time), so call ids copied between files dedupe stably.
  const rank = (f: string) => (path.basename(path.dirname(f)) === 'chats' ? 0 : 1);
  work.sort(
    (a, b) => rank(a.file) - rank(b.file) || (path.basename(a.file) < path.basename(b.file) ? -1 : path.basename(a.file) > path.basename(b.file) ? 1 : 0),
  );
  const seen = new Set<string>();
  let skipped = 0;
  for (let i = 0; i < work.length; i++) {
    const w = work[i] as (typeof work)[number];
    if (!(await readGeminiFile(w.file, w.project, hashes, ctx, out, seen))) skipped++;
    if (ctx.onProgress && (i % 25 === 24 || i === work.length - 1)) ctx.onProgress('gemini', i + 1, work.length);
  }
  const keys = new Set(out.agents.map((a) => a.key));
  for (const a of [...out.agents]) {
    if (a.parentKey && !keys.has(a.parentKey)) {
      out.agents.push({ key: a.parentKey, source: 'gemini', role: 'session' });
      keys.add(a.parentKey);
    }
  }
  out.notes.push(`gemini: scanned ${work.length} session file(s), ${out.events.length} event(s) in this repo${skipped ? `, ${skipped} unreadable` : ''}`);
  return out;
}
