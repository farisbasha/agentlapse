/**
 * Synthetic, deterministic dataset for a fictional repo ("orbit-notes"):
 * 4 parallel agent sessions (3 Claude + 1 Codex) with subagents and one human
 * committer, ~300 files over 9 days. Used by `--demo`, docs and the launch GIF.
 * Nothing here comes from real logs.
 */
import type { RawAgent, RawEvent, ReaderResult } from './types.js';

/** mulberry32 PRNG — small, fast, deterministic. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COMPONENTS = [
  'AppShell',
  'Avatar',
  'Badge',
  'Button',
  'Card',
  'CommandPalette',
  'ContextMenu',
  'DatePicker',
  'Dialog',
  'Dropdown',
  'Editor',
  'EditorToolbar',
  'EmptyState',
  'FileDrop',
  'Header',
  'Icon',
  'Kbd',
  'Link',
  'NoteCard',
  'NoteList',
  'Outline',
  'Popover',
  'Presence',
  'SearchBar',
  'Sidebar',
  'Skeleton',
  'Spinner',
  'Switch',
  'TagPicker',
  'Toast',
  'Tooltip',
  'Backlinks',
  'GraphView',
  'ShareSheet',
  'SyncBadge',
];
const ROUTES = [
  'index',
  'note.$id',
  'notebook.$id',
  'search',
  'settings',
  'settings.account',
  'settings.sync',
  'login',
  'signup',
  'share.$token',
  'trash',
  'graph',
  'daily',
];
const HOOKS = [
  'useNotes',
  'useNote',
  'useSearch',
  'useSync',
  'useHotkeys',
  'useTheme',
  'usePresence',
  'useDebounce',
  'useAuth',
  'useTags',
  'useOffline',
  'useUndo',
];
const WEB_LIB = ['api', 'auth', 'date', 'markdown', 'storage', 'sync-client', 'telemetry', 'shortcuts', 'router', 'i18n', 'clipboard'];
const CORE = [
  'note',
  'notebook',
  'tag',
  'crdt',
  'merge',
  'search-index',
  'tokenizer',
  'backlinks',
  'serialize',
  'schema',
  'ids',
  'clock',
  'diff',
  'outline',
  'wikilinks',
  'graph',
];
const SERVER_ROUTES = ['notes', 'notebooks', 'auth', 'share', 'sync', 'search', 'health', 'webhooks', 'export', 'import'];
const SERVER_LIB = ['db', 'cache', 'queue', 'mailer', 'rate-limit', 'session', 'crypto', 'logger', 'config', 'errors'];
const JOBS = ['reindex', 'digest', 'cleanup', 'backup', 'thumbnails'];
const MIGRATIONS = ['0001_init', '0002_notebooks', '0003_tags', '0004_shares', '0005_sync_log', '0006_search', '0007_presence', '0008_trash'];
const DOCS = ['architecture', 'sync-protocol', 'self-hosting', 'keyboard-shortcuts', 'contributing', 'api', 'roadmap', 'security'];
const LOCALES = ['en', 'de', 'fr', 'es', 'ja', 'pt-BR', 'hi', 'ar'];

interface Area {
  name: string;
  files: string[];
}

function buildAreas(): { areas: Area[]; config: string[]; legacy: string[] } {
  const web: string[] = [];
  for (const c of COMPONENTS) {
    web.push(`apps/web/src/components/${c}/${c}.tsx`);
    web.push(`apps/web/src/components/${c}/${c}.module.css`);
    if (c.length % 3 === 0) web.push(`apps/web/src/components/${c}/${c}.test.tsx`);
  }
  for (const r of ROUTES) web.push(`apps/web/src/routes/${r}.tsx`);
  for (const h of HOOKS) web.push(`apps/web/src/hooks/${h}.ts`);
  for (const l of WEB_LIB) web.push(`apps/web/src/lib/${l}.ts`);
  for (const l of LOCALES) web.push(`apps/web/src/locales/${l}.json`);
  web.push(
    'apps/web/src/main.tsx',
    'apps/web/src/styles/tokens.css',
    'apps/web/src/styles/global.css',
    'apps/web/index.html',
    'apps/web/vite.config.ts',
    'apps/web/package.json',
  );
  web.push('apps/web/public/favicon.svg', 'apps/web/public/manifest.webmanifest', 'apps/web/public/icons/icon-192.png', 'apps/web/public/icons/icon-512.png');

  const core: string[] = [];
  for (const m of CORE) {
    core.push(`packages/core/src/${m}.ts`);
    core.push(`packages/core/test/${m}.test.ts`);
  }
  core.push('packages/core/src/index.ts', 'packages/core/package.json', 'packages/core/tsconfig.json', 'packages/core/bench/merge.bench.ts');

  const server: string[] = [];
  for (const r of SERVER_ROUTES) {
    server.push(`server/src/routes/${r}.ts`);
    server.push(`server/test/routes/${r}.test.ts`);
  }
  for (const l of SERVER_LIB) server.push(`server/src/lib/${l}.ts`);
  for (const j of JOBS) server.push(`server/src/jobs/${j}.ts`);
  for (const m of MIGRATIONS) server.push(`server/migrations/${m}.sql`);
  server.push('server/src/app.ts', 'server/src/main.ts', 'server/package.json', 'server/Dockerfile', 'server/tsconfig.json');

  const ops: string[] = [];
  for (const d of DOCS) ops.push(`docs/${d}.md`);
  ops.push('docs/images/architecture.svg', 'docs/images/sync-flow.svg');
  ops.push('scripts/dev.sh', 'scripts/release.sh', 'scripts/seed.ts', 'scripts/check-licenses.ts');
  ops.push('e2e/notes.spec.ts', 'e2e/sync.spec.ts', 'e2e/share.spec.ts', 'e2e/offline.spec.ts', 'e2e/playwright.config.ts');
  ops.push('packages/ui/src/index.ts', 'packages/ui/src/theme.ts', 'packages/ui/src/tokens.ts', 'packages/ui/package.json');
  ops.push('.github/workflows/ci.yml', '.github/workflows/release.yml', '.github/ISSUE_TEMPLATE/bug.yml', '.github/dependabot.yml');

  const config = [
    'package.json',
    'pnpm-workspace.yaml',
    'tsconfig.base.json',
    'README.md',
    'LICENSE',
    '.gitignore',
    '.editorconfig',
    'biome.json',
    'turbo.json',
    'docker-compose.yml',
    'CHANGELOG.md',
  ];
  const legacy = [
    'apps/web/src/legacy/store.js',
    'apps/web/src/legacy/editor.js',
    'apps/web/src/legacy/api.js',
    'apps/web/src/legacy/utils.js',
    'server/src/legacy-auth.ts',
  ];
  return {
    areas: [
      { name: 'web', files: web },
      { name: 'core', files: core },
      { name: 'server', files: server },
      { name: 'ops', files: ops },
    ],
    config,
    legacy,
  };
}

export const DEMO_REPO = 'orbit-notes';
/** 2026-11-30 08:00 UTC */
export const DEMO_START = Date.UTC(2026, 10, 30, 8, 0, 0);
const DAY = 86_400_000;
const MIN = 60_000;

export function readDemo(seed = 7): ReaderResult {
  const rand = rng(seed);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)] as T;
  const between = (a: number, b: number) => a + rand() * (b - a);
  const { areas, config, legacy } = buildAreas();

  const agents: RawAgent[] = [];
  const events: RawEvent[] = [];
  const exists = new Set<string>();
  const dirty = new Map<string, { add: number; del: number; created: boolean; deleted: boolean }>();
  const human = 'demo:human';
  agents.push({ key: human, source: 'git', role: 'human' });

  const sessions = [
    { key: 'demo:claude-a', source: 'claude' as const, area: 0 },
    { key: 'demo:claude-b', source: 'claude' as const, area: 1 },
    { key: 'demo:claude-c', source: 'claude' as const, area: 2 },
    { key: 'demo:codex-a', source: 'codex' as const, area: 3 },
  ];
  for (const s of sessions) agents.push({ key: s.key, source: s.source, role: 'session' });

  const emit = (t: number, agentKey: string, kind: RawEvent['kind'], path?: string, add?: number, del?: number) => {
    const ev: RawEvent = { t: Math.round(t), agentKey, kind };
    if (path) ev.path = path;
    if (add !== undefined) ev.add = add;
    if (del !== undefined) ev.del = del;
    events.push(ev);
    if (!path) return;
    if (kind === 'create' || kind === 'edit' || kind === 'delete') {
      const d = dirty.get(path) ?? { add: 0, del: 0, created: false, deleted: false };
      d.add += add ?? 0;
      d.del += del ?? 0;
      if (kind === 'create') d.created = true;
      if (kind === 'delete') d.deleted = true;
      dirty.set(path, d);
      lastDirty = Math.max(lastDirty, t);
      if (kind === 'delete') exists.delete(path);
      else exists.add(path);
    }
  };

  let lastDirty = 0;
  const commit = (when: number) => {
    if (dirty.size === 0) return;
    const t = Math.max(when, lastDirty + MIN);
    const sha = `demo${events.length.toString(16)}`;
    for (const [p, d] of dirty) {
      if (d.deleted && d.created) continue;
      events.push({
        t: Math.round(t),
        agentKey: human,
        kind: 'commit',
        path: p,
        add: d.deleted ? 0 : d.add,
        del: d.del,
        commit: sha,
        change: d.deleted ? 'D' : d.created ? 'A' : 'M',
      });
    }
    dirty.clear();
  };

  /** One work burst: read context, then create/edit a few files, run tests. Returns end time. */
  const burst = (agentKey: string, start: number, pool: string[], intensity: number): number => {
    let t = start;
    const step = () => {
      t += between(8_000, 70_000) / intensity;
      return t;
    };
    const existing = pool.filter((p) => exists.has(p));
    const fresh = pool.filter((p) => !exists.has(p));
    const reads = 2 + Math.floor(rand() * 6);
    for (let i = 0; i < reads && existing.length; i++) emit(step(), agentKey, 'read', pick(existing));
    if (rand() < 0.5) emit(step(), agentKey, 'read', pick(config));
    const targets: string[] = [];
    const newCount = fresh.length ? Math.floor(rand() * Math.min(4, fresh.length + 1)) : 0;
    for (let i = 0; i < newCount; i++) targets.push(fresh.splice(Math.floor(rand() * fresh.length), 1)[0] as string);
    const editCount = 1 + Math.floor(rand() * 3);
    for (let i = 0; i < editCount && existing.length; i++) targets.push(pick(existing));
    for (const p of targets) {
      if (!exists.has(p)) emit(step(), agentKey, 'create', p, 20 + Math.floor(rand() * 180));
      const edits = Math.floor(rand() * 4);
      for (let i = 0; i < edits; i++) {
        if (rand() < 0.35) emit(step(), agentKey, 'read', p);
        emit(step(), agentKey, 'edit', p, 1 + Math.floor(rand() * 40), Math.floor(rand() * 25));
      }
    }
    const bashes = 1 + Math.floor(rand() * 3);
    for (let i = 0; i < bashes; i++) emit(step(), agentKey, 'bash');
    return t;
  };

  // Day 0 morning: one session scaffolds config files.
  let t0 = DEMO_START;
  for (const p of config) {
    t0 += between(20_000, 90_000);
    emit(t0, sessions[0]?.key as string, 'create', p, 5 + Math.floor(rand() * 60));
  }
  for (const p of legacy) {
    t0 += between(20_000, 60_000);
    emit(t0, sessions[0]?.key as string, 'create', p, 80 + Math.floor(rand() * 200));
  }
  commit(t0 + 4 * MIN);

  let subN = 0;
  const subTypes = ['Explore', 'general-purpose', 'code-reviewer', 'Explore', 'test-runner'];
  const workdays = 9;
  for (let day = 0; day < workdays; day++) {
    const dayStart = DEMO_START + day * DAY;
    const weekend = day === 5; // a quiet day
    // Each session works 1-3 blocks a day in its own hours.
    const blocks: Array<{ s: (typeof sessions)[number]; start: number; end: number }> = [];
    for (const s of sessions) {
      if (weekend && s.source !== 'claude') continue;
      const n = weekend ? 1 : 1 + Math.floor(rand() * 3);
      let cursor = dayStart + between(0.2, 2.5) * 3_600_000;
      for (let i = 0; i < n; i++) {
        const len = between(0.8, weekend ? 1.2 : 3) * 3_600_000;
        blocks.push({ s, start: cursor, end: cursor + len });
        cursor += len + between(0.5, 3) * 3_600_000;
      }
    }
    // Simulate blocks in time order so parallel sessions never see files "from the future".
    const cursors = blocks.map((b) => ({ ...b, t: b.start }));
    for (;;) {
      let cur: (typeof cursors)[number] | undefined;
      for (const c of cursors) if (c.t < c.end && (!cur || c.t < cur.t)) cur = c;
      if (!cur) break;
      const area = areas[cur.s.area] as Area;
      // Mostly own area, sometimes a neighbour's.
      const a = rand() < 0.8 ? area : (pick(areas) as Area);
      const slice = a.files.slice(0, Math.min(a.files.length, Math.floor(a.files.length * Math.min(1, 0.25 + day * 0.12))));
      const pool = slice.length >= 4 ? slice : a.files;
      cur.t = burst(cur.s.key, cur.t, pool, 1);
      // Occasionally spawn a subagent that works in parallel (reads and edits existing files only).
      if (rand() < 0.035) {
        subN++;
        const type = pick(subTypes);
        const subKey = `${cur.s.key}/sub-${subN}`;
        agents.push({ key: subKey, source: cur.s.source, role: 'subagent', parentKey: cur.s.key, type });
        let st = cur.t + between(10_000, 40_000);
        const known = a.files.filter((p) => exists.has(p));
        if (type === 'Explore' || type === 'code-reviewer') {
          const n = 14 + Math.floor(rand() * 30);
          for (let i = 0; i < n && known.length; i++) {
            st += between(2_000, 12_000);
            emit(st, subKey, 'read', pick(known));
          }
        } else if (known.length) {
          for (let i = 0; i < 2 + Math.floor(rand() * 3); i++) st = burst(subKey, st, known, 2.2);
        }
      }
      cur.t += between(1, 12) * MIN;
      if (rand() < 0.1) commit(cur.t);
    }
    commit(Math.max(...cursors.map((c) => c.end), dayStart) + between(2, 10) * MIN);
    // Day 6: refactor removes the legacy folder.
    if (day === 6) {
      let t = dayStart + 15 * 3_600_000;
      for (const p of legacy) {
        if (!exists.has(p)) continue;
        t += 40_000;
        emit(t, sessions[0]?.key as string, 'read', p);
        t += 20_000;
        emit(t, sessions[0]?.key as string, 'delete', p, 0, 120);
      }
      commit(t + 5 * MIN);
    }
  }
  // Final sweep: create any remaining files so the tree completes.
  let tEnd = DEMO_START + (workdays - 1) * DAY + 18 * 3_600_000;
  for (const a of areas) {
    for (const p of a.files) {
      if (exists.has(p)) continue;
      tEnd += between(15_000, 45_000);
      emit(
        tEnd,
        sessions[a.name === 'core' ? 1 : a.name === 'server' ? 2 : a.name === 'ops' ? 3 : 0]?.key as string,
        'create',
        p,
        10 + Math.floor(rand() * 90),
      );
    }
  }
  commit(tEnd + 3 * MIN);

  return { agents, events, notes: [`demo: synthetic repo "${DEMO_REPO}" (seed ${seed})`] };
}
