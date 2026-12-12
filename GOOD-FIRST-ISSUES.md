# Good first issues

Small, self-contained tasks for a first contribution. Each one says where to start and how to tell it's done. Comment on the matching GitHub issue before starting, so two people don't pick the same one.

## 1. Animated WebP output (`--webp`)

Animated WebP is often 3-5x smaller than a GIF at better quality, and GitHub READMEs display it.

- Add `'webp'` to `RenderFormat` in `src/render/index.ts` and a `--webp` flag in `src/render/options.ts`.
- Add `webpArgs()` next to `gifArgs()` in `src/render/ffmpeg.ts` (`-c:v libwebp_anim -lossless 0 -q:v 70 -loop 0`). Detect the encoder in `findFfmpeg()` and give a clear error when it's missing.
- Done when `npx agentlapse export --demo --webp` writes a looping `.webp`, and `test/render-options.test.ts` covers the new args.

## 2. `agentlapse stats --markdown` for PR descriptions

A small Markdown table (agents, files, edits, lines, active time) to paste into a PR or release note.

- `src/stats.ts` already has `formatStats()` for text. Add `formatStatsMarkdown()` next to it and a `--markdown` flag in `src/cli.ts`.
- Use the existing Timeline stats only. No paths unless `--real-paths` was passed, and never more than counts.
- Done when the output renders as a clean table on GitHub and a test snapshots it for the demo timeline.

## 3. Make the idle-gap compression configurable (`--idle-gap 20m`)

The viewer squashes idle gaps longer than 20 minutes to a 90-second beat (`GAP_MAX` / `GAP_BEAT` in `assets/viewer.js`). Teams that work in short bursts may want 5 minutes, and long overnight agent runs may want 2 hours.

- Pass an `idleGapMs` option through `buildViewerHtml()` (`src/view/build.ts`) into the viewer options, falling back to the current constant.
- Add `--idle-gap` to the CLI using the same relative-time parser as `--since` (`parseWhen` style: `5m`, `2h`).
- Done when the flag changes both the HTML view and the export, with a test on the option plumbing.

## 4. Browser detection tests for Linux and Windows

`chromeCandidates()` in `src/render/chrome.ts` lists browser paths per platform, but no test checks those lists. CI only finds whichever browser the runner image happens to ship.

- Add unit tests that call `chromeCandidates('linux', env)` and `chromeCandidates('win32', env)` with fake env values, and check the env overrides come first and Edge/Brave/Chromium are included.
- Bonus: on Linux, also honour `$CHROME_BIN`, which several CI images set.
- Done when the tests pass on every OS without needing a browser installed.

## 5. Top agents on the end card

The export's end card (`src/render/cards.ts`) shows totals. Showing the three busiest agents with their orb colours ("Claude 1 · 1,786 events") would make shared videos easier to read.

- Use `Timeline.agents` (labels are already opaque, like `Claude 1`). The palette slot is `agent.color`. Copy the colour list from `assets/viewer.js` (`AGENT_COLORS`) into a shared constant rather than duplicating it twice.
- Keep it within the card's layout at 16:9, 9:16 and 1:1. Check each with `--demo --poster`-style frames.
- Done when the end card shows the top agents at every aspect without clipping, and `cardStats()` has a test.
