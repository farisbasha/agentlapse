/**
 * Tiny, conservative helpers for shell commands and patches seen in agent logs.
 * They extract file paths and line counts only; the command / patch text is
 * never returned or stored.
 */

/** Paths deleted by simple `rm` / `git rm` invocations (no globs, no variables). */
export function rmTargets(command: string): string[] {
  const out: string[] = [];
  // Split on command separators; good enough for `a && rm x; rm -f y`.
  for (const part of command.split(/&&|\|\||;|\n/)) {
    const tokens = tokenize(part.trim());
    let i = 0;
    if (tokens[0] === 'git' && tokens[1] === 'rm') i = 2;
    else if (tokens[0] === 'rm') i = 1;
    else continue;
    for (; i < tokens.length; i++) {
      const t = tokens[i] ?? '';
      if (t === '--') continue;
      if (t.startsWith('-')) continue;
      if (/[*?$`(){}<>|]/.test(t)) continue; // globs / substitutions: skip, don't guess
      out.push(t);
    }
  }
  return out;
}

function tokenize(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null = re.exec(s);
  while (m) {
    out.push(m[1] ?? m[2] ?? m[3] ?? '');
    m = re.exec(s);
  }
  return out;
}

export interface PatchFileChange {
  path: string;
  op: 'create' | 'edit' | 'delete';
  add: number;
  del: number;
}

/**
 * Parse an apply_patch envelope (`*** Begin Patch` / `*** Add File: p` /
 * `*** Update File: p` / `*** Delete File: p` / `*** Move to: p`) into per-file
 * changes with +/- line counts. Follows the grammar in openai/codex
 * (codex-rs/core/assets/tools/apply_patch.lark). A move becomes a delete of the
 * old path plus a create of the new one.
 */
export function parseApplyPatch(text: string): PatchFileChange[] {
  if (!text.includes('*** Begin Patch')) return [];
  const out: PatchFileChange[] = [];
  let cur: PatchFileChange | undefined;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      const op = header[1] === 'Add' ? 'create' : header[1] === 'Delete' ? 'delete' : 'edit';
      cur = { path: (header[2] ?? '').trim(), op, add: 0, del: 0 };
      out.push(cur);
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move && cur && cur.op === 'edit') {
      // A rename: the old path goes away and the hunks apply to the new one.
      out.splice(out.length - 1, 0, { path: cur.path, op: 'delete', add: 0, del: 0 });
      cur.path = (move[1] ?? '').trim();
      cur.op = 'create';
      continue;
    }
    if (line.startsWith('*** ')) {
      if (line.startsWith('*** End Patch')) cur = undefined;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+')) cur.add++;
    else if (line.startsWith('-')) cur.del++;
  }
  return out;
}

/** Count +/- lines in Claude Code `structuredPatch` hunks. */
export function countHunks(hunks: unknown): { add: number; del: number } | undefined {
  if (!Array.isArray(hunks)) return undefined;
  let add = 0;
  let del = 0;
  for (const h of hunks) {
    const lines = (h as { lines?: unknown })?.lines;
    if (!Array.isArray(lines)) continue;
    for (const l of lines) {
      if (typeof l !== 'string') continue;
      if (l.startsWith('+')) add++;
      else if (l.startsWith('-')) del++;
    }
  }
  return { add, del };
}

/** Number of lines in a string (0 for empty). */
export function lineCount(s: unknown): number {
  if (typeof s !== 'string' || s.length === 0) return 0;
  let n = 1;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  if (s.endsWith('\n')) n--;
  return n;
}
