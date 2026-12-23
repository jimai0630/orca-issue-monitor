import { afterEach, assert, describe, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { ActivityTracker } from './domain/activity'
import { reconcileSnapshot } from './domain/grouping'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE,
  SYNTHETIC_BASE_TIME,
  SYNTHETIC_CLI_WORKTREES,
  SYNTHETIC_DETACHED_EVENT,
  SYNTHETIC_HOST_WORKSPACES,
  SYNTHETIC_PROJECTS
} from './fixtures/discovery-fixtures'
import type { MonitorSnapshot, NavigateRequest, NavigateResult } from './protocol'
import * as panelModule from './panel'

let panel: TestPanel | undefined
afterEach(async () => {
  await panel?.unmount()
  panel = undefined
})

function buildSnapshot(overrides?: Partial<MonitorSnapshot>): MonitorSnapshot {
  const tracker = new ActivityTracker()
  for (const [workspaceId, agents] of Object.entries(SYNTHETIC_AGENTS_BY_WORKSPACE)) {
    tracker.reconcileWorkspaceAgents(workspaceId, agents, SYNTHETIC_BASE_TIME, true)
  }
  tracker.applyEvent(SYNTHETIC_DETACHED_EVENT)

  const base = reconcileSnapshot({
    now: SYNTHETIC_BASE_TIME,
    hostWorkspaces: SYNTHETIC_HOST_WORKSPACES,
    hostProjects: SYNTHETIC_PROJECTS,
    hostTruncated: false,
    hostStatus: 'ok',
    cliWorktrees: SYNTHETIC_CLI_WORKTREES,
    cliTruncated: false,
    cliStatus: 'ok',
    omittedHosts: [],
    degradedReason: null,
    lastHostSyncAt: SYNTHETIC_BASE_TIME,
    lastCliSyncAt: SYNTHETIC_BASE_TIME,
    agentsByWorkspace: new Map(
      Object.keys(SYNTHETIC_AGENTS_BY_WORKSPACE).map((id) => [id, tracker.getForWorkspace(id)])
    ),
    detachedAgents: tracker.getDetached(),
    previousSnapshot: null,
    settings: {
      language: 'auto',
      enableCliDiscovery: true,
      showUnassignedByDefault: false,
      enableWorkflowFeed: false
    }
  })

  return { ...base, ...overrides }
}

describe('Searchable bilingual Issue Monitor sidebar panel (Issues #4 & #5)', () => {
  test('renders attention-first issues, separates stage from activity, searches, filters by project, and switches languages', async () => {
    const snap = buildSnapshot()
    const host = mockHost({
      requests: {
        'issues.snapshot': () => snap,
        'issues.refresh': () => snap
      }
    })

    panel = await mount(panelModule, { host, locale: 'en-US', theme: 'dark' })

    // Summary counts unique issues, attention, and source freshness with explicit text
    assert.ok(panel.find({ text: '3 issues' }))
    assert.ok(panel.find({ text: '2 need attention' }))
    assert.ok(panel.find({ text: 'Sources: Live' }))
    assert.ok(panel.find({ text: 'Stage: Local preview' }))
    assert.ok(panel.find({ text: 'Activity: Waiting' }))
    assert.ok(panel.find({ text: /2 other agents still working/ }))
    assert.ok(panel.find({ text: /Inspect idle worktree \(turn ended — not complete\)/ }))

    // Search by repository / number / title
    await panel.type({ label: 'Search issues' }, '#43')
    assert.ok(panel.find({ text: 'acme/alpha#43' }))
    assert.equal(panel.find({ text: 'acme/beta#42' }), null)

    // Clear search and filter by project
    await panel.type({ label: 'Search issues' }, '', { replace: true })
    await panel.select({ label: 'Project' }, 'acme/beta')
    assert.ok(panel.find({ text: 'acme/beta#42' }))
    assert.equal(panel.find({ text: 'acme/alpha#42' }), null)

    // Switch to Simplified Chinese via panel toggle
    await panel.press({ text: '中文' })
    assert.ok(panel.find({ text: 'Issue 监控' }))
    assert.ok(panel.find({ text: '3 个 Issue' }))
    assert.ok(panel.find({ text: '阶段: 本地预览' }))

    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('renders empty, loading, degraded, long-title, and collapsed completed states cleanly in light and dark themes', async () => {
    // 1. Loading state
    const loadingSnap = buildSnapshot({ loading: true })
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => loadingSnap } }),
      theme: 'light',
      locale: 'en-US'
    })
    assert.ok(panel.find({ text: 'Loading linked issues…' }))
    assert.deepEqual(panel.errors, [])
    await panel.unmount()

    // 2. Empty state in zh-CN dark theme
    const emptySnap = buildSnapshot({
      issues: [],
      projects: [],
      uniqueIssueCount: 0,
      attentionIssueCount: 0,
      workingIssueCount: 0
    })
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => emptySnap } }),
      theme: 'dark',
      locale: 'zh-CN'
    })
    assert.ok(panel.find({ label: '暂无已关联的 GitHub Issue' }))
    assert.deepEqual(panel.errors, [])
    await panel.unmount()

    // 3. Degraded CLI unavailable + long title + completed row collapsed by default
    const base = buildSnapshot()
    const degradedWithCompleted: MonitorSnapshot = {
      ...base,
      issues: [
        {
          ...base.issues[0],
          title:
            'Extremely long synthetic issue title designed to test truncation and wrapping inside a 320px and 420px Orca sidebar panel without overflow'
        },
        {
          ...base.issues[2],
          completed: true,
          title: 'Archived synthetic issue kept collapsed by default'
        }
      ],
      sourceHealth: {
        ...base.sourceHealth,
        cli: 'unavailable',
        degradedReason: 'cli-not-found'
      }
    }

    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => degradedWithCompleted } }),
      theme: 'light',
      locale: 'en-US'
    })

    assert.ok(panel.find({ type: 'Callout', text: /Local Orca CLI unavailable/ }))
    assert.ok(panel.find({ text: /Extremely long synthetic issue title/ }))
    // Completed section header exists and stays collapsed by default
    const completedCollapsible = panel.find({ type: 'Collapsible', label: 'Completed (1)' })
    assert.ok(completedCollapsible)
    assert.equal(panel.find({ text: 'Archived synthetic issue kept collapsed by default' }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('presents live destination chooser on multi-target jump and safe workspace fallback on reused pane', async () => {
    const snap = buildSnapshot()
    const navCalls: NavigateRequest[] = []

    const host = mockHost({
      requests: {
        'issues.snapshot': () => snap,
        'issues.refresh': () => snap,
        'issues.navigate': (input: unknown): NavigateResult => {
          const req = input as NavigateRequest
          navCalls.push(req)
          if (req.issueKey) {
            return {
              status: 'choose',
              reason: 'multiple-targets',
              targets: [
                {
                  kind: 'terminal',
                  workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
                  workspaceName: 'alpha-42-api',
                  branch: 'feat/issue-42-api',
                  terminalId: 'term-alpha-42-waiting',
                  sessionId: 'sess-alpha-42-api',
                  agentTitle: 'Claude API',
                  activityState: 'waiting',
                  label: 'alpha-42-api · Claude API'
                },
                {
                  kind: 'terminal',
                  workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-ui',
                  workspaceName: 'alpha-42-ui',
                  branch: 'feat/issue-42-ui',
                  terminalId: 'term-alpha-42-ui',
                  sessionId: 'sess-alpha-42-ui',
                  agentTitle: 'Claude UI',
                  activityState: 'working',
                  label: 'alpha-42-ui · Claude UI'
                }
              ]
            }
          }
          if (req.preferWorkspaceOnly) {
            return {
              status: 'focused',
              kind: 'workspace',
              workspaceId: req.workspaceId!,
              terminalId: null,
              sessionId: null
            }
          }
          return {
            status: 'stale',
            reason: 'pane-reused',
            message: 'Pane reused',
            fallbackWorkspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
            fallbackWorkspaceName: 'alpha-42-api'
          }
        }
      }
    })

    panel = await mount(panelModule, { host, locale: 'en-US', theme: 'dark' })

    // Press Jump on first issue -> opens destination chooser
    const jumpButtons = panel.findAll({ role: 'button', text: 'Jump' })
    assert.ok(jumpButtons.length > 0)
    await panel.press(jumpButtons[0])
    assert.ok(panel.find({ label: 'Choose a live destination' }))

    // Pick destination -> worker reports pane-reused -> offers Open workspace fallback
    await panel.press({ label: 'alpha-42-api · Claude API' })
    assert.ok(panel.find({ type: 'Callout', text: /Could not focus target directly/ }))
    assert.ok(panel.find({ text: /pane was reused/i }))

    // Click Open workspace fallback -> succeeds and clears stale notice
    await panel.press({ role: 'button', text: 'Open workspace' })
    assert.equal(panel.find({ type: 'Callout', text: /Could not focus target directly/ }), null)
    assert.equal(navCalls.length, 3)
    assert.equal(navCalls[2].preferWorkspaceOnly, true)

    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })
})
