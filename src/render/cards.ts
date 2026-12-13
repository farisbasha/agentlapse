/**
 * Title and end cards. They are plain HTML/CSS layered over the viewer page
 * in the same headless Chrome (an overlay with its own id, never touching the
 * viewer's DOM), so they crossfade with the scene and scale with any size.
 *
 * Text on the cards comes only from the Timeline's stats and meta (counts,
 * spans) plus the user's own --title. Never paths, never prompt text.
 */
import { agentColorHex } from '../palette.js';
import type { Timeline } from '../timeline/schema.js';
import { lockupSvg, markSvg, PALETTE } from './brand.js';
import { formatSpan } from './schedule.js';

export { AGENT_COLORS, agentColorHex } from '../palette.js';

/** One busiest agent on the end card: opaque label, event count, orb colour (hex). */
export interface CardTopAgent {
  label: string;
  events: number;
  color: string;
}

export interface CardStats {
  title: string;
  subtitle: string;
  items: { value: string; label: string }[];
  /** Busiest agents, busiest first (at most three). Optional so older CardStats literals still render. */
  topAgents?: CardTopAgent[];
  compression: string;
}

const eventCount = (n: number): string => `${n.toLocaleString('en-US')} ${n === 1 ? 'event' : 'events'}`;

const compact = (n: number): string => {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
};
const plural = (n: number, one: string, many = `${one}s`): string => `${compact(n)} ${n === 1 ? one : many}`;

export function cardStats(tl: Timeline, sceneSec: number, title?: string): CardStats {
  const s = tl.stats;
  const sessions = tl.agents.filter((a) => a.role === 'session').length;
  const span = formatSpan(Math.max(0, tl.meta.end - tl.meta.start));
  const repoName = tl.meta.repo && tl.meta.repo !== 'repo' ? tl.meta.repo : '';
  const heading = title?.trim() || repoName || 'Watch the agents build';
  const parts = [plural(sessions, 'agent session'), s.subagents ? plural(s.subagents, 'subagent') : '', `${span} of work`].filter(Boolean);
  const edits = s.byKind.edit + s.byKind.create + s.byKind.delete;
  const items = [
    { value: compact(sessions), label: sessions === 1 ? 'agent session' : 'agent sessions' },
    ...(s.subagents ? [{ value: compact(s.subagents), label: s.subagents === 1 ? 'subagent' : 'subagents' }] : []),
    { value: compact(s.files), label: 'files touched' },
    { value: compact(edits), label: 'edits' },
    ...(s.linesAdded ? [{ value: `+${compact(s.linesAdded)}`, label: 'lines added' }] : []),
    ...(s.commits ? [{ value: compact(s.commits), label: s.commits === 1 ? 'commit' : 'commits' }] : []),
  ];
  // Three busiest agents, busiest first. Humans are excluded: they are
  // committers, not agents (see TimelineStats.agents), and the viewer draws
  // no orb for them. The sort is stable, so ties keep Timeline order
  // (first activity). Colours come from the shared palette slot mapping.
  const topAgents: CardTopAgent[] = tl.agents
    .filter((a) => a.role !== 'human' && a.events > 0)
    .sort((a, b) => b.events - a.events)
    .slice(0, 3)
    .map((a) => ({ label: a.label, events: a.events, color: agentColorHex(a.color) }));
  const secs = Math.max(1, Math.round(sceneSec));
  return { title: heading, subtitle: parts.join(' · '), items: items.slice(0, 6), topAgents, compression: `${span} → ${secs} s` };
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Script that installs `window.__alCard(kind, opacity)` in the page. It
 * builds both cards once; per frame only the opacity changes.
 */
export function cardOverlayScript(stats: CardStats, theme: 'dark' | 'light'): string {
  const p = theme === 'dark' ? PALETTE.dark : PALETTE.light;
  const glow = theme === 'dark' ? 'rgba(140,123,255,0.20)' : 'rgba(140,123,255,0.14)';
  const glow2 = theme === 'dark' ? 'rgba(71,209,255,0.12)' : 'rgba(71,209,255,0.10)';
  // Captured frames must not depend on wall-clock CSS transitions.
  const css = `
*,*::before,*::after{transition:none!important;animation:none!important}
#__al_cards{position:fixed;inset:0;z-index:2147483647;pointer-events:none;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:${p.text};-webkit-font-smoothing:antialiased}
#__al_cards .c{position:absolute;inset:0;opacity:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3.2vmin;padding:7vmin;box-sizing:border-box;text-align:center;
  background:radial-gradient(70vmax 55vmax at 50% 38%,${glow},transparent 62%),radial-gradient(60vmax 50vmax at 70% 85%,${glow2},transparent 60%),${p.bg}}
#__al_cards .mark svg{width:19vmin;height:19vmin;display:block}
#__al_cards h1{margin:0;font-size:8.2vmin;line-height:1.05;font-weight:700;letter-spacing:-0.025em;max-width:88vw;overflow-wrap:anywhere;text-wrap:balance}
#__al_cards .sub{font-size:3.3vmin;color:${p.muted};font-weight:500;letter-spacing:.005em}
#__al_cards .grid{display:flex;flex-wrap:wrap;justify-content:center;gap:2.4vmin;max-width:min(150vmin,92vw)}
#__al_cards .it{min-width:22vmin;padding:2.6vmin 3vmin;border-radius:2.4vmin;background:${p.surface};border:.25vmin solid ${p.line};box-sizing:border-box}
#__al_cards .v{font-size:6.4vmin;font-weight:700;letter-spacing:-0.02em;line-height:1;font-variant-numeric:tabular-nums}
#__al_cards .l{margin-top:1.1vmin;font-size:2.4vmin;color:${p.muted};font-weight:500}
#__al_cards .topagents{display:flex;flex-direction:column;align-items:center;gap:1vmin;max-width:92vw}
#__al_cards .ta{display:flex;align-items:center;gap:1.6vmin;font-size:3.1vmin;line-height:1.25;font-weight:600;max-width:100%}
#__al_cards .ta>span{min-width:0;overflow-wrap:anywhere}
#__al_cards .ta .dot{width:2vmin;height:2vmin;border-radius:50%;flex:0 0 auto}
#__al_cards .ta .n{color:${p.muted};font-weight:500}
#__al_cards .has-top{gap:2.6vmin}
#__al_cards .has-top .it{padding:2.1vmin 2.6vmin}
#__al_cards .has-top .v{font-size:5.7vmin}
#__al_cards .ratio{font-size:6.6vmin;font-weight:700;letter-spacing:-0.01em;background:linear-gradient(90deg,${PALETTE.violet},${PALETTE.cyan});-webkit-background-clip:text;background-clip:text;color:transparent}
#__al_cards .foot{display:flex;flex-direction:column;align-items:center;gap:1.4vmin;margin-top:1vmin}
#__al_cards .foot svg{height:6.2vmin;width:auto;display:block}
#__al_cards .made{font-size:2.5vmin;color:${p.muted}}
#__al_cards code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:${p.text};background:${p.surface};border:.2vmin solid ${p.line};border-radius:1vmin;padding:.3vmin 1.2vmin}
#__al_cards .tag{font-size:2.4vmin;color:${p.muted};letter-spacing:.14em;text-transform:uppercase;font-weight:600}`;
  const title = `<div class="c" id="__al_title"><div class="mark">${markSvg(theme, 64)}</div><h1>${esc(stats.title)}</h1><div class="sub">${esc(stats.subtitle)}</div><div class="tag">agentlapse</div></div>`;
  const items = stats.items.map((i) => `<div class="it"><div class="v">${esc(i.value)}</div><div class="l">${esc(i.label)}</div></div>`).join('');
  const topAgents = stats.topAgents ?? [];
  const top = topAgents.length
    ? `<div class="topagents"><div class="tag">Top agents</div>${topAgents
        .map(
          (a) =>
            `<div class="ta"><span class="dot" style="background:${esc(a.color)}"></span><span>${esc(a.label)}</span><span class="n">· ${esc(eventCount(a.events))}</span></div>`,
        )
        .join('')}</div>`
    : '';
  const end = `<div class="c${topAgents.length ? ' has-top' : ''}" id="__al_end"><div class="ratio">${esc(stats.compression)}</div><div class="grid">${items}</div>${top}<div class="foot">${lockupSvg(theme, 64)}<div class="made">made with agentlapse · <code>npx agentlapse</code></div></div></div>`;
  const html = `<style>${css}</style>${title}${end}`;
  return `(() => {
  let root = document.getElementById('__al_cards');
  if (!root) { root = document.createElement('div'); root.id = '__al_cards'; document.documentElement.appendChild(root); }
  root.innerHTML = ${JSON.stringify(html)};
  const t = document.getElementById('__al_title'), e = document.getElementById('__al_end');
  window.__alCard = (kind, opacity) => {
    t.style.opacity = kind === 'title' ? String(opacity) : '0';
    e.style.opacity = kind === 'end' ? String(opacity) : '0';
  };
  window.__alCard(null, 0);
  return true;
})()`;
}
