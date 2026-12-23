import { PathHasher } from '../privacy.js';
import type { RawAgent, RawEvent, ReaderResult } from '../readers/types.js';
import { extOf } from '../util/paths.js';
import { VERSION } from '../version.js';
import {
  type Agent,
  type AgentSource,
  assertTimeline,
  EVENT_KINDS,
  type EventKind,
  type FileEntry,
  SCHEMA_VERSION,
  type Timeline,
  type TimelineEvent,
  type TimelineStats,
} from './schema.js';

export interface BuildOptions {
  since?: number;
  until?: number;
  /** Hash paths per segment (default true). */
  hashPaths?: boolean;
  /** Salt for the path hasher (tests / reproducible output). Random when omitted. */
  salt?: string;
  /** Real repo basename; only used when hashPaths is false. */
  repoName?: string;
  demo?: boolean;
}

/** Gaps longer than this are not counted as active time. */
export const ACTIVE_GAP_MS = 15 * 60 * 1000;

const LABEL: Record<AgentSource, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', git: 'Human', demo: 'Agent' };

/** Merge reader results into one validated, privacy-safe Timeline. */
export function buildTimeline(results: ReaderResult[], opts: BuildOptions = {}): Timeline {
  const hashPaths = opts.hashPaths ?? true;
  const hasher = hashPaths ? new PathHasher(opts.salt) : undefined;

  // 1. merge + filter + stable sort
  let raw: RawEvent[] = [];
  const rawAgents = new Map<string, RawAgent>();
  for (const r of results) {
    for (const a of r.agents) if (!rawAgents.has(a.key)) rawAgents.set(a.key, a);
    for (const e of r.events) {
      if (opts.since !== undefined && e.t < opts.since) continue;
      if (opts.until !== undefined && e.t > opts.until) continue;
      if (!rawAgents.has(e.agentKey) && !r.agents.some((a) => a.key === e.agentKey)) continue;
      raw.push(e);
    }
  }
  raw = raw
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.t - b.e.t || a.i - b.i)
    .map((x) => x.e);

  // 2. a "create" of a file already seen is really an edit
  const seenPath = new Set<string>();
  for (const e of raw) {
    if (!e.path) continue;
    if (e.kind === 'create' && seenPath.has(e.path)) e.kind = 'edit';
    if (e.kind === 'delete') seenPath.delete(e.path);
    else seenPath.add(e.path);
  }

  // Custom agent type names can carry project names: show them only with real paths.
  const showType = (a: RawAgent) => !!a.type && (!hashPaths || a.typeBuiltIn !== false);

  // 3. agents: opaque ids, ordered by first activity
  const firstSeen = new Map<string, number>();
  for (const e of raw) if (!firstSeen.has(e.agentKey)) firstSeen.set(e.agentKey, e.t);
  const order = [...firstSeen.keys()];
  const idOf = new Map<string, string>();
  const counters: Record<string, number> = {};
  const subCounters = new Map<string, number>();
  const agents: Agent[] = [];
  let color = 0;
  // Top-level agents first so subagent ids can reference them.
  const isTop = (k: string) => {
    const a = rawAgents.get(k);
    return !a?.parentKey || !firstSeen.has(a.parentKey);
  };
  const addTop = (key: string) => {
    const a = rawAgents.get(key) as RawAgent;
    const n = (counters[a.source] ?? 0) + 1;
    counters[a.source] = n;
    const id = `${a.source}-${n}`;
    idOf.set(key, id);
    const type = showType(a) ? a.type : undefined;
    const agent: Agent = {
      id,
      source: a.source,
      role: a.role === 'subagent' ? 'session' : a.role,
      label: `${LABEL[a.source]} ${n}`,
      color: color++,
      first: 0,
      last: 0,
      events: 0,
    };
    if (type) agent.type = type;
    agents.push(agent);
  };
  for (const key of order.filter(isTop)) addTop(key);
  // Subagents can be nested (Codex agents spawn agents), and a child may act before its
  // parent: assign ids parents-first, in passes. Anything left unresolved (a cycle) is
  // promoted to top level.
  let rest = order.filter((k) => !isTop(k));
  while (rest.length) {
    const deferred: string[] = [];
    for (const key of rest) {
      const a = rawAgents.get(key) as RawAgent;
      const parentId = idOf.get(a.parentKey as string);
      const parent = parentId === undefined ? undefined : agents.find((x) => x.id === parentId);
      if (parentId === undefined || !parent) {
        deferred.push(key);
        continue;
      }
      const n = (subCounters.get(parentId) ?? 0) + 1;
      subCounters.set(parentId, n);
      const id = `${parentId}.${n}`;
      idOf.set(key, id);
      const type = showType(a) ? a.type : undefined;
      const agent: Agent = {
        id,
        source: a.source,
        role: 'subagent',
        parent: parentId,
        label: type ?? `Subagent ${parentId.slice(parentId.indexOf('-') + 1)}.${n}`,
        color: parent.color,
        first: 0,
        last: 0,
        events: 0,
      };
      if (type) agent.type = type;
      agents.push(agent);
    }
    if (deferred.length === rest.length) {
      for (const key of deferred) addTop(key);
      break;
    }
    rest = deferred;
  }
  const agentById = new Map(agents.map((a) => [a.id, a]));

  // 4. events with mapped paths/ids
  const commitIds = new Map<string, string>();
  const events: TimelineEvent[] = raw.map((r) => {
    const ev: TimelineEvent = { t: r.t, agent: idOf.get(r.agentKey) as string, kind: r.kind };
    if (r.path) ev.path = hasher ? hasher.hash(r.path) : r.path;
    if (r.add !== undefined) ev.add = Math.max(0, Math.round(r.add));
    if (r.del !== undefined) ev.del = Math.max(0, Math.round(r.del));
    if (r.commit !== undefined) {
      let c = commitIds.get(r.commit);
      if (!c) {
        c = hashPaths ? `c${commitIds.size + 1}` : r.commit.slice(0, 10);
        commitIds.set(r.commit, c);
      }
      ev.commit = c;
    }
    if (r.change) ev.change = r.change;
    return ev;
  });

  // 5. files + per-agent ranges
  const files = new Map<string, FileEntry>();
  for (const e of events) {
    const a = agentById.get(e.agent) as Agent;
    if (a.events === 0) a.first = e.t;
    a.last = e.t;
    a.events++;
    if (!e.path) continue;
    let f = files.get(e.path);
    if (!f) {
      f = { path: e.path, ext: extOf(e.path), first: e.t, touches: 0 };
      files.set(e.path, f);
    }
    f.touches++;
    const isCreate = e.kind === 'create' || (e.kind === 'commit' && e.change === 'A');
    const isDelete = e.kind === 'delete' || (e.kind === 'commit' && e.change === 'D');
    if (isCreate && f.created === undefined) f.created = e.t;
    if (isDelete) f.deleted = e.t;
    else if (f.deleted !== undefined && e.kind !== 'read') delete f.deleted; // re-created
  }

  const stats = computeStats(events, agents, files.size, commitIds.size);
  const start = events[0]?.t ?? 0;
  const end = events[events.length - 1]?.t ?? 0;
  const sources: Partial<Record<AgentSource, number>> = {};
  for (const e of events) {
    const s = (agentById.get(e.agent) as Agent).source;
    sources[s] = (sources[s] ?? 0) + 1;
  }
  const timeline: Timeline = {
    meta: {
      schema: SCHEMA_VERSION,
      generator: `agentlapse@${VERSION}`,
      repo: !hashPaths && opts.repoName ? opts.repoName : 'repo',
      start,
      end,
      sources,
      privacy: { hashedPaths: hashPaths },
      demo: opts.demo ?? false,
    },
    agents,
    files: [...files.values()],
    events,
    stats,
  };
  assertTimeline(timeline);
  return timeline;
}

export function computeStats(events: TimelineEvent[], agents: Agent[], fileCount: number, commits: number): TimelineStats {
  const byKind = Object.fromEntries(EVENT_KINDS.map((k) => [k, 0])) as Record<EventKind, number>;
  let linesAdded = 0;
  let linesDeleted = 0;
  let activeMs = 0;
  let prev: number | undefined;
  for (const e of events) {
    byKind[e.kind]++;
    // Count agent-authored lines once: git commit line counts mirror them.
    if (e.kind !== 'commit') {
      linesAdded += e.add ?? 0;
      linesDeleted += e.del ?? 0;
    }
    if (prev !== undefined) {
      const gap = e.t - prev;
      if (gap <= ACTIVE_GAP_MS) activeMs += gap;
    }
    prev = e.t;
  }
  const first = events[0]?.t ?? 0;
  const last = events[events.length - 1]?.t ?? 0;
  return {
    events: events.length,
    files: fileCount,
    agents: agents.filter((a) => a.role !== 'human').length,
    subagents: agents.filter((a) => a.role === 'subagent').length,
    humans: agents.filter((a) => a.role === 'human').length,
    commits,
    byKind,
    linesAdded,
    linesDeleted,
    durationMs: last - first,
    activeMs,
  };
}
