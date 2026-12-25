# v0.3.0 Community Beta Release Checklist

## 1. Local Release Candidate Verification (Completed)

- [x] Manifest format `2`, stable ID `issue-monitor`, license `MIT`, engine floor `engines.orca >= 1.4.259`, version `0.3.0`.
- [x] Least-privilege capabilities verified (`workspace:read`, `workspace:write`, `agent:read`, `storage:own`, `settings:own`; no `terminal:send`, `terminal:read`, `agent:launch`, `secrets:own`, `history:read`).
- [x] Optional integrations disabled by default (`enableWorkflowFeed: false`, `enableGitHubSync: false`).
- [x] Bilingual READMEs (`README.md`, `README.zh-CN.md`), setup & troubleshooting guides (`docs/setup-and-troubleshooting*.md`), privacy notes (`docs/privacy-and-permissions.md`), changelog (`CHANGELOG.md`), and 100% synthetic cover & screenshots (`assets/`).
- [x] `tsc --noEmit`, `orca plugin validate . --json`, `orca plugin test .`, `orca plugin check . --json`, `orca plugin inspect . --json`, and `orca plugin release-entry . --json` passed.
- [x] Private-data audit across tracked git files returned 0 findings.
- [x] Live macOS Orca 1.4.319 dev reload and panel/status-bar screenshots captured locally in `.orca/shots/` (gitignored).

## 2. Pending Maintainer Sign-Off & Remote Publishing Steps

The following actions are intentionally held until maintainer sign-off and merge to `main`:

- [ ] Merge `feat/orca-issue-monitor-development` to `main` and push.
- [ ] Create and push immutable annotated tag `v0.3.0`:
  ```sh
  git tag -a v0.3.0 -m "v0.3.0: Orca Issue Monitor community beta"
  git push origin v0.3.0
  ```
- [ ] Add GitHub repository topic `orca-plugin`:
  ```sh
  gh repo edit jimai0630/orca-issue-monitor --add-topic orca-plugin
  ```
- [ ] Verify Orca plugin directory / catalog entry using `orca plugin release-entry . --json`.
- [ ] Run a clean remote install test on a fresh environment (`orca plugin install https://github.com/jimai0630/orca-issue-monitor#v0.3.0`) and record the result.
- [ ] Validate native Windows and Linux environments to clear the `Untested on native OS` entries in [docs/validation-evidence-matrix.md](validation-evidence-matrix.md).
