# Privacy, Trust Model & Permissions

`orca-issue-monitor` is designed to be safe to evaluate on an unfamiliar developer machine without sending telemetry, collecting conversation transcripts, mutating repositories, or requesting unnecessary privileges.

---

## 1. Worker Trust Model (`execution: "trusted-worker"`)

Orca runs `src/worker.ts` in an out-of-process Node.js worker under the user's local OS account. This execution tier is required for three strictly read-only local integrations:

1. Reading linked GitHub issues from the local Orca CLI (`orca worktree list --limit 200 --json`) via `child_process.execFile` (no shell interpolation, `windowsHide: true`, 6s timeout, 4 MiB buffer cap). Can be disabled via `enableCliDiscovery: false`.
2. **Opt-in only** (`enableWorkflowFeed: false` by default): reading a user-selected bounded local workflow progress feed (`.json`, `.jsonl`, `.ndjson` file or single flat directory) with path traversal rejection, symlink rejection, 2 MiB size cap, and secret/ANSI redaction.
3. **Opt-in only** (`enableGitHubSync: false` by default): running batched read-only `gh api graphql` queries via the user's existing local `gh` CLI authentication. Never writes to GitHub, never stores tokens, and never requests `secrets:own`.

At startup the worker checks file metadata for the bundled [agent icons](../assets/agents/NOTICE.md) under `assets/agents/`. The panel loads images only from that fixed list. It never downloads icons, reads the Orca installation or constructs paths from session names.

---

## 2. Capability-by-Capability Audit

| Capability | Requested? | Exact Usage | Guarantees / Boundaries |
| --- | --- | --- | --- |
| `workspace:read` | **Yes** | `workspace.list`, `project.list`, `terminal.list`, `workspace.readContext`, workspace lifecycle events | Read-only discovery of workspace names, branches, paths, and terminals. |
| `workspace:write` | **Yes** | `terminal.focus`, `workspace.open` | Invoked **strictly on user click** after live re-verification of workspace, terminal, and session identity. Never calls `workspace.rename`, `editor.open`, `project.setHidden`, or `commands.run`. |
| `agent:read` | **Yes** | `agents.list`, `agent.status.changed` | Read-only live agent status (`working`, `blocked`, `waiting`, `done`) and session identity. |
| `storage:own` | **Yes** | Persist sanitized snapshot metadata (`issueMonitor.snapshot.v1`, `issueMonitor.agents.v1`, `issueMonitor.workflow.v1`) | Enables stale recovery across worker restarts. Never stores transcripts, terminal scrollback, or credentials. |
| `settings:own` | **Yes** | Read plugin's own configuration settings | Controls language, CLI discovery, optional workflow feed, and optional GitHub sync. |
| `terminal:send` | **No** | — | Never sends input, commands, or approvals to any terminal. Orca also requires this capability for `terminal.close`. The manual close flow only verifies and focuses the original terminal. |
| `terminal:read` | **No** | — | Never scrapes terminal scrollback or stdout. |
| `agent:launch` | **No** | — | Never starts, resumes, or dispatches agents. |
| `secrets:own` | **No** | — | Never stores API keys or GitHub tokens. |
| `history:read` | **No** | — | Never reads Orca conversation transcripts or history. |
| `workspace:create` | **No** | — | Never creates or modifies git worktrees. |
| `automation:*` | **No** | — | Never registers or modifies Orca automations. |

---

## 3. Optional Integrations Disabled by Default

The agent cache keeps up to 200 [dismissed turn identifiers](agent-controls.md) in the plugin's existing storage so a refresh can distinguish a dismissed turn from new work. Clearing records leaves host sessions, terminal contents, and native history untouched.

| Setting | Default | Behavior when disabled |
| --- | --- | --- |
| `enableWorkflowFeed` | `false` | No workflow files are read or watched. |
| `workflowFeedPath` | `""` | Must be explicitly configured as an absolute, non-symlink, non-traversal path. |
| `enableGitHubSync` | `false` | Zero `gh` CLI calls and zero network activity. |
| `showUnassignedByDefault` | `false` | Unassigned/ambiguous workspaces stay collapsed until opened by the user. |

---

## 4. Zero Transcripts, Zero Telemetry & Secret Redaction

- **No telemetry**: The plugin sends zero analytics, crash reports, or third-party HTTP requests.
- **No transcripts**: Neither Orca agent transcripts nor terminal output are collected, displayed, or persisted.
- **Redaction on ingest & logging**:
  - All workflow feed text fields pass through `redactDisplayText()` (strips ANSI escapes and control characters; redacts `ghp_`/`github_pat_`/`sk-`/`AIza`/`AKIA`/`xox*`, `Bearer` tokens, URL credentials, and PEM private key headers).
  - Supplied command fields (`command`, `exec`, `shell`, `script`, `argv`, `cmd`) are dropped and never executed.
  - Worker error logs pass through `redactDisplayText()` before calling `orca.log()`.
- **Release & screenshot hygiene**:
  - `.orca/` (including live local screenshots in `.orca/shots/`) is gitignored and excluded from release commits.
  - All tracked fixtures, docs, and release screenshots use **100% synthetic** data (`acme/alpha`, `acme/beta`, synthetic paths `/synthetic/...`).
