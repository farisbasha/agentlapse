import type { AgentRole, AgentSource, CommitChange, EventKind } from '../timeline/schema.js';

/**
 * Reader output before normalization. Keys are reader-internal (they may embed
 * real session ids or author emails) and are replaced by opaque ids in
 * buildTimeline(); they must never reach a Timeline.
 */
export interface RawAgent {
  key: string;
  source: AgentSource;
  role: AgentRole;
  parentKey?: string;
  /** Subagent type (e.g. "Explore"); a tool/agent type name, never prompt text. */
  type?: string;
  /** True when `type` is a built-in agent type (safe to show in hashed mode). Custom names may carry project names. */
  typeBuiltIn?: boolean;
}

export interface RawEvent {
  t: number;
  agentKey: string;
  kind: EventKind;
  /** Real repo-relative POSIX path (hashing happens later). */
  path?: string;
  add?: number;
  del?: number;
  /** Real commit sha (replaced by an opaque id later). */
  commit?: string;
  change?: CommitChange;
}

export interface ReaderResult {
  agents: RawAgent[];
  events: RawEvent[];
  /** Human-readable notes (counts, skipped files). Never contain log content. */
  notes: string[];
}

export interface ReaderContext {
  /** Repo root as given (absolute). */
  root: string;
  /** All absolute spellings of the root (given + realpath), no trailing slash. */
  roots: string[];
  /** Ignore session files last modified before this time (epoch ms). */
  notBefore?: number;
  /** Scan every project dir instead of the ones related to the repo (Claude only). */
  allProjects?: boolean;
  /** Override log locations (tests, unusual setups). */
  /** Called while scanning (files done / total) so CLIs can show progress. */
  onProgress?: (source: 'claude' | 'codex' | 'gemini', done: number, total: number) => void;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  /** Gemini CLI state dir (default `$GEMINI_CLI_HOME/.gemini` or `~/.gemini`); sessions are under `tmp/`. */
  geminiDir?: string;
  /** Directory for the scan cache (see scan-cache.ts). No cache when unset. */
  cacheDir?: string;
}

export function emptyResult(): ReaderResult {
  return { agents: [], events: [], notes: [] };
}
