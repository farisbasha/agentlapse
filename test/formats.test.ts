/**
 * Hand-made fixtures for tool formats with no local samples: Claude Code MultiEdit /
 * NotebookEdit, Codex apply_patch in all its envelopes, and Codex subagent sessions.
 * Shapes follow the tools' documented inputs and the openai/codex protocol source.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readClaude } from '../src/readers/claude.js';
import { codexSessionInfo, readCodex } from '../src/readers/codex.js';
import { parseApplyPatch } from '../src/readers/shell.js';
import type { ReaderResult } from '../src/readers/types.js';
import { buildTimeline } from '../src/timeline/build.js';

const ROOT = '/tmp/formats-repo';
const jsonl = (rows: object[]) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
const sig = (r: ReaderResult) => r.events.map((e) => `${e.kind}:${e.path ?? '-'}:${e.add ?? ''}/${e.del ?? ''}`);

function withDir(fn: (dir: string) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentlapse-formats-'));
    try {
      await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

// ---- Claude Code ----------------------------------------------------------

const SID = '22222222-bbbb-4ccc-8ddd-000000000001';
let n = 0;
const ts = () => new Date(Date.UTC(2026, 11, 5, 10, 0, n++)).toISOString();
const use = (id: string, name: string, input: object) => ({
  type: 'assistant',
  timestamp: ts(),
  sessionId: SID,
  cwd: ROOT,
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const result = (id: string, toolUseResult?: object, isError = false) => ({
  type: 'user',
  timestamp: ts(),
  sessionId: SID,
  cwd: ROOT,
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: isError ? 'error' : 'ok', ...(isError && { is_error: true }) }] },
  ...(toolUseResult && { toolUseResult }),
});

test(
  'claude: MultiEdit and NotebookEdit',
  withDir(async (dir) => {
    const projects = path.join(dir, 'projects');
    mkdirSync(path.join(projects, '-tmp-formats-repo'), { recursive: true });
    writeFileSync(
      path.join(projects, '-tmp-formats-repo', `${SID}.jsonl`),
      jsonl([
        // MultiEdit {file_path, edits: [{old_string, new_string, replace_all?}]}; the result's structuredPatch wins.
        use('tu_m1', 'MultiEdit', {
          file_path: `${ROOT}/src/a.ts`,
          edits: [
            { old_string: 'a', new_string: 'b\nc' },
            { old_string: 'd\ne', new_string: 'f', replace_all: true },
          ],
        }),
        result('tu_m1', {
          filePath: `${ROOT}/src/a.ts`,
          edits: [],
          structuredPatch: [{ lines: ['-a', '+b', '+c', ' x', '-d', '-e', '+f'] }],
          userModified: false,
        }),
        // No result line: fall back to the input line counts (3 added, 3 removed).
        use('tu_m2', 'MultiEdit', {
          file_path: 'src/b.ts',
          edits: [
            { old_string: 'a', new_string: 'b\nc' },
            { old_string: 'd\ne', new_string: 'f' },
          ],
        }),
        // An errored MultiEdit is dropped.
        use('tu_m3', 'MultiEdit', { file_path: `${ROOT}/src/c.ts`, edits: [{ old_string: 'a', new_string: 'b' }] }),
        result('tu_m3', undefined, true),
        // NotebookEdit {notebook_path, new_source, cell_id?, cell_type?, edit_mode?}
        use('tu_n1', 'NotebookEdit', { notebook_path: `${ROOT}/nb/analysis.ipynb`, cell_id: 'c1', new_source: 'x = 1\ny = 2', cell_type: 'code' }),
        result('tu_n1', { new_source: 'x = 1\ny = 2', cell_id: 'c1', cell_type: 'code', language: 'python', edit_mode: 'replace' }),
        use('tu_n2', 'NotebookEdit', { notebook_path: `${ROOT}/nb/analysis.ipynb`, new_source: '# Title', cell_type: 'markdown', edit_mode: 'insert' }),
        use('tu_n3', 'NotebookEdit', { notebook_path: `${ROOT}/nb/analysis.ipynb`, cell_id: 'c1', new_source: '', edit_mode: 'delete' }),
        use('tu_n4', 'NotebookEdit', { notebook_path: '/elsewhere/other.ipynb', new_source: 'z' }),
      ]),
    );
    const r = await readClaude({ root: ROOT, roots: [ROOT], claudeProjectsDir: projects });
    assert.deepEqual(sig(r), ['edit:src/a.ts:3/3', 'edit:src/b.ts:3/3', 'edit:nb/analysis.ipynb:2/', 'edit:nb/analysis.ipynb:1/', 'edit:nb/analysis.ipynb:/']);
  }),
);

// ---- Codex apply_patch ------------------------------------------------------

test('apply_patch: grammar cases (context, end of file, environment id, CRLF, several patches)', () => {
  const patch = [
    '*** Begin Patch',
    '*** Environment ID: local',
    '*** Add File: src/new.ts',
    '+export const a = 1;',
    '+',
    '*** Update File: src/old.ts',
    '@@ function main() {',
    ' const x = 1;',
    '-const y = 2;',
    '+const y = 3;',
    '+const z = 4;',
    '@@',
    '-// *** not a header',
    '+// still not a header',
    '*** End of File',
    '*** Delete File: src/gone.ts',
    '*** Update File: src/from.ts',
    '*** Move to: src/to.ts',
    '@@',
    '-a',
    '+b',
    '*** End Patch',
  ].join('\n');
  assert.deepEqual(parseApplyPatch(patch), [
    { path: 'src/new.ts', op: 'create', add: 2, del: 0 },
    { path: 'src/old.ts', op: 'edit', add: 3, del: 2 },
    { path: 'src/gone.ts', op: 'delete', add: 0, del: 0 },
    { path: 'src/from.ts', op: 'delete', add: 0, del: 0 },
    { path: 'src/to.ts', op: 'create', add: 1, del: 1 },
  ]);
  assert.deepEqual(parseApplyPatch(patch.replace(/\n/g, '\r\n')), parseApplyPatch(patch), 'CRLF');
  const two = `${'*** Begin Patch\n*** Add File: x.ts\n+1\n*** End Patch\n'}text in between\n+not counted\n${'*** Begin Patch\n*** Delete File: y.ts\n*** End Patch'}`;
  assert.deepEqual(parseApplyPatch(two), [
    { path: 'x.ts', op: 'create', add: 1, del: 0 },
    { path: 'y.ts', op: 'delete', add: 0, del: 0 },
  ]);
});

const T0 = Date.UTC(2026, 11, 6, 9, 0, 0);
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const meta = (id: string, extra: object = {}, cwd = ROOT) => ({
  timestamp: at(0),
  type: 'session_meta',
  payload: { id, timestamp: at(0), cwd, originator: 'codex_cli_rs', cli_version: '0.99.0', source: 'cli', ...extra },
});
const call = (s: number, call_id: string, name: string, args: object) => ({
  timestamp: at(s),
  type: 'response_item',
  payload: { type: 'function_call', name, arguments: JSON.stringify(args), call_id },
});
const custom = (s: number, call_id: string, input: string) => ({
  timestamp: at(s),
  type: 'response_item',
  payload: { type: 'custom_tool_call', name: 'apply_patch', input, call_id, status: 'completed' },
});
const PATCH = '*** Begin Patch\n*** Update File: src/app.ts\n@@\n-a\n+b\n+c\n*** End Patch';

function writeRollout(sessions: string, name: string, rows: object[]) {
  const d = path.join(sessions, '2026', '12', '06');
  mkdirSync(d, { recursive: true });
  writeFileSync(path.join(d, `rollout-${name}.jsonl`), jsonl(rows));
}

test(
  'codex: apply_patch as custom tool, function tool, shell array, heredoc and local_shell_call',
  withDir(async (dir) => {
    const sessions = path.join(dir, 'sessions');
    writeRollout(sessions, '2026-12-06T09-00-00-00000000-0000-7000-8000-00000000000a', [
      meta('00000000-0000-7000-8000-00000000000a'),
      custom(1, 'c1', PATCH),
      call(2, 'c2', 'apply_patch', { input: '*** Begin Patch\n*** Add File: src/f.ts\n+x\n*** End Patch\n' }),
      call(3, 'c3', 'shell', { command: ['apply_patch', '*** Begin Patch\n*** Delete File: src/d.ts\n*** End Patch\n'], workdir: ROOT }),
      call(4, 'c4', 'exec_command', {
        cmd: "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/h.ts\n*** Move to: src/h2.ts\n@@\n-x\n+y\n*** End Patch\nEOF",
        workdir: ROOT,
      }),
      {
        timestamp: at(5),
        type: 'response_item',
        payload: {
          type: 'local_shell_call',
          call_id: 'c5',
          status: 'completed',
          action: { type: 'exec', command: ['rm', 'src/tmp.ts'], working_directory: ROOT },
        },
      },
    ]);
    const r = await readCodex({ root: ROOT, roots: [ROOT], codexSessionsDir: sessions });
    assert.deepEqual(sig(r), [
      'edit:src/app.ts:2/1',
      'create:src/f.ts:1/0',
      'delete:src/d.ts:0/0',
      'delete:src/h.ts:0/0',
      'create:src/h2.ts:1/1',
      'delete:src/tmp.ts:/',
    ]);
  }),
);

// ---- Codex subagents --------------------------------------------------------

test('codex: session info from session_meta (upstream shapes)', () => {
  assert.deepEqual(codexSessionInfo({ id: 'p1', source: 'cli' }), { id: 'p1', subagent: false });
  assert.deepEqual(
    codexSessionInfo({
      id: 'c1',
      source: { subagent: { thread_spawn: { parent_thread_id: 'p1', depth: 1, agent_role: 'explorer', agent_nickname: 'Robie' } } },
    }),
    { id: 'c1', parent: 'p1', type: 'explorer', subagent: true },
  );
  assert.deepEqual(codexSessionInfo({ id: 'c2', parent_thread_id: 'p1', agent_type: 'worker', source: 'exec' }), {
    id: 'c2',
    parent: 'p1',
    type: 'worker',
    subagent: true,
  });
  assert.deepEqual(codexSessionInfo({ id: 'r1', source: { subagent: 'review' } }), { id: 'r1', type: 'review', subagent: true });
  assert.deepEqual(codexSessionInfo({ id: 'o1', source: { subagent: { other: 'my-agent' } } }), { id: 'o1', type: 'my-agent', subagent: true });
  assert.equal(codexSessionInfo({ id: 'x', source: { subagent: { other: 'free text  with spaces\nand lines' } } }).type, undefined);
});

test(
  'codex: spawned subagents link to their parent, inherited history is not double counted',
  withDir(async (dir) => {
    const sessions = path.join(dir, 'sessions');
    const P = '00000000-0000-7000-8000-0000000000b1';
    const C = '00000000-0000-7000-8000-0000000000b2';
    const R = '00000000-0000-7000-8000-0000000000b3';
    writeRollout(sessions, `2026-12-06T09-00-00-${P}`, [meta(P), custom(1, 'p-call-1', PATCH)]);
    // The child starts with the parent's history (same call_id), then does its own work.
    writeRollout(sessions, `2026-12-06T09-05-00-${C}`, [
      meta(C, { source: { subagent: { thread_spawn: { parent_thread_id: P, depth: 1, agent_role: 'my-custom-role', agent_nickname: 'SECRET_NICK' } } } }),
      meta(P),
      custom(1, 'p-call-1', PATCH),
      custom(20, 'c-call-1', '*** Begin Patch\n*** Add File: src/child.ts\n+1\n*** End Patch'),
    ]);
    // A review subagent of a parent that never touched this repo.
    writeRollout(sessions, `2026-12-06T09-10-00-${R}`, [
      meta(R, { parent_thread_id: '00000000-0000-7000-8000-0000000000ff', source: { subagent: 'review' } }),
      call(30, 'r-call-1', 'exec_command', { cmd: 'cat src/app.ts', workdir: ROOT }),
    ]);
    const r = await readCodex({ root: ROOT, roots: [ROOT], codexSessionsDir: sessions });
    assert.deepEqual(sig(r), ['edit:src/app.ts:2/1', 'create:src/child.ts:1/0', 'bash:-:/'], 'the inherited patch counts once');
    const child = r.agents.find((a) => a.key === `codex:${C}`);
    assert.equal(child?.role, 'subagent');
    assert.equal(child?.parentKey, `codex:${P}`);
    assert.equal(child?.type, 'my-custom-role');
    assert.equal(child?.typeBuiltIn, false);
    assert.equal(r.events.find((e) => e.path === 'src/app.ts')?.agentKey, `codex:${P}`);

    const tl = buildTimeline([r], { salt: 's', hashPaths: true });
    const byLabel = tl.agents.map((a) => `${a.id}:${a.role}:${a.parent ?? ''}:${a.label}`);
    assert.deepEqual(byLabel, ['codex-1:session::Codex 1', 'codex-2:session::Codex 2', 'codex-1.1:subagent:codex-1:Subagent 1.1']);
    assert.ok(
      tl.agents.some((a) => a.id === 'codex-1.1' && a.parent === 'codex-1' && a.type === undefined),
      'custom role hidden with hashed paths',
    );
    assert.ok(
      tl.agents.some((a) => a.role === 'session' && a.type === 'review'),
      'orphan review subagent promoted, built-in type kept',
    );
    assert.ok(!JSON.stringify(tl).includes('SECRET_NICK'));
    const real = buildTimeline([r], { hashPaths: false });
    assert.ok(
      real.agents.some((a) => a.type === 'my-custom-role'),
      'custom role shown with real paths',
    );
  }),
);
