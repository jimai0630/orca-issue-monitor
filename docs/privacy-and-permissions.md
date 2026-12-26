# Privacy, Trust Model & Permissions

`orca-issue-monitor` is designed to be safe to evaluate on an unfamiliar developer machine without sending telemetry, collecting conversation transcripts, mutating repositories, or requesting unnecessary privileges.

---

## 1. Worker Trust Model (`execution: "trusted-worker"`)

Orca runs `src/worker.ts` in an out-of-process Node.js worker under the user's local OS account. Refreshes use read-only integrations. Clicking the trash icon on a verified local idle agent can stop its terminal process.

1. Reading linked GitHub issues from the local Orca CLI (`orca worktree list --limit 200 --json`) via `child_process.execFile` (no shell interpolation, `windowsHide: true`, 6s timeout, 4 MiB buffer cap). Can be disabled via `enableCliDiscovery: false`.
2. **Opt-in only** (`enableWorkflowFeed: false` by default): reading a user-selected bounded local workflow progress feed (`.json`, `.jsonl`, `.ndjson` file or single flat directory) with path traversal rejection, symlink rejection, 2 MiB size cap, and secret/ANSI redaction.
3. **Opt-in only** (`enableGitHubSync: false` by default): running batched read-only `gh api graphql` queries with each execution host’s own existing `gh` login. Never writes to GitHub, never stores tokens, and never requests `secrets:own`.
4. **One-click terminal close** requires `enableCliDiscovery` (enabled by default). The worker runs the configured local Orca CLI without a shell. It filters worktree, agent and terminal reads through fixed `/usr/bin/jq` projections to exclude terminal previews and previous replies. After [live checks](agent-controls.md), it runs `orca terminal close --terminal <handle> --environment local --json` once. The handle comes from verified worker state. There is no confirmation or undo. The close preserves conversation history, repositories and other sessions. The CLI cannot atomically check that the turn is still idle when closing.

For a local development reload after isolated testing, an empty ignored file at `.orca/offline-preview` disables idle terminal closing and skips the paired reader, GitHub sync and the refresh cache write. Removing it restores normal behavior on the next refresh.

The host filter defaults to local Orca data. In this development workspace, an ignored owner-only file `.orca/paired-issue-host` can pin one existing environment ID. The file contains no pairing code or credentials. Removing this local pin and reloading disables the extra read. The monitor only routes to the pinned UUID if the local scope uniquely identifies that environment by ID and its name is unambiguous. It never follows a selector string, changes pairings, fans out to other targets, or starts a service.

The paired reader uses `worktree list` and `agent list`. For native folder IDs already returned by that agent list, it checks `worktree show` on the same pinned environment (up to four concurrent reads, deduplicated per refresh). The fixed filter compares the folder path to the reserved Bot home pattern and passes only a boolean and identity checks to the worker. No remote path is stored. Unverified new folders are withheld with partial coverage. Old paired folders without verification are withheld until a fresh check. The CLI may include extra fields such as the previous reply in its JSON. The reader pipes output to a fixed system `/usr/bin/jq` projection before the worker decodes any JSON. Only worktree metadata, issue and PR links, folder names, agent kind, state, opaque identity inputs and timestamps are used. No agent reply, chat title, terminal preview or raw session handle is shown or retained. The adapter requires the system filter and uses a 3.5 second timeout. A missing response, truncated page or conflicting runtime cannot grant local actions. Host labels, scoped identifiers, coverage and observation times use the existing local snapshot cache.

The folder check covers the Orca Bots directory itself and all folders below it. Paired folders cached before this check are withheld until a fresh read because the cache has no remote path to recheck. On macOS, the monitor also omits an unlinked local CLI probe under Orca's own scratch directory when its isolation and repository suffixes match. These display rules leave project registration, files and sessions intact.

For an Issue-linked terminal without a valid Orca session ID, a complete paired snapshot may also use `terminal list --include-visual-layouts` on the same environment. The reader selects at most four distinct worktrees per refresh by their native identity keys. The fixed filter drops terminal contents, names and handles. A tab hint requires the same runtime, worktree, pane and agent, one tab group and a single connected terminal in the tab. Only the tab position, total and a scoped opaque row key reach the snapshot. A missing or ambiguous layout omits the hint. Neither the pane nor its position can verify an ID or enable a remote action.

The worker refreshes enabled sources on startup and every 30 seconds, even if the sidebar is collapsed. A manual refresh uses the same read path.

GitHub sync is a separate opt-in. Each host queries only its own monitored issues. The panel deduplicates by site, repository and number and retains source-specific results. Changing filters sends no queries. A refresh discards previous login results, and evidence expires after 60 seconds. No failed host uses another host’s login.

The development adapter supports one previously paired macOS Parallels guest. It also requires a private, ignored `.orca/paired-github.json` (mode 0600) binding the exact Orca environment ID (`hostId`), guest Orca runtime UUID (`runtimeId`), Parallels UUID (`vm`) and console user number (`uid`). These are identifiers only. The adapter uses existing Parallels Tools execution access via `/usr/local/bin/prlctl exec`. It checks the console UID, enters that desktop user’s existing login context with `launchctl asuser` and noninteractive `sudo -n -H -u`, then checks the effective UID and guest Orca runtime before invoking the fixed Homebrew gh path. It never installs software, authorizes access, selects a GitHub account, or retrieves credentials. Without the binding or a verified execution context, remote GitHub status is unavailable. Removing the local GitHub binding disables the guest query on the next refresh.

Only site, owner, repository, issue numbers, same-repository worktree PR numbers and the fixed read query are sent to gh. Enterprise sites must have a configured user on that host. Responses contain issue state, closing and registered PR metadata, review decision, mergeability, latest commit and CI rollup, and error categories. No individual job logs or discussion text are queried. A pasted Orca session ID is compared in memory against a host- and workspace-scoped digest. The monitor does not retain the input or forward it to another host.


Requests group up to 25 issue numbers at a time per repository and site. Each issue requests up to ten associated PRs and the latest commit's status rollup with up to 30 check contexts. A truncated or unresolved set of PR links cannot establish readiness. A repo-wide PR listing is not used.

At startup the worker checks file metadata for the bundled [agent icons](../assets/agents/NOTICE.md) under `assets/agents/`. The panel loads images only from that fixed list. It never downloads icons, reads the Orca installation or constructs paths from session names.

---

## 2. Capability-by-Capability Audit

| Capability | Requested? | Exact Usage | Guarantees / Boundaries |
| --- | --- | --- | --- |
| `workspace:read` | **Yes** | `workspace.list`, `project.list`, `terminal.list`, `workspace.readContext`, workspace lifecycle events | Read-only discovery of workspace names, branches, paths, and terminals. |
| `workspace:write` | **Yes** | `terminal.focus`, `workspace.open` | Invoked **strictly on user click** after live re-verification of workspace, terminal, and session identity. Never calls `workspace.rename`, `editor.open`, `project.setHidden`, or `commands.run`. |
| `agent:read` | **Yes** | `agents.list`, `agent.status.changed` | Read-only live agent status (`working`, `blocked`, `waiting`, `done`) and session identity. |
| `storage:own` | **Yes** | Persist sanitized snapshot metadata (`issueMonitor.snapshot.v1`, `issueMonitor.agents.v1`, `issueMonitor.workflow.v1`) | Enables stale recovery across worker restarts. Never stores transcripts, terminal scrollback, or credentials. |
| `settings:own` | **Yes** | Read settings and save the explicit GitHub sync choice | Controls language, CLI discovery, optional workflow feed, and optional GitHub sync. |
| `terminal:send` | **No** | — | Never sends terminal input or approvals. Closing an idle terminal uses the local CLI under the user's OS account. The worker does not call the Host API's `terminal.close`. |
| `terminal:read` | **No** | — | Never scrapes terminal scrollback or stdout. |
| `agent:launch` | **No** | — | Never starts, resumes, or dispatches agents. |
| `secrets:own` | **No** | — | Never stores API keys or GitHub tokens. |
| `history:read` | **No** | — | Never reads Orca conversation transcripts or history. |
| `workspace:create` | **No** | — | Never creates or modifies git worktrees. |
| `automation:*` | **No** | — | Never registers or modifies Orca automations. |

---

## 3. Optional Integrations Disabled by Default

The agent cache keeps up to 200 [dismissed turn identifiers](agent-controls.md) in the plugin's existing storage so a refresh can distinguish a dismissed turn from new work. For rows without a session ID, suppression matches the workspace, record key, turn timestamp and state. A handle alone never hides a new turn. For undo, the worker holds the last individually removed record in memory until another single removal, successful restoration, workspace removal or worker restart. Clearing records leaves host sessions, terminal contents, and native history untouched.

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
