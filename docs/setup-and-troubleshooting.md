# Setup & Troubleshooting Guide (English)

## 1. Initial Setup

1. Ensure Orca Desktop `>= 1.4.259` is running and plugins are enabled (`orca plugin system on`).
2. Install from a tagged release (`orca plugin install https://github.com/jimai0630/orca-issue-monitor#v0.3.0`) or load locally (`orca plugin dev load .`).
3. Review the requested capabilities in Orca (`workspace:read`, `workspace:write`, `agent:read`, `storage:own`, `settings:own`) and approve.
4. Open **Issue Monitor** in Orca's right sidebar. In default mode, no workflow feed or GitHub credentials are required.

### Settings Reference

| Setting | Default | Description |
| --- | --- | --- |
| `language` | `"auto"` | Follow Orca locale, or force `"en"` / `"zh-CN"`. You can also toggle quickly from the panel header. |
| `enableCliDiscovery` | `true` | Reads linked GitHub issues and enables [one-click close](agent-controls.md) for verified idle agents in dedicated local terminals. |
| `cliPath` | `""` | Custom path to `orca` if it is not on `PATH`. |
| `showUnassignedByDefault` | `false` | Expand unlinked/ambiguous workspaces by default. |
| `enableWorkflowFeed` | `false` | Opt-in local workflow feed (`schemaVersion: 1`). |
| `workflowFeedPath` | `""` | Absolute path to a `.jsonl`, `.ndjson`, `.json` file or flat directory. |
| `enableGitHubSync` | `false` | Opt-in read-only GitHub issue/PR/CI reconciliation via local `gh`. |
| `ghPath` | `""` | Custom path to `gh` if it is not on `PATH`. |

---

## 2. Troubleshooting

### "Local Orca CLI unavailable (fallback mode)"
- **Cause**: `orca` is not on the worker process's `PATH`, timed out, or returned invalid JSON.
- **Fix**: Find the binary (`which orca` on macOS/Linux, `where orca` on Windows) and enter its full path in **Orca CLI Executable Path** (`cliPath`). While unavailable, Host API live workspace/agent tracking continues under **Unassigned workspaces**.

### "No linked GitHub issues yet" even though worktrees exist
- **Cause**: Worktrees do not have a GitHub issue link attached in Orca, or the link lacks repository identity (`ambiguous`).
- **Fix**: Attach a GitHub issue URL with `orca reference add <issue-url> --worktree <selector>` or create worktrees with `--issue <n>`. Expand **Unassigned workspaces** to inspect unlinked or ambiguous worktrees.

### "Workflow feed degraded or stale"
- `path-traversal-rejected` / `relative-path-rejected`: Provide a clean absolute path without `..` segments.
- `symlink-rejected` / `symlink-escape-rejected`: Symlinks are blocked for security. Point directly to a real regular file or directory.
- `oversized-feed`: Feed exceeds the `2 MiB` cap. Rotate or compact old NDJSON lines.
- `unsupported-schema-version`: Exported events use a `schemaVersion` other than `1`. See [docs/workflow-event-schema.md](workflow-event-schema.md).
- `malformed-snapshot`: Write `.json` snapshots atomically (write `.tmp` then rename) or use newline-terminated `.jsonl`.

### "GitHub status sync degraded"
- **Credentials unavailable**: Run `gh auth login` (and `gh auth status` to verify).
- **Permission denied**: Confirm your `gh` token has read access to the target repository (and SSO authorized if applicable).
- **Rate limited**: The plugin automatically backs off for 2 minutes and serves cached statuses as `stale`.
- **Offline**: Local worktree, agent, and workflow monitoring continue unaffected; click **Refresh** once back online.

### "Could not focus target directly" (Pane Reused / Missing Session)
- **Cause**: The original terminal pane was closed or reused by a different agent session. Issue Monitor refuses to jump into a replacement agent to avoid sending you to the wrong conversation.
- **Fix**: Click **Open workspace** in the warning banner, or click **Refresh** to reload current live terminals.

### Idle terminal close

Closing requires a current local Git worktree, an unshared terminal tab, the local Orca CLI and `/usr/bin/jq`. If verification fails, refresh the list and check that the row still shows **Idle**. If the result is unknown, check the original terminal in Orca before taking any further action. The monitor does not retry the close.

### Checking Worker Logs
```sh
orca plugin logs local.issue-monitor
```
(Or replace `local.issue-monitor` with your installed plugin key from `orca plugin list`.)
