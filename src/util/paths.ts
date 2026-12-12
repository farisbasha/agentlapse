import { realpathSync } from 'node:fs';
import path from 'node:path';

/** Forward-slash, normalized form of any absolute or relative path (Windows logs included). */
export function toSlash(p: string): string {
  const s = path.posix.normalize(p.replace(/\\/g, '/'));
  return s.length > 1 && s.endsWith('/') && !/^[a-zA-Z]:\/$/.test(s) ? s.slice(0, -1) : s;
}

/** Absolute in POSIX ("/x") or Windows ("C:/x", "C:\\x", "\\\\server\\share") form. */
export function isAbsoluteAny(p: string): boolean {
  return p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(p);
}

/** Absolute spellings of a repo root: as given and its realpath (deduped, forward slashes, no trailing slash). */
export function rootSpellings(root: string): string[] {
  const out = new Set<string>();
  const abs = path.resolve(root);
  out.add(toSlash(abs));
  try {
    out.add(toSlash(realpathSync(abs)));
  } catch {
    // root may not exist (tests); keep the given spelling
  }
  return [...out];
}

const WORKTREE_RE = /^\.claude\/worktrees\/[^/]+\/(.+)$/;

/**
 * Map a file path seen in a log to a repo-relative POSIX path, or undefined if
 * it is outside the repo. Relative paths are resolved against `cwd`. Paths in
 * agent worktrees (`<root>/.claude/worktrees/<name>/...`) fold back onto the repo.
 */
export function toRepoPath(file: string, roots: string[], cwd?: string): string | undefined {
  if (!file) return undefined;
  let abs: string;
  if (isAbsoluteAny(file)) abs = toSlash(file);
  else if (cwd && isAbsoluteAny(cwd)) abs = toSlash(`${toSlash(cwd)}/${file}`);
  else return undefined;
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
  const abs = toSlash(dir);
  return roots.some((r) => abs === r || abs.startsWith(`${r}/`));
}

/**
 * Substrings that a raw JSONL line must contain to possibly mention the repo:
 * the forward-slash root and, for Windows logs, its JSON-escaped backslash form.
 */
export function prefilterNeedles(roots: string[]): string[] {
  const out = new Set<string>();
  for (const r of roots) {
    out.add(r);
    if (/^[a-zA-Z]:\//.test(r)) out.add(r.replace(/\//g, '\\\\'));
  }
  return [...out];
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
