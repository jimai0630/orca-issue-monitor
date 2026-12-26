# orca-issue-monitor

![Issue Monitor for Orca cover (synthetic preview)](assets/cover.png)

[简体中文说明 (README.zh-CN.md)](README.zh-CN.md) · [Setup & Troubleshooting](docs/setup-and-troubleshooting.md) · [Privacy & Permissions](docs/privacy-and-permissions.md) · [Changelog](CHANGELOG.md)

An Orca sidebar & status bar plugin for tracking GitHub issues across worktrees and live AI agents—from initial analysis and multi-round review to local PR readiness and CI delivery.

---

## Key Capabilities (`v0.4.0` development version)

- **Zero-credential local preview (default)**: Groups Orca worktrees and live agents by canonical `(provider, host, owner/repo, issueNumber)` so equally numbered issues in different repositories or GitHub Enterprise hosts never collide.
- **Agent turns and issue status** are tracked separately. Running, Waiting, Completed, Failed, Idle and Expired describe a session. Completed and Failed require an explicit result for the current turn. A bare `done` stays Idle.
- **Issue filters** show All, Attn, Active, Merge and Done. Open Filters for To do. Each GitHub site, repository and issue number counts once across hosts. Current GitHub closure takes priority while the agent row keeps its own activity. Worktree PRs and GitHub closing links are labeled separately. Merge requires explicit approval, clean mergeability and successful checks on the PR head. Expired, unavailable and disabled sources are identified separately.
- **Project worktrees** appear alongside issues. Open a project with only idle worktrees to see them directly. In mixed projects, use the branch button beside the project name to toggle the remaining worktrees. Active includes running unlinked worktrees with a separate count. Host and project filters apply to both. Paired worktrees stay read-only.
- **Host filter** uses local Orca data by default. This development build can also read worktree links and agent metadata from a single pinned pairing during refresh. Selecting a host only filters the snapshot. Remote entries are read-only. Missing coverage does not establish that a device is offline. See [privacy and permissions](docs/privacy-and-permissions.md).
- **Safe click-to-jump navigation**: Re-resolves live workspaces, terminals, and sessions on click, prompts when multiple live destinations match, refuses to focus a replacement agent on a reused pane, and **never** requests `terminal:send` or `agent:launch`.
- **Opt-in versioned workflow progress (`v0.2.0`)**: Disabled by default. Reads a user-selected bounded local `.jsonl`/`.ndjson`/`.json` feed (`schemaVersion: 1`) with traversal/symlink/size guards, secret redaction, stage history (`analysis` → `finalization`), review rounds, 4 distinct pause types (`decision`, `agent-prompt`, `workflow-blockage`, `uncertain-handoff`), and strict **local PR readiness** derivation. Never accepts approvals from the panel.
- **Opt-in read-only GitHub PR & CI reconciliation (`v0.3.0`)**: Disabled by default. Batches read-only `gh api graphql` queries by execution host, GitHub site and repository, distinguishes draft/open/closed-unmerged/merged PRs and pending/failing CI, surfaces ambiguous matches without guessing, and never lets a merged PR hide a remaining local workflow blocker.
- **Bilingual & theme-aware**: Full English (`en`) and Simplified Chinese (`zh-CN`) UI with instant toggle, keyboard-accessible Orca components, and light/dark theme support.

---

## Agent controls

While the plugin is running, it refreshes enabled sources every 30 seconds. A red exclamation mark on the refresh icon indicates a failed or incomplete sync. Click it to retry immediately. A successful sync clears the warning.

Use `#42` for an exact Issue number and `PR #107` for a linked pull request. Search for `is:stale` to inspect history or `is:waiting` for waiting and blocked sessions. **Matching sessions only** narrows text results to the matching rows. Long lists have page controls. Matching sessions are highlighted inside temporarily expanded groups. Clearing the search restores your usual view. Agent rows pair provider names with [icons from Orca](assets/agents/NOTICE.md) and fall back to native category icons when an image is missing. Select a live session or its crosshair to verify and open it in one step. **Details** shows the original name and worktree without switching terminals.

**Clicking the trash icon on an idle local agent closes its dedicated terminal immediately after verification.** There is no confirmation or undo. This requires local CLI discovery and keeps conversation history, the worktree, branches and other sessions. A new turn can start in the short interval between verification and close. See [agent controls and limitations](docs/agent-controls.md).

On an expired local row, the trash icon clears only that monitor record. Undo restores the last cleared record if its key is free. Worktree removal remains disabled.

For a paired host, open an agent under its Issue to compare the Orca session ID locally. If Orca has yet to report the ID, details can show the terminal's tab position as a search aid. Once the ID syncs, reopen details to check it. Remote terminals stay read-only.

## Screenshots (100% Synthetic Data)

| Dark Theme (English — Workflow Stages & PR Readiness) | Light Theme (简体中文 — Bilingual UI & Delivery Status) |
| --- | --- |
| ![Dark theme synthetic screenshot](assets/screenshot-workflow-dark.png) | ![Light theme Simplified Chinese synthetic screenshot](assets/screenshot-bilingual-light.png) |

---

## Quick Installation

### Requirements

- **Orca Desktop** `>= 1.4.259` (empirically verified on **Orca 1.4.319**, macOS)
- Local `orca` CLI on `PATH` (optional; falls back cleanly to Orca Host API if absent or disabled)
- Local `gh` CLI authenticated via `gh auth login` (only if you opt into `enableGitHubSync`)

### Option 1: Install from Git (after `v0.3.0` tag is published)

```sh
orca plugin install https://github.com/jimai0630/orca-issue-monitor#v0.3.0
```

### Option 2: Load a Local Checkout in Orca

```sh
git clone https://github.com/jimai0630/orca-issue-monitor.git
cd orca-issue-monitor
orca plugin validate . --json
orca plugin dev load .
```

Review Orca's approval prompt for the plugin's capabilities (`workspace:read`, `workspace:write`, `agent:read`, `storage:own`, `settings:own`) before approving, then open the **Issue Monitor** panel in Orca's right sidebar.

---

## Optional Integrations (Disabled by Default)

1. **Local Workflow Progress Feed** (`enableWorkflowFeed: false`):
   - See [Workflow Event Schema (v1)](docs/workflow-event-schema.md) and [Private Adapter Integration Guide](docs/private-adapter-guide.md).
   - Try the synthetic reference exporter:
     ```sh
     node examples/reference-exporter.mjs --mode ndjson --out /tmp/orca-issue-monitor-demo/feed.jsonl
     ```
2. **Read-Only GitHub PR & CI Reconciliation** (`enableGitHubSync: false`):
   - Authenticate `gh` (`gh auth login`), then enable **Reconcile GitHub Issue, PR & CI Status** in Issue Monitor settings.
   - Select the database icon in the header to see host coverage and GitHub checks. Choose **Manage** to change sync settings. Viewing status leaves sync unchanged. Each host uses its own gh login. Remote-only issues never go to local gh. This development build supports one explicitly [bound Parallels guest](docs/privacy-and-permissions.md). Other hosts without a verified transport show unavailable. Host filters do not change query scope. The panel distinguishes verified, unavailable and expired observations.

---

## Beta Limitations & Cross-Platform Status

- **macOS** is empirically verified on Orca 1.4.319 (63/63 automated tests + live desktop reload and screenshots).
- **Windows and Linux** are currently **untested on native OS hardware** (cross-platform code safeguards are in place; see [Validation & Cross-Platform Evidence Matrix](docs/validation-evidence-matrix.md)).
- The panel is strictly **read-only for workflow decisions**: approvals must always happen in the original conversation.
- Remote Orca hosts omitted from local CLI discovery remain marked `partial`/`stale` rather than dropped.

---

## Documentation

- [Setup & Troubleshooting (English)](docs/setup-and-troubleshooting.md) · [安装与故障排查（简体中文）](docs/setup-and-troubleshooting.zh-CN.md)
- [Privacy, Trust Model & Permissions](docs/privacy-and-permissions.md)
- [Validation & Cross-Platform Evidence Matrix](docs/validation-evidence-matrix.md)
- [Orca Discovery Matrix](docs/orca-discovery-matrix.md)
- [Workflow Event Schema (v1)](docs/workflow-event-schema.md) · [Private Adapter Guide](docs/private-adapter-guide.md)
- [Changelog](CHANGELOG.md) · [v0.3.0 Release Checklist](docs/release-checklist-v0.3.0.md)

## Local Verification Commands

```sh
orca plugin types . --json
tsc --noEmit
orca plugin validate . --json
orca plugin test .
orca plugin check . --json
orca plugin inspect . --json
```
