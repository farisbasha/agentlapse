#!/usr/bin/env node
/**
 * Scan benchmark on a synthetic Claude Code log tree (no real logs involved).
 *
 *   npm run build && node scripts/bench.mjs [--dir DIR] [--mb 1024] [--dist DIR] [--keep]
 *
 * The fixture mimics a heavy user: a home-dir project with many large sessions
 * that never touch the repo (big tool results), some that edit it with absolute
 * paths, and sessions started inside the repo, where every line carries the
 * repo path as `cwd`. It prints cold / cached timings and a hash of the
 * resulting Timeline, so two builds can be compared for speed and equivalence:
 *
 *   node scripts/bench.mjs --dist /path/to/old/checkout/dist
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    dir: { type: 'string' },
    mb: { type: 'string', default: '1024' },
    dist: { type: 'string' },
    keep: { type: 'boolean' },
    runs: { type: 'string', default: '1' },
  },
});

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(args.dist ?? path.join(here, '..', 'dist'));
const { loadRepoTimeline } = await import(pathToFileURL(path.join(dist, 'src', 'load.js')).href);

const ROOT = '/bench/agentlapse-repo';
const targetBytes = Number(args.mb) * 1024 * 1024;
const base = path.resolve(args.dir ?? path.join(os.tmpdir(), 'agentlapse-bench'));
const projects = path.join(base, `projects-${args.mb}mb`);
const encode = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');

// ---- deterministic synthetic data ------------------------------------------
let seed = 42;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = (a) => a[Math.floor(rnd() * a.length)];
const WORDS = 'const let return import export function async await value result file data map filter reduce node path agent timeline render frame event'.split(' ');
const text = (n) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(i % 12 === 11 ? '\n' : pick(WORDS));
  return out.join(' ');
};
const FILES = Array.from({ length: 400 }, (_, i) => `src/${pick(['core', 'ui', 'cli', 'util', 'render'])}/mod${i}.${pick(['ts', 'ts', 'tsx', 'md', 'json'])}`);

function sessionLines(sessionId, cwd, startMs, approxBytes, touchesRepo) {
  const lines = [];
  let bytes = 0;
  let t = startMs;
  let n = 0;
  const push = (o) => {
    const s = JSON.stringify(o);
    lines.push(s);
    bytes += s.length + 1;
  };
  while (bytes < approxBytes) {
    t += 1000 + Math.floor(rnd() * 20000);
    const ts = new Date(t).toISOString();
    const common = { sessionId, cwd, isSidechain: false, timestamp: ts, version: '2.0.0', gitBranch: 'main' };
    push({ ...common, type: 'user', message: { role: 'user', content: text(40) } });
    const id = `toolu_bench_${sessionId.slice(0, 8)}_${n++}`;
    const inRepo = touchesRepo && rnd() < 0.5;
    const target = inRepo ? `${ROOT}/${pick(FILES)}` : `/elsewhere/project/${pick(FILES)}`;
    const tool = pick(['Read', 'Read', 'Read', 'Edit', 'Write', 'Bash', 'Grep']);
    const input =
      tool === 'Edit'
        ? { file_path: target, old_string: text(20), new_string: text(30) }
        : tool === 'Write'
          ? { file_path: target, content: text(200) }
          : tool === 'Bash'
            ? { command: `npm test --prefix ${inRepo ? ROOT : '/elsewhere/project'}` }
            : tool === 'Grep'
              ? { pattern: 'x', path: target }
              : { file_path: target };
    push({ ...common, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: text(30) }, { type: 'tool_use', id, name: tool, input }] } });
    // Tool results are where the bytes are: file contents, command output.
    const big = text(300 + Math.floor(rnd() * 3000));
    const toolUseResult =
      tool === 'Edit'
        ? { filePath: target, originalFile: big, structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: ['-a', '+b', '+c', ' d'] }] }
        : tool === 'Write'
          ? { type: rnd() < 0.5 ? 'create' : 'update', filePath: target, content: big }
          : { stdout: big, stderr: '' };
    push({ ...common, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: big }] }, toolUseResult });
  }
  return lines;
}

function generate() {
  const marker = path.join(projects, '.complete');
  if (existsSync(marker)) return;
  rmSync(projects, { recursive: true, force: true });
  const homeDir = path.join(projects, encode(os.homedir()));
  const repoDir = path.join(projects, encode(ROOT));
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  let written = 0;
  let i = 0;
  const start = Date.now() - 20 * 86_400_000;
  process.stderr.write(`generating ~${args.mb} MB fixture in ${projects}\n`);
  while (written < targetBytes) {
    const kind = i % 10; // 0-6 home & unrelated, 7-8 home & edits repo, 9 started in the repo
    const sid = createHash('sha1').update(`s${i}`).digest('hex');
    const sessionId = `${sid.slice(0, 8)}-${sid.slice(8, 12)}-4${sid.slice(13, 16)}-8${sid.slice(17, 20)}-${sid.slice(20, 32)}`;
    const dir = kind === 9 ? repoDir : homeDir;
    const cwd = kind === 9 ? ROOT : os.homedir();
    const size = (2 + rnd() * 30) * 1024 * 1024;
    const lines = sessionLines(sessionId, cwd, start + i * 3_600_000, size, kind >= 7);
    const body = `${lines.join('\n')}\n`;
    writeFileSync(path.join(dir, `${sessionId}.jsonl`), body);
    written += body.length;
    i++;
  }
  writeFileSync(marker, `${i} files\n`);
}

// ---- timing ----------------------------------------------------------------
const hashOf = (tl) => createHash('sha256').update(JSON.stringify({ ...tl, meta: { ...tl.meta, generator: '' } })).digest('hex').slice(0, 16);

async function run(label, cacheDir) {
  const times = [];
  let tl;
  for (let r = 0; r < Number(args.runs); r++) {
    const t0 = performance.now();
    const res = await loadRepoTimeline({ repo: ROOT, sources: ['claude'], claudeProjectsDir: projects, salt: 'bench', ...(cacheDir && { cacheDir }) });
    times.push(performance.now() - t0);
    tl = res.timeline;
  }
  const best = Math.min(...times);
  console.log(`${label.padEnd(34)} ${(best / 1000).toFixed(2).padStart(7)} s   events ${String(tl.stats.events).padStart(6)}   timeline ${hashOf(tl)}`);
  return best;
}

generate();
const files = readFileSync(path.join(projects, '.complete'), 'utf8').trim();
console.log(`fixture: ${projects} (${files}, ~${args.mb} MB), dist: ${dist}`);
await run('cold, no cache', undefined);
const cacheDir = mkdtempSync(path.join(base, 'cache-'));
try {
  await run('cold, filling the cache', cacheDir);
  await run('warm cache', cacheDir);
  // An active session keeps growing: append a turn to one file and rescan.
  const repoDir = path.join(projects, encode(ROOT));
  const { readdirSync } = await import('node:fs');
  const victim = path.join(repoDir, readdirSync(repoDir).sort()[0]);
  const original = readFileSync(victim);
  appendFileSync(victim, `${sessionLines('ffffffff-0000-4000-8000-000000000000', ROOT, Date.parse('2026-06-01T00:00:00Z'), 64 * 1024, true).join('\n')}\n`);
  try {
    await run('warm cache, one session appended', cacheDir);
  } finally {
    writeFileSync(victim, original);
  }
} finally {
  rmSync(cacheDir, { recursive: true, force: true });
  if (!args.keep && !args.dir) rmSync(projects, { recursive: true, force: true });
}
