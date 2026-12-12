# Security policy

agentlapse reads private local files (coding-agent session logs), so privacy bugs are treated as security bugs.

## What counts

- Anything that makes a Timeline, HTML view, video, GIF or JSON export contain data it promises not to: prompt or response text, file contents, shell command text, commit messages, emails, branch names, absolute paths, real session ids, or real file names while `--hash-paths` (the default) is on.
- Script injection through crafted log lines or file names into the generated HTML.
- Any network access. agentlapse should never make one.

## Reporting

Please report privately through [GitHub private vulnerability reporting](https://github.com/farisbasha/agentlapse/security/advisories/new) rather than a public issue. Include the agentlapse version and a **synthetic** reproduction. Never send real session logs.

You can expect an acknowledgement within a few days. Fixes for confirmed issues ship as a patch release with a note in the changelog.

## Supported versions

Only the latest release receives fixes.
