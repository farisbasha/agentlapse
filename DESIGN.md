# agentlapse design

"Watch your agents build your repo." agentlapse reads local coding-agent session logs and git history, normalizes them into one privacy-safe **Timeline**, and plays it back as a gource-style timelapse: a radial file tree where every agent is an orb that lights up the files it reads, edits and creates.

## Pipeline

```
readers (claude | codex | gemini | git | demo)  ->  RawEvent[]  ->  buildTimeline()  ->  Timeline (JSON)
                                                              |  privacy: hash paths, drop ids
                                   +--------------------------+---------------------------+
                                   v                          v                           v
                        agentlapse view (HTML)      agentlapse export (video)     agentlapse stats
                        src/view/                   src/render/ (renderer lane)    src/stats.ts
```

- `src/timeline/schema.ts` is the contract. `assertTimeline()` validates it, and `TIMELINE_JSON_SCHEMA` documents it.
- Readers only emit what the schema allows. Prompt text, model output, file contents, shell command text, commit messages, emails, branch names and real session ids are never stored. The readers do parse tool inputs and results in memory to count `+`/`-` diff lines, then throw the text away.

## Data model (schema v1)

| Entity | Fields |
|---|---|
| `TimelineEvent` | `t` (epoch ms), `agent`, `kind` (`read`, `edit`, `create`, `delete`, `bash`, `commit`), `path?`, `add?`, `del?`, `commit?`, `change?` (`A`/`M`/`D`) |
| `Agent` | `id` (opaque, e.g. `claude-1.2`), `source` (`claude`, `codex`, `gemini`, `git`, `demo`), `role` (`session`, `subagent`, `human`), `label`, `parent?`, `type?`, `color`, `first`, `last`, `events` |
| `FileEntry` | `path`, `ext`, `first`, `created?`, `deleted?`, `touches` |
| `TimelineMeta` | `schema: 1`, `generator`, `repo`, `start`, `end`, `sources`, `privacy.hashedPaths`, `demo` |
| `TimelineStats` | counts, `byKind`, `linesAdded`, `linesDeleted`, `durationMs`, `activeMs` |

Every path is repo-relative POSIX. A `commit` event is emitted once per file per commit, and the files of one commit share a `commit` id.

## Privacy

- `--hash-paths` is **on by default** for everything agentlapse writes (the HTML view, video and JSON). Each path segment is replaced with a pronounceable pseudonym derived from HMAC-SHA256 with a random per-run salt. The extension stays, so language colours still work. Because the salt changes, the same file gets a different name on every run, and pseudonyms can't be reversed with a dictionary of common names such as `src`.
- `--real-paths` turns hashing off. Use it only for files you keep to yourself.
- Git authors become `Human 1..n`, with no names or emails. Agent ids are renumbered, so real session ids are never exposed.
- When JSON is inlined into HTML, `<` is escaped as `<`.

## Readers

### Claude Code: verified against real transcripts (structure only)
- Location: `~/.claude/projects/<encoded-cwd>/<session>.jsonl`, plus `<session>/subagents/agent-<id>.jsonl` with a sibling `agent-<id>.meta.json` (`agentType`, `toolUseId`, `spawnDepth`). It is walked recursively.
- Lines: `{type: user|assistant|..., timestamp (ISO), sessionId, cwd, isSidechain, agentId?, message: {content: [...]}, toolUseResult?}`.
- `assistant` lines carry `tool_use {id, name, input}`. The matching `user` line carries `tool_result {tool_use_id, is_error}` and `toolUseResult`.
- Tool mapping:
  - `Read {file_path}` maps to `read`.
  - `Edit {file_path}` maps to `edit`, with +/- counted from `toolUseResult.structuredPatch[].lines` prefixes. If there is no result, the counts fall back to the `old_string`/`new_string` line counts.
  - `Write {file_path}` maps to `create` or `edit`, using `toolUseResult.type` (`create`/`update`).
  - `Bash {command}` maps to `bash`, or to `delete` for `rm`/`git rm` targets inside the repo.
  - `MultiEdit {file_path, edits[]}` maps to `edit`. Its +/- counts come from the result's `structuredPatch`, falling back to the summed `old_string`/`new_string` line counts.
  - `NotebookEdit {notebook_path, new_source, edit_mode}` maps to `edit`. For `insert` and `replace`, `+` is the `new_source` line count. The old cell is not in the input, so there is no `-` count.
  - No local samples of `MultiEdit` or `NotebookEdit` exist. Both are tested against hand-made fixtures built from the documented tool inputs (`test/formats.test.ts`).
  - `Grep`/`Glob` with a file `path` map to `read`.
- Errored tool results (`is_error`) are dropped.
- Agents:
  - Each main session file is one `session` agent.
  - Each subagent file is one `subagent` agent, with `parent` set to the session and `type` taken from `meta.json`.
- Repo matching:
  - An event belongs to the repo when its absolute file path (after realpath) is under the repo root.
  - Paths under `<repo>/.claude/worktrees/<name>/` are folded back to the repo.
  - `bash` events count when the line's `cwd` is inside the repo, or when the command mentions the repo root. The check is a substring match only, and the command text is never stored.
- Discovery:
  - By default, the reader scans the project dirs for the repo itself, its ancestors, its descendants (subdirs and worktrees) and the home directory, since a session started in `~` often edits repos elsewhere. `--all-projects` scans every dir.
  - A subagent whose parent session never touched the repo is promoted to a top-level agent, and it keeps its `type`.
  - Files modified before the repo's first commit (or before `--since`) are skipped.
  - Each line is only `JSON.parse`d if it contains the repo root string (or a `"tool_result"` while a tool use is pending) and a `"tool_use"`/`"tool_result"`. This cheap prefilter matters because logs can be many GB.
- Scanning (`src/readers/linescan.ts`): files are read in 1 MB chunks and searched with `Buffer.indexOf`; only lines that hit a needle are decoded. Up to 4 files are read at once. Each file is parsed on its own (tool ids kept), then the files are merged in a fixed order (main sessions first), so the cross-file dedupe of copied tool uses is deterministic. A 30-day scan of 15 GB of real logs went from 32 s to about 8 s (disk-bound); `scripts/bench.mjs` measures it on a synthetic tree.
- Scan cache (`src/readers/scan-cache.ts`): per repo, one JSON file in the OS cache dir (`~/Library/Caches/agentlapse`, `$XDG_CACHE_HOME/agentlapse` or `~/.cache/agentlapse`, `%LOCALAPPDATA%\agentlapse\Cache`; override with `AGENTLAPSE_CACHE_DIR`). For each transcript (keyed by a hash of its path) it stores size, mtime, the offset of the last complete line scanned, a hash of the 4 KB before it, and the `[offset, length]` of every line that was parsed. Nothing else: no paths, ids or content. An unchanged file re-reads just those lines. A file that only grew (larger, same tail hash) replays them and scans the new bytes. Anything else is rescanned. The CLI uses it unless `--no-cache`; the library API only when `cacheDir` is passed. A warm 30-day scan takes about 0.5 s.

### Codex CLI: verified (structure only), partial
- Location: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`. Lines are `{timestamp, type, payload}`.
- `session_meta.payload.cwd` and `turn_context.payload.cwd` give the working directory.
- `response_item/function_call {name: "exec_command", arguments: "{cmd, workdir}"}` maps to `bash`.
- `event_msg/exec_command_end.parsed_cmd[] {type: read|list_files|search, path}` maps to `read`.
- `apply_patch` maps to `create`/`edit`/`delete` with +/- counts. It is parsed from four places: a `custom_tool_call` input (the current freeform tool), a `function_call` named `apply_patch` with `{input}`, a `shell` command array `["apply_patch", patch]`, and an `exec_command` heredoc.
  - Parsing follows upstream's grammar (`codex-rs/core/assets/tools/apply_patch.lark`): `*** Add/Update/Delete File:`, `@@` context, `*** End of File`, `*** Environment ID:`, and CRLF line endings.
  - `*** Move to:` becomes a `delete` of the old path plus a `create` of the new one.
  - None of the local sessions contain `apply_patch`, so it is tested against hand-made fixtures.
- `local_shell_call {action: {command[], working_directory}}` is handled like `exec_command`.
- Subagents: implemented from upstream `SessionMeta`/`SessionSource` (`codex-rs/protocol/src/protocol.rs`). No local sample exists.
  - A spawned agent's `session_meta.payload.source` is `{subagent: {thread_spawn: {parent_thread_id, depth, agent_role, agent_nickname}}}`, or `{subagent: "review" | "compact" | "memory_consolidation"}`, or `{subagent: {other}}`. Newer versions also have a top-level `parent_thread_id` and `agent_role`.
  - The agent links to `parent_thread_id`, which is the parent's `session_meta.payload.id`. Its `type` is `agent_role`, a built-in when it is `default`, `explorer`, `worker` or one of the subagent kinds. Other roles are custom and are hidden in hashed mode. `agent_nickname` is never read.
  - A subagent whose parent never touched the repo is promoted to a top-level agent.
  - Child and forked rollouts may start with history inherited from the parent. So files are read oldest first, and tool calls are deduped by `call_id` across files.

### Gemini CLI: from source, not yet checked against real logs
Sources: `google-gemini/gemini-cli` at commit `2c4e541ce7e0b0b01800f46a6c64c35a4c316979` (main, 2026-12-22, after release v0.74.1), plus spot checks of release tags. Files: `packages/core/src/services/chatRecordingService.ts` and `chatRecordingTypes.ts` (record shapes, file names, JSONL appends), `packages/core/src/config/storage.ts` and `projectRegistry.ts` (directories, project identifier), `packages/core/src/utils/paths.ts` (`getProjectHash`, `GEMINI_CLI_HOME`), `packages/core/src/tools/definitions/base-declarations.ts` (tool names and parameter names). No real session was used; the fixture in `test/fixtures/gemini` is hand-made.
- Location: `<gemini>/tmp/<project>/chats/`, where `<gemini>` is `$GEMINI_CLI_HOME/.gemini` or `~/.gemini`. (`docs/cli/session-management.md` still says `<project_hash>`; the code below is what runs. Under macOS Seatbelt the runtime dir moves to `~/.cache/.gemini`; not read.)
  - `<project>` is `sha256(projectRoot)` in hex up to v0.28. From v0.30 it is a short slug (the folder name, lowercased and dashed, with `-1`, `-2` on collisions) registered in `<gemini>/projects.json`, and the dir holds a `.project_root` file with the absolute path. Old hash dirs are migrated to the slug. Every record's `projectHash` is still `sha256(projectRoot)`. The project root is the directory Gemini was started in, not the git toplevel.
  - agentlapse matches a dir when its `.project_root` is the repo, inside it, or above it (a session started in `~` can edit a repo below), or when the dir name or the records' `projectHash` equals the sha256 of the repo or one of its ancestors. `--all-projects` takes every dir.
- Files: `session-<YYYY-MM-DDTHH-MM>-<first 8 of sessionId>.jsonl` (v0.33 and later) or `.json` (up to v0.32, one `ConversationRecord`; also read when a leftover next to its migrated `.jsonl`). Subagent sessions are `chats/<parentSessionId>/<sessionId>.jsonl` with `kind: "subagent"` and `subagentMetadata {agentName, parentSessionId}`.
- JSONL lines: a metadata record `{sessionId, projectHash, startTime, lastUpdated, kind?}`, message records `{id, timestamp, type: user|gemini|info|error|warning, content, toolCalls?}`, and `{$set}`, `{$patch}` and `{$rewindTo}` updates. A message written again with the same `id` replaces the earlier one, so tool calls are keyed by `toolCalls[].id` and the last record wins. `$rewindTo` is ignored: the edits already happened.
- Tool calls are `toolCalls[] {id, name, args, status, timestamp}` in `gemini` messages. Calls with `status` `error` or `cancelled` are dropped. Mapping:
  - `read_file {file_path}` (`absolute_path` up to v0.13) is `read`.
  - `write_file {file_path, content}` is `create` (+ lines). Like Claude's `Write`, an overwrite is also `create`; the timeline builder turns a create of a known file into an edit.
  - `replace {file_path, old_string, new_string}` is `edit` with `+`/`-` line counts; an empty `old_string` is a `create`.
  - `read_many_files {include}` gives a `read` for each entry that is a plain file path (globs are skipped).
  - `run_shell_command {command, dir_path?}` gives `delete` for simple `rm`/`git rm` targets, otherwise `bash` when it runs inside the repo or names its root. `dir_path` is relative to the project root.
  - `glob`, `grep_search`, `list_directory`, `web_*`, MCP tools and the rest carry no single file, so they are ignored.
- Subagents link to the parent through `subagentMetadata.parentSessionId`. `agentName` is the type; `codebase_investigator`, `cli_help` and `generalist` are built in, other names are custom and hidden in hashed mode. A parent that never touched the repo is added as an empty session.
- Never read: `content`, `displayContent`, `thoughts`, `result`, `resultDisplay`, `summary`, `memoryScratchpad`, `subagentMetadata.objective`. User lines are skipped before parsing.
- Timestamps are ISO strings (`toolCalls[].timestamp`, else the message's). Event times come from there, not from file mtimes.
- Versions: `.json` sessions in hash dirs were read in the source at v0.8.0 to v0.28.0, slug dirs appear at v0.30.0, and `.jsonl` at v0.33.0 (not in v0.32.0); the layout above is the current main. Tags were compared only at the points named, and releases before v0.8.0 were not looked at. The `.json` parser expects the same record shape as the JSONL metadata and messages (`messages[]` inside one object).

### git
- `git log --reverse --no-renames --numstat --summary --format=...` gives one `commit` event per file, with `add`/`del` and `change` (A/M/D).
- Author time is used.
- Authors map to `human` agents. A commit with a `Co-authored-by:` trailer naming a known agent is still attributed to the human author. A later version may link it to the agent.

### demo
`--demo` builds a seeded, deterministic synthetic dataset for a fictional repo ("orbit-notes"). It has 4 parallel sessions plus subagents, about 300 files and 9 days of activity, sized for the launch GIF.

## Viewer (`agentlapse view`)

`agentlapse view` writes one self-contained HTML file: inline JS and CSS, a 2D canvas, no CDN and no network.

- **Layout:** a deterministic radial tree. Each subtree gets a wedge proportional to weight^0.8, its radius grows with depth, and files sit in a sunflower spiral around their directory. The camera fits the smoothed bounding box of the files visible so far. The layout is computed once from the final tree, and nodes fade in at `first` and fade out at `deleted`, so positions are stable while scrubbing.
- **Scene:** scene state is a pure function of the playback position. Idle gaps longer than 20 minutes are compressed to a fixed beat. An agent orb is placed by interpolating between its consecutive file events, and its trail is sampled from earlier positions. File heat decays from recent events: read is blue, edit amber, create green, delete red. A commit sends a ring out from each file it touches.
- **Controls:** play/pause, scrub with an activity histogram, speed (0.5x to 8x), zoom/pan, click a file to see its history, dark/light theme, and a legend plus stats.

### Renderer contract (for `src/render/`)
- The viewer exposes `window.agentlapse`:
  - `seek(progress)`: draws the frame at `progress` (0..1 of compressed playback) synchronously.
  - `setSize(w, h)`, `setTheme('dark' | 'light')`, `setChrome(false)` (hides the controls and keeps the HUD), `duration()`.
  - `ready`: a Promise.
- URL hash options: `#t=0.42&paused&chrome=0&theme=light&speed=2`. They are also re-applied on `hashchange`, so a link can point at a moment.
- `project(path)` returns a file's screen position in the last frame, and `state()` returns progress, playing, speed, zoom, theme and the selected file.
- The HUD clock uses the viewer's local time zone and locale. Golden-frame tests need a fixed `TZ` and `LANG`.
- A headless browser can drive frames deterministically with `buildViewerHtml(timeline, { theme, title, durationSec, chrome, autoplay })` from `src/view/build.ts`.
- Playback is compressed. Event gaps longer than 20 minutes become 90 seconds of virtual time, and 1x playback lasts 30 to 150 seconds, depending on the event count.

## CLI

```
agentlapse [view|export|stats|demo] [--repo DIR] [--since DATE] [--until DATE]
           [--agents claude,codex,gemini,git] [--hash-paths|--real-paths] [--out FILE]
           [--open] [--theme dark|light] [--json] [--all-projects]
```

- `npx agentlapse` with no command runs `view` for the current repo, or the demo if no logs are found.
- `export` validates the Timeline and calls `render()` from `src/render/index.ts`.
- `stats --json` prints the Timeline stats. `--save-json FILE` writes the normalized Timeline JSON, and `--from-json FILE` uses one instead of reading logs.

## Dependencies
- Runtime: **none**. It uses only Node built-ins (`node:util` parseArgs, `node:crypto`, `node:readline`, `node:child_process`).
- Dev:
  - `typescript` and `@types/node` for the build and typecheck.
  - `@biomejs/biome` for lint and format. It is a single binary with no plugin tree.
- Tests run on `node:test`.
