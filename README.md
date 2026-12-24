# orca-issue-monitor

![Issue Monitor for Orca cover (synthetic preview)](assets/cover.png)

[简体中文说明 (README.zh-CN.md)](README.zh-CN.md) · [Setup & Troubleshooting](docs/setup-and-troubleshooting.md) · [Privacy & Permissions](docs/privacy-and-permissions.md) · [Changelog](CHANGELOG.md)

An Orca sidebar & status bar plugin for tracking GitHub issues across worktrees and live AI agents—from initial analysis and multi-round review to local PR readiness and CI delivery.

---

## Key Capabilities (`v0.4.0` development version)

- **Zero-credential local preview (default)**: Groups Orca worktrees and live agents by canonical `(provider, host, owner/repo, issueNumber)` so equally numbered issues in different repositories or GitHub Enterprise hosts never collide.
- **Accurate live activity & attention state machine**: Separates `blocked`, `waiting`, `working`, `idle`, and `unknown`, never treats a finished agent turn (`done`) as issue completion or PR readiness, detects reused panes, and recovers stale cache across worker restarts.
- **Safe click-to-jump navigation**: Re-resolves live workspaces, terminals, and sessions on click, prompts when multiple live destinations match, refuses to focus a replacement agent on a reused pane, and **never** requests `terminal:send` or `agent:launch`.
- **Opt-in versioned workflow progress (`v0.2.0`)**: Disabled by default. Reads a user-selected bounded local `.jsonl`/`.ndjson`/`.json` feed (`schemaVersion: 1`) with traversal/symlink/size guards, secret redaction, stage history (`analysis` → `finalization`), review rounds, 4 distinct pause types (`decision`, `agent-prompt`, `workflow-blockage`, `uncertain-handoff`), and strict **local PR readiness** derivation. Never accepts approvals from the panel.
- **Opt-in read-only GitHub PR & CI reconciliation (`v0.3.0`)**: Disabled by default. Batches and caches read-only `gh api graphql` queries per active repository, distinguishes draft/open/closed-unmerged/merged PRs and pending/failing CI, surfaces ambiguous matches without guessing, and never lets a merged PR hide a remaining local workflow blocker.
- **Bilingual & theme-aware**: Full English (`en`) and Simplified Chinese (`zh-CN`) UI with instant toggle, keyboard-accessible Orca components, and light/dark theme support.

---

## Agent controls

Use `#42` for an exact Issue number and `PR #107` for a linked pull request. Search for `is:stale` to inspect history or `is:waiting` for waiting and blocked sessions. **Matching sessions only** narrows text results to the matching rows. Long lists have page controls. Matching sessions are highlighted inside temporarily expanded groups. Clearing the search restores your usual view. Agent rows pair provider names with [icons from Orca](assets/agents/NOTICE.md) and fall back to native category icons when an image is missing. Open **…** to inspect the original name and worktree or return to a waiting conversation.

**Verify & focus** rechecks the idle turn and focuses its terminal. Check it again in Orca before closing it manually. **Remove record** asks for separate confirmation and only updates the monitor's local list. Stale records are grouped by issue. A missing remote host still permits fresh verification of uniquely identified local worktrees. Truncation, changed identities or failed checks stop cleanup. See [agent controls and limitations](docs/agent-controls.md).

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
