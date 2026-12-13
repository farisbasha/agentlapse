import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { AGENT_COLORS, agentColorHex } from '../src/palette.js';
import * as brand from '../src/render/brand.js';
import { cardOverlayScript, cardStats } from '../src/render/cards.js';
import type { Agent, Timeline } from '../src/timeline/schema.js';
import { buildViewerHtml } from '../src/view/build.js';
import { PKG } from './helpers.js';

const T0 = Date.UTC(2026, 0, 1, 8);

function agent(partial: Partial<Agent> & { label: string }): Agent {
  return {
    id: partial.label.toLowerCase().replace(/\s+/g, '-'),
    source: 'claude',
    role: 'session',
    color: 0,
    first: T0,
    last: T0 + 3_600_000,
    events: 0,
    ...partial,
  };
}

function timeline(agents: Agent[]): Timeline {
  return {
    meta: { schema: 1, generator: 'test', repo: 'repo', start: T0, end: T0 + 3_600_000, sources: {}, privacy: { hashedPaths: true }, demo: false },
    agents,
    files: [{ path: 'a/b.ts', ext: 'ts', first: T0, touches: 1 }],
    events: [],
    stats: {
      events: agents.reduce((s, a) => s + a.events, 0),
      files: 1,
      agents: agents.filter((a) => a.role !== 'human').length,
      subagents: agents.filter((a) => a.role === 'subagent').length,
      humans: agents.filter((a) => a.role === 'human').length,
      commits: 0,
      byKind: { read: 0, edit: 0, create: 0, delete: 0, bash: 0, commit: 0 },
      linesAdded: 0,
      linesDeleted: 0,
      durationMs: 3_600_000,
      activeMs: 0,
    },
  };
}

describe('cardStats top agents', () => {
  it('takes the three busiest agents, busiest first, with palette colours', () => {
    const tl = timeline([
      agent({ label: 'Claude 2', color: 1, events: 900 }),
      agent({ label: 'Claude 1', color: 0, events: 1786 }),
      agent({ label: 'Codex 1', source: 'codex', color: 2, events: 1200 }),
      agent({ label: 'Claude 3', color: 3, events: 10 }),
      agent({ label: 'Human 1', source: 'git', role: 'human', color: 4, events: 5000 }),
    ]);
    const stats = cardStats(tl, 30);
    assert.deepEqual(stats.topAgents, [
      { label: 'Claude 1', events: 1786, color: '#38bdf8' },
      { label: 'Codex 1', events: 1200, color: '#a3e635' },
      { label: 'Claude 2', events: 900, color: '#f472b6' },
    ]);
    // Sorting must not mutate the timeline's agent order.
    assert.deepEqual(
      tl.agents.map((a) => a.label),
      ['Claude 2', 'Claude 1', 'Codex 1', 'Claude 3', 'Human 1'],
    );
  });

  it('keeps timeline order on ties and wraps palette slots', () => {
    const tl = timeline([
      agent({ label: 'Claude 1', color: 12, events: 100 }),
      agent({ label: 'Claude 2', color: 13, events: 100 }),
      agent({ label: 'Claude 3', color: 25, events: 100 }),
    ]);
    assert.deepEqual(cardStats(tl, 30).topAgents, [
      { label: 'Claude 1', events: 100, color: '#38bdf8' },
      { label: 'Claude 2', events: 100, color: '#f472b6' },
      { label: 'Claude 3', events: 100, color: '#f472b6' },
    ]);
    assert.equal(agentColorHex(0), AGENT_COLORS[0]);
    assert.equal(agentColorHex(AGENT_COLORS.length), AGENT_COLORS[0]);
    assert.equal(agentColorHex(-1), AGENT_COLORS[AGENT_COLORS.length - 1]);
  });

  it('includes subagents, and drops zero-event agents', () => {
    const tl = timeline([
      agent({ label: 'Claude 1', color: 0, events: 50 }),
      agent({ label: 'Explore', role: 'subagent', color: 0, events: 80 }),
      agent({ label: 'Idle 1', color: 1, events: 0 }),
    ]);
    assert.deepEqual(cardStats(tl, 30).topAgents, [
      { label: 'Explore', events: 80, color: '#38bdf8' },
      { label: 'Claude 1', events: 50, color: '#38bdf8' },
    ]);
  });

  it('returns no top agents for an empty timeline', () => {
    assert.deepEqual(cardStats(timeline([]), 30).topAgents, []);
    assert.deepEqual(cardStats(timeline([agent({ label: 'Claude 1', events: 0 })]), 30).topAgents, []);
  });

  it('still reports the existing totals unchanged', () => {
    const stats = cardStats(timeline([agent({ label: 'Claude 1', color: 0, events: 1786 })]), 45);
    assert.equal(stats.title, 'Watch the agents build');
    assert.equal(stats.compression, '60 min → 45 s');
    assert.deepEqual(stats.items[0], { value: '1', label: 'agent session' });
  });
});

/** Extract the card HTML embedded (JSON-encoded) in an overlay script. */
function overlayHtml(script: string): string {
  const m = /root\.innerHTML = ("(?:\\.|[^"\\])*");/.exec(script);
  assert.ok(m?.[1], 'overlay html found');
  return JSON.parse(m[1]) as string;
}

describe('end card overlay', () => {
  it('renders label, orb colour and comma-formatted count (singular and plural)', () => {
    const stats = cardStats(
      timeline([agent({ label: 'Claude 1', color: 0, events: 1786 }), agent({ label: 'Codex 1', source: 'codex', color: 1, events: 1 })]),
      30,
    );
    const script = cardOverlayScript(stats, 'dark');
    // The overlay HTML is JSON-encoded into the script; accents survive as-is.
    assert.ok(script.includes('Top agents'));
    assert.ok(script.includes('Claude 1'));
    assert.ok(script.includes('background:#38bdf8'));
    assert.ok(script.includes('1,786 events'));
    assert.ok(script.includes('Codex 1'));
    assert.ok(script.includes('background:#f472b6'));
    assert.ok(script.includes('1 event'));
    assert.ok(!script.includes('1 events'));
  });

  it('renders in the light theme too', () => {
    const stats = cardStats(timeline([agent({ label: 'Claude 1', color: 2, events: 42 })]), 30);
    const script = cardOverlayScript(stats, 'light');
    assert.ok(script.includes('Claude 1'));
    assert.ok(script.includes('background:#a3e635'));
    assert.ok(script.includes('42 events'));
  });

  it('omits the block (and the tightened layout) when there are no top agents', () => {
    const withAgents = overlayHtml(cardOverlayScript(cardStats(timeline([agent({ label: 'Claude 1', events: 3 })]), 30), 'dark'));
    assert.ok(withAgents.includes('class="topagents"'));
    assert.ok(withAgents.includes('has-top'));
    const without = overlayHtml(cardOverlayScript(cardStats(timeline([]), 30), 'dark'));
    assert.ok(!without.includes('class="topagents"'));
    assert.ok(!without.includes('class="c has-top"'));
    // Older CardStats literals without the new field still render.
    const legacy = overlayHtml(cardOverlayScript({ title: 'T', subtitle: 'S', items: [], compression: '1 h → 30 s' }, 'dark'));
    assert.ok(legacy.includes('__al_end'));
    assert.ok(!legacy.includes('class="topagents"'));
  });

  it('escapes hostile labels and colours', () => {
    const stats = cardStats(timeline([agent({ label: '<b>Claude</b>', color: 0, events: 5 })]), 30);
    const html = overlayHtml(cardOverlayScript(stats, 'dark'));
    assert.ok(!html.includes('<b>Claude</b>'));
    assert.ok(html.includes('&#60;b&#62;Claude&#60;/b&#62;'));
  });

  it('keeps the top-agents block inside the card at every aspect', () => {
    // The overlay scales with vmin (smaller viewport dimension), so one rule
    // set serves 16:9, 9:16 and 1:1. Assert the guards against clipping:
    // width-capped, wrapping rows and a tightened totals grid when present.
    const script = cardOverlayScript(cardStats(timeline([agent({ label: 'Claude 1', events: 3 })]), 30), 'dark');
    assert.ok(script.includes('.topagents{'), 'top agents container');
    assert.ok(script.includes('max-width:92vw'), 'capped to the card width');
    assert.ok(script.includes('overflow-wrap:anywhere'), 'long labels wrap instead of overflowing');
    assert.ok(script.includes('.has-top'), 'totals grid tightens to make room');
    assert.ok(script.includes('box-sizing:border-box'), 'padding stays inside the frame');
  });
});

describe('shared agent palette', () => {
  it('is the single source: injected into the viewer, absent from viewer.js', () => {
    assert.equal(brand.AGENT_COLORS, AGENT_COLORS, 'brand re-exports the shared palette');
    assert.equal(brand.agentColorHex, agentColorHex);
    const viewerSource = readFileSync(join(PKG, 'assets/viewer.js'), 'utf8');
    assert.ok(!viewerSource.includes('#38bdf8'), 'palette must not be duplicated in viewer.js');
    assert.ok(viewerSource.includes('/*__AGENT_COLORS__*/ []'), 'viewer keeps the injection placeholder');

    const html = buildViewerHtml(timeline([]));
    assert.ok(html.includes(`const AGENT_COLORS = ${JSON.stringify(AGENT_COLORS)};`), 'built viewer gets the shared palette');
    assert.ok(!html.includes('__AGENT_COLORS__'), 'placeholder is replaced at build time');
  });

  it('matches the demo top agent from the issue example', () => {
    // Demo: Claude 1 is the busiest agent with 1,786 events in palette slot 0.
    const stats = cardStats(timeline([agent({ label: 'Claude 1', color: 0, events: 1786 })]), 30);
    assert.deepEqual(stats.topAgents?.[0], { label: 'Claude 1', events: 1786, color: '#38bdf8' });
    assert.ok(cardOverlayScript(stats, 'dark').includes('Claude 1'));
  });
});
