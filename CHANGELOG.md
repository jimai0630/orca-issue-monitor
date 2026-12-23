# Changelog

All notable changes to `orca-issue-monitor` are documented in this file.

## [0.3.0] — Community Beta Release Candidate

### Added
- **Opt-in read-only GitHub Issue, PR & CI reconciliation (#10)**:
  - Batched & TTL-cached per-repository `gh api graphql` queries (disabled by default via `enableGitHubSync: false`).
  - Explicit link and exact `(headRepository, headRefName)` matching; ambiguous matches surfaced explicitly without guessing.
  - Distinguishes draft, open, closed-without-merge, and merged PRs, CI pending/failing/passing, closed issues without PR, and multiple PRs.
  - Merged PRs never hide remaining local workflow blockers or falsely mark blocked issues complete.
  - Graceful degradation & stale preservation across unavailable credentials, permission errors, rate limits (with backoff), and offline mode.
- **Privacy, permissions & cross-platform validation (#11)**:
  - Documented worker trust model, capability-by-capability audit, and zero-telemetry / zero-transcript / secret-redaction guarantees (`docs/privacy-and-permissions.md`).
  - Published empirical verification & macOS/Windows/Linux evidence matrix with explicit untested OS markers (`docs/validation-evidence-matrix.md`).
  - Added automated manifest/privacy audit, offline/restart recovery, keyboard/bilingual/theme checks, and 25-concurrent-issue latency benchmark (`src/validation.test.ts`).
- **Community beta release preparation (#12)**:
  - English & Simplified Chinese READMEs, setup & troubleshooting guides, changelog, release checklist, and 100% synthetic cover & sidebar screenshots (`assets/`).

## [0.2.0] — Workflow Integration

### Added
- **Versioned, opt-in workflow event schema `v1` (#6)**:
  - Documented specification (`docs/workflow-event-schema.md`) and JSON Schema (`docs/schemas/workflow-event.v1.schema.json`).
  - Parser, secret/ANSI redactor, hard size limits, deterministic ordering/deduplication, non-execution of supplied command fields, and full synthetic fixtures (`src/domain/workflow-events.ts`, `src/fixtures/workflow-fixtures.ts`).
- **Bounded local workflow feed reader (#7)**:
  - Opt-in (`enableWorkflowFeed: false` by default) reader rejecting path traversal, relative paths, symlinks/escapes, oversized files, and partial/malformed records (`src/worker/workflow-feed.ts`).
  - Incremental NDJSON byte-offset reading, atomic JSON snapshot loading, activation recovery, and stale cache preservation.
  - Included zero-dependency synthetic reference exporter (`examples/reference-exporter.mjs`) and private-adapter guide (`docs/private-adapter-guide.md`).
- **Stage history, review rounds & pending pauses (#8)**:
  - Displays `analysis`, `plan-decision`, `development`, `review-decision`, `review`, `rework`, and `finalization` with revision, review rounds, and last meaningful update.
  - Distinguishes requested decision, agent prompt, workflow blockage, and uncertain/interrupted handoff; directs user back to the original conversation without accepting approvals in the panel.
  - Shows most recent valid run while retaining superseded runs and events in collapsible history.
- **Strict local PR readiness derivation (#9)**:
  - Requires explicit `ready` result, passing independent review, and passing finalization for the exact same run, revision, and candidate with zero unresolved blockers.
  - Invalidates on dirty worktree, changed code/branch, newer revision, active live work after finalization, stale evidence, retired/superseded run, or unresolved handoff; surfaces unverified checks and keeps existing PRs distinct from remote delivery.

## [0.1.0] — Local Preview

### Added
- Empirical Orca Host API vs. CLI discovery matrix (`docs/orca-discovery-matrix.md`, #1).
- Canonical `(provider, host, owner/repo, issueNumber)` issue grouping with multi-worktree/multi-link preservation and unassigned/ambiguous visibility (#2).
- Live activity & attention state machine (`blocked`, `waiting`, `working`, `idle`, `unknown`), deduplication, reused-pane detection, detached agent isolation, and restart recovery (#3).
- Bilingual (`en` / `zh-CN`) searchable sidebar and unique-issue status bar (#4).
- Safe click-to-jump navigation with live re-resolution, multi-target chooser, reused-pane refusal, and workspace fallback (#5).
