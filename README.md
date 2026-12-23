<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img alt="agentlapse" src=".github/assets/logo-light.svg" height="64">
  </picture>
</p>

<p align="center"><b>Watch your agents build your repo.</b></p>

<p align="center">
  One command turns your local coding-agent sessions (Claude Code, Codex, Gemini CLI) and git history into a gource-style timelapse: a living file tree where every agent and subagent is an orb that lights up the files it reads, edits and creates. Scrub it in your browser, or export an MP4 or GIF to share.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agentlapse"><img alt="npm" src="https://img.shields.io/npm/v/agentlapse?color=8C7BFF&label=npm"></a>
  <a href="https://github.com/farisbasha/agentlapse/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/farisbasha/agentlapse/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D20-47D1FF">
  <img alt="runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-0-34D399">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-FFB13D"></a>
</p>

<p align="center">
  <img alt="agentlapse timelapse of a demo repo: four agent sessions and their subagents build an app over 8 days, compressed to seconds" src=".github/assets/demo-hero.gif" width="800">
</p>
<p align="center"><sub>Synthetic demo data (<code>--demo</code>). 4 agent sessions, 20 subagents, 263 files: 8 days of work in a 15-second GIF.</sub></p>

## Quick start

Run it inside any repo your agents have worked on:

```sh
npx agentlapse --open           # writes agentlapse.html and opens it: scrub, zoom, click files
npx agentlapse export --gif     # a README-sized GIF (needs ffmpeg + Chrome)
```

No agent logs on this machine? `npx agentlapse demo --open` plays the bundled synthetic repo.

Requirements: Node 20+. The HTML view needs nothing else. Video, GIF and WebP export also need [ffmpeg](https://ffmpeg.org/download.html) and a Chrome-family browser (Chrome, Chromium, Edge or Brave) that is already installed. Animated WebP requires the `libwebp_anim` encoder. Nothing is downloaded.

## What you see

- **The tree** is your repo as a radial tree: folders are branches, and files are dots coloured by language. A file flashes blue when it's read, amber when it's edited, green when it's created and red when it's deleted.
- **Orbs** are agents. Each session is a bright orb, and each subagent splits off as a smaller one, travelling to the files it touches and leaving a trail.
- **Rings** spread out when a git commit lands on a file.
- **The HUD** shows the clock, which agents are live, files touched, edits and lines changed. Long idle gaps (nights, weekends) are compressed so the video never stalls.

## What it reads

Everything is read locally, from files that are already on your machine.

| Source | Where | What agentlapse takes |
|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl`, including subagent transcripts | Tool calls on files (`Read`, `Edit`, `Write`, `Grep`/`Glob` with a path, `rm` in `Bash`), their timestamps, the session/subagent they belong to, and `+`/`-` line counts |
| Codex CLI | `~/.codex/sessions/**/rollout-*.jsonl` | Shell commands as events, files it read, and `apply_patch` adds/edits/deletes with line counts |
| Gemini CLI | `~/.gemini/tmp/<project>/chats/session-*.jsonl` (older versions: `.json`), plus subagent sessions in `chats/<session>/` | Tool calls on files (`read_file`, `write_file`, `replace`, `read_many_files` with plain paths, `rm` in `run_shell_command`), their timestamps, and `+`/`-` line counts. Honors `GEMINI_CLI_HOME` |
| git | the repo you run it in | One event per file per commit, with line counts and A/M/D status. Authors become "Human 1, 2, …" |

Only events whose files are inside the current repo are kept. Claude Code worktrees under `.claude/worktrees/` are folded back into the repo.

Honest status: the Claude Code reader and the Codex shell/read parsing are checked against real logs. The Gemini CLI reader follows the storage format in Gemini CLI's public source (checked up to v0.74.1) and is tested with a hand-made fixture only; the supported versions are listed in [DESIGN.md](DESIGN.md#gemini-cli-from-source-not-yet-checked-against-real-logs). `MultiEdit`, `NotebookEdit`, Codex `apply_patch` and Codex subagent sessions (linked to their parent through `parent_thread_id`) follow the documented formats and the Codex source. They are tested with hand-made fixtures, because no real samples were available. If something looks off with your logs, please [open an issue](https://github.com/farisbasha/agentlapse/issues/new/choose) with the shape (never the content) of the lines involved.

## Privacy

agentlapse is built so that its output is safe to post.

- **Local only.** No network calls, no telemetry, no account. The HTML file works offline and has no CDN links.
- **No prompt text, ever.** Prompts, model responses, file contents, shell command text, commit messages, emails and branch names are never stored in the timeline. The readers parse edits in memory only to count `+`/`-` lines, then drop the text.
- **Hashed paths by default.** Every file and folder name in what agentlapse writes (HTML, video, GIF, JSON) is replaced with a pronounceable pseudonym. The extension is kept so languages keep their colours. The salt is random per run, so names can't be reversed with a dictionary. Pass `--real-paths` only for files you keep to yourself.
- **Opaque agent ids.** Real session ids never appear. Agents are renumbered `Claude 1`, `Codex 2`, `Gemini 3`, and so on, and git authors become `Human 1`.
- **Scan cache, offsets only.** To make repeat runs fast, agentlapse keeps one small file per repo in your OS cache dir (`~/Library/Caches/agentlapse`, `~/.cache/agentlapse` or `%LOCALAPPDATA%\agentlapse\Cache`). It holds file sizes, timestamps and byte offsets, never paths, ids or log content. Delete it any time, or pass `--no-cache`.
- **Your logs, your repo.** agentlapse only reads your own local logs. The launch GIF above is synthetic.

## Examples

```sh
# The last week of this repo, as an HTML timelapse
npx agentlapse --since 7d --open

# A 15-second GIF for your README (under 8 MB, 800 px wide).
# It prints the Markdown/HTML snippet to paste, e.g. ![agentlapse timelapse](docs/timelapse.gif)
npx agentlapse export --gif --duration 15 --out docs/timelapse.gif

# A looping WebP of the synthetic demo
npx agentlapse export --demo --webp --size 720p --duration 10 --out docs/demo.webp

# Last week only, ending yesterday
npx agentlapse --since 7d --until 1d --open

# 1080p MP4 plus a 1080x1920 vertical cut for X / Shorts / Reels
npx agentlapse export --mp4 --vertical --title "Building v2 with 4 agents"

# Light theme, 60 fps, 1440p, no title/end cards
npx agentlapse export --theme light --fps 60 --size 1440p --no-cards

# Only Claude Code sessions, plus a summary in the terminal
npx agentlapse stats --agents claude

# Preview a PR table with synthetic data
npx agentlapse stats --demo --markdown

# Save the normalized timeline (hashed) and render it later, elsewhere
npx agentlapse view --save-json timeline.json
npx agentlapse export --from-json timeline.json --gif
```

## CLI reference

```
agentlapse [view|export|stats|demo] [options]
```

| Command | What it does |
|---|---|
| `view` (default) | Writes a self-contained, scrubbable HTML timelapse (`agentlapse.html`) |
| `export` | Renders video: MP4 (H.264), WebM, GIF and a PNG poster |
| `stats` | Prints activity, line counts and the busiest files. Use `--json` for JSON or `--markdown` for a table of counts and active time without paths. |
| `demo` | Same as `view --demo`: the bundled synthetic repo |

Reading and privacy:

| Option | |
|---|---|
| `--repo DIR` | Repo to visualize (default: the current directory) |
| `--idle-gap TIME` | Compress long idle gaps in the viewer and export (default `20m`) |
| `--since WHEN`, `--until WHEN` | ISO date or relative to now: `30m`, `12h`, `7d`, `2w` |
| `--agents LIST` | Sources to read: `claude,codex,gemini,git` (default: all) |
| `--hash-paths` / `--real-paths` | Pseudonymous paths (default) or real ones |
| `--all-projects` | Scan every Claude Code project dir, for repos edited from sessions started elsewhere |
| `--demo` | Use the synthetic dataset |
| `--no-cache` | Don't use or update the scan cache (see Privacy) |
| `--from-json FILE`, `--save-json FILE` | Load or save the normalized Timeline |
| `--title TEXT`, `--theme dark\|light` | HUD and title-card text, colour theme |
| `--out FILE`, `--open`, `-q` | Output path, open when done, quieter output |

Export:

| Option | Default | |
|---|---|---|
| `--gif`, `--mp4`, `--webm`, `--webp`, `--poster` | MP4 + poster | Pick one or more outputs. WebP loops indefinitely. |
| `--vertical` | off | Also render a 1080x1920 MP4 |
| `--size SIZE` | `1080p` | `480p`, `720p`, `1080p`, `1440p`, `4k`, `vertical`, `square` or `WxH` |
| `--duration SEC` | `30` | Video length, title and end cards included |
| `--fps N` | `30` (GIF-only: `15`) | Frames per second |
| `--no-cards` | cards on | Skip the title and end cards |
| `--gif-max-mb N` | `8` | GIF budget. agentlapse lowers frame rate, colours, then width until it fits |

You can also pass a comma-separated list such as `--format webp,png` for an animated WebP and a still poster. The GIF size budget applies only to GIFs.

Exports are deterministic: the same timeline and options give byte-identical files on the same machine.

Environment: `AGENTLAPSE_CHROME` (browser binary), `AGENTLAPSE_FFMPEG` (ffmpeg binary), `AGENTLAPSE_TMP` (where frames are staged), `AGENTLAPSE_CACHE_DIR` (scan cache location).

## FAQ

**How is this different from gource?**
gource visualizes commits. agentlapse visualizes what happened *between* commits: every read, edit and new file by each agent and subagent, and who did it. Git commits are layered on top. It's also `npx`-only, and writes a shareable HTML file or video.

**Does it upload anything or call an API?**
No. It reads local files and writes local files. The export step runs your own ffmpeg and a headless copy of your own browser on a local file.

**Can someone recover my file names from an exported GIF?**
Not with the default `--hash-paths`: names are replaced with salted pseudonyms that change on every run. Directory *shape* and file extensions are visible, since that's the picture.

**My repo shows no agents.**
Run it inside the repo the agent worked in. If your sessions were started from another directory (for example `~`), try `--all-projects`. agentlapse only counts events on files inside the repo.

**Export says ffmpeg or Chrome is missing.**
Install ffmpeg (`brew install ffmpeg`, `sudo apt install ffmpeg`, `winget install Gyan.FFmpeg`) and any Chrome-family browser, or point at them with `AGENTLAPSE_FFMPEG` / `AGENTLAPSE_CHROME`. `agentlapse view` works without either.

**Cursor, Aider, Gemini CLI, …?**
Not yet. Readers are small and self-contained (see `src/readers/`), and each one only has to emit the [Timeline](src/timeline/schema.ts) shape. Contributions are welcome.

## How it works

Readers normalize each source into one privacy-safe [Timeline](src/timeline/schema.ts) (events, agents, files, stats). The viewer is a single offline HTML file whose frame is a pure function of the playback position. The exporter drives that same viewer in headless Chrome over the DevTools pipe, captures each frame, and encodes with ffmpeg. There are no runtime npm dependencies. See [DESIGN.md](DESIGN.md) for details.

## Contributing

Bug reports, reader improvements and new readers are very welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), and [GOOD-FIRST-ISSUES.md](GOOD-FIRST-ISSUES.md) for some starting points. Please never attach real session logs to an issue. Describe the shape of the lines instead, or build a synthetic fixture.

## License

[MIT](LICENSE)

agentlapse is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Anthropic, OpenAI or Google. Claude Code, Codex and Gemini CLI are trademarks of their respective owners and are named only to describe which log formats agentlapse can read.
