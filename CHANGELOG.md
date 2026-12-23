# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.0] - 2026-12-24

### Added
- Gemini CLI reader (`--agents gemini`, on by default): reads `~/.gemini/tmp/<project>/chats/` (`.jsonl` from Gemini CLI v0.33, `.json` before; `GEMINI_CLI_HOME` honored), including subagent sessions linked to their parent. File reads, `write_file`, `replace` (with line counts) and `rm` in `run_shell_command` become events. Built from the public source; no real sessions were available, so it is tested with a hand-made fixture (#21).

## [0.3.0] - 2026-12-21

### Added
- `agentlapse export --webp`: a looping animated WebP (needs ffmpeg's `libwebp_anim` encoder) (#14).
- `agentlapse stats --markdown`: a table of counts and active time, without paths, for PR descriptions (#13).
- `--idle-gap TIME` sets how long idle gaps are compressed in the viewer and the export (default `20m`) (#16).

### Changed
- npm description and keywords describe what agentlapse does in the words people search for.

## [0.2.1] - 2026-12-14

### Fixed
- Nested subagents (a Codex agent spawned by another subagent) crashed the timeline builder when the child acted before its parent. Ids are now assigned parents-first, and unresolvable parent links fall back to top-level agents.

## [0.2.0] - 2026-12-14

### Added
- Codex subagent sessions are linked to their parent session (`session_meta` `source.subagent.thread_spawn.parent_thread_id`, or a top-level `parent_thread_id`), with the agent role as the subagent type. Custom roles are hidden in hashed mode. Tool calls that a child or forked session inherits from its parent are counted once.
- Codex: `apply_patch` sent as a function call (`{input}`) and `local_shell_call` items are read.
- `agentlapse export` prints a ready-to-paste Markdown and HTML snippet for the GIF it wrote (to stderr; `-q` hides it). `agentlapse view` points to it.
- The end card lists the three busiest agents. Thanks @flaviomartil (#5, #7).
- Scan cache for fast repeat runs: one small file per repo in the OS cache dir, holding byte offsets only (no paths, ids or content). `--no-cache` skips it; `AGENTLAPSE_CACHE_DIR` moves it.
- `scripts/bench.mjs` (`npm run bench`) benchmarks the log scan on a synthetic log tree.

### Changed
- Much faster log scans. Transcripts are read in large chunks with only the matching lines decoded, several files at a time. A 30-day scan of 15 GB of real Claude Code logs went from 32 s to about 8 s, and to about 0.5 s on a repeat run with the scan cache.
- `--since` later than `--until` is now an error with an example, instead of an empty timeline.

### Fixed
- Codex `apply_patch` with CRLF line endings was ignored.
- Codex `apply_patch` `*** Move to:` now records a delete of the old path and a create of the new one, instead of an edit of the new path only.
- Claude Code `NotebookEdit` now counts added lines for `insert` and `replace`.
- Browser detection tests now pass on Linux and Windows. Thanks @flaviomartil (#4, #6).

## [0.1.0] - 2026-12-12

First release.

### Added
- Readers for Claude Code session transcripts (including subagents and worktrees), Codex CLI sessions and git history, normalized into one privacy-safe Timeline (schema v1, with a JSON Schema).
- `agentlapse view`: a single offline HTML timelapse with a radial file tree, agent orbs and subagent trails, commit rings, a HUD, scrubbing with an activity histogram, zoom/pan, file history on click, and dark/light themes.
- `agentlapse export`: deterministic MP4 (H.264), WebM, README-sized GIF (palette per clip, automatic size budget) and PNG poster, plus a 1080x1920 vertical cut. Rendered with the system's headless Chrome and ffmpeg; no runtime npm dependencies. Title and end cards with stats. Flags: `--gif --mp4 --webm --poster --vertical --size --duration --fps --theme --title --no-cards --gif-max-mb`.
- `agentlapse stats` (text or `--json`) and `agentlapse demo` (bundled synthetic repo).
- Privacy by default: hashed paths in everything agentlapse writes, no prompt or response text, opaque agent ids, `Human n` for git authors.

[0.3.0]: https://github.com/farisbasha/agentlapse/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/farisbasha/agentlapse/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/farisbasha/agentlapse/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/farisbasha/agentlapse/releases/tag/v0.1.0
