import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { readClaude } from '../src/readers/claude.js';
import { readCodex } from '../src/readers/codex.js';
import { parseGitLog } from '../src/readers/git.js';
import { countHunks, lineCount, parseApplyPatch, rmTargets } from '../src/readers/shell.js';
import type { ReaderContext } from '../src/readers/types.js';
import { encodeClaudeProjectDir, extOf, prefilterNeedles, toRepoPath } from '../src/util/paths.js';
import { FIXTURE_ROOT, FIXTURES } from './helpers.js';

const ctx = (extra: Partial<ReaderContext> = {}): ReaderContext => ({
  root: FIXTURE_ROOT,
  roots: [FIXTURE_ROOT],
  claudeProjectsDir: path.join(FIXTURES, 'claude'),
  codexSessionsDir: path.join(FIXTURES, 'codex'),
  ...extra,
});

test('claude: maps tool uses to events, drops errors, handles subagents', async () => {
  const r = await readClaude(ctx());
  const sig = r.events.map((e) => `${e.kind}:${e.path ?? '-'}:${e.add ?? ''}/${e.del ?? ''}`).sort();
  assert.deepEqual(
    sig,
    [
      'bash:-:/',
      'create:src/feature.ts:1/',
      'create:src/util/math.ts:3/',
      'delete:old/legacy.js:/',
      'edit:README.md:2/1',
      'edit:src/index.ts:3/1',
      'edit:src/index.ts:3/2',
      'read:src/index.ts:/',
      'read:src/util/math.ts:/',
    ].sort(),
  );
  assert.ok(!r.events.some((e) => e.path === 'src/broken.ts'), 'errored edit dropped');
  const sub = r.agents.find((a) => a.role === 'subagent');
  assert.ok(sub, 'subagent found');
  assert.equal(sub?.type, 'Explore');
  assert.equal(sub?.parentKey, 'claude:11111111-aaaa-4bbb-8ccc-000000000001');
  assert.equal(r.agents.filter((a) => a.role === 'session').length, 1);
});

test('claude: unrelated project dirs are skipped unless --all-projects; notBefore filters files', async () => {
  const other = await readClaude(ctx({ root: '/srv/other', roots: ['/srv/other'] }));
  assert.equal(other.events.length, 0);
  const future = await readClaude(ctx({ notBefore: Date.now() + 86_400_000 }));
  assert.equal(future.events.length, 0);
});

test('codex: exec_command, parsed reads and apply_patch', async () => {
  const r = await readCodex(ctx());
  const sig = r.events.map((e) => `${e.kind}:${e.path ?? '-'}:${e.add ?? ''}/${e.del ?? ''}`);
  assert.deepEqual(sig, ['bash:-:/', 'read:src/index.ts:/', 'create:src/codex/new.ts:2/0', 'edit:src/index.ts:1/1', 'delete:old/legacy.js:0/0', 'bash:-:/']);
  assert.equal(r.agents.length, 1, 'only the session in this repo');
});

test('git: parses numstat + summary into commit events', () => {
  const log = [
    '\x1eaaaa111\t1764583200\tdev@example.com',
    '',
    '10\t0\tsrc/a.ts',
    '3\t1\tREADME.md',
    ' create mode 100644 src/a.ts',
    '\x1ebbbb222\t1764586800\tdev@example.com',
    '',
    '0\t10\tsrc/a.ts',
    '-\t-\tlogo.png',
    ' delete mode 100644 src/a.ts',
    ' create mode 100644 logo.png',
  ].join('\n');
  const r = parseGitLog(log);
  assert.equal(r.agents.length, 1);
  assert.deepEqual(
    r.events.map((e) => `${e.commit}:${e.change}:${e.path}:${e.add}/${e.del}`),
    ['aaaa111:A:src/a.ts:10/0', 'aaaa111:M:README.md:3/1', 'bbbb222:D:src/a.ts:0/10', 'bbbb222:A:logo.png:0/0'],
  );
});

test('shell helpers', () => {
  assert.deepEqual(rmTargets('cd x && rm -rf build dist/*.js; git rm -q --cached "a b.ts"'), ['build', 'a b.ts']);
  assert.deepEqual(rmTargets('echo rm nothing'), []);
  assert.deepEqual(parseApplyPatch('no patch'), []);
  const moved = parseApplyPatch('*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n-x\n+y\n+z\n*** End Patch');
  assert.deepEqual(moved, [
    { path: 'a.ts', op: 'delete', add: 0, del: 0 },
    { path: 'b.ts', op: 'create', add: 2, del: 1 },
  ]);
  assert.deepEqual(countHunks([{ lines: [' a', '-b', '+c', '+d'] }]), { add: 2, del: 1 });
  assert.equal(countHunks('nope'), undefined);
  assert.equal(lineCount(''), 0);
  assert.equal(lineCount('a\nb\n'), 2);
  assert.equal(lineCount('a\nb'), 2);
});

test('path helpers', () => {
  const roots = ['/r/repo'];
  assert.equal(toRepoPath('/r/repo/src/a.ts', roots), 'src/a.ts');
  assert.equal(toRepoPath('src/a.ts', roots, '/r/repo'), 'src/a.ts');
  assert.equal(toRepoPath('../x.ts', roots, '/r/repo'), undefined);
  assert.equal(toRepoPath('/r/repo2/a.ts', roots), undefined);
  assert.equal(toRepoPath('/r/repo/.git/HEAD', roots), undefined);
  assert.equal(toRepoPath('/r/repo/.claude/worktrees/w1/src/a.ts', roots), 'src/a.ts');
  assert.equal(encodeClaudeProjectDir('/Users/a.b/my_repo'), '-Users-a-b-my-repo');
  // Windows-style log paths
  const win = ['C:/work/repo'];
  assert.equal(toRepoPath('C:\\work\\repo\\src\\a.ts', win), 'src/a.ts');
  assert.equal(toRepoPath('src\\b.ts', win, 'C:\\work\\repo'), 'src/b.ts');
  assert.equal(toRepoPath('D:\\other\\a.ts', win), undefined);
  assert.deepEqual(prefilterNeedles(win), ['C:/work/repo', 'C:\\\\work\\\\repo']);
  assert.equal(encodeClaudeProjectDir('C:/work/repo'), encodeClaudeProjectDir('C:\\work\\repo'));
  assert.equal(extOf('src/App.TSX'), 'tsx');
  assert.equal(extOf('.env'), '');
  assert.equal(extOf('Makefile'), '');
});
