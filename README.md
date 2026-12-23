# orca-issue-monitor

An Orca sidebar plugin for tracking GitHub issues across worktrees and live AI agents, from initial analysis to pull request.

## Status (`v0.1.0` — Local preview)

Milestone `v0.1.0` delivers the local preview without requiring a custom bot or GitHub credentials:

- **Empirical Orca discovery matrix** ([docs/orca-discovery-matrix.md](docs/orca-discovery-matrix.md)): compares Orca Plugin Host API (`workspace.list`, `project.list`, `agents.list`, `agent.status.changed`, `terminal.list`, `terminal.focus`, `workspace.open`) with the read-only local Orca CLI (`orca worktree list --json`), documents minimum Orca version (`>=1.4.259`), edge cases, fallback mode, and least-privilege permissions.
- **Canonical issue grouping**: groups worktrees and agents by `(provider, host, owner/repo, issueNumber)` so equally numbered issues in different repositories or hosts never collide, preserves multi-worktree and multi-link associations, keeps unlinked/ambiguous workspaces inspectable, and preserves stale rows on truncated/incomplete snapshots without ever marking an issue complete.
- **Live activity & attention state machine**: distinguishes `blocked`, `waiting`, `working`, `idle`, and `unknown`, never treats a finished agent turn (`done`) as issue completion or PR readiness, deduplicates/orders per-session events, detects reused panes and missing `workspaceId`, and recovers across worker restarts.
- **Bilingual searchable sidebar & status bar**: English (`en`) and Simplified Chinese (`zh-CN`), attention-first ordering, project filtering, repository/number/title search, separated workflow stage vs. live activity, explicit text labels for color cues, collapsed completed rows, and unique-issue status bar count.
- **Safe click-to-jump navigation**: re-resolves live workspaces, terminals, and sessions on click, opens a destination chooser when multiple live targets match, refuses to focus a replacement agent on a reused pane, offers workspace/refresh fallbacks, and never requests `terminal:send` or `agent:launch`.

## Permissions & Worker Trust Model

`orca-issue-monitor` runs as an Orca `trusted-worker` plugin (`id: "issue-monitor"`) with least-privilege capabilities:

- `workspace:read` — list workspaces, projects, terminals, and subscribe to workspace events.
- `workspace:write` — call `terminal.focus` and `workspace.open` strictly on user click.
- `agent:read` — list live agents and subscribe to `agent.status.changed`.
- `storage:own` — cache sanitized snapshot metadata across worker restarts (never transcripts or secrets).
- `settings:own` — display language, CLI discovery toggle, optional CLI path, and unassigned section default.

No `terminal:send`, `terminal:read`, `agent:launch`, `secrets:own`, `history:read`, or network calls are used in `v0.1.0`.

## Local Development & Verification

```sh
orca plugin types . --json
tsc --noEmit
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```

## Roadmap

- **v0.1.0 — Local preview** (#1–#5): local discovery matrix, canonical issue grouping, live activity & reconnect accuracy, bilingual sidebar & status bar, safe click-to-jump navigation.
- **v0.2.0 — Workflow integration** (#6–#9): versioned opt-in workflow event schema, bounded local feed reader, stage history & pending decisions, local PR readiness.
- **v0.3.0 — Community beta** (#10–#12): opt-in read-only GitHub PR/CI reconciliation, privacy/cross-platform validation matrix, community release preparation.
