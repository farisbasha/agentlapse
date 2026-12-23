import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { main, parseWhen } from '../src/cli.js';
import { loadRepoTimeline } from '../src/load.js';
import { shareHint } from '../src/render/cli-export.js';
import { PKG } from './helpers.js';

const run = promisify(execFile);
// Keep the CLI's scan cache out of the user's cache dir.
const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'agentlapse-cache-'));
process.env.AGENTLAPSE_CACHE_DIR = cacheDir;
process.on('exit', () => rmSync(cacheDir, { recursive: true, force: true }));

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, out, err };
}

function tmp(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'agentlapse-test-'));
}

test('parseWhen', () => {
  const now = Date.UTC(2026, 11, 10);
  assert.equal(parseWhen('7d', now), now - 7 * 86_400_000);
  assert.equal(parseWhen('12h', now), now - 12 * 3_600_000);
  assert.equal(parseWhen('2026-12-01', now), Date.parse('2026-12-01'));
  assert.equal(parseWhen('2026-12-01', now, true), Date.parse('2026-12-02') - 1);
  assert.throws(() => parseWhen('yesterday-ish'), /cannot parse/);
  assert.equal(parseWhen('30m', now), now - 30 * 60_000);
  assert.equal(parseWhen('2w', now), now - 14 * 86_400_000);
  assert.equal(parseWhen('1.5h', now), now - 90 * 60_000);
  assert.equal(parseWhen(' 7D ', now), now - 7 * 86_400_000);
  assert.throws(() => parseWhen('-7d', now), /cannot parse/);
});

test('--since after --until is rejected', async () => {
  const c = capture();
  assert.equal(await main(['stats', '--repo', os.tmpdir(), '--since', '1d', '--until', '7d', '--agents', 'git'], c.io), 1);
  assert.match(c.err.join('\n'), /--since 1d is after --until 7d/);
});

test('share hint after export: Markdown and HTML snippets for the GIF', () => {
  const cwd = path.resolve('/work/repo');
  const lines = shareHint([path.join(cwd, 'docs', 'timelapse.mp4'), path.join(cwd, 'docs', 'timelapse.gif')], cwd);
  assert.equal(lines.length, 3);
  assert.equal(lines[1], '  ![agentlapse timelapse](docs/timelapse.gif)');
  assert.equal(lines[2], '  <img src="docs/timelapse.gif" width="800" alt="agentlapse timelapse">');
  assert.deepEqual(shareHint([path.join(cwd, 'a.mp4'), path.join(cwd, 'a.png')], cwd), [], 'no GIF, no hint');
  const odd = shareHint([path.join(cwd, 'my clips', 'a.gif')], cwd, 'Building "v2" [fast]');
  assert.equal(odd[1], '  ![Building "v2"  fast ](<my clips/a.gif>)');
  assert.equal(odd[2], '  <img src="my clips/a.gif" width="800" alt="Building &quot;v2&quot; [fast]">');
  assert.equal(shareHint([path.resolve('/work/out.gif')], cwd)[1], '  ![agentlapse timelapse](../out.gif)');
});

test('share hint offers WebP when no GIF was requested', () => {
  const cwd = path.resolve('/work/repo');
  const webp = path.join(cwd, 'demo.webp');
  assert.equal(shareHint([webp], cwd)[1], '  ![agentlapse timelapse](demo.webp)');
  assert.equal(shareHint([webp, path.join(cwd, 'demo.gif')], cwd)[1], '  ![agentlapse timelapse](demo.gif)');
});

test('help, version, bad input', async () => {
  let c = capture();
  assert.equal(await main(['--help'], c.io), 0);
  assert.match(c.out.join('\n'), /Usage/);
  c = capture();
  assert.equal(await main(['-v'], c.io), 0);
  assert.match(c.out[0] ?? '', /^\d+\.\d+\.\d+$/);
  c = capture();
  assert.equal(await main(['explode'], c.io), 2);
  c = capture();
  assert.equal(await main(['--nope'], c.io), 2);
  c = capture();
  assert.equal(await main(['stats', '--hash-paths', '--real-paths'], c.io), 2);
  c = capture();
  assert.equal(await main(['stats', '--agents', 'cursor'], c.io), 1);
  assert.match(c.err.join('\n'), /unknown --agents/);
});

test('stats --demo --json', async () => {
  const c = capture();
  assert.equal(await main(['stats', '--demo', '--json'], c.io), 0);
  const j = JSON.parse(c.out.join('\n')) as { meta: { demo: boolean }; stats: { files: number } };
  assert.equal(j.meta.demo, true);
  assert.ok(j.stats.files > 200);
});

test('stats --markdown shows only demo counts and active time in either path mode', async () => {
  for (const mode of ['--hash-paths', '--real-paths']) {
    const c = capture();
    assert.equal(await main(['stats', '--demo', '--markdown', mode], c.io), 0);
    assert.equal(
      c.out.join('\n'),
      `| Agents | Files | Edits | Lines | Active time |
| ---: | ---: | ---: | ---: | ---: |
| 24 | 263 | 2087 | +66700 / -22257 | 2d 14h |`,
    );
  }
});

test('stats --markdown rejects malformed saved counts without echoing their values', async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'timeline.json');
    const stats = {
      agents: 1,
      files: 2,
      byKind: { edit: 1, create: 1, delete: 0 },
      linesAdded: 3,
      linesDeleted: 0,
      activeMs: 60000,
    };
    for (const invalid of [{ agents: 'private' }, { byKind: undefined }, { byKind: { ...stats.byKind, edit: 'private' } }, { activeMs: 'private' }]) {
      const saved = { meta: { schema: 1 }, agents: [], files: [], events: [], stats: { ...stats, ...invalid } };
      writeFileSync(file, JSON.stringify(saved));
      const c = capture();
      assert.equal(await main(['stats', '--from-json', file, '--markdown'], c.io), 1);
      assert.deepEqual(c.out, []);
      assert.match(c.err.join('\n'), /invalid timeline/);
      assert.doesNotMatch(c.err.join('\n'), /private/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--markdown only applies to stats', async () => {
  const c = capture();
  assert.equal(await main(['view', '--markdown', '--from-json', 'missing.json'], c.io), 2);
  assert.match(c.err.join('\n'), /--markdown.*stats/);
});

test('stats rejects conflicting Markdown and JSON output', async () => {
  const c = capture();
  assert.equal(await main(['stats', '--demo', '--markdown', '--json'], c.io), 2);
  assert.match(c.err.join('\n'), /--json.*--markdown/);
  assert.deepEqual(c.out, []);
});

test('demo writes HTML; --save-json / --from-json round trip; export reports renderer errors cleanly', async () => {
  const dir = tmp();
  try {
    const html = path.join(dir, 'd.html');
    const json = path.join(dir, 'd.json');
    let c = capture();
    assert.equal(await main(['demo', '-q', '--out', html, '--save-json', json, '--idle-gap', '5m'], c.io), 0);
    assert.equal(c.out[0], html);
    assert.ok(readFileSync(html, 'utf8').includes('agentlapse-data'));
    assert.match(readFileSync(html, 'utf8'), /"idleGapMs":300000/);
    assert.equal(await main(['demo', '--idle-gap', '0m'], capture().io), 2);
    c = capture();
    assert.equal(await main(['stats', '--from-json', json], c.io), 0);
    assert.match(c.out.join('\n'), /orbit-notes \(demo\)/);
    writeFileSync(path.join(dir, 'bad.json'), '{"meta":{}}');
    c = capture();
    assert.equal(await main(['stats', '--from-json', path.join(dir, 'bad.json')], c.io), 1);
    assert.match(c.err.join('\n'), /invalid timeline/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('view rejects an unknown --theme like export does', async () => {
  const dir = tmp();
  try {
    let c = capture();
    assert.equal(await main(['view', '--demo', '--theme', 'blue', '--out', path.join(dir, 'x.html')], c.io), 2);
    assert.match(c.err.join('\n'), /--theme: expected dark or light \(got "blue"\)/);
    c = capture();
    assert.equal(await main(['--demo', '--theme', 'ligth', '--out', path.join(dir, 'y.html')], c.io), 2);
    assert.match(c.err.join('\n'), /--theme/);
    const html = path.join(dir, 'light.html');
    assert.equal(await main(['view', '--demo', '-q', '--theme', 'light', '--out', html], capture().io), 0);
    assert.ok(readFileSync(html, 'utf8').includes('agentlapse-data'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no logs + no command falls back to the demo', async () => {
  const dir = tmp();
  const prev = { c: process.env.CLAUDE_CONFIG_DIR, x: process.env.CODEX_HOME, g: process.env.GEMINI_CLI_HOME };
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'claude');
  process.env.CODEX_HOME = path.join(dir, 'codex');
  process.env.GEMINI_CLI_HOME = path.join(dir, 'gemini');
  try {
    const c = capture();
    const out = path.join(dir, 'x.html');
    assert.equal(await main(['--repo', dir, '--out', out], c.io), 0);
    assert.match(c.err.join('\n'), /demo instead/);
    assert.ok(readFileSync(out, 'utf8').includes('"demo":true'));
    const c2 = capture();
    assert.equal(await main(['view', '--repo', dir, '--out', out], c2.io), 1, 'explicit view with no data fails');
  } finally {
    if (prev.c === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev.c;
    if (prev.x === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prev.x;
    if (prev.g === undefined) delete process.env.GEMINI_CLI_HOME;
    else process.env.GEMINI_CLI_HOME = prev.g;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('git reader end to end on a temp repo', async () => {
  const dir = tmp();
  try {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Dev',
      GIT_AUTHOR_EMAIL: 'dev@example.com',
      GIT_COMMITTER_NAME: 'Dev',
      GIT_COMMITTER_EMAIL: 'dev@example.com',
      GIT_AUTHOR_DATE: '2026-12-01T10:00:00Z',
      GIT_COMMITTER_DATE: '2026-12-01T10:00:00Z',
    };
    const git = (...args: string[]) => run('git', ['-C', dir, ...args], { env });
    await git('init', '-q');
    writeFileSync(path.join(dir, 'a.ts'), 'one\ntwo\n');
    await git('add', '.');
    await git('commit', '-qm', 'SECRET_MESSAGE first');
    writeFileSync(path.join(dir, 'a.ts'), 'one\n');
    writeFileSync(path.join(dir, 'b.md'), 'x\n');
    await git('add', '.');
    await git('commit', '-qm', 'SECRET_MESSAGE second');
    const { timeline } = await loadRepoTimeline({ repo: dir, sources: ['git'], hashPaths: false });
    assert.deepEqual(
      timeline.events.map((e) => `${e.change}:${e.path}:${e.add}/${e.del}`),
      ['A:a.ts:2/0', 'M:a.ts:0/1', 'A:b.md:1/0'],
    );
    assert.equal(timeline.agents[0]?.label, 'Human 1');
    const json = JSON.stringify(timeline);
    assert.ok(!json.includes('SECRET_MESSAGE') && !json.includes('dev@example.com') && !json.includes('Dev"'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bin runs from the built output', async () => {
  const { stdout } = await run(process.execPath, [path.join(PKG, 'dist/src/cli.js'), '--version']);
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/);
});
