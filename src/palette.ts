/**
 * Shared agent orb palette, keyed by `Agent.color` slot.
 *
 * Single source of truth for both consumers: `src/view/build.ts` injects
 * this list into `assets/viewer.js` when it inlines the viewer, and the
 * export end card (`src/render/cards.ts`) maps slots through it, so the
 * page and the video always paint an agent the same colour.
 */
export const AGENT_COLORS: readonly string[] = [
  '#38bdf8',
  '#f472b6',
  '#a3e635',
  '#fb923c',
  '#c084fc',
  '#facc15',
  '#2dd4bf',
  '#f87171',
  '#818cf8',
  '#34d399',
  '#e879f9',
  '#fbbf24',
];

/** Hex colour for a palette slot, wrapping past the end of the list. */
export function agentColorHex(slot: number): string {
  const n = AGENT_COLORS.length;
  return AGENT_COLORS[((slot % n) + n) % n] as string;
}
