/**
 * Gemini CLI reader. The fixtures under test/fixtures/gemini are hand-made from the
 * documented storage format (google-gemini/gemini-cli chatRecordingService / storage);
 * see DESIGN.md. No real session data.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readGemini } from '../src/readers/gemini.js';
import type { ReaderContext, ReaderResult } from '../src/readers/types.js';
import { buildTimeline } from '../src/timeline/build.js';
import { assertTimeline } from '../src/timeline/schema.js';
import { FIXTURE_ROOT, FIXTURES, SECRETS } from './helpers.js';

const ctx = (extra: Partial<ReaderContext> = {}): ReaderContext => ({
  root: FIXTURE_ROOT,
  roots: [FIXTURE_ROOT],
  geminiDir: path.join(FIXTURES, 'gemini'),
  ...extra,
});
const sig = (r: ReaderResult) => r.events.map((e) => `${e.kind}:${e.path ?? '-'}:${e.add ?? ''}/${e.del ?? ''}`);

test('gemini: slug dir (.jsonl), hash dir (.json) and subagent sessions map to events', async () => {
  const r = await readGemini(ctx());
  assert.deepEqual(sig(r).sort(), [
    'bash:-:/',
    'create:src/gemini/new.ts:2/',
    'delete:old/legacy.js:/',
    'edit:README.md:3/1',
    'edit:src/index.ts:1/2',
    'read:README.md:/',
    'read:README.md:/',
    'read:src/index.ts:/',
    'read:src/util/math.ts:/',
  ]);
  assert.ok(!r.events.some((e) => e.path === 'src/broken.ts'), 'errored call dropped');
  assert.equal(r.agents.length, 3);
  const sub = r.agents.find((a) => a.role === 'subagent');
  assert.equal(sub?.type, 'codebase_investigator');
  assert.equal(sub?.typeBuiltIn, true);
  assert.equal(sub?.parentKey, 'gemini:gemfixture-0000-4000-8000-000000000001');
  assert.ok(r.agents.every((a) => a.source === 'gemini'));
});

test('gemini: a message rewritten with the same id and ids copied between files count once', async () => {
  const r = await readGemini(ctx());
  assert.equal(sig(r).filter((s) => s === 'read:src/index.ts:/').length, 1);
});

test('gemini: other projects are skipped; notBefore filters files', async () => {
  const other = await readGemini(ctx({ root: '/srv/nowhere', roots: ['/srv/nowhere'] }));
  assert.equal(other.events.length, 0);
  const srv = await readGemini(ctx({ root: '/srv/other', roots: ['/srv/other'] }));
  assert.deepEqual(sig(srv), ['read:a.ts:/'], 'only the project whose .project_root matches');
  const future = await readGemini(ctx({ notBefore: Date.now() + 86_400_000 }));
  assert.equal(future.events.length, 0);
  const missing = await readGemini(ctx({ geminiDir: path.join(FIXTURES, 'gemini-nope') }));
  assert.equal(missing.events.length, 0);
});

test('gemini: sessions started in a parent dir are matched through its hash and marker', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agentlapse-gemini-'));
  try {
    const parent = '/tmp/work';
    const repo = '/tmp/work/app';
    const hash = createHash('sha256').update(parent).digest('hex');
    const header = { sessionId: 'gemfixture-p', projectHash: hash, kind: 'main' };
    const msg = {
      id: 'a',
      timestamp: '2026-12-03T09:00:01.000Z',
      type: 'gemini',
      content: '',
      toolCalls: [
        { id: 'gemcall-p1', name: 'write_file', args: { file_path: 'app/src/a.ts', content: 'x' }, status: 'success', timestamp: '2026-12-03T09:00:02.000Z' },
      ],
    };
    const text = `${JSON.stringify(header)}\n${JSON.stringify(msg)}\n`;
    // hash-named dir without marker (pre-slug layout)
    mkdirSync(path.join(dir, 'tmp', hash, 'chats'), { recursive: true });
    writeFileSync(path.join(dir, 'tmp', hash, 'chats', 'session-2026-12-03T09-00-gemfixt.jsonl'), text);
    // slug dir whose marker is the parent
    mkdirSync(path.join(dir, 'tmp', 'work', 'chats'), { recursive: true });
    writeFileSync(path.join(dir, 'tmp', 'work', '.project_root'), parent);
    writeFileSync(path.join(dir, 'tmp', 'work', 'chats', 'session-2026-12-03T09-05-gemfixt.jsonl'), text.replace('gemcall-p1', 'gemcall-p2'));
    // slug dir with no marker: matched through the record's projectHash
    mkdirSync(path.join(dir, 'tmp', 'orphan', 'chats'), { recursive: true });
    writeFileSync(path.join(dir, 'tmp', 'orphan', 'chats', 'session-2026-12-03T09-10-gemfixt.jsonl'), text.replace('gemcall-p1', 'gemcall-p3'));
    const r = await readGemini({ root: repo, roots: [repo], geminiDir: dir });
    assert.deepEqual(sig(r), ['create:src/a.ts:1/', 'create:src/a.ts:1/', 'create:src/a.ts:1/']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gemini: timeline is valid and leaks no prompts, content, results or ids', async () => {
  for (const hashPaths of [true, false]) {
    const tl = buildTimeline([await readGemini(ctx())], { hashPaths, salt: 'test-salt', repoName: 'fixture-repo' });
    assertTimeline(tl);
    const json = JSON.stringify(tl);
    for (const s of SECRETS) assert.ok(!json.includes(s), `leaked ${s} (hashPaths=${hashPaths})`);
    assert.ok(!json.includes('/tmp/'), 'no absolute paths');
    assert.deepEqual(
      tl.agents.map((a) => `${a.role}:${a.label}`),
      ['session:Gemini 1', 'session:Gemini 2', 'subagent:codebase_investigator'],
    );
    assert.equal(tl.meta.sources.gemini, tl.events.length);
  }
});

test('gemini: custom subagent names are hidden in hashed mode', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agentlapse-gemini-'));
  try {
    const root = '/tmp/custom-repo';
    mkdirSync(path.join(dir, 'tmp', 'custom-repo', 'chats', 'p1'), { recursive: true });
    writeFileSync(path.join(dir, 'tmp', 'custom-repo', '.project_root'), root);
    const call = { id: 'gemcall-c1', name: 'read_file', args: { file_path: `${root}/a.ts` }, status: 'success', timestamp: '2026-12-03T09:00:02.000Z' };
    const rows = [
      { sessionId: 'c1', projectHash: 'x', kind: 'subagent', subagentMetadata: { agentName: 'acme-secret-bot', parentSessionId: 'p1' } },
      { id: 'a', timestamp: '2026-12-03T09:00:01.000Z', type: 'gemini', content: '', toolCalls: [call] },
    ];
    writeFileSync(path.join(dir, 'tmp', 'custom-repo', 'chats', 'p1', 'c1.jsonl'), `${rows.map((x) => JSON.stringify(x)).join('\n')}\n`);
    const r = await readGemini({ root, roots: [root], geminiDir: dir });
    assert.equal(r.agents.find((a) => a.role === 'subagent')?.typeBuiltIn, false);
    assert.equal(r.agents.find((a) => a.role === 'session')?.key, 'gemini:p1', 'missing parent is added so the child is not orphaned');
    const hashed = JSON.stringify(buildTimeline([r], { hashPaths: true, salt: 's' }));
    assert.ok(!hashed.includes('acme-secret-bot'));
    const real = JSON.stringify(buildTimeline([r], { hashPaths: false, salt: 's' }));
    assert.ok(real.includes('acme-secret-bot'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
