# Validation & Cross-Platform Evidence Matrix

This document records the verification evidence for Milestone `v0.3.0` / Issue #11 ("Validate privacy, permissions and cross-platform behavior").

---

## 1. Automated Verification Summary

Verified on **macOS 26.6.1 (Apple Silicon, arm64)** with **Orca 1.4.319** (Plugin Host API `1.10`, manifest format `2`):

| Check | Command | Result | Scope |
| --- | --- | --- | --- |
| Type checking | `tsc --noEmit` | **Passed (0 errors)** | Strict TypeScript across worker, domain, panel, and tests |
| Manifest & grant validation | `orca plugin validate . --json` | **Passed (`valid: true`, 0 errors)** | Format 2 manifest, capabilities, settings, contributions |
| Unit & integration test suite | `orca plugin test .` | **Passed (63/63 tests across 12 suites, ~413 ms)** | Grouping, identity, activity, navigation, workflow schema, bounded feed reader, stage/pause state, local PR readiness, GitHub reconciliation & client, panel UI, worker restart, privacy/latency |
| Static & scenario panel check | `orca plugin check . --json` | **Passed (0 issues, 0 warnings across 6 scenarios)** | Light/dark themes, EN & zh-CN, long titles, degraded CLI, workflow stages/readiness, worker fallback |
| Package inspection | `orca plugin inspect . --json` | **Passed** | Confirmed least-privilege grants, stable ID `issue-monitor`, and clean release file set |
| Live Orca desktop reload | `orca plugin dev reload . --json` | **Passed (`approval: already-approved`, `restarts: 0`)** | Verified live panel render at 360px/420px and status bar with zero logged errors |

---

## 2. Behavioral Verification Evidence

| Verification Area | Method | Result |
| --- | --- | --- |
| **Worker restart recovery** | `src/worker.test.ts` + `src/worker/workflow-feed.test.ts` | Cached issue links, agents, and workflow events recover cleanly on activation and remain marked `stale` until live sources confirm. |
| **Offline recovery** | `src/validation.test.ts` + `src/worker/github-client.test.ts` | Offline GitHub (`dial tcp: no such host`) and missing CLI (`ENOENT`) degrade gracefully with localized callouts while local Host API tracking continues unaffected. |
| **Keyboard navigation & accessibility** | `src/validation.test.ts` + `orca plugin check` | All interactive controls (search input, project selector, language toggle, refresh button, jump buttons, collapsibles, lists) expose explicit accessible labels/roles and use native Orca focus/keyboard primitives with zero panel warnings. |
| **Bilingual (`en` & `zh-CN`)** | `src/panel.test.tsx` + `src/validation.test.ts` | Both locales verified across panel headings, badges, pauses, readiness reasons, GitHub phases, degraded callouts, and status bar. |
| **Themes (`light` & `dark`)** | `src/panel.test.tsx` + `src/validation.test.ts` + `orca plugin check` | Panel reads `env.theme` and uses semantic Orca tones (`neutral`, `accent`, `success`, `warning`, `danger`) with explicit text labels for all state badges. |
| **Concurrent local issue latency** | `src/validation.test.ts` | **25 concurrent issues (50 worktrees, 50 live agents)**: full activation + initial reconciliation + **20 live `agent.status.changed` updates** completed in **68.7 ms total** (~3.4 ms/event average, well below interactive UI frame budgets). |
| **Private-data release audit** | Automated scan across all tracked `git ls-files` | **0 findings** for local user paths (`/Users/...`, `/home/...`, `C:\Users\...`), private repositories, or real credentials. Live `.orca/shots/` screenshots remain gitignored and excluded from release assets. |

---

## 3. Cross-Platform Evidence Matrix (macOS, Windows, Linux)

| Platform | Automated Unit/Panel Tests | Live Orca Desktop Verification | CLI Discovery (`orca`) | Bounded Workflow Feed (`node:fs`) | Opt-in GitHub Sync (`gh`) | Notes & Cross-Platform Safeguards |
| --- | --- | --- | --- | --- | --- | --- |
| **macOS** (26.6.1, arm64, Orca 1.4.319) | **Verified** (63/63 pass) | **Verified** (dev reload + 360px/420px/status-bar shots) | **Verified** | **Verified** (traversal, symlink, incremental NDJSON, snapshot) | **Verified** (unit & mock GraphQL; live opt-in off by default) | Primary development & verification platform. |
| **Windows** (x64 / arm64) | **Untested on native OS** | **Untested on native OS** | **Untested on native OS** | **Untested on native OS** | **Untested on native OS** | Code safeguards in place: `execFile` with `windowsHide: true` (no shell interpolation), `node:path` resolution, both `/` and `\` checked for `..` traversal, optional `cliPath`/`ghPath` overrides. Requires native Windows validation before removing beta label. |
| **Linux** (x64 / arm64) | **Untested on native OS** | **Untested on native OS** | **Untested on native OS** | **Untested on native OS** | **Untested on native OS** | Code safeguards in place: standard POSIX `lstat`/`realpath`/`execFile`, no macOS-specific APIs, no `secrets:own` dependency (avoids Linux `basic_text` keyring failure). Requires native Linux desktop & headless Orca validation before removing beta label. |

> Untested OS combinations are marked **Untested on native OS** explicitly so evaluators know exactly what has and has not been empirically verified on hardware.
