# Private Workflow Adapter Integration Guide

`orca-issue-monitor` is intentionally **decoupled from any private bot, internal orchestrator, or proprietary folder layout**. To display workflow stages, review rounds, pending decisions, and local PR readiness from your own tooling, write a small external adapter that exports `schemaVersion: 1` events to a **bounded local path** that the user explicitly selects.

---

## 1. Architecture Boundary

```
[Your Private Bot / CI Script / Orchestrator]
        │  (reads private state locally, strips transcripts & secrets)
        ▼
[Bounded Export File or Flat Directory]   <-- User configures path in plugin settings
        │  (read-only, no traversal, no symlinks, <= 2 MiB)
        ▼
[orca-issue-monitor WorkflowFeedReader]
```

- **Basic mode needs no feed**: With `enableWorkflowFeed: false` (the default), the plugin never reads local workflow files and tracks Orca worktrees and live agents directly.
- **No private directory coupling**: The plugin never searches `$HOME`, `.claude/`, `.codex/`, or private bot folders automatically.
- **Display-only, no panel approvals**: Your adapter remains the source of truth for approvals and transitions. The sidebar only directs the user back to the original Orca conversation/workspace.

---

## 2. Writing Safe, Atomic Exports

### Option A: Append-Only NDJSON (`.jsonl` / `.ndjson`) — Recommended

- Write **one compact JSON object per line**, always terminated with `\n`.
- Increment `sequence` monotonically (`0, 1, 2, ...`) per `(issue, run.id)`.
- Because the reader tracks byte offsets up to the last complete `\n`, an in-flight write without a trailing newline is safely ignored until flushed.
- Rotate or compact the file once it approaches `1 MiB` (the hard cap is `2 MiB` / `2000` events).

### Option B: Snapshot Envelope (`.json`)

- Emit `{ "schemaVersion": 1, "exportedAt": <epochMs>, "events": [...] }`.
- **Write atomically**: write to `<name>.tmp` in the same directory and `rename()` over `<name>.json`. Never truncate-in-place so readers never observe half-written JSON.

### Hard Security Checks Enforced by the Plugin

1. **Absolute path only**: Relative paths and `..` traversal segments are rejected.
2. **No symlinks or symlink escapes**: Symlinked feed files or symlinks inside a feed directory are rejected.
3. **Bounded directory scan**: When pointing to a directory, only direct `.json`, `.jsonl`, and `.ndjson` files (max 32 files, max 2 MiB total) are scanned—subdirectories are ignored.
4. **Redaction & no command execution**: Secrets matching common token formats and ANSI escape codes are redacted on ingest; fields like `command`, `shell`, or `exec` are stripped and never executed.

---

## 3. Mapping Internal States to `schemaVersion: 1`

| Internal milestone | `stage` | `action.kind` | `outcome.status` |
| --- | --- | --- | --- |
| Scoping / reading repo | `analysis` | `none` | `in-progress` |
| Waiting for user to approve plan | `plan-decision` | `decision` (`decisionScope: "plan"`) | `waiting-decision` |
| Implementing changes | `development` | `none` | `in-progress` |
| Waiting to start review | `review-decision` | `decision` (`decisionScope: "review"`) | `waiting-decision` |
| Independent review running | `review` | `none` | `in-progress` (`independentReview: "pending"`) |
| Reviewer requested fixes | `review` | `blockage` | `changes-requested` (`independentReview: "failed"`) |
| Addressing findings (bump `revision`!) | `rework` | `decision` / `none` | `in-progress` / `waiting-decision` |
| Handoff lost or uncertain | any | `handoff` (`handoffState: "interrupted"`) | `handoff-interrupted` |
| Verified candidate ready for local PR | `finalization` | `none` | `ready` (`independentReview: "passed"`, `finalizationPassed: true`) |

> **Important**: Whenever you start a new rework cycle, increment `revision` (e.g. `1 -> 2`) and update `candidate.id` / `candidate.commitSha`. Never reuse a revision `1` approval for revision `2`.

---

## 4. Try the Synthetic Reference Exporter

Run the included zero-dependency script to generate a safe synthetic feed:

```sh
node examples/reference-exporter.mjs --mode ndjson --out /tmp/orca-issue-monitor-demo/feed.jsonl
```

Then in Orca plugin settings for **Issue Monitor**:
1. Enable **Read Local Workflow Progress Feed** (`enableWorkflowFeed: true`).
2. Set **Local Workflow Feed Path** (`workflowFeedPath`) to `/tmp/orca-issue-monitor-demo/feed.jsonl`.
3. Click **Refresh** in the Issue Monitor panel (or wait for the live file watcher to trigger).
