# Versioned Opt-In Workflow Event Format (`v1`)

`orca-issue-monitor` supports an **optional, versioned, display-only** workflow event format so any custom tool, script, or private orchestrator can report structured development progress without coupling the plugin to a specific bot or exposing conversation transcripts.

- **Schema identifier**: `orca-issue-monitor.workflow-event/v1`
- **Machine-readable schema**: [`docs/schemas/workflow-event.v1.schema.json`](schemas/workflow-event.v1.schema.json)
- **Opt-in by default**: No workflow feed is read unless the user explicitly enables it and selects a bounded local source.
- **Display-only contract**: Every text field is untrusted display data. Supplied commands, shell snippets, or executable payloads are never executed and unknown command fields (`command`, `exec`, `shell`, `script`, `argv`) are dropped on ingest.

---

## 1. Record Formats

A workflow source may provide either:
1. **NDJSON event log** (`.jsonl` / `.ndjson`): one `WorkflowEventV1` JSON object per newline-delimited line (recommended for append-only incremental updates).
2. **JSON snapshot envelope** (`.json`): `{ "schemaVersion": 1, "exportedAt": <ms|iso>, "events": WorkflowEventV1[] }`.

---

## 2. Event Schema (`schemaVersion: 1`)

| Field | Required | Type | Constraints & Semantics |
| --- | --- | --- | --- |
| `schemaVersion` | Yes | `1` | Exact integer version `1`. Other numeric versions are surfaced as `unsupported-version` without crashing or corrupting valid events. |
| `eventId` | No | `string` | Optional unique ID (max 128 chars). Derived deterministically from `(canonicalKey, runId, sequence)` if omitted. |
| `issue` | Yes | `object` | Canonical GitHub issue identity: `{ provider: "github", host?: "github.com", owner, repo, number }` (or `{ url: "https://.../owner/repo/issues/42" }`). Normalized to `github:<host>:<owner>/<repo>#<number>`. Bare issue numbers without repository identity are rejected. |
| `run` | Yes | `object` | `{ id: string, supersedesRunId?: string \| null, retired?: boolean, label?: string }`. Groups events belonging to one workflow execution attempt. |
| `sequence` | Yes | `integer >= 0` | Monotonic per `(issue, run.id)` sequence number used for deterministic ordering and deduplication. |
| `stage` | Yes | `enum` | One of: `analysis`, `plan-decision`, `development`, `review-decision`, `review`, `rework`, `finalization`. |
| `revision` | Yes | `integer >= 1` | Positive revision/round number (e.g. revision `1` returned for fixes, revision `2` awaiting its own review approval). |
| `candidate` | No | `object` | Identifies the code candidate being reviewed/finalized: `{ id: string, commitSha?: string \| null, branch?: string \| null, worktreePath?: string \| null, worktreeDirty?: boolean, existingPrNumber?: number \| null }`. Missing candidate defaults to `null` (and blocks local PR readiness). |
| `actor` | No | `object` | Display-only actor metadata: `{ kind: "agent" \| "reviewer" \| "workflow" \| "human" \| "unknown", name?: string, role?: string, workspaceId?: string \| null, terminalId?: string \| null, sessionId?: string \| null }`. Session/terminal hints are ONLY used as live-reverified navigation hints—never trusted blindly or sent input. |
| `observedAt` | Yes | `integer \| ISO-8601` | Timestamp when the event was observed (positive epoch ms or ISO-8601 string, normalized to epoch ms). |
| `summary` | No | `string` | Short human-readable progress summary (max 280 chars after redaction). Defaults to empty string if omitted. Never contains transcripts. |
| `action` | No | `object` | Pending pause/attention detail: `{ kind: "none" \| "decision" \| "prompt" \| "blockage" \| "handoff", label?: string, detail?: string, decisionScope?: "plan" \| "review" \| "release" \| "other", handoffState?: "pending" \| "interrupted" \| "uncertain" }`. **Display only**—the panel never accepts or submits approvals. |
| `outcome` | No | `object` | Structured stage outcome: `{ status: "in-progress" \| "waiting-decision" \| "blocked" \| "ready" \| "changes-requested" \| "conditional" \| "failed" \| "superseded" \| "retired" \| "handoff-interrupted", independentReview?: "passed" \| "failed" \| "conditional" \| "pending" \| "not-started", finalizationPassed?: boolean, blockers?: string[], checks?: Array<{ name: string, status: "passed" \| "failed" \| "pending" \| "unverified" \| "skipped" }> }`. Defaults to `{ status: "in-progress" }`. |

---

## 3. Ordering & Deduplication Rules

1. **Per-run ordering**: Within the same `(canonicalKey, run.id)`, events are ordered strictly by ascending `sequence`. Ties break deterministically by `observedAt`, `revision`, then `eventId`.
2. **Deduplication**: If two events share the exact same `(canonicalKey, run.id, sequence)`:
   - Identical content is ignored.
   - If observed timestamps differ, the higher `observedAt` wins (preserving determinism across partial reloads).
3. **Across runs (superseded runs)**:
   - A run `B` with `run.supersedesRunId === A` explicitly supersedes run `A`.
   - When multiple valid runs exist without an explicit link, the run with the latest valid non-retired `observedAt` (tie-broken by `run.id`) is active, while earlier runs are retained in collapsed/inspectable history marked `superseded`.
   - Superseded or retired runs never satisfy current PR readiness.

---

## 4. Redaction, Display-Only Safety & Size Limits

All free-text fields (`summary`, `actor.name`, `actor.role`, `action.label`, `action.detail`, `outcome.blockers[]`, `outcome.checks[].name`, `run.label`) pass through `redactDisplayText()`:

- **Control & ANSI stripping**: Removes ANSI CSI/OSC escape sequences and ASCII control characters (`0x00–0x1F`, `0x7F`), collapsing runs of whitespace to single spaces.
- **Secret redaction**: Replaces recognized token patterns with `[REDACTED]`:
  - GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`)
  - OpenAI / Anthropic / generic API keys (`sk-...`, `AIza...`, `AKIA...`, `xox[baprs]-...`)
  - HTTP `Authorization: Bearer ...` headers and URL credentials (`https://user:pass@host`)
  - PEM private key markers (`-----BEGIN ... PRIVATE KEY-----`)
- **No command execution**: Any `command`, `exec`, `shell`, `script`, or `argv` keys on the event or `action` object are explicitly ignored and never stored or executed.

### Hard Size Limits

| Limit | Default Cap | Behavior when exceeded |
| --- | --- | --- |
| Single event payload | `16 KiB` (`16384` bytes) | Event rejected (`oversized`) |
| Single feed file / total bounded scan | `2 MiB` (`2097152` bytes) | Rejected with explicit source warning; last valid data kept stale |
| Max events retained per file | `2000` events | Excess rejected/capped cleanly |
| `summary` / `action.detail` | `280` chars | Truncated with `…` |
| `action.label` / `blocker` / `actor.name` | `120` chars | Truncated with `…` |
| Identifiers (`run.id`, `eventId`, `candidate.id`, `sessionId`) | `128` chars | Truncated or rejected if invalid |
| `outcome.blockers` | `10` items | Remaining items dropped |
| `outcome.checks` | `20` items | Remaining items dropped |

---

## 5. Missing Fields & Unsupported Versions

- **Missing required fields** (`schemaVersion`, `issue` with repo+number, `run.id`, `sequence`, `stage`, `revision`, `observedAt`): event is rejected (`invalid`) with a concise reason code; other valid events in the same feed still load.
- **Missing optional fields** (`candidate`, `actor`, `summary`, `action`, `outcome`): populated with safe, conservative defaults (`candidate: null`, `action: { kind: "none" }`, `outcome: { status: "in-progress" }`). Missing review/finalization evidence is **never** treated as passing.
- **Unsupported `schemaVersion`** (e.g. `2`, `99`): returned as `status: "unsupported-version"` with the detected version recorded in feed diagnostics so the UI can warn the user without failing to render supported events.
