import { assert, describe, test } from 'orca/testing'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE,
  SYNTHETIC_BASE_TIME,
  SYNTHETIC_CLI_WORKTREES,
  SYNTHETIC_HOST_WORKSPACES,
  SYNTHETIC_PROJECTS
} from '../fixtures/discovery-fixtures'
import {
  WORKFLOW_FIXTURE_ANALYSIS,
  WORKFLOW_FIXTURE_DEVELOPMENT,
  WORKFLOW_FIXTURE_PLAN_DECISION,
  WORKFLOW_FIXTURE_REVIEW,
  WORKFLOW_FIXTURE_REVIEW_DECISION,
  WORKFLOW_FIXTURE_REWORK,
  WORKFLOW_FIXTURE_SUPERSEDED_RUN
} from '../fixtures/workflow-fixtures'
import { ActivityTracker } from './activity'
import { reconcileSnapshot } from './grouping'
import { parseWorkflowEvent, type WorkflowEventV1 } from './workflow-events'
import { deriveIssueWorkflowProgress } from './workflow-state'

function mustParse(raw: unknown): WorkflowEventV1 {
  const res = parseWorkflowEvent(raw)
  assert.equal(res.ok, true)
  if (!res.ok) throw new Error('Expected valid fixture')
  return res.event
}

describe('Workflow stage history, review rounds and pending pauses (Issue #8)', () => {
  test('tracks revision 1 returned for fixes and revision 2 awaiting its own approval while retaining superseded runs', () => {
    const events: WorkflowEventV1[] = [
      mustParse(WORKFLOW_FIXTURE_SUPERSEDED_RUN),
      mustParse(WORKFLOW_FIXTURE_ANALYSIS),
      mustParse(WORKFLOW_FIXTURE_PLAN_DECISION),
      mustParse(WORKFLOW_FIXTURE_DEVELOPMENT),
      mustParse(WORKFLOW_FIXTURE_REVIEW_DECISION),
      mustParse(WORKFLOW_FIXTURE_REVIEW),
      mustParse(WORKFLOW_FIXTURE_REWORK)
    ]

    const progress = deriveIssueWorkflowProgress(events, [], false)
    assert.ok(progress)
    assert.equal(progress.activeRunId, 'run-alpha42-2')
    assert.equal(progress.stage, 'rework')
    assert.equal(progress.revision, 2)
    assert.equal(progress.reviewRounds, 2)
    assert.equal(progress.pause?.kind, 'decision')
    assert.equal(progress.pause?.revision, 2)
    assert.equal(progress.pause?.decisionScope, 'review')
    assert.equal(progress.activeEvents.length, 6)

    // Superseded run 1 is preserved in history and does not override active run 2
    assert.equal(progress.supersededRuns.length, 1)
    assert.equal(progress.supersededRuns[0].runId, 'run-alpha42-1')
    assert.equal(progress.supersededRuns[0].supersededByRunId, 'run-alpha42-2')
    assert.equal(progress.supersededEvents.length, 1)
    assert.equal(progress.supersededEvents[0].superseded, true)

    // Revision 1 returned for fixes is visible in stage history
    const rev1Review = progress.activeEvents.find((e) => e.stage === 'review' && e.revision === 1)
    assert.equal(rev1Review?.outcomeStatus, 'changes-requested')
  })

  test('distinguishes requested decision, agent prompt, workflow blockage, and interrupted handoff', () => {
    const decision = deriveIssueWorkflowProgress([mustParse(WORKFLOW_FIXTURE_PLAN_DECISION)], [], false)
    assert.equal(decision?.pause?.kind, 'decision')

    const blockage = deriveIssueWorkflowProgress([mustParse(WORKFLOW_FIXTURE_REVIEW)], [], false)
    assert.equal(blockage?.pause?.kind, 'workflow-blockage')
    assert.deepEqual(blockage?.pause?.blockers, ['Missing closed-terminal guard on reconnect'])

    const promptEvent = mustParse({
      ...WORKFLOW_FIXTURE_DEVELOPMENT,
      action: { kind: 'prompt', label: 'Agent asked for env confirmation' },
      outcome: { status: 'in-progress' }
    })
    const prompt = deriveIssueWorkflowProgress([promptEvent], [], false)
    assert.equal(prompt?.pause?.kind, 'agent-prompt')

    const handoffEvent = mustParse({
      ...WORKFLOW_FIXTURE_DEVELOPMENT,
      sequence: 6,
      action: {
        kind: 'handoff',
        label: 'Handoff to reviewer interrupted',
        detail: 'Reviewer worker disconnected before acknowledging revision 2.',
        handoffState: 'interrupted'
      },
      outcome: { status: 'handoff-interrupted' }
    })
    const handoff = deriveIssueWorkflowProgress([handoffEvent], [], false)
    assert.equal(handoff?.pause?.kind, 'uncertain-handoff')
    assert.equal(handoff?.pause?.handoffState, 'interrupted')
  })

  test('reconciles workflow stages and pauses into IssueGroup with attention-first ordering', () => {
    const tracker = new ActivityTracker()
    for (const [wsId, agents] of Object.entries(SYNTHETIC_AGENTS_BY_WORKSPACE)) {
      tracker.reconcileWorkspaceAgents(wsId, agents, SYNTHETIC_BASE_TIME, true)
    }

    const betaHandoff = mustParse({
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

    const snap = reconcileSnapshot({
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
      workflowEvents: [
        mustParse(WORKFLOW_FIXTURE_SUPERSEDED_RUN),
        mustParse(WORKFLOW_FIXTURE_REVIEW),
        mustParse(WORKFLOW_FIXTURE_REWORK),
        betaHandoff
      ],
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

    const alpha42 = snap.issues.find((i) => i.canonicalKey === 'github:github.com:acme/alpha#42')
    const beta42 = snap.issues.find((i) => i.canonicalKey === 'github:github.com:acme/beta#42')
    assert.equal(alpha42?.workflowStage, 'rework')
    assert.equal(alpha42?.nextAction, 'jump-decision')
    assert.equal(beta42?.workflowStage, 'review')
    assert.equal(beta42?.needsAttention, true)
    assert.equal(beta42?.nextAction, 'jump-handoff')
    assert.equal(beta42?.workflow?.pause?.conversationTarget?.terminalId, 'term-beta-42-old')
    assert.equal(beta42?.workflow?.pause?.conversationTarget?.sessionId, 'sess-beta-42')
  })
})
