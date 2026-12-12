/**
 * git history reader: one `commit` event per file per commit (author time).
 * Commit messages, emails and branch names are never read into the Timeline;
 * the author email is only used as an internal grouping key.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { emptyResult, type RawEvent, type ReaderResult } from './types.js';

const run = promisify(execFile);

export async function gitToplevel(dir: string): Promise<string | undefined> {
  try {
    const { stdout } = await run('git', ['-C', dir, 'rev-parse', '--show-toplevel']);
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Author time (ms) of the first commit, if any. */
export async function gitFirstCommitTime(root: string): Promise<number | undefined> {
  try {
    const { stdout } = await run('git', ['-C', root, 'log', '--reverse', '--format=%at', '--max-parents=0'], { maxBuffer: 1 << 20 });
    const first = Number.parseInt(stdout.split('\n')[0] ?? '', 10);
    return Number.isFinite(first) ? first * 1000 : undefined;
  } catch {
    return undefined;
  }
}

export interface GitOptions {
  since?: number;
  until?: number;
}

/** Parse `git log --numstat --summary --format=%x1e%H%x09%at%x09%aE` output. Exported for tests. */
export function parseGitLog(stdout: string): ReaderResult {
  const out = emptyResult();
  const authors = new Set<string>();
  for (const block of stdout.split('\x1e')) {
    if (!block.trim()) continue;
    const lines = block.split('\n');
    const [sha, at, email] = (lines[0] ?? '').split('\t');
    const t = Number.parseInt(at ?? '', 10) * 1000;
    if (!sha || !Number.isFinite(t)) continue;
    const key = `git:${(email ?? '').toLowerCase()}`;
    const files = new Map<string, RawEvent>();
    const created = new Set<string>();
    const deleted = new Set<string>();
    for (const l of lines.slice(1)) {
      const num = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l);
      if (num) {
        const p = num[3] ?? '';
        files.set(p, {
          t,
          agentKey: key,
          kind: 'commit',
          path: p,
          add: num[1] === '-' ? 0 : Number(num[1]),
          del: num[2] === '-' ? 0 : Number(num[2]),
          commit: sha,
          change: 'M',
        });
        continue;
      }
      const sum = /^ (create|delete) mode \d+ (.+)$/.exec(l);
      if (sum) (sum[1] === 'create' ? created : deleted).add(sum[2] ?? '');
    }
    for (const [p, ev] of files) {
      if (created.has(p)) ev.change = 'A';
      else if (deleted.has(p)) ev.change = 'D';
      out.events.push(ev);
    }
    if (files.size && !authors.has(key)) {
      authors.add(key);
      out.agents.push({ key, source: 'git', role: 'human' });
    }
  }
  return out;
}

export async function readGit(root: string, opts: GitOptions = {}): Promise<ReaderResult> {
  const args = ['-C', root, 'log', '--reverse', '--no-renames', '--no-merges', '--numstat', '--summary', '--format=%x1e%H%x09%at%x09%aE'];
  if (opts.since !== undefined) args.push(`--since=${Math.floor(opts.since / 1000)}`);
  if (opts.until !== undefined) args.push(`--until=${Math.ceil(opts.until / 1000)}`);
  try {
    const { stdout } = await run('git', args, { maxBuffer: 512 << 20 });
    const out = parseGitLog(stdout);
    out.notes.push(`git: ${new Set(out.events.map((e) => e.commit)).size} commit(s), ${out.events.length} file change(s)`);
    return out;
  } catch {
    const out = emptyResult();
    out.notes.push('git: not a git repository or no commits');
    return out;
  }
}
