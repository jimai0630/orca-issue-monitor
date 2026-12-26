# Orca Issue Discovery & Agent Event Verification Matrix

This document captures the empirical findings for Milestone `v0.1.0` / Issue #1 ("Verify issue discovery and agent events in Orca"), verified against **Orca 1.4.319** (Plugin Host API **1.10**, manifest format **2**). All examples below are **100% synthetic**; no private repositories, paths, or transcripts are included.

---

## 1. Host API vs. Local Orca CLI Field Comparison

| Data need | Orca Plugin Host API (`1.10`) | Local Orca CLI (`orca ... --json`) | Join key & notes |
| --- | --- | --- | --- |
| Workspace list & identity | `workspace.list({ includeStatus: true })` (API `1.3`, `includeStatus` `1.7`) → `id`, `kind`, `name`, `project`, `projectId`, `path`, `branch`, `hostId`, `status`, `truncated`, `statusTruncated` | `orca worktree list --limit <n> --json` → `worktrees[]`: `id`, `identity.{key,executionHostId,instanceId}`, `repoId`, `projectId`, `hostId`, `path`, `branch`, `displayName`, `isArchived`, `lastActivityAt`, `hostScope`, `totalCount`, `truncated` | **Verified live on Orca 1.4.319**: `workspace.list[].id` uses `identity:<cli.worktrees[].identity.key>` (e.g. `identity:wt2:local:...`); the plugin indexes CLI rows by `identity:<identity.key>`, legacy `id` (`<repoId>::<path>`), and `(hostId, path)` fallback. Folder workspaces appear in `workspace.list` (`kind: "folder"`) and are not in `worktree list`. |
| Project list | `project.list()` (API `1.7`) → `projects[]`: `id`, `name`, `kind`, `hostId`, `path`, `hidden`, `truncated` | Embedded via `projectId` (e.g. `github:acme/alpha`) | `workspace.list[].projectId === project.list[].id`. |
| Linked GitHub issues / PRs | **Not exposed** by `workspace.list` or `project.list` as of Host API `1.10`. | `orca worktree list --json` returns `linkedIssue` (`number \| null`), `linkedPR`, `linkedWorkItem` (`{ provider, type, number, title?, url }`), and `linkedItems[]` (`{ provider, type, number?, title?, url, origins? }`). `orca reference list --worktree <selector> --json` returns `{ worktree, references }` for one workspace; `orca reference find <url-or-key> --json` searches stored references. | `orca worktree list --json` fetches linked items for all worktrees in one read-only invocation instead of N per-worktree CLI calls. |
| Live agents per workspace | `agents.list({ workspaceId? })` (API `1.2`; `workspaceId` param since API `1.10`) → `agents[]`: `terminalId`, `title`, `agent`, `state` (`working \| blocked \| waiting \| done`), `stateStartedAt`, `sessionId?`, `task?: { title } \| null` | Not needed when Host API is available. | Prefer `agents.list({ workspaceId })` when `api.minor >= 10`; fall back to focused-workspace `agents.list()` + `workspace.list({ includeStatus: true })` on older hosts. |
| Real-time agent events | `agent.status.changed` (since `1.4.160`; `workspaceListId` API `1.7`, `sessionId` API `1.8`) → `workspaceId: string \| null`, `workspaceListId?`, `paneKey`, `terminalId?`, `title?`, `state`, `receivedAt`, `mainAgent?: { state, outcome?, stateStartedAt }`, `sessionId?` | N/A | Join to workspace via `workspaceListId ?? workspaceId`. Never assume `paneKey` permanently maps to one session. |
| Workspace lifecycle events | `workspace.created`, `workspace.removed` (`1.4.245`; `workspaceListId` API `1.7`), `workspace.changed` (`1.4.246`) | N/A | Triggers incremental snapshot refresh / reconciliation. |
| Live terminals & safe focus | `terminal.list({ workspaceId })` (API `1.7`), `terminal.focus({ terminalId })` (API `1.7`), `workspace.open({ workspaceId })` (API `1.3`) | N/A | Navigation always re-resolves `workspaceId` + `sessionId` + `terminalId` live before calling `terminal.focus` or `workspace.open`. |
| Status bar | `statusBar.update({ id, text?, icon?, tone?, tooltip?, visible? })` (API `1.2`, manifest `statusBarItems` since `1.4.248`) | N/A | Counts **unique issues**; keeps worker running while plugin is enabled. |

---

## 2. Minimum Orca Version & Feature Detection

- **Manifest floor (`engines.orca`)**: `>=1.4.259` (verified with `orca plugin validate`; covers format-2 manifest, buildless `.ts`/`.tsx` worker & components panel, `statusBarItems`, `workspace.list`, `project.list`, `terminal.list`, `terminal.focus`, and `settings:own`).
- **Runtime feature detection**:
  - Check `orca.api.minor >= 10` before passing `{ workspaceId }` to `agents.list`; on older hosts (`minor < 10`), call `agents.list()` for the focused workspace and merge `workspace.list({ includeStatus: true })` status summaries without throwing `invalid_params`.
  - Check `orca.host.has('project.list')`, `orca.host.has('terminal.list')`, and `orca.host.has('terminal.focus')` before calling optional APIs, degrading cleanly if absent.
  - Check `orca.api.minor >= 7` before passing `{ includeStatus: true }` to `workspace.list`.

---

## 3. Edge Cases Verified via Synthetic Fixtures

All four edge cases required by Issue #1 are encoded in `src/fixtures/discovery-fixtures.ts` and exercised in `src/discovery.test.ts`, `src/domain/grouping.test.ts`, `src/domain/activity.test.ts`, and `src/domain/navigation.test.ts`:

1. **Two repositories with the same issue number** (`github.com/acme/alpha#42` vs. `github.com/acme/beta#42`):
   - Grouped by canonical key `provider:host:owner/repo#number` (`github:github.com:acme/alpha#42` ≠ `github:github.com:acme/beta#42`).
   - Never grouped by bare `#42`.
2. **One worktree with multiple links**:
   - A worktree carrying two GitHub issue links (`acme/alpha#42` and `acme/alpha#43`) plus a PR link (`acme/alpha/pull/101`) is preserved under **both** issue rows (`#42` and `#43`), while PR links are retained as metadata without creating duplicate issue rows.
   - A worktree with a bare numeric `linkedIssue` and no verifiable GitHub repository identity (`projectId` missing or non-GitHub) is placed in **Unassigned (`ambiguous`)** rather than guessed.
3. **Missing `workspaceId` (`workspaceId: null`)**:
   - `agent.status.changed` events with `workspaceId: null` and no `workspaceListId` are tracked under a detached agent record (`unknown` workspace association) and never attached to an arbitrary issue.
4. **Reconnected / reused pane (`paneKey` reused across sessions)**:
   - When `paneKey` previously bound to `session-a` reports a new `sessionId` (`session-b`), `session-a` is marked `paneReused: true` (detached from that pane) and `session-b` becomes the pane's active session.
   - Click-to-jump verifies live `sessionId` at `terminalId` and **refuses** to focus a replacement agent based only on a reused `paneKey` or stale `terminalId`.

---

## 4. Read-Only Fallback When the Orca CLI Is Absent

When `enableCliDiscovery` is disabled or the local `orca` CLI is missing (`ENOENT`), times out, or returns invalid JSON:

- **No silent guessing**: The plugin does **not** fabricate GitHub issue ownership from branch names or display names alone.
- **Explicit degraded freshness**: `sourceHealth.cli` transitions to `unavailable` (or `disabled`) with a localized banner explaining why linked issues could not be read.
- **Full Host API continuity**: Workspaces from `workspace.list` and live agents from `agents.list` / `agent.status.changed` continue updating in real time. Unlinked workspaces appear in the inspectable **Unassigned workspaces** section with live agent activity and safe workspace/terminal navigation.
- **Stale cache preservation**: If a prior valid CLI scan had already resolved issue links before the CLI became temporarily unavailable, those links are preserved with a `stale` freshness indicator rather than wiped or marked complete.

---

## 5. Required Permissions (Least Privilege)

| Capability | Used for | Explicitly NOT requested |
| --- | --- | --- |
| `workspace:read` | `workspace.list`, `project.list`, `terminal.list`, `workspace.readContext`, workspace lifecycle events | `workspace:create` (never creates worktrees) |
| `workspace:write` | `terminal.focus`, `workspace.open` (strictly on user click to jump to a verified target) | Never calls `workspace.rename`, `editor.open`, `project.setHidden`, or `commands.run` |
| `agent:read` | `agents.list`, `agent.status.changed` | `agent:launch` (never launches/resumes agents) |
| `storage:own` | Persist last reconciled snapshot metadata across worker restarts | `terminal:send`, `terminal:read` (never types into or scrapes terminals) |
| `settings:own` | Language, CLI discovery toggle, CLI executable path, sidebar defaults | `secrets:own`, `history:read`, `automation:*` (no GitHub tokens, no transcripts) |

> **Worker trust note**: `execution: "trusted-worker"` runs the plugin worker in an out-of-process Node.js runtime under the user's account solely to execute read-only `orca worktree list --json` (no shell interpolation, via `execFile`) and coordinate cross-workspace host APIs. No network requests, no writes to Git/GitHub, and no terminal input ever occur in `v0.1.0`.
