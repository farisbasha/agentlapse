/**
 * Codex CLI session reader.
 *
 * Layout (verified against real sessions, structure only):
 *   <sessions>/YYYY/MM/DD/rollout-<iso>-<uuid>.jsonl
 * Each line: {timestamp, type, payload}
 *   session_meta  payload {id, cwd, ...}
 *   turn_context  payload {cwd, ...}
 *   response_item payload {type: function_call, name: exec_command, arguments: "{cmd, workdir}", call_id}
 *   event_msg     payload {type: exec_command_end, cwd, parsed_cmd: [{type: read|list_files|search, path?}]}
 * apply_patch (custom_tool_call input or an exec_command heredoc) is parsed from
 * the documented envelope; no local sample existed when this was written.
 *
 * Subagents (from the upstream protocol, codex-rs/protocol/src/protocol.rs; no local
 * sample): a spawned agent's session_meta has
 *   source: {subagent: {thread_spawn: {parent_thread_id, depth, agent_role, agent_nickname}}}
 *   | {subagent: "review" | "compact" | "memory_consolidation"} | {subagent: {other: string}}
 * and newer versions also a top-level parent_thread_id / agent_role. A child rollout may
 * start with history inherited from its parent, so tool calls are deduped by call_id
 * across files, oldest file first. agent_nickname is never read.
 */
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { isInside, prefilterNeedles, toRepoPath } from '../util/paths.js';
import { parseApplyPatch, rmTargets } from './shell.js';
import { emptyResult, type RawAgent, type RawEvent, type ReaderContext, type ReaderResult } from './types.js';

export function defaultCodexSessionsDir(): string {
  const base = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(base, 'sessions');
}

async function walk(dir: string, notBefore: number | undefined, out: string[], depth = 0): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth < 5) await walk(full, notBefore, out, depth + 1);
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      if (notBefore !== undefined) {
        try {
          if ((await stat(full)).mtimeMs < notBefore) continue;
        } catch {
          continue;
        }
      }
      out.push(full);
    }
  }
}

/** Codex's built-in agent roles (codex-rs/core/src/agent/role.rs) and subagent kinds. */
const BUILT_IN_TYPES = new Set(['default', 'explorer', 'worker', 'review', 'compact', 'memory_consolidation']);
const THREAD_ID = /^[A-Za-z0-9_-]{1,80}$/;

interface CodexSessionInfo {
  id?: string;
  parent?: string;
  type?: string;
  subagent: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
/** A short identifier ("explorer"), never free text. */
const typeName = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= 60 && !/\s{2,}|\n/.test(v) ? v : undefined);

/** Who a session is: its thread id, and for a subagent its parent thread and role. Exported for tests. */
export function codexSessionInfo(p: Record<string, unknown>): CodexSessionInfo {
  const info: CodexSessionInfo = { subagent: false };
  const id = str(p.id);
  if (id && THREAD_ID.test(id)) info.id = id;
  let parent = str(p.parent_thread_id);
  let type = typeName(p.agent_role) ?? typeName(p.agent_type);
  const sub = obj(p.source)?.subagent;
  if (sub !== undefined) {
    info.subagent = true;
    if (typeof sub === 'string') type ??= typeName(sub);
    const spawn = obj(obj(sub)?.thread_spawn);
    if (spawn) {
      parent ??= str(spawn.parent_thread_id);
      type ??= typeName(spawn.agent_role) ?? typeName(spawn.agent_type);
    }
    const other = obj(sub)?.other;
    if (other !== undefined) type ??= typeName(other);
  }
  if (parent && THREAD_ID.test(parent) && parent !== info.id) {
    info.parent = parent;
    info.subagent = true;
  }
  if (type && info.subagent) info.type = type;
  return info;
}

interface CodexLine {
  timestamp?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

function cmdString(cmd: unknown): string | undefined {
  if (typeof cmd === 'string') return cmd;
  if (Array.isArray(cmd)) return cmd.map((x) => String(x)).join(' ');
  return undefined;
}

/**
 * Parse one rollout file. `seenCallIds` dedupes tool calls that forked or spawned
 * sessions copy from their parent. Exported for tests.
 */
export async function readCodexFile(file: string, ctx: ReaderContext, out: ReaderResult, seenCallIds = new Set<string>()): Promise<void> {
  let key = `codex:${path.basename(file, '.jsonl')}`;
  let info: CodexSessionInfo | undefined;
  let cwd: string | undefined;
  let sessionInRepo = false;
  const events: RawEvent[] = [];
  const needles = prefilterNeedles(ctx.roots);
  const push = (ev: Omit<RawEvent, 'agentKey'>) => events.push({ ...ev, agentKey: key });
  /** True the first time a call id is seen in any file (calls without an id always count). */
  const firstSight = (id: unknown): boolean => {
    if (typeof id !== 'string' || id === '') return true;
    if (seenCallIds.has(id)) return false;
    seenCallIds.add(id);
    return true;
  };

  const patchEvents = (text: string, t: number, dir: string | undefined) => {
    for (const ch of parseApplyPatch(text)) {
      const rel = toRepoPath(ch.path, ctx.roots, dir);
      if (rel) push({ t, kind: ch.op, path: rel, add: ch.add, del: ch.del });
    }
  };

  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Number.POSITIVE_INFINITY });
  let first = true;
  for await (const raw of rl) {
    const isMetaLine = first || raw.includes('"turn_context"');
    first = false;
    if (!sessionInRepo && !isMetaLine && !needles.some((r) => raw.includes(r))) continue;
    let line: CodexLine;
    try {
      line = JSON.parse(raw) as CodexLine;
    } catch {
      continue;
    }
    const p = line.payload;
    if (!p || typeof p !== 'object') continue;
    if (line.type === 'session_meta' || line.type === 'turn_context') {
      // Only the first session_meta describes this file; later ones come with inherited history.
      if (line.type === 'session_meta' && !info) {
        info = codexSessionInfo(p);
        if (info.id) key = `codex:${info.id}`;
      }
      if (typeof p.cwd === 'string') {
        cwd = p.cwd;
        sessionInRepo = isInside(cwd, ctx.roots);
      }
      continue;
    }
    const t = Date.parse(line.timestamp ?? '');
    if (!Number.isFinite(t)) continue;

    if (line.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call')) {
      if (!firstSight(p.call_id ?? p.id)) continue;
      const name = typeof p.name === 'string' ? p.name : '';
      if (p.type === 'custom_tool_call' && name === 'apply_patch' && typeof p.input === 'string') {
        patchEvents(p.input, t, cwd);
        continue;
      }
      let args: Record<string, unknown> = {};
      if (p.type === 'local_shell_call') {
        // {action: {type: "exec", command: [...], working_directory}}
        const action = obj(p.action) ?? {};
        args = { command: action.command, workdir: action.working_directory };
      } else {
        if (name !== 'exec_command' && name !== 'shell' && name !== 'local_shell' && name !== 'apply_patch') continue;
        try {
          args = typeof p.arguments === 'string' ? (JSON.parse(p.arguments) as Record<string, unknown>) : {};
        } catch {
          continue;
        }
      }
      const dir = typeof args.workdir === 'string' ? args.workdir : cwd;
      if (name === 'apply_patch') {
        // Older function-style apply_patch: arguments {"input": "*** Begin Patch ..."}.
        if (typeof args.input === 'string') patchEvents(args.input, t, dir);
        continue;
      }
      const rawCmd = args.cmd ?? args.command;
      if (Array.isArray(rawCmd) && rawCmd[0] === 'apply_patch' && typeof rawCmd[1] === 'string') {
        patchEvents(rawCmd[1], t, dir);
        continue;
      }
      const cmd = cmdString(rawCmd);
      if (!cmd) continue;
      if (cmd.includes('*** Begin Patch')) {
        patchEvents(cmd, t, dir);
        continue;
      }
      let deleted = false;
      for (const target of rmTargets(cmd)) {
        const rel = toRepoPath(target, ctx.roots, dir);
        if (rel) {
          push({ t, kind: 'delete', path: rel });
          deleted = true;
        }
      }
      if (!deleted && (isInside(dir, ctx.roots) || ctx.roots.some((r) => cmd.includes(r)))) push({ t, kind: 'bash' });
    } else if (line.type === 'event_msg' && p.type === 'exec_command_end' && Array.isArray(p.parsed_cmd)) {
      if (typeof p.call_id === 'string' && !firstSight(`end:${p.call_id}`)) continue;
      const dir = typeof p.cwd === 'string' ? p.cwd : cwd;
      for (const c of p.parsed_cmd as Array<Record<string, unknown>>) {
        if (!c || (c.type !== 'read' && c.type !== 'search') || typeof c.path !== 'string') continue;
        const rel = toRepoPath(c.path, ctx.roots, dir);
        // `search` paths may be directories; only keep ones that look like files.
        if (rel && (c.type === 'read' || /\.[a-zA-Z0-9]{1,8}$/.test(rel))) push({ t, kind: 'read', path: rel });
      }
    }
  }
  if (events.length) {
    out.events.push(...events);
    const agent: RawAgent = { key, source: 'codex', role: info?.parent ? 'subagent' : 'session' };
    if (info?.parent) agent.parentKey = `codex:${info.parent}`;
    if (info?.type) {
      agent.type = info.type;
      agent.typeBuiltIn = BUILT_IN_TYPES.has(info.type);
    }
    out.agents.push(agent);
  }
}

export async function readCodex(ctx: ReaderContext): Promise<ReaderResult> {
  const out = emptyResult();
  const dir = ctx.codexSessionsDir ?? defaultCodexSessionsDir();
  const files: string[] = [];
  await walk(dir, ctx.notBefore, files);
  if (files.length === 0) {
    out.notes.push('codex: no session files in range');
    return out;
  }
  // Oldest first (rollout names start with their creation time), so a parent is read before
  // the children and forks that copy its history.
  files.sort((a, b) => (path.basename(a) < path.basename(b) ? -1 : path.basename(a) > path.basename(b) ? 1 : 0));
  const seenCallIds = new Set<string>();
  for (let i = 0; i < files.length; i++) {
    await readCodexFile(files[i] as string, ctx, out, seenCallIds);
    if (ctx.onProgress && (i % 25 === 24 || i === files.length - 1)) ctx.onProgress('codex', i + 1, files.length);
  }
  // Subagents whose parent never touched the repo still need the parent to exist; the
  // timeline builder then promotes them to top-level agents.
  const keys = new Set(out.agents.map((a) => a.key));
  for (const a of [...out.agents]) {
    if (a.parentKey && !keys.has(a.parentKey)) {
      out.agents.push({ key: a.parentKey, source: 'codex', role: 'session' });
      keys.add(a.parentKey);
    }
  }
  out.notes.push(`codex: scanned ${files.length} session file(s), ${out.events.length} event(s) in this repo`);
  return out;
}
