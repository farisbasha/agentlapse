/**
 * agentlapse Timeline — the normalized, privacy-safe data model.
 *
 * Every reader (Claude Code, Codex, Gemini CLI, git, demo) produces events in this shape;
 * every consumer (HTML viewer, video renderer, stats) reads only this shape.
 *
 * Privacy contract (enforced by the readers, re-checked by `assertTimeline`):
 * a Timeline never contains prompt text, model output, file contents, shell
 * command text, commit messages, emails, branch names, absolute paths or real
 * session ids. Only repo-relative paths (hashed per segment unless the user
 * passes --real-paths), event kinds, line counts and timestamps.
 *
 * Stability: `schema` is bumped only on breaking changes. Optional fields may
 * be added in minor releases; consumers must ignore unknown fields.
 */

export const SCHEMA_VERSION = 1 as const;

/** What happened to a file (or the repo). */
export type EventKind =
  | 'read' // agent read / searched / listed a file
  | 'edit' // agent modified an existing file
  | 'create' // agent created a new file
  | 'delete' // agent deleted a file
  | 'bash' // agent ran a shell command (path set only if one file is clearly targeted)
  | 'commit'; // a git commit touched `path` (one event per file per commit)

export const EVENT_KINDS: readonly EventKind[] = ['read', 'edit', 'create', 'delete', 'bash', 'commit'];

/** Where an agent's activity was read from. */
export type AgentSource = 'claude' | 'codex' | 'gemini' | 'git' | 'demo';

export const AGENT_SOURCES: readonly AgentSource[] = ['claude', 'codex', 'gemini', 'git', 'demo'];

/** session = a top-level agent session; subagent = spawned by another agent; human = git author. */
export type AgentRole = 'session' | 'subagent' | 'human';

/** git change status for `commit` events. */
export type CommitChange = 'A' | 'M' | 'D';

export interface TimelineEvent {
  /** Unix epoch milliseconds. Events are sorted ascending by `t` (ties keep reader order). */
  t: number;
  /** `Agent.id` of the actor. */
  agent: string;
  kind: EventKind;
  /** Repo-relative POSIX path (no leading `./` or `/`). Hashed per segment unless meta.privacy.hashedPaths is false. */
  path?: string;
  /** Lines added (edit/create/commit), when known. */
  add?: number;
  /** Lines deleted (edit/delete/commit), when known. */
  del?: number;
  /** For `commit` events: opaque commit id shared by all files of one commit (not the real sha in privacy mode). */
  commit?: string;
  /** For `commit` events: git status of this file in that commit. */
  change?: CommitChange;
}

export interface Agent {
  /** Opaque, stable within one Timeline (e.g. "claude-1", "claude-1.3", "git-2"). Never a real session id. */
  id: string;
  source: AgentSource;
  role: AgentRole;
  /** Display label, e.g. "Claude 1", "Explore", "Codex 2", "Human 1". Never prompt text. */
  label: string;
  /** Parent agent id for subagents. */
  parent?: string;
  /** Subagent type when known (e.g. "Explore", "general-purpose"). */
  type?: string;
  /** Stable palette slot (0-based); consumers map it to a color. */
  color: number;
  /** First / last event time (epoch ms). */
  first: number;
  last: number;
  /** Number of events by this agent. */
  events: number;
}

export interface FileEntry {
  /** Same string used in TimelineEvent.path. */
  path: string;
  /** Lowercase extension without the dot ("ts"), or "" if none. Preserved even when hashed. */
  ext: string;
  /** First time the file appears in the timeline (any event). */
  first: number;
  /** Time of a create event / git add, if seen. */
  created?: number;
  /** Time of the last delete, if the file ends deleted. */
  deleted?: number;
  /** Number of events touching this file. */
  touches: number;
}

export interface TimelineStats {
  events: number;
  files: number;
  agents: number;
  subagents: number;
  humans: number;
  commits: number;
  byKind: Record<EventKind, number>;
  linesAdded: number;
  linesDeleted: number;
  /** last - first event time, ms. */
  durationMs: number;
  /** Sum of busy windows (gaps over 15 min are excluded), ms. */
  activeMs: number;
}

export interface TimelineMeta {
  schema: typeof SCHEMA_VERSION;
  /** e.g. "agentlapse@0.1.0". */
  generator: string;
  /** Repo display name: the real basename only when privacy.hashedPaths is false, otherwise "repo" (or the demo name). */
  repo: string;
  start: number;
  end: number;
  /** Event counts per source. */
  sources: Partial<Record<AgentSource, number>>;
  privacy: {
    hashedPaths: boolean;
  };
  demo: boolean;
}

export interface Timeline {
  meta: TimelineMeta;
  agents: Agent[];
  files: FileEntry[];
  events: TimelineEvent[];
  stats: TimelineStats;
}

/** JSON Schema (draft 2020-12) for a serialized Timeline. Kept in sync with the TS types by tests. */
export const TIMELINE_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/farisbasha/agentlapse/schema/timeline-v1.json',
  title: 'agentlapse Timeline v1',
  type: 'object',
  required: ['meta', 'agents', 'files', 'events', 'stats'],
  properties: {
    meta: {
      type: 'object',
      required: ['schema', 'generator', 'repo', 'start', 'end', 'sources', 'privacy', 'demo'],
      properties: {
        schema: { const: SCHEMA_VERSION },
        generator: { type: 'string' },
        repo: { type: 'string' },
        start: { type: 'number' },
        end: { type: 'number' },
        sources: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } },
        privacy: {
          type: 'object',
          required: ['hashedPaths'],
          properties: { hashedPaths: { type: 'boolean' } },
        },
        demo: { type: 'boolean' },
      },
    },
    agents: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'source', 'role', 'label', 'color', 'first', 'last', 'events'],
        properties: {
          id: { type: 'string' },
          source: { enum: AGENT_SOURCES },
          role: { enum: ['session', 'subagent', 'human'] },
          label: { type: 'string' },
          parent: { type: 'string' },
          type: { type: 'string' },
          color: { type: 'integer', minimum: 0 },
          first: { type: 'number' },
          last: { type: 'number' },
          events: { type: 'integer', minimum: 0 },
        },
      },
    },
    files: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path', 'ext', 'first', 'touches'],
        properties: {
          path: { type: 'string' },
          ext: { type: 'string' },
          first: { type: 'number' },
          created: { type: 'number' },
          deleted: { type: 'number' },
          touches: { type: 'integer', minimum: 0 },
        },
      },
    },
    events: {
      type: 'array',
      items: {
        type: 'object',
        required: ['t', 'agent', 'kind'],
        properties: {
          t: { type: 'number' },
          agent: { type: 'string' },
          kind: { enum: EVENT_KINDS },
          path: { type: 'string' },
          add: { type: 'integer', minimum: 0 },
          del: { type: 'integer', minimum: 0 },
          commit: { type: 'string' },
          change: { enum: ['A', 'M', 'D'] },
        },
      },
    },
    stats: { type: 'object' },
  },
} as const;

/** Throws a descriptive Error if `x` is not a structurally valid Timeline. */
export function assertTimeline(x: unknown): asserts x is Timeline {
  const fail = (msg: string): never => {
    throw new Error(`invalid timeline: ${msg}`);
  };
  if (!x || typeof x !== 'object') fail('not an object');
  const tl = x as Partial<Timeline>;
  const meta = tl.meta;
  if (!meta || meta.schema !== SCHEMA_VERSION) fail(`meta.schema must be ${SCHEMA_VERSION}`);
  if (!Array.isArray(tl.agents) || !Array.isArray(tl.files) || !Array.isArray(tl.events)) fail('agents/files/events must be arrays');
  if (!tl.stats || typeof tl.stats !== 'object') fail('stats missing');
  const agentIds = new Set<string>();
  for (const a of tl.agents as Agent[]) {
    if (typeof a.id !== 'string' || !a.id) fail('agent.id');
    if (!AGENT_SOURCES.includes(a.source)) fail(`agent.source ${String(a.source)}`);
    if (typeof a.label !== 'string') fail('agent.label');
    agentIds.add(a.id);
  }
  const paths = new Set<string>();
  for (const f of tl.files as FileEntry[]) {
    if (typeof f.path !== 'string' || !f.path) fail('file.path');
    if (f.path.startsWith('/') || f.path.startsWith('./') || f.path.split('/').includes('..')) fail(`file.path not repo-relative: ${f.path}`);
    paths.add(f.path);
  }
  let prev = -Infinity;
  for (const e of tl.events as TimelineEvent[]) {
    if (typeof e.t !== 'number' || !Number.isFinite(e.t)) fail('event.t');
    if (e.t < prev) fail('events not sorted by t');
    prev = e.t;
    if (!agentIds.has(e.agent)) fail(`event.agent ${e.agent} not in agents`);
    if (!EVENT_KINDS.includes(e.kind)) fail(`event.kind ${String(e.kind)}`);
    if (e.path !== undefined && !paths.has(e.path)) fail(`event.path not in files: ${e.path}`);
    if (e.kind !== 'bash' && e.path === undefined) fail(`event kind ${e.kind} requires a path`);
  }
}
