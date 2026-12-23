#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ALL_SOURCES, hasAgentActivity, loadDemoTimeline, loadRepoTimeline, type SourceName } from './load.js';
import { defaultCacheDir } from './readers/scan-cache.js';
import { EXPORT_FLAGS } from './render/options.js';
import { formatStats, formatStatsMarkdown } from './stats.js';
import { assertTimeline, type Timeline } from './timeline/schema.js';
import { VERSION } from './version.js';
import { buildViewerHtml } from './view/build.js';

const HELP = `agentlapse ${VERSION} — watch your agents build your repo

Usage
  agentlapse [command] [options]

Commands
  view     Build a self-contained, scrubbable HTML timelapse (default)
  export   Render video or animation (mp4, gif, webm, webp)
  stats    Print a summary of agent activity
  demo     Same as "view --demo": a synthetic repo, no logs needed

Options
  --repo DIR            Repo to visualize (default: current directory)
  --since WHEN          Start time: ISO date or relative to now (30m, 12h, 7d, 2w)
  --until WHEN          End time: ISO date or relative (--since 14d --until 7d)
  --agents LIST         Sources to read: claude,codex,gemini,git (default: all)
  --hash-paths          Replace file and folder names with pseudonyms (default)
  --real-paths          Show real paths (only for files you keep to yourself)
  --out FILE            Output file (view: .html, export: .mp4/.gif/.webm/.webp or a directory)
  --open                Open the HTML in your browser when done
  --theme dark|light    Initial theme (default: dark)
  --title TEXT          Title shown in the HUD / title card
  --json                stats: print JSON
  --markdown            stats: print a Markdown table without paths
  --save-json FILE      Also write the normalized Timeline JSON
  --from-json FILE      Use a saved Timeline JSON instead of reading logs
  --all-projects        Scan every Claude Code project dir (slower; for repos edited from elsewhere)
  --no-cache            Don't use or update the scan cache (offsets only, in the OS cache dir)
  --idle-gap TIME       Compress gaps longer than this (default: 20m)
  --demo                Use the bundled synthetic dataset

Export (needs ffmpeg and a Chrome-family browser; default: MP4 + PNG poster)
  --gif / --mp4 / --webm / --webp / --poster   Pick outputs (combine freely)
  --vertical            Also render a 1080x1920 MP4 for Shorts/Reels/X
  --size SIZE           1080p (default), 720p, 4k, vertical, square or WxH
  --duration SEC        Video length in seconds, cards included (default: 30)
  --fps N               Frames per second (default: 30; GIF-only: 15)
  --no-cards            Skip the title and end cards
  --gif-max-mb N        GIF size budget in MB (default: 8)
  --format LIST         Same as the flags above as a list: mp4,gif,webm,webp,png
  --aspect RATIO        16:9, 9:16 or 1:1
  -q, --quiet           Less output
  -h, --help            Show this help
  -v, --version         Show the version

Privacy: agentlapse reads only paths, tool names, timestamps and line counts from
your local logs. It never reads out prompts, responses, file contents or commands,
and nothing leaves your machine.`;

export interface CliIO {
  out: (s: string) => void;
  err: (s: string) => void;
}

const defaultIO: CliIO = {
  out: (s) => process.stdout.write(`${s}\n`),
  err: (s) => process.stderr.write(`${s}\n`),
};

function parseRelativeMs(s: string): number | undefined {
  const rel = /^(\d+(?:\.\d+)?)\s*(m|h|d|w)$/i.exec(s.trim());
  if (!rel) return undefined;
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[(rel[2] as string).toLowerCase() as 'm' | 'h' | 'd' | 'w'];
  return Number(rel[1]) * unit;
}

/** Parse a relative time or an ISO date. */
export function parseWhen(s: string, now = Date.now(), endOfDay = false): number {
  const relativeMs = parseRelativeMs(s);
  if (relativeMs !== undefined) return now - relativeMs;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) throw new Error(`cannot parse date "${s}" (use ISO like 2026-12-01 or relative like 7d)`);
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(s.trim())) return t + 86_400_000 - 1;
  return t;
}

function openInBrowser(file: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', file] : [file];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

export async function main(argv: string[], io: CliIO = defaultIO): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (e) {
    io.err(`agentlapse: ${(e as Error).message}\nRun "agentlapse --help" for usage.`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  if (v.help) {
    io.out(HELP);
    return 0;
  }
  if (v.version) {
    io.out(VERSION);
    return 0;
  }
  const command = positionals[0] ?? 'view';
  if (!['view', 'export', 'stats', 'demo'].includes(command)) {
    io.err(`agentlapse: unknown command "${command}". Run "agentlapse --help".`);
    return 2;
  }
  if (v['hash-paths'] && v['real-paths']) {
    io.err('agentlapse: choose either --hash-paths or --real-paths');
    return 2;
  }
  if (v.markdown && command !== 'stats') {
    io.err('agentlapse: --markdown requires the stats command');
    return 2;
  }
  if (v.json && v.markdown) {
    io.err('agentlapse: choose either --json or --markdown');
    return 2;
  }
  const idleGap = v['idle-gap'];
  const idleGapMs = idleGap === undefined ? undefined : parseRelativeMs(idleGap);
  if (idleGap !== undefined && (idleGapMs === undefined || !Number.isFinite(idleGapMs) || idleGapMs <= 0)) {
    io.err('agentlapse: --idle-gap expects a positive duration like 5m or 2h');
    return 2;
  }
  if ((command === 'view' || command === 'demo') && v.theme !== undefined && v.theme !== 'dark' && v.theme !== 'light') {
    io.err(`agentlapse: --theme: expected dark or light (got "${v.theme}")`);
    return 2;
  }
  const say = (s: string) => {
    if (!v.quiet) io.err(s);
  };

  let timeline: Timeline;
  let markdown: string | undefined;
  try {
    const hashPaths = !v['real-paths'];
    const useDemo = command === 'demo' || v.demo === true;
    if (v['from-json']) {
      const loaded = JSON.parse(readFileSync(v['from-json'], 'utf8')) as unknown;
      assertTimeline(loaded);
      timeline = loaded;
    } else if (useDemo) {
      timeline = loadDemoTimeline({ hashPaths: v['hash-paths'] === true });
    } else {
      let sources: SourceName[] = ALL_SOURCES;
      if (v.agents) {
        sources = v.agents.split(',').map((s) => s.trim()) as SourceName[];
        const bad = sources.filter((s) => !ALL_SOURCES.includes(s));
        if (bad.length) throw new Error(`unknown --agents value(s): ${bad.join(', ')} (use claude,codex,gemini,git)`);
      }
      const now = Date.now();
      const since = v.since ? parseWhen(v.since, now) : undefined;
      const until = v.until ? parseWhen(v.until, now, true) : undefined;
      if (since !== undefined && until !== undefined && since > until)
        throw new Error(`--since ${v.since} is after --until ${v.until} (relative values count back from now: --since 7d --until 1d)`);
      const res = await loadRepoTimeline({
        repo: v.repo ?? process.cwd(),
        sources,
        hashPaths,
        ...(since !== undefined && { since }),
        ...(until !== undefined && { until }),
        ...(v['all-projects'] && { allProjects: true }),
        ...(!v['no-cache'] && { cacheDir: defaultCacheDir() }),
        ...(!v.quiet &&
          process.stderr.isTTY && {
            onProgress: (src: string, done: number, total: number) => {
              if (total < 200) return;
              process.stderr.write(`\r  scanning ${src} logs ${done}/${total}${done === total ? '\n' : ''}`);
            },
          }),
      });
      for (const n of res.notes) say(`  ${n}`);
      timeline = res.timeline;
      if (!hasAgentActivity(timeline)) {
        if (positionals.length === 0) {
          say('No agent sessions found for this repo, so here is the demo instead (try --all-projects, or run inside a repo your agents worked on).');
          timeline = loadDemoTimeline();
        } else if (command !== 'stats' && timeline.events.length === 0) {
          io.err('agentlapse: no activity found for this repo. Try --all-projects, a wider --since, or --demo.');
          return 1;
        }
      }
    }
    if (v.markdown) markdown = formatStatsMarkdown(timeline);
  } catch (e) {
    io.err(`agentlapse: ${(e as Error).message}`);
    return 1;
  }

  if (v['save-json']) {
    writeFileSync(v['save-json'], `${JSON.stringify(timeline)}\n`);
    say(`Timeline JSON: ${path.resolve(v['save-json'])}`);
  }

  if (command === 'stats') {
    if (v.json) io.out(JSON.stringify({ meta: timeline.meta, stats: timeline.stats, agents: timeline.agents }, null, 2));
    else io.out(markdown ?? formatStats(timeline));
    return 0;
  }

  const theme = v.theme === 'light' ? 'light' : 'dark';
  if (command === 'export') {
    const { runExport } = await import('./render/cli-export.js');
    return runExport(timeline, v, io, idleGapMs);
  }

  // view / demo
  const out = path.resolve(v.out ?? (timeline.meta.demo ? 'agentlapse-demo.html' : 'agentlapse.html'));
  const html = buildViewerHtml(timeline, { theme, ...(idleGapMs !== undefined && { idleGapMs }), ...(v.title && { title: v.title }) });
  try {
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, html);
  } catch (e) {
    io.err(`agentlapse: cannot write ${out}: ${(e as Error).message}`);
    return 1;
  }
  const s = timeline.stats;
  say(
    `${s.agents} agent(s), ${s.files} file(s), ${s.events} event(s)${timeline.meta.privacy.hashedPaths ? ' · paths hashed (use --real-paths to show names)' : ''}`,
  );
  io.out(out);
  say('Share it: "agentlapse export --gif" (same options) writes a README-sized GIF and prints the snippet to embed it.');
  if (v.open) openInBrowser(out);
  return 0;
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      repo: { type: 'string' },
      since: { type: 'string' },
      'idle-gap': { type: 'string' },
      until: { type: 'string' },
      agents: { type: 'string' },
      'hash-paths': { type: 'boolean' },
      'real-paths': { type: 'boolean' },
      out: { type: 'string', short: 'o' },
      open: { type: 'boolean' },
      theme: { type: 'string' },
      title: { type: 'string' },
      json: { type: 'boolean' },
      markdown: { type: 'boolean' },
      'save-json': { type: 'string' },
      'from-json': { type: 'string' },
      'all-projects': { type: 'boolean' },
      'no-cache': { type: 'boolean' },
      demo: { type: 'boolean' },
      format: { type: 'string' },
      aspect: { type: 'string' },
      ...EXPORT_FLAGS,
      quiet: { type: 'boolean', short: 'q' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
}

// Run when executed directly (bin), not when imported by tests.
function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`agentlapse: ${(e as Error).stack ?? e}\n`);
      process.exitCode = 1;
    },
  );
}
