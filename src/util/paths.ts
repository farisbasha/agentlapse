import { realpathSync } from 'node:fs';
import path from 'node:path';

/** Absolute spellings of a repo root: as given and its realpath (deduped, no trailing slash). */
export function rootSpellings(root: string): string[] {
  const out = new Set<string>();
  const abs = stripSlash(path.resolve(root));
  out.add(abs);
  try {
    out.add(stripSlash(realpathSync(abs)));
  } catch {
    // root may not exist (tests); keep the given spelling
  }
  return [...out];
}

function stripSlash(p: string): string {
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
}

const WORKTREE_RE = /^\.claude\/worktrees\/[^/]+\/(.+)$/;

/**
 * Map a file path seen in a log to a repo-relative POSIX path, or undefined if
 * it is outside the repo. Relative paths are resolved against `cwd`. Paths in
 * agent worktrees (`<root>/.claude/worktrees/<name>/...`) fold back onto the repo.
 */
export function toRepoPath(file: string, roots: string[], cwd?: string): string | undefined {
  if (!file) return undefined;
  let abs = file;
  if (!path.isAbsolute(abs)) {
    if (!cwd) return undefined;
    abs = path.resolve(cwd, abs);
  } else {
    abs = path.normalize(abs);
  }
  for (const root of roots) {
    if (abs === root) return undefined;
    if (abs.startsWith(`${root}/`)) {
      let rel = abs.slice(root.length + 1);
      const wt = WORKTREE_RE.exec(rel);
      if (wt?.[1]) rel = wt[1];
      if (!rel || rel.startsWith('.git/') || rel === '.git') return undefined;
      return rel;
    }
  }
  return undefined;
}

/** True if `dir` is the repo root or inside it. */
export function isInside(dir: string | undefined, roots: string[]): boolean {
  if (!dir) return false;
  const abs = path.normalize(dir);
  return roots.some((r) => abs === r || abs.startsWith(`${r}/`));
}

/** Claude Code's project-dir encoding of a cwd: every non-alphanumeric char becomes "-". */
export function encodeClaudeProjectDir(absPath: string): string {
  return absPath.replace(/[^a-zA-Z0-9]/g, '-');
}

/** Lowercase extension without the dot, "" if none. Dotfiles like ".env" have no extension. */
export function extOf(p: string): string {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  const ext = base.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}
