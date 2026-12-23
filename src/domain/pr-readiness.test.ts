import { assert, describe, test } from 'orca/testing'
import { SYNTHETIC_BASE_TIME } from '../fixtures/discovery-fixtures'
import {
  WORKFLOW_FIXTURE_FINALIZATION,
  WORKFLOW_FIXTURE_SUPERSEDED_RUN
} from '../fixtures/workflow-fixtures'
import type { AgentRecord, LocalPrReadinessReason, LocalPrReadinessState, WorktreeSummary } from '../protocol'
import { deriveLocalPrReadiness } from './pr-readiness'
import { parseWorkflowEvent, type WorkflowEventV1 } from './workflow-events'
import { deriveIssueWorkflowProgress } from './workflow-state'

function mustParse(raw: unknown): WorkflowEventV1 {
  const res = parseWorkflowEvent(raw)
  assert.equal(res.ok, true)
  if (!res.ok) throw new Error('Expected valid fixture')
  return res.event
}

function makeIdleWorktree(overrides?: Partial<WorktreeSummary>): WorktreeSummary {
  return {
    workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
    kind: 'worktree',
    name: 'alpha-42-api',
    branch: 'feat/issue-42-api',
    path: '/synthetic/wt/alpha-42-api',
    hostId: 'local',
    projectId: 'github:acme/alpha',
    projectName: 'alpha',
    pullRequests: [],
    agents: [],
    stale: false,
    lastObservedAt: SYNTHETIC_BASE_TIME - 60_000,
    ...overrides
  }
}

function makeAgent(overrides?: Partial<AgentRecord>): AgentRecord {
  return {
    sessionKey: 'session:sess-1',
    sessionId: 'sess-1',
    workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
    terminalId: 'term-1',
    paneKey: 'pane-1',
    title: 'Claude Dev',
    agentKind: 'claude',
    taskTitle: null,
    activityState: 'idle',
    rawState: 'done',
    turnEnded: true,
    lastOutcome: 'success',
    stateStartedAt: SYNTHETIC_BASE_TIME - 120_000,
    lastObservedAt: SYNTHETIC_BASE_TIME - 120_000,
    live: true,
    stale: false,
    paneReused: false,
    detached: false,
    ...overrides
  }
}

interface ReadinessCase {
  name: string
  events: unknown[]
  worktrees?: WorktreeSummary[]
  agents?: AgentRecord[]
  feedStale?: boolean
  expectedState: LocalPrReadinessState
  mustIncludeReasons: LocalPrReadinessReason[]
  expectedUnverifiedChecks?: string[]
  expectedExistingPrs?: number[]
}

describe('Local PR readiness derivation (Issue #9)', () => {
  const cases: ReadinessCase[] = [
    {
      name: 'passing candidate with explicit ready, passing independent review, finalization, and no blockers',
      events: [WORKFLOW_FIXTURE_FINALIZATION],
      worktrees: [makeIdleWorktree()],
      agents: [makeAgent()],
      expectedState: 'ready',
      mustIncludeReasons: []
    },
    {
      name: 'passing candidate still surfaces unverified/skipped checks transparently',
      events: [
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          outcome: {
            ...WORKFLOW_FIXTURE_FINALIZATION.outcome,
            checks: [
              { name: 'unit-tests', status: 'passed' },
              { name: 'windows-smoke', status: 'unverified' },
              { name: 'e2e-optional', status: 'skipped' }
            ]
          }
        }
      ],
      worktrees: [makeIdleWorktree()],
      expectedState: 'ready',
      mustIncludeReasons: [],
      expectedUnverifiedChecks: ['e2e-optional', 'windows-smoke']
    },
    {
      name: 'conditional independent review or conditional outcome never grants green light',
      events: [
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          outcome: {
            status: 'conditional',
            independentReview: 'conditional',
            finalizationPassed: true,
            blockers: []
          }
        }
      ],
      worktrees: [makeIdleWorktree()],
      expectedState: 'not-ready',
      mustIncludeReasons: ['conditional-review-or-outcome']
    },
    {
      name: 'retired / superseded run cannot satisfy readiness even if it once passed',
      events: [WORKFLOW_FIXTURE_SUPERSEDED_RUN],
      worktrees: [makeIdleWorktree()],
      expectedState: 'invalidated',
      mustIncludeReasons: ['run-retired-or-superseded', 'missing-explicit-ready']
    },
    {
      name: 'changed code via dirty worktree invalidates readiness',
      events: [
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          candidate: {
            ...WORKFLOW_FIXTURE_FINALIZATION.candidate,
            worktreeDirty: true
          }
        }
      ],
      worktrees: [makeIdleWorktree()],
      expectedState: 'invalidated',
      mustIncludeReasons: ['changed-work-dirty']
    },
    {
      name: 'changed code via newer commitSha after passing review invalidates readiness',
      events: [
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          sequence: 6,
          stage: 'review',
          outcome: {
            status: 'in-progress',
            independentReview: 'passed',
            finalizationPassed: null
          }
        },
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          sequence: 7,
          stage: 'finalization',
          candidate: {
            ...WORKFLOW_FIXTURE_FINALIZATION.candidate,
            commitSha: '9999999'
          },
          outcome: {
            status: 'ready',
            independentReview: null,
            finalizationPassed: true
          }
        }
      ],
      worktrees: [makeIdleWorktree()],
      expectedState: 'invalidated',
      mustIncludeReasons: ['changed-work-candidate-mismatch', 'missing-independent-review']
    },
    {
      name: 'changed branch on live worktree invalidates candidate readiness',
      events: [WORKFLOW_FIXTURE_FINALIZATION],
      worktrees: [makeIdleWorktree({ branch: 'feat/issue-42-reworked-branch' })],
      expectedState: 'invalidated',
      mustIncludeReasons: ['changed-work-candidate-mismatch']
    },
    {
      name: 'live agent actively working after finalization invalidates readiness',
      events: [WORKFLOW_FIXTURE_FINALIZATION],
      worktrees: [makeIdleWorktree()],
      agents: [
        makeAgent({
          activityState: 'working',
          rawState: 'working',
          turnEnded: false,
          stateStartedAt: SYNTHETIC_BASE_TIME - 10_000,
          lastObservedAt: SYNTHETIC_BASE_TIME - 10_000
        })
      ],
      expectedState: 'invalidated',
      mustIncludeReasons: ['active-work-after-finalization']
    },
    {
      name: 'newer revision does not inherit approval from revision 1',
      events: [
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          sequence: 5,
          revision: 1,
          candidate: { ...WORKFLOW_FIXTURE_FINALIZATION.candidate, id: 'cand-rev1' }
        },
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          sequence: 6,
          stage: 'rework',
          revision: 2,
          candidate: { ...WORKFLOW_FIXTURE_FINALIZATION.candidate, id: 'cand-rev2', commitSha: 'beef222' },
          outcome: {
            status: 'in-progress',
            independentReview: 'pending',
            finalizationPassed: false
          }
        }
      ],
      worktrees: [makeIdleWorktree()],
      expectedState: 'invalidated',
      mustIncludeReasons: ['newer-revision', 'missing-independent-review', 'missing-finalization']
    },
    {
      name: 'stale workflow feed invalidates readiness',
      events: [WORKFLOW_FIXTURE_FINALIZATION],
      worktrees: [makeIdleWorktree()],
      feedStale: true,
      expectedState: 'invalidated',
      mustIncludeReasons: ['stale-evidence']
    },
    {
      name: 'unresolved handoff invalidates readiness',
      events: [
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          action: { kind: 'handoff', label: 'Handoff uncertain', handoffState: 'interrupted' },
          outcome: {
            ...WORKFLOW_FIXTURE_FINALIZATION.outcome,
            status: 'handoff-interrupted'
          }
        }
      ],
      worktrees: [makeIdleWorktree()],
      expectedState: 'invalidated',
      mustIncludeReasons: ['unresolved-handoff']
    },
    {
      name: 'existing PR keeps local readiness distinct from remote delivery',
      events: [
        {
          ...WORKFLOW_FIXTURE_FINALIZATION,
          candidate: {
            ...WORKFLOW_FIXTURE_FINALIZATION.candidate,
            existingPrNumber: 101
          }
        }
      ],
      worktrees: [
        makeIdleWorktree({
          pullRequests: [
            {
              provider: 'github',
              host: 'github.com',
              owner: 'acme',
              repo: 'alpha',
              repoFullName: 'acme/alpha',
              number: 101,
              title: 'Fix reconnect queue',
              url: 'https://github.com/acme/alpha/pull/101'
            }
          ]
        })
      ],
      expectedState: 'ready',
      mustIncludeReasons: [],
      expectedExistingPrs: [101]
    },
    {
      name: 'completed agent turn with no workflow evidence stays not-applicable (never a green light)',
      events: [],
      worktrees: [makeIdleWorktree()],
      agents: [makeAgent({ activityState: 'idle', rawState: 'done', turnEnded: true })],
      expectedState: 'not-applicable',
      mustIncludeReasons: ['no-workflow-evidence']
    }
  ]

  for (const tc of cases) {
    test(tc.name, () => {
      const parsed = tc.events.map(mustParse)
      const agents = tc.agents ?? []
      const worktrees = tc.worktrees ?? []
      const feedStale = tc.feedStale ?? false
      const workflow = deriveIssueWorkflowProgress(parsed, agents, feedStale)
      const activeRunEvents = workflow
        ? parsed.filter((ev) => ev.run.id === workflow.activeRunId)
        : []

      const readiness = deriveLocalPrReadiness({
        workflow,
        activeRunEvents,
        worktrees,
        agents,
        feedStale
      })

      assert.equal(readiness.state, tc.expectedState)
      for (const expectedReason of tc.mustIncludeReasons) {
        assert.ok(
          readiness.reasons.includes(expectedReason),
          `Expected reason ${expectedReason} in [${readiness.reasons.join(', ')}]`
        )
      }
      if (tc.expectedState === 'ready') {
        assert.deepEqual(readiness.reasons, [])
      }
      if (tc.expectedUnverifiedChecks) {
        assert.deepEqual(readiness.unverifiedChecks, tc.expectedUnverifiedChecks)
      }
      if (tc.expectedExistingPrs) {
        assert.deepEqual(readiness.existingPrNumbers, tc.expectedExistingPrs)
        assert.equal(readiness.remoteDeliveryNote, 'existing-pr-detected')
      }
    })
  }
})
