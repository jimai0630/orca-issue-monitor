import { afterEach, assert, describe, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { SYNTHETIC_BASE_TIME } from './fixtures/discovery-fixtures'
import {
  buildSnapshot,
  completedSnapshot,
  runningPartialSnapshot,
  workflowDeliverySnapshot,
  workflowSnapshot
} from './fixtures/panel-fixtures'
import type { MonitorSnapshot, NavigateRequest, NavigateResult } from './protocol'
import * as panelModule from './panel'

let panel: TestPanel | undefined
afterEach(async () => {
  await panel?.unmount()
  panel = undefined
})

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

    // Waiting wins over concurrent work. An idle, ended turn still counts as open.
    assert.ok(panel.find({ testId: 'filter:all', text: /All\s*3/ }))
    assert.ok(panel.find({ testId: 'filter:attention', text: /Attn\s*2/ }))
    assert.ok(panel.find({ testId: 'filter:working', text: /Active\s*0/ }))
    assert.ok(panel.find({ testId: 'filter:idle', text: /Idle\s*1/ }))
    assert.ok(panel.find({ text: 'Live ▾' }))
    assert.ok(panel.find({ text: /2 other agents still working/ }))
    assert.equal(panel.find({ text: /Local preview|Inspect idle worktree/ }), null)
    assert.ok(panel.find({ type: 'ListItem', text: /Claude API.*Waiting/ }))
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Sync/ }), null)

    await panel.press({ testId: 'filter:attention' })
    assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
    await panel.press({ testId: 'filter:working' })
    assert.ok(panel.find({ type: 'EmptyState', label: 'No matching issues' }))
    await panel.press({ text: 'Clear filters' })
    assert.equal(panel.find({ testId: 'filter:all' })?.props.current, true)

    // Same issue number in two projects must keep independent disclosure state.
    await panel.press({ testId: 'repo:acme/alpha' })
    assert.equal(panel.find({ text: /Stabilize reconnect queue/ }), null)
    await panel.press({ type: 'ListItem', text: /#42.*Fix incremental sync/ })
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Idle/ }))
    await panel.press({ testId: 'repo:acme/alpha' })
    assert.ok(panel.find({ text: /Stabilize reconnect queue/ }))
    await panel.press({ text: '▾ 1 worktree · 1 agent' })
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Sync/ }), null)

    await panel.type({ label: 'Search issues' }, '#43')
    assert.ok(panel.find({ testId: 'filter:all', text: /All\s*3/ }))
    assert.ok(panel.find({ type: 'ListItem', text: /#43.*Audit retry/ }))
    assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
    await panel.type({ label: 'Search issues' }, '', { replace: true })
    await panel.select({ label: 'Project' }, 'acme/beta')
    assert.ok(panel.find({ testId: 'repo:acme/beta' }))
    assert.equal(panel.find({ testId: 'repo:acme/alpha' }), null)
    assert.ok(panel.find({ testId: 'filter:all', text: /All\s*1/ }))

    await panel.press({ text: '中文' })
    assert.ok(panel.find({ text: 'Issue 监控' }))
    assert.ok(panel.find({ testId: 'filter:idle', text: /空闲\s*1/ }))
    await panel.press({ testId: 'filter:idle' })
    await panel.press({ text: '▸ 1 工作树 · 1 Agent' })
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*空闲/ }))
    assert.equal(panel.find({ text: /本地预览|复核空闲工作树/ }), null)
    await panel.press({ text: 'EN' })
    assert.equal(panel.find({ testId: 'filter:idle' })?.props.current, true)
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Idle/ }))

    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('keeps the completed list reachable with no confirmed closures, even on an empty status tab', async () => {
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => buildSnapshot() } }),
      locale: 'en-US',
      theme: 'light'
    })
    await panel.press({ testId: 'filter:working' })
    await panel.toggle({ label: 'Completed (0)' })
    assert.ok(panel.find({ type: 'Text', text: /GitHub sync is off/ }))
    await panel.press({ testId: 'filter:idle' })
    assert.ok(panel.find({ testId: 'repo:acme/beta' }))
    assert.equal(panel.find({ testId: 'repo:completed:acme/beta' }), null)
    await panel.press({ text: '中文' })
    assert.ok(panel.find({ label: '已完成 (0)' }))
    assert.ok(panel.find({ type: 'Text', text: /空闲不会计为完成/ }))
    await panel.post('issues.updated', runningPartialSnapshot())
    assert.ok(panel.find({ type: 'Text', text: /暂无已完成的 Issue。已关闭/ }))
    await panel.post('issues.updated', completedSnapshot())
    assert.ok(panel.find({ label: '已完成 (1)' }))
    assert.ok(panel.find({ testId: 'repo:completed:acme/beta' }))
    assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
  })

  test('groups GitHub-confirmed closures independently and reveals completed-only search results', async () => {
    const snap = completedSnapshot()
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => snap } }),
      locale: 'en-US',
      theme: 'dark'
    })
    assert.ok(panel.find({ testId: 'filter:all', text: /All\s*2/ }))
    assert.ok(panel.find({ testId: 'filter:idle', text: /Idle\s*0/ }))
    assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
    assert.ok(panel.find({ label: 'Completed (1)' }))
    assert.equal(panel.find({ testId: 'repo:completed:acme/beta' }), null)
    await panel.type({ label: 'Search issues' }, 'cursor drift')
    assert.ok(panel.find({ testId: 'repo:completed:acme/beta' }))
    assert.equal(panel.find({ type: 'EmptyState' }), null)
    await panel.press({ type: 'ListItem', text: /#42.*Fix incremental sync/ })
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Idle/ }))
    await panel.toggle({ label: 'Completed (1)' })
    assert.equal(panel.find({ testId: 'repo:completed:acme/beta' }), null)
    await panel.type({ label: 'Search issues' }, '', { replace: true })
    await panel.press({ testId: 'filter:attention' })
    await panel.toggle({ label: 'Completed (1)' })
    assert.ok(panel.find({ testId: 'repo:completed:acme/beta' }))
    assert.ok(panel.find({ testId: 'repo:acme/alpha' }))
    await panel.select({ label: 'Project' }, 'acme/alpha')
    assert.ok(panel.find({ label: 'Completed (0)' }))
    assert.ok(panel.find({ type: 'Text', text: /No completed issues match/ }))
    assert.equal(panel.find({ testId: 'repo:completed:acme/beta' }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('uses agent type icons independently of session titles and status, with a detached fallback', async () => {
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': completedSnapshot } }),
      locale: 'en-US',
      theme: 'dark'
    })
    assert.equal(panel.find({ type: 'ListItem', text: /Claude API.*Waiting/ })?.props.icon, 'zap')
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Tests.*Working/ })?.props.icon, 'code')
    assert.equal(panel.find({ type: 'ListItem', text: /UI review.*Antigravity.*Working/ })?.props.icon, 'rocket')
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Tests.*Codex/ }), null)
    await panel.toggle({ label: 'Detached agents (1)' })
    const detached = panel.find({ type: 'ListItem', text: /Detached Agent.*Blocked/ })
    assert.equal(detached?.props.icon, 'agent')
    assert.equal(detached?.props.onPress, undefined)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('shows all source problems on request and keeps card choices across updates', async () => {
    const snap = runningPartialSnapshot()
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => snap } }),
      theme: 'light',
      locale: 'en-US'
    })
    assert.equal(panel.find({ type: 'Callout' }), null)
    await panel.press({ text: 'Partial ▾' })
    assert.ok(panel.find({ type: 'Callout', text: /Partial snapshot/ }))
    assert.ok(panel.find({ type: 'Callout', text: /GitHub is unreachable/ }))
    await panel.press({ text: 'Partial ▴' })
    assert.equal(panel.find({ type: 'Callout' }), null)

    assert.ok(panel.find({ testId: 'filter:working', text: /Active\s*1/ }))
    await panel.press({ testId: 'filter:working' })
    assert.equal(panel.find({ testId: 'repo:acme/alpha' }), null)
    const beta = snap.issues.find((issue) => issue.repoFullName === 'acme/beta')!
    assert.ok(panel.findAll({ type: 'Box' }).some((box) =>
      box.props.width === 3 && box.props.background === 'accent'
    ))
    assert.ok(panel.find({ text: '🔵 1 active' }))
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Working/ }))
    await panel.press({ testId: `title:${beta.canonicalKey}` })
    await panel.post('issues.updated', snap)
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Sync/ }), null)
    await panel.press({ text: '▸ 1 worktree · 1 agent' })
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync/ }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
  })

  test('keeps local PR readiness separate from pending remote CI on a collapsed card', async () => {
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': workflowDeliverySnapshot } }),
      theme: 'dark',
      locale: 'en-US'
    })
    await panel.press({ testId: 'filter:idle' })
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Sync/ }), null)
    assert.equal(panel.find({ testId: 'github:github.com:acme/beta#42' })?.props.border, 'success')
    assert.ok(panel.find({ type: 'Badge', text: 'Ready locally' }))
    assert.ok(panel.find({ type: 'Badge', text: 'PR #107 · CI pending' }))
    assert.ok(panel.find({ text: /Unverified checks: windows-smoke/ }))
    const segments = panel.findAll({ type: 'Box' }).filter((box) => box.props.height === 4)
    assert.equal(segments.length, 5)
    assert.ok(segments.every((box) => box.props.background === 'success'))
    await panel.press({ type: 'ListItem', text: /Fix incremental sync/ })
    assert.ok(panel.find({ text: 'Delivery: Waiting for CI' }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
  })

  test('sends exact agent identity and never dispatches a reused anonymous terminal handle', async () => {
    const snap = buildSnapshot()
    const idle = snap.issues.find((issue) => issue.repoFullName === 'acme/beta')!
    const agent = idle.agents[0]
    const navCalls: NavigateRequest[] = []
    panel = await mount(panelModule, {
      host: mockHost({
        requests: {
          'issues.snapshot': () => snap,
          'issues.navigate': (req: NavigateRequest): NavigateResult => {
            navCalls.push(req)
            return {
              status: 'stale', reason: 'terminal-missing', message: 'No terminal',
              fallbackWorkspaceId: agent.workspaceId, fallbackWorkspaceName: null
            }
          }
        }
      }),
      locale: 'en-US'
    })
    await panel.press({ testId: `title:${idle.canonicalKey}` })
    await panel.press({ testId: agent.sessionKey })
    assert.deepEqual(navCalls, [{
      workspaceId: agent.workspaceId, sessionId: agent.sessionId, terminalId: agent.terminalId
    }])
    assert.ok(panel.find({ type: 'Callout', text: /terminal pane is no longer open/ }))

    const reused = {
      ...agent, agentKind: 'Custom', sessionId: null, paneReused: true, stale: true
    }
    await panel.post('issues.updated', { ...snap, issues: [{ ...idle, agents: [reused] }] })
    assert.equal(panel.find({ testId: agent.sessionKey, text: /Codex Sync.*Custom/ })?.props.icon, 'agent')
    await panel.press({ testId: agent.sessionKey, text: /Pane reused.*Stale/ })
    assert.equal(navCalls.length, 1)
    assert.ok(panel.find({ type: 'Callout', text: /pane was reused/ }))
    assert.ok(panel.find({ role: 'button', text: 'Open workspace' }))
    assert.deepEqual(panel.errors, [])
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
    await panel.toggle({ label: '已完成 (0)' })
    assert.ok(panel.find({ type: 'Text', text: /暂无已完成的 Issue/ }))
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

    assert.equal(panel.find({ type: 'Callout' }), null)
    await panel.press({ text: 'Unavailable ▾' })
    assert.ok(panel.find({ type: 'Callout', text: /Local Orca CLI unavailable/ }))
    await panel.press({ text: 'Unavailable ▴' })
    assert.equal(panel.find({ type: 'Callout' }), null)
    assert.ok(panel.find({ text: /Extremely long synthetic issue title/ }))
    // Completed section header exists and stays collapsed by default
    const completedCollapsible = panel.find({ type: 'Collapsible', label: 'Completed (1)' })
    assert.ok(completedCollapsible)
    assert.equal(panel.find({ type: 'ListItem', text: /Archived synthetic/ }), null)
    await panel.toggle({ label: 'Completed (1)' })
    assert.ok(panel.find({ testId: 'repo:completed:acme/beta' }))
    assert.ok(panel.find({ type: 'ListItem', text: /Archived synthetic/ }))
    await panel.toggle({ label: 'Unassigned workspaces (2)' })
    assert.ok(panel.find({ text: 'alpha-scratch' }))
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
    await panel.press({ type: 'IconButton', label: 'Jump acme/alpha#42' })
    assert.deepEqual(navCalls[0], { issueKey: snap.issues[0].canonicalKey })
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
    const wfSnap = workflowSnapshot({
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
    assert.ok(panel.find({ text: 'Rework · Rev 2 · 2 review rounds' }))
    const segments = panel.findAll({ type: 'Box' }).filter((box) => box.props.height === 4)
    assert.equal(segments.length, 10)
    assert.deepEqual(segments.slice(0, 5).map((box) => box.props.background), [
      'accent', 'accent', 'accent', 'warning', 'muted'
    ])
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
    assert.equal(panel.find({ type: 'Text', text: /Earlier run completed/ }), null)
    await panel.toggle({ label: 'Stage history (6 active · 1 superseded)' })
    assert.ok(panel.find({ text: 'Current run: Run 2' }))
    assert.ok(panel.find({ type: 'Text', text: /Earlier run completed/ }))
    await panel.toggle({ label: 'Stage history (6 active · 1 superseded)' })
    assert.equal(panel.find({ type: 'Text', text: /Earlier run completed/ }), null)

    // Jump to original conversation passes session/workspace/terminal hints for live re-resolution
    const jumpConvButtons = panel.findAll({ role: 'button', text: 'Jump to original conversation' })
    assert.ok(jumpConvButtons.length >= 2)
    await panel.press(jumpConvButtons[0])
    assert.equal(navRequests.length, 1)
    assert.equal(navRequests[0].sessionId, 'sess-alpha-42-api')
    assert.equal(navRequests[0].workspaceId, 'repo-alpha::/synthetic/wt/alpha-42-api')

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

    assert.equal(panel.find({ type: 'Callout', text: /GitHub status sync degraded/ }), null)
    await panel.press({ text: 'Stale ▾' })
    assert.ok(panel.find({ type: 'Callout', text: /GitHub status sync degraded/ }))
    assert.ok(panel.find({ text: /GitHub is unreachable/i }))
    assert.ok(panel.find({ text: 'Delivery: PR merged · blocker remains' }))
    assert.ok(panel.find({ type: 'Badge', text: 'PR #105 · Merged · CI passing' }))
    assert.ok(panel.find({ type: 'Badge', text: 'Stale' }))
    assert.equal(panel.find({ text: 'Ready locally' }), null)
    assert.ok(panel.find({ text: /local workflow blocker still requires attention/i }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })
})
