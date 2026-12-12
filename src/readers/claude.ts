/**
 * Claude Code transcript reader.
 *
 * Layout (verified against real transcripts, structure only):
 *   <projects>/<encoded-cwd>/<sessionId>.jsonl                      main session
 *   <projects>/<encoded-cwd>/<sessionId>/subagents/agent-<id>.jsonl  subagent
 *   <projects>/<encoded-cwd>/<sessionId>/subagents/agent-<id>.meta.json {agentType, ...}
 * Each line: {type, timestamp, sessionId, cwd, isSidechain, agentId?, message, toolUseResult?}
 */
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { EventKind } from '../timeline/schema.js';
import { encodeClaudeProjectDir, extOf, isInside, prefilterNeedles, toRepoPath } from '../util/paths.js';
import { countHunks, lineCount, rmTargets } from './shell.js';
import { emptyResult, type RawAgent, type RawEvent, type ReaderContext, type ReaderResult } from './types.js';

export function defaultClaudeProjectsDir(): string {
  const base = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(base, 'projects');
}

interface SessionFile {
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

/**
 * Parse one transcript file. `seenToolIds` dedupes tool uses that resumed or
 * forked sessions copy into several files. Exported for tests.
 */
export async function readClaudeFile(sf: SessionFile, ctx: ReaderContext, out: ReaderResult, seenToolIds = new Set<string>()): Promise<void> {
  const sessionKey = `claude:${sf.sessionId}`;
  const ownKey = sf.agentId ? `${sessionKey}/${sf.agentId}` : sessionKey;
  const agents = new Map<string, RawAgent>();
  const subType = sf.agentId ? await readSubagentType(sf.metaFile) : undefined;
  const pending = new Map<string, RawEvent[]>();
  const needles = prefilterNeedles(ctx.roots);
  const events: RawEvent[] = [];
  const dropped = new Set<RawEvent>();

  const agentFor = (line: Line): string => {
    let key = ownKey;
    let role: RawAgent['role'] = sf.agentId ? 'subagent' : 'session';
    // Older transcripts inlined sidechains into the main file.
    if (!sf.agentId && line.isSidechain && typeof line.agentId === 'string') {
      key = `${sessionKey}/${line.agentId}`;
      role = 'subagent';
    }
    if (!agents.has(key)) {
      const a: RawAgent = { key, source: 'claude', role };
      if (role === 'subagent') {
        a.parentKey = sessionKey;
        if (key === ownKey && subType) {
          a.type = subType.type;
          a.typeBuiltIn = subType.builtIn;
        }
      }
      agents.set(key, a);
    }
    return key;
  };

  const rl = createInterface({ input: createReadStream(sf.file, { encoding: 'utf8' }), crlfDelay: Number.POSITIVE_INFINITY });
  for await (const raw of rl) {
    // Cheap prefilter: only parse lines that mention the repo, or that may carry an error result for a pending tool use.
    const mentions = needles.some((r) => raw.includes(r));
    if (!mentions && !(pending.size > 0 && raw.includes('"tool_result"'))) continue;
    let line: Line;
    try {
      line = JSON.parse(raw) as Line;
    } catch {
      continue; // malformed / truncated line
    }
    if (!line || typeof line !== 'object') continue;
    const content = line.message?.content;
    if (!Array.isArray(content)) continue;
    const t = Date.parse(line.timestamp ?? '');

    if (line.type === 'assistant' && Number.isFinite(t)) {
      for (const c of content as ToolUse[]) {
        if (c?.type !== 'tool_use' || typeof c.name !== 'string') continue;
        if (typeof c.id === 'string') {
          if (seenToolIds.has(c.id)) continue;
          seenToolIds.add(c.id);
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
            const ev: RawEvent = { t, agentKey: agentFor(line), kind: spec.kind, path: rel };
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
            }
            evs.push(ev);
          }
        } else if (c.name === 'Bash' && typeof input.command === 'string') {
          const cmd = input.command;
          for (const target of rmTargets(cmd)) {
            const rel = toRepoPath(target, ctx.roots, line.cwd);
            if (rel) evs.push({ t, agentKey: agentFor(line), kind: 'delete', path: rel });
          }
          if (evs.length === 0 && (isInside(line.cwd, ctx.roots) || ctx.roots.some((r) => cmd.includes(r)))) {
            evs.push({ t, agentKey: agentFor(line), kind: 'bash' });
          }
        }
        if (evs.length) {
          events.push(...evs);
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
          for (const ev of evs) dropped.add(ev);
          continue;
        }
        const r = line.toolUseResult;
        if (!r || typeof r !== 'object' || evs.length !== 1) continue;
        const ev = evs[0] as RawEvent;
        const res = r as { type?: unknown; structuredPatch?: unknown; content?: unknown };
        if (ev.kind === 'create' || ev.kind === 'edit') {
          if (res.type === 'update') ev.kind = 'edit';
          if (res.type === 'create') ev.kind = 'create';
          // Write/create results carry no hunks: keep the input line count.
          const counts = ev.kind === 'edit' ? countHunks(res.structuredPatch) : undefined;
          if (counts) {
            ev.add = counts.add;
            ev.del = counts.del;
          }
        }
      }
    }
  }
  const kept = events.filter((e) => !dropped.has(e));
  if (kept.length === 0) return;
  out.events.push(...kept);
  const used = new Set(kept.map((e) => e.agentKey));
  for (const a of agents.values()) if (used.has(a.key)) out.agents.push(a);
  // Make sure the parent session exists so subagents can attach to it even if it never touched the repo.
  for (const a of agents.values()) {
    if (used.has(a.key) && a.parentKey && !out.agents.some((x) => x.key === a.parentKey)) {
      out.agents.push({ key: a.parentKey, source: 'claude', role: 'session' });
    }
  }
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
  const seenToolIds = new Set<string>();
  for (let i = 0; i < all.length; i++) {
    await readClaudeFile(all[i] as SessionFile, ctx, out, seenToolIds);
    if (ctx.onProgress && (i % 25 === 24 || i === all.length - 1)) ctx.onProgress('claude', i + 1, files);
  }
  // A session may appear twice (parent pushed for a subagent, then its own file); dedupe.
  const seen = new Map<string, RawAgent>();
  for (const a of out.agents) if (!seen.has(a.key) || (a.type && !seen.get(a.key)?.type)) seen.set(a.key, a);
  out.agents = [...seen.values()];
  out.notes.push(`claude: scanned ${files} transcript file(s) in ${selected.length} project dir(s), ${out.events.length} event(s) in this repo`);
  return out;
}
