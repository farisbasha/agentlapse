import { stat } from 'node:fs/promises';
import path from 'node:path';
import { readClaude } from './readers/claude.js';
import { readCodex } from './readers/codex.js';
import { DEMO_REPO, readDemo } from './readers/demo.js';
import { readGemini } from './readers/gemini.js';
import { gitFirstCommitTime, gitToplevel, readGit } from './readers/git.js';
import type { ReaderContext, ReaderResult } from './readers/types.js';
import { buildTimeline } from './timeline/build.js';
import type { Timeline } from './timeline/schema.js';
import { rootSpellings } from './util/paths.js';

export type SourceName = 'claude' | 'codex' | 'gemini' | 'git';
export const ALL_SOURCES: SourceName[] = ['claude', 'codex', 'gemini', 'git'];

export interface LoadOptions {
  /** Any directory inside the repo (default: process.cwd()). */
  repo?: string;
  since?: number;
  until?: number;
  sources?: SourceName[];
  hashPaths?: boolean;
  salt?: string;
  allProjects?: boolean;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  geminiDir?: string;
  /** Scan cache directory (the CLI uses the OS cache dir). No cache when unset. */
  cacheDir?: string;
  onProgress?: ReaderContext['onProgress'];
}

export interface LoadResult {
  timeline: Timeline;
  root: string;
  notes: string[];
}

/** Read every enabled source for one repo and build the Timeline. */
export async function loadRepoTimeline(opts: LoadOptions = {}): Promise<LoadResult> {
  const start = path.resolve(opts.repo ?? process.cwd());
  const root = (await gitToplevel(start)) ?? start;
  const sources = opts.sources ?? ALL_SOURCES;

  // Sessions that touched this repo cannot predate it (much). Agents often write files
  // before the first commit, so take the earlier of first commit and dir birth, minus a day.
  let notBefore: number | undefined;
  if (opts.since !== undefined) notBefore = opts.since;
  else {
    const first = await gitFirstCommitTime(root);
    let birth: number | undefined;
    try {
      const st = await stat(root);
      birth = st.birthtimeMs > 0 ? st.birthtimeMs : undefined;
    } catch {
      birth = undefined;
    }
    const candidates = [first, birth].filter((x): x is number => x !== undefined);
    if (candidates.length) notBefore = Math.min(...candidates) - 86_400_000;
  }

  const ctx: ReaderContext = { root, roots: rootSpellings(root) };
  if (notBefore !== undefined) ctx.notBefore = notBefore;
  if (opts.allProjects) ctx.allProjects = true;
  if (opts.claudeProjectsDir) ctx.claudeProjectsDir = opts.claudeProjectsDir;
  if (opts.codexSessionsDir) ctx.codexSessionsDir = opts.codexSessionsDir;
  if (opts.geminiDir) ctx.geminiDir = opts.geminiDir;
  if (opts.onProgress) ctx.onProgress = opts.onProgress;
  if (opts.cacheDir) ctx.cacheDir = opts.cacheDir;

  const results: ReaderResult[] = [];
  if (sources.includes('claude')) results.push(await readClaude(ctx));
  if (sources.includes('codex')) results.push(await readCodex(ctx));
  if (sources.includes('gemini')) results.push(await readGemini(ctx));
  if (sources.includes('git')) {
    const gitOpts: { since?: number; until?: number } = {};
    if (opts.since !== undefined) gitOpts.since = opts.since;
    if (opts.until !== undefined) gitOpts.until = opts.until;
    results.push(await readGit(root, gitOpts));
  }
  const timeline = buildTimeline(results, {
    ...(opts.since !== undefined && { since: opts.since }),
    ...(opts.until !== undefined && { until: opts.until }),
    hashPaths: opts.hashPaths ?? true,
    ...(opts.salt !== undefined && { salt: opts.salt }),
    repoName: path.basename(root),
  });
  return { timeline, root, notes: results.flatMap((r) => r.notes) };
}

/** The bundled synthetic dataset. Paths are fictional, so they are shown as-is. */
export function loadDemoTimeline(opts: { seed?: number; hashPaths?: boolean; salt?: string } = {}): Timeline {
  return buildTimeline([readDemo(opts.seed)], {
    hashPaths: opts.hashPaths ?? false,
    ...(opts.salt !== undefined && { salt: opts.salt }),
    repoName: DEMO_REPO,
    demo: true,
  });
}

/** True when a timeline has agent activity (not just git). */
export function hasAgentActivity(tl: Timeline): boolean {
  return tl.agents.some((a) => a.role !== 'human');
}
