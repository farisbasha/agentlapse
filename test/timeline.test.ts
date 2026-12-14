import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { loadDemoTimeline } from '../src/load.js';
import { PathHasher } from '../src/privacy.js';
import { readClaude } from '../src/readers/claude.js';
import { readCodex } from '../src/readers/codex.js';
import { buildTimeline } from '../src/timeline/build.js';
import { assertTimeline, EVENT_KINDS, TIMELINE_JSON_SCHEMA } from '../src/timeline/schema.js';
import { VERSION } from '../src/version.js';
import { FIXTURE_ROOT, FIXTURES, PKG, SECRETS } from './helpers.js';

async function fixtureTimeline(hashPaths: boolean) {
  const c = { root: FIXTURE_ROOT, roots: [FIXTURE_ROOT], claudeProjectsDir: path.join(FIXTURES, 'claude'), codexSessionsDir: path.join(FIXTURES, 'codex') };
  return buildTimeline([await readClaude(c), await readCodex(c)], { hashPaths, salt: 'test-salt', repoName: 'fixture-repo' });
}

test('timeline from fixtures is valid, sorted and leaks nothing', async () => {
  for (const hashPaths of [true, false]) {
    const tl = await fixtureTimeline(hashPaths);
    assertTimeline(tl);
    const json = JSON.stringify(tl);
    for (const s of SECRETS) assert.ok(!json.includes(s), `leaked ${s} (hashPaths=${hashPaths})`);
    assert.ok(!json.includes('/tmp/'), 'no absolute paths');
    assert.ok(!json.includes('/home/'), 'no absolute paths');
    assert.equal(tl.meta.repo, hashPaths ? 'repo' : 'fixture-repo');
    assert.equal(tl.meta.privacy.hashedPaths, hashPaths);
    assert.deepEqual(
      tl.agents.map((a) => `${a.id}:${a.role}:${a.label}`),
      ['claude-1:session:Claude 1', 'codex-1:session:Codex 1', 'claude-1.1:subagent:Explore'],
    );
    assert.equal(tl.agents[2]?.parent, 'claude-1');
  }
});

test('real-paths timeline keeps names; create of a known file becomes edit', async () => {
  const tl = await fixtureTimeline(false);
  const paths = tl.files.map((f) => f.path).sort();
  assert.deepEqual(paths, ['README.md', 'old/legacy.js', 'src/codex/new.ts', 'src/feature.ts', 'src/index.ts', 'src/util/math.ts']);
  const legacy = tl.files.find((f) => f.path === 'old/legacy.js');
  assert.ok(legacy?.deleted, 'deleted file marked');
  assert.equal(tl.stats.byKind.delete, 2);
  assert.equal(tl.stats.agents, 3);
  assert.equal(tl.stats.subagents, 1);
});

test('hashed paths keep structure and extensions only', async () => {
  const tl = await fixtureTimeline(true);
  for (const f of tl.files) {
    for (const seg of ['src', 'index', 'util', 'math', 'legacy', 'README', 'feature', 'codex'])
      assert.ok(!f.path.split('/').some((p) => p.startsWith(seg)), `${f.path} leaks ${seg}`);
  }
  const exts = tl.files.map((f) => f.ext).sort();
  assert.deepEqual(exts, ['js', 'md', 'ts', 'ts', 'ts', 'ts']);
  const h1 = new PathHasher('a');
  const h2 = new PathHasher('a');
  const h3 = new PathHasher('b');
  assert.equal(h1.hash('src/app/main.ts'), h2.hash('src/app/main.ts'));
  assert.notEqual(h1.hash('src/app/main.ts'), h3.hash('src/app/main.ts'));
  assert.equal(h1.hash('src/app/main.ts').split('/').length, 3);
  assert.ok(h1.hash('src/app/main.ts').endsWith('.ts'));
  assert.equal(h1.hash('src/x.ts').split('/')[0], h1.hash('src/app/main.ts').split('/')[0], 'same dir -> same pseudonym');
  assert.ok(h1.hash('.github/ci.yml').startsWith('.'));
  // collisions inside one dir are disambiguated
  const many = new PathHasher('c');
  const out = new Set<string>();
  for (let i = 0; i < 2000; i++) out.add(many.hash(`d/f${i}.ts`));
  assert.equal(out.size, 2000);
});

test('since/until filter and stats', async () => {
  const c = { root: FIXTURE_ROOT, roots: [FIXTURE_ROOT], claudeProjectsDir: path.join(FIXTURES, 'claude'), codexSessionsDir: path.join(FIXTURES, 'codex') };
  const all = [await readClaude(c), await readCodex(c)];
  const tl = buildTimeline(all, { hashPaths: false, since: Date.parse('2026-12-01T10:30:00Z') });
  assert.ok(tl.events.every((e) => e.t >= Date.parse('2026-12-01T10:30:00Z')));
  assert.deepEqual(
    tl.agents.map((a) => a.source),
    ['codex'],
  );
  const empty = buildTimeline(all, { until: 0 });
  assert.equal(empty.events.length, 0);
  assert.equal(empty.stats.events, 0);
});

test('demo dataset is deterministic and launch-sized', () => {
  const a = loadDemoTimeline();
  const b = loadDemoTimeline();
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assertTimeline(a);
  assert.equal(a.meta.demo, true);
  assert.equal(a.agents.filter((x) => x.role === 'session').length, 4);
  assert.ok(a.stats.subagents >= 10 && a.stats.subagents <= 40, `subagents ${a.stats.subagents}`);
  assert.ok(a.stats.files >= 250 && a.stats.files <= 350, `files ${a.stats.files}`);
  const days = (a.meta.end - a.meta.start) / 86_400_000;
  assert.ok(days > 7 && days < 10, `days ${days}`);
  assert.ok(a.stats.commits > 20);
  assert.ok(a.events.length < 20_000);
  const c = loadDemoTimeline({ seed: 99 });
  assert.notEqual(JSON.stringify(c), JSON.stringify(a));
});

test('assertTimeline rejects broken data', () => {
  const good = loadDemoTimeline();
  assert.throws(() => assertTimeline(null), /not an object/);
  assert.throws(() => assertTimeline({ ...good, meta: { ...good.meta, schema: 2 } }), /schema/);
  const unsorted = { ...good, events: [...good.events].reverse() };
  assert.throws(() => assertTimeline(unsorted), /sorted/);
  const badPath = { ...good, files: [{ path: '/abs/x.ts', ext: 'ts', first: 0, touches: 1 }] };
  assert.throws(() => assertTimeline(badPath), /repo-relative/);
  const badAgent = { ...good, events: [{ t: 1, agent: 'nobody', kind: 'bash' }] };
  assert.throws(() => assertTimeline(badAgent), /not in agents/);
});

test('JSON schema and version stay in sync', () => {
  assert.deepEqual([...TIMELINE_JSON_SCHEMA.properties.events.items.properties.kind.enum], [...EVENT_KINDS]);
  const pkg = JSON.parse(readFileSync(path.join(PKG, 'package.json'), 'utf8')) as { version: string };
  assert.equal(VERSION, pkg.version);
});

test('custom subagent type names are hidden in hashed mode', () => {
  const raw = {
    agents: [
      { key: 's', source: 'claude' as const, role: 'session' as const },
      { key: 's/a', source: 'claude' as const, role: 'subagent' as const, parentKey: 's', type: 'acme-payroll-auditor', typeBuiltIn: false },
      { key: 's/b', source: 'claude' as const, role: 'subagent' as const, parentKey: 's', type: 'Explore', typeBuiltIn: true },
    ],
    events: [
      { t: 1, agentKey: 's', kind: 'bash' as const },
      { t: 2, agentKey: 's/a', kind: 'read' as const, path: 'a.ts' },
      { t: 3, agentKey: 's/b', kind: 'read' as const, path: 'b.ts' },
    ],
    notes: [],
  };
  const hashed = buildTimeline([raw], { salt: 'x' });
  assert.deepEqual(
    hashed.agents.map((a) => a.label),
    ['Claude 1', 'Subagent 1.1', 'Explore'],
  );
  assert.ok(!JSON.stringify(hashed).includes('acme'));
  const real = buildTimeline([raw], { hashPaths: false });
  assert.equal(real.agents[1]?.label, 'acme-payroll-auditor');
});

test('nested subagents get ids parents-first, even when a child acts before its parent', async () => {
  const { buildViewerHtml } = await import('../src/view/build.js');
  const agents = [
    { key: 'codex:p', source: 'codex' as const, role: 'session' as const },
    { key: 'codex:c1', source: 'codex' as const, role: 'subagent' as const, parentKey: 'codex:p' },
    { key: 'codex:c2', source: 'codex' as const, role: 'subagent' as const, parentKey: 'codex:c1', type: 'explorer', typeBuiltIn: true },
    { key: 'codex:c3', source: 'codex' as const, role: 'subagent' as const, parentKey: 'codex:c2' },
    // a cycle cannot be resolved: both are promoted to top level
    { key: 'codex:x', source: 'codex' as const, role: 'subagent' as const, parentKey: 'codex:y' },
    { key: 'codex:y', source: 'codex' as const, role: 'subagent' as const, parentKey: 'codex:x' },
  ];
  const ev = (t: number, agentKey: string) => ({ t: Date.UTC(2026, 11, 1, 10, t), agentKey, kind: 'edit' as const, path: `src/${agentKey.slice(6)}.ts` });
  // c3 acts first, then c2, then c1, then the parent.
  const events = [ev(1, 'codex:c3'), ev(2, 'codex:c2'), ev(3, 'codex:c1'), ev(4, 'codex:p'), ev(5, 'codex:x'), ev(6, 'codex:y')];
  const tl = buildTimeline([{ agents, events, notes: [] }], { salt: 's' });
  assert.deepEqual(
    tl.agents.map((a) => `${a.id}:${a.role}:${a.parent ?? ''}:${a.label}`).sort(),
    [
      'codex-1:session::Codex 1',
      'codex-1.1:subagent:codex-1:Subagent 1.1',
      'codex-1.1.1:subagent:codex-1.1:explorer',
      'codex-1.1.1.1:subagent:codex-1.1.1:Subagent 1.1.1.1',
      'codex-2:session::Codex 2',
      'codex-3:session::Codex 3',
    ].sort(),
  );
  assert.equal(tl.events[0]?.agent, 'codex-1.1.1.1');
  assert.ok(buildViewerHtml(tl, {}).length > 1000, 'the viewer builds');
});
