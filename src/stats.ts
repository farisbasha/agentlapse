import type { Timeline } from './timeline/schema.js';

function dur(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

export function formatStatsMarkdown({ stats: s }: Timeline): string {
  // Saved timelines can contain arbitrary values in stats.
  const counts = [s.agents, s.files, s.byKind?.edit, s.byKind?.create, s.byKind?.delete, s.linesAdded, s.linesDeleted];
  if (!counts.every((n) => Number.isSafeInteger(n) && n >= 0) || !Number.isFinite(s.activeMs) || s.activeMs < 0) {
    throw new Error('invalid timeline: expected numeric counts and active time for Markdown');
  }
  const edits = s.byKind.edit + s.byKind.create + s.byKind.delete;
  return [
    '| Agents | Files | Edits | Lines | Active time |',
    '| ---: | ---: | ---: | ---: | ---: |',
    `| ${s.agents} | ${s.files} | ${edits} | +${s.linesAdded} / -${s.linesDeleted} | ${dur(s.activeMs)} |`,
  ].join('\n');
}

/** Human-readable summary (paths follow the timeline's privacy mode). */
export function formatStats(tl: Timeline): string {
  const s = tl.stats;
  const lines: string[] = [];
  lines.push(`agentlapse · ${tl.meta.repo}${tl.meta.demo ? ' (demo)' : ''}`);
  if (s.events === 0) {
    lines.push('  no activity found');
    return lines.join('\n');
  }
  lines.push(`  period    ${day(tl.meta.start)} → ${day(tl.meta.end)} UTC (${dur(s.durationMs)}, ${dur(s.activeMs)} active)`);
  lines.push(`  agents    ${s.agents - s.subagents} session(s) + ${s.subagents} subagent(s)${s.humans ? `, ${s.humans} human committer(s)` : ''}`);
  lines.push(`  files     ${s.files} touched, ${s.commits} commit(s)`);
  lines.push(
    `  events    ${s.events}: ${Object.entries(s.byKind)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${k}`)
      .join(', ')}`,
  );
  lines.push(`  lines     +${s.linesAdded} / -${s.linesDeleted} (agent edits)`);
  const top = tl.agents
    .filter((a) => a.role !== 'subagent')
    .sort((a, b) => b.events - a.events)
    .slice(0, 8);
  if (top.length) {
    lines.push('  top agents');
    for (const a of top) {
      const subs = tl.agents.filter((x) => x.parent === a.id).length;
      lines.push(`    ${a.label.padEnd(12)} ${String(a.events).padStart(6)} events${subs ? `  (+${subs} subagents)` : ''}`);
    }
  }
  const files = [...tl.files].sort((a, b) => b.touches - a.touches).slice(0, 5);
  if (files.length) {
    lines.push(`  hottest files${tl.meta.privacy.hashedPaths ? ' (hashed)' : ''}`);
    for (const f of files) lines.push(`    ${String(f.touches).padStart(5)}  ${f.path}`);
  }
  return lines.join('\n');
}
