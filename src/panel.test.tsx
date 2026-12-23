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
import {
  WORKFLOW_FIXTURE_ANALYSIS,
  WORKFLOW_FIXTURE_DEVELOPMENT,
  WORKFLOW_FIXTURE_PLAN_DECISION,
  WORKFLOW_FIXTURE_REVIEW,
  WORKFLOW_FIXTURE_REVIEW_DECISION,
  WORKFLOW_FIXTURE_REWORK,
  WORKFLOW_FIXTURE_SUPERSEDED_RUN
} from './fixtures/workflow-fixtures'
import { parseWorkflowEvent, type WorkflowEventV1 } from './domain/workflow-events'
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
      enableWorkflowFeed: false,
      enableGitHubSync: false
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

  test('renders workflow stages, revision 2 pending decision, interrupted handoff, superseded history, and never offers panel approvals (Issue #8)', async () => {
    const tracker = new ActivityTracker()
    for (const [workspaceId, agents] of Object.entries(SYNTHETIC_AGENTS_BY_WORKSPACE)) {
      tracker.reconcileWorkspaceAgents(workspaceId, agents, SYNTHETIC_BASE_TIME, true)
    }

    const rawEvents = [
      WORKFLOW_FIXTURE_SUPERSEDED_RUN,
      WORKFLOW_FIXTURE_ANALYSIS,
      WORKFLOW_FIXTURE_PLAN_DECISION,
      WORKFLOW_FIXTURE_DEVELOPMENT,
      WORKFLOW_FIXTURE_REVIEW_DECISION,
      WORKFLOW_FIXTURE_REVIEW,
      WORKFLOW_FIXTURE_REWORK,
      {
        schemaVersion: 1,
        eventId: 'evt-beta42-handoff',
        issue: {
          provider: 'github',
          host: 'github.com',
          owner: 'acme',
          repo: 'beta',
          number: 42,
          title: 'Fix incremental sync cursor drift in beta service'
        },
        run: { id: 'run-beta42-1' },
        sequence: 1,
        stage: 'review',
        revision: 1,
        actor: {
          kind: 'workflow',
          name: 'Beta Coordinator',
          workspaceId: 'repo-beta::/synthetic/wt/beta-42',
          terminalId: 'term-beta-42-old',
          sessionId: 'sess-beta-42'
        },
        observedAt: SYNTHETIC_BASE_TIME - 1_000,
        summary: 'Handoff to reviewer interrupted after reconnect.',
        action: { kind: 'handoff', label: 'Verify handoff', handoffState: 'interrupted' },
        outcome: { status: 'handoff-interrupted' }
      }
    ]
    const parsedEvents: WorkflowEventV1[] = []
    for (const item of rawEvents) {
      const r = parseWorkflowEvent(item)
      assert.equal(r.ok, true)
      if (r.ok) parsedEvents.push(r.event)
    }

    const wfSnap = reconcileSnapshot({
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
      workflowFeedStatus: 'ok',
      lastWorkflowSyncAt: SYNTHETIC_BASE_TIME,
      workflowEvents: parsedEvents,
      workflowFeedStale: false,
      agentsByWorkspace: new Map(
        Object.keys(SYNTHETIC_AGENTS_BY_WORKSPACE).map((id) => [id, tracker.getForWorkspace(id)])
      ),
      detachedAgents: [],
      previousSnapshot: null,
      settings: {
        language: 'en',
        enableCliDiscovery: true,
        showUnassignedByDefault: false,
        enableWorkflowFeed: true,
        enableGitHubSync: false
      }
    })

    const navRequests: NavigateRequest[] = []
    const host = mockHost({
      requests: {
        'issues.snapshot': () => wfSnap,
        'issues.refresh': () => wfSnap,
        'issues.navigate': (input: unknown): NavigateResult => {
          const req = input as NavigateRequest
          navRequests.push(req)
          return {
            status: 'focused',
            kind: 'terminal',
            workspaceId: req.workspaceId ?? 'repo-alpha::/synthetic/wt/alpha-42-api',
            terminalId: 'term-reconnected-live',
            sessionId: req.sessionId ?? null
          }
        }
      }
    })

    panel = await mount(panelModule, { host, locale: 'en-US', theme: 'dark' })

    // Stage, revision, review rounds, and distinct pauses rendered
    assert.ok(panel.find({ text: 'Stage: Rework' }))
    assert.ok(panel.find({ text: 'Rev 2' }))
    assert.ok(panel.find({ text: '2 review rounds' }))
    assert.ok(panel.find({ type: 'Callout', text: /Requested decision · Approve revision 2/ }))
    assert.ok(panel.find({ type: 'Callout', text: /Uncertain handoff · Verify handoff/ }))
    assert.ok(panel.find({ text: /panel is read-only/i }))

    // Never renders an Approve or Reject button in the panel
    const allButtons = panel.findAll({ role: 'button' })
    for (const btn of allButtons) {
      const label = JSON.stringify(btn)
      assert.equal(/"Approve"|"Reject"|"Confirm approval"/i.test(label), false)
    }

    // Stage history collapsible includes both active and superseded events
    const historyCollapsible = panel.find({
      type: 'Collapsible',
      label: 'Stage history (6 active · 1 superseded)'
    })
    assert.ok(historyCollapsible)

    // Jump to original conversation passes session/workspace/terminal hints for live re-resolution
    const jumpConvButtons = panel.findAll({ role: 'button', text: 'Jump to original conversation' })
    assert.ok(jumpConvButtons.length >= 2)
    await panel.press(jumpConvButtons[0])
    assert.equal(navRequests.length, 1)
    assert.ok(navRequests[0].sessionId)

    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('renders GitHub delivery phases, merged-with-blocker warning, and offline degraded banner (Issue #10)', async () => {
    const base = buildSnapshot()
    const withGitHub: MonitorSnapshot = {
      ...base,
      issues: [
        {
          ...base.issues[0],
          github: {
            issueState: 'closed',
            issueClosedReason: 'COMPLETED',
            matchedPrs: [
              {
                number: 105,
                title: 'Fix reconnect queue',
                url: 'https://github.com/acme/alpha/pull/105',
                state: 'merged',
                ciState: 'passing',
                headRepoFullName: 'acme/alpha',
                headBranch: 'feat/issue-42-api',
                matchConfidence: 'explicit-link',
                failedChecks: [],
                pendingChecks: []
              }
            ],
            ambiguousPrs: [],
            primaryPr: {
              number: 105,
              title: 'Fix reconnect queue',
              url: 'https://github.com/acme/alpha/pull/105',
              state: 'merged',
              ciState: 'passing',
              headRepoFullName: 'acme/alpha',
              headBranch: 'feat/issue-42-api',
              matchConfidence: 'explicit-link',
              failedChecks: [],
              pendingChecks: []
            },
            deliveryPhase: 'merged-with-blocker',
            hasRemainingWorkflowBlocker: true,
            stale: true,
            syncedAt: SYNTHETIC_BASE_TIME - 30_000,
            errorKind: 'offline'
          }
        }
      ],
      sourceHealth: {
        ...base.sourceHealth,
        github: 'stale',
        githubErrorKind: 'offline'
      }
    }

    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => withGitHub } }),
      theme: 'dark',
      locale: 'en-US'
    })

    assert.ok(panel.find({ type: 'Callout', text: /GitHub status sync degraded/ }))
    assert.ok(panel.find({ text: /GitHub is unreachable/i }))
    assert.ok(panel.find({ text: 'Delivery: PR merged · blocker remains' }))
    assert.ok(panel.find({ text: /PR #105 \(Merged · CI passing\)/ }))
    assert.ok(panel.find({ text: /local workflow blocker still requires attention/i }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })
})
