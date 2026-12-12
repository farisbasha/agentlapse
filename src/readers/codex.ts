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
 */
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { isInside, prefilterNeedles, toRepoPath } from '../util/paths.js';
import { parseApplyPatch, rmTargets } from './shell.js';
import { emptyResult, type RawEvent, type ReaderContext, type ReaderResult } from './types.js';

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

/** Parse one rollout file. Exported for tests. */
export async function readCodexFile(file: string, ctx: ReaderContext, out: ReaderResult): Promise<void> {
  const key = `codex:${path.basename(file, '.jsonl')}`;
  let cwd: string | undefined;
  let sessionInRepo = false;
  const events: RawEvent[] = [];
  const needles = prefilterNeedles(ctx.roots);
  const push = (ev: Omit<RawEvent, 'agentKey'>) => events.push({ ...ev, agentKey: key });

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
      if (typeof p.cwd === 'string') {
        cwd = p.cwd;
        sessionInRepo = isInside(cwd, ctx.roots);
      }
      continue;
    }
    const t = Date.parse(line.timestamp ?? '');
    if (!Number.isFinite(t)) continue;

    if (line.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call')) {
      const name = typeof p.name === 'string' ? p.name : '';
      if (p.type === 'custom_tool_call' && name === 'apply_patch' && typeof p.input === 'string') {
        patchEvents(p.input, t, cwd);
        continue;
      }
      if (name !== 'exec_command' && name !== 'shell' && name !== 'local_shell') continue;
      let args: Record<string, unknown> = {};
      try {
        args = typeof p.arguments === 'string' ? (JSON.parse(p.arguments) as Record<string, unknown>) : {};
      } catch {
        continue;
      }
      const dir = typeof args.workdir === 'string' ? args.workdir : cwd;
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
    out.agents.push({ key, source: 'codex', role: 'session' });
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
  for (let i = 0; i < files.length; i++) {
    await readCodexFile(files[i] as string, ctx, out);
    if (ctx.onProgress && (i % 25 === 24 || i === files.length - 1)) ctx.onProgress('codex', i + 1, files.length);
  }
  out.notes.push(`codex: scanned ${files.length} session file(s), ${out.events.length} event(s) in this repo`);
  return out;
}
