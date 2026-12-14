import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readClaude } from '../src/readers/claude.js';
import { scanLines } from '../src/readers/linescan.js';
import type { ReaderContext, ReaderResult } from '../src/readers/types.js';
import { FIXTURE_ROOT, FIXTURES } from './helpers.js';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'agentlapse-scan-'));

async function scan(file: string, needles: string[], start = 0) {
  const got: Array<{ off: number; text: string; complete: boolean }> = [];
  const fh = await open(file, 'r');
  try {
    const resume = await scanLines(fh, start, {
      needles: needles.map((n) => Buffer.from(n)),
      onLine: (b, off, complete) => got.push({ off, text: b.toString('utf8'), complete }),
    });
    return { got, resume };
  } finally {
    await fh.close();
  }
}

test('scanLines: same lines as a naive split, across chunk boundaries, long lines and CRLF', async () => {
  const dir = tmp();
  try {
    const lines: string[] = [];
    for (let i = 0; i < 3000; i++) {
      const pad = 'x'.repeat((i * 7919) % 3000);
      lines.push(i % 13 === 0 ? `{"n":${i},"p":"/repo/a${i}.ts","pad":"${pad}"}` : `{"n":${i},"pad":"${pad}é"}`);
    }
    lines.splice(1500, 0, `{"long":"${'y'.repeat(3 * 1024 * 1024)}/repo/long.ts"}`); // longer than one chunk
    lines.push('{"crlf":"/repo/c.ts"}\r');
    const body = `${lines.join('\n')}\n{"tail":"/repo/partial.ts"`; // final line without a newline
    const file = path.join(dir, 'x.jsonl');
    writeFileSync(file, body);

    const { got, resume } = await scan(file, ['/repo/']);
    const want: Array<{ off: number; text: string }> = [];
    let off = 0;
    for (const l of body.split('\n')) {
      if (l.includes('/repo/')) want.push({ off, text: l });
      off += Buffer.byteLength(l) + 1;
    }
    assert.deepEqual(
      got.map(({ off, text }) => ({ off, text })),
      want,
    );
    assert.equal(got.at(-1)?.complete, false, 'unterminated final line is reported as incomplete');
    assert.equal(resume, Buffer.byteLength(body) - Buffer.byteLength('{"tail":"/repo/partial.ts"'), 'resume point stops before the partial line');

    // Resuming from the returned offset after the line is finished sees only the new data.
    appendFileSync(file, '}\n{"more":"/repo/m.ts"}\n');
    const again = await scan(file, ['/repo/'], resume);
    assert.deepEqual(
      again.got.map((g) => g.text),
      ['{"tail":"/repo/partial.ts"}', '{"more":"/repo/m.ts"}'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const sig = (r: ReaderResult) => ({
  events: r.events.map((e) => `${e.t}:${e.agentKey}:${e.kind}:${e.path ?? '-'}:${e.add ?? ''}/${e.del ?? ''}`),
  agents: r.agents.map((a) => `${a.key}:${a.role}:${a.parentKey ?? ''}:${a.type ?? ''}`),
});

test('scan cache: warm and appended runs give the same result as a full scan', async () => {
  const dir = tmp();
  try {
    const projects = path.join(dir, 'projects');
    cpSync(path.join(FIXTURES, 'claude'), projects, { recursive: true });
    const cacheDir = path.join(dir, 'cache');
    const ctx = (cache: boolean): ReaderContext => ({
      root: FIXTURE_ROOT,
      roots: [FIXTURE_ROOT],
      claudeProjectsDir: projects,
      ...(cache && { cacheDir }),
    });

    const plain = sig(await readClaude(ctx(false)));
    assert.deepEqual(sig(await readClaude(ctx(true))), plain, 'cold run that fills the cache');
    assert.equal(readdirSync(cacheDir).length, 1, 'one cache file per repo');
    const cacheText = readFileSync(path.join(cacheDir, readdirSync(cacheDir)[0] as string), 'utf8');
    for (const leak of ['fixture-repo', '11111111-aaaa', 'toolu_fx', 'SECRET']) assert.ok(!cacheText.includes(leak), `cache holds no "${leak}"`);
    assert.deepEqual(sig(await readClaude(ctx(true))), plain, 'warm run');

    // Grow the main session: a new edit, and an edit whose error result does not mention the repo.
    const sessionFile = path.join(projects, '-tmp-fixture-repo', '11111111-aaaa-4bbb-8ccc-000000000001.jsonl');
    const line = (o: object) => `${JSON.stringify({ sessionId: '11111111-aaaa-4bbb-8ccc-000000000001', cwd: '/elsewhere', ...o })}\n`;
    appendFileSync(
      sessionFile,
      line({
        type: 'assistant',
        timestamp: '2026-12-02T10:00:00.000Z',
        message: {
          content: [
            { type: 'tool_use', id: 'toolu_new1', name: 'Edit', input: { file_path: `${FIXTURE_ROOT}/src/new.ts`, old_string: 'a', new_string: 'b\nc' } },
          ],
        },
      }) +
        line({
          type: 'user',
          timestamp: '2026-12-02T10:00:01.000Z',
          message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_new1', content: 'ok' }] },
        }) +
        line({
          type: 'assistant',
          timestamp: '2026-12-02T10:01:00.000Z',
          message: {
            content: [
              { type: 'tool_use', id: 'toolu_new2', name: 'Edit', input: { file_path: `${FIXTURE_ROOT}/src/bad.ts`, old_string: 'a', new_string: 'b' } },
            ],
          },
        }) +
        line({
          type: 'user',
          timestamp: '2026-12-02T10:01:01.000Z',
          message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_new2', is_error: true, content: 'no' }] },
        }),
    );
    const grown = sig(await readClaude(ctx(false)));
    assert.ok(grown.events.some((e) => e.includes('src/new.ts')));
    assert.ok(!grown.events.some((e) => e.includes('src/bad.ts')), 'errored edit dropped');
    assert.deepEqual(sig(await readClaude(ctx(true))), grown, 'appended file resumed from the cache');
    assert.deepEqual(sig(await readClaude(ctx(true))), grown, 'warm run after the append');

    // A rewritten file (same name, different content) is scanned again from the start.
    writeFileSync(sessionFile, readFileSync(sessionFile, 'utf8').replace(/src\/index\.ts/g, 'src/other.ts'));
    assert.deepEqual(sig(await readClaude(ctx(true))), sig(await readClaude(ctx(false))), 'rewritten file rescanned');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
