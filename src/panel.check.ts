// Named scenarios for `orca plugin check`.
// Every scenario uses 100% synthetic data and never touches real user repositories or CLI state.
import { defineCheck } from 'orca/testing'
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
  WORKFLOW_FIXTURE_FINALIZATION,
  WORKFLOW_FIXTURE_PLAN_DECISION,
  WORKFLOW_FIXTURE_REVIEW,
  WORKFLOW_FIXTURE_REVIEW_DECISION,
  WORKFLOW_FIXTURE_REWORK,
  WORKFLOW_FIXTURE_SUPERSEDED_RUN
} from './fixtures/workflow-fixtures'
import { parseWorkflowEvent, type WorkflowEventV1 } from './domain/workflow-events'
import type { MonitorSnapshot } from './protocol'

function parseSyntheticWorkflowEvents(): WorkflowEventV1[] {
  const raw = [
    WORKFLOW_FIXTURE_SUPERSEDED_RUN,
    WORKFLOW_FIXTURE_ANALYSIS,
    WORKFLOW_FIXTURE_PLAN_DECISION,
    WORKFLOW_FIXTURE_DEVELOPMENT,
    WORKFLOW_FIXTURE_REVIEW_DECISION,
    WORKFLOW_FIXTURE_REVIEW,
    WORKFLOW_FIXTURE_REWORK
  ]
  const out: WorkflowEventV1[] = []
  for (const item of raw) {
    const res = parseWorkflowEvent(item)
    if (res.ok) out.push(res.event)
  }
  return out
}

function buildSyntheticSnapshot(overrides?: Partial<MonitorSnapshot>): MonitorSnapshot {
  const tracker = new ActivityTracker()
  for (const [workspaceId, agents] of Object.entries(SYNTHETIC_AGENTS_BY_WORKSPACE)) {
    tracker.reconcileWorkspaceAgents(workspaceId, agents, SYNTHETIC_BASE_TIME, true)
  }
  tracker.applyEvent(SYNTHETIC_DETACHED_EVENT)

  const agentsByWorkspace = new Map(
    Object.keys(SYNTHETIC_AGENTS_BY_WORKSPACE).map((id) => [id, tracker.getForWorkspace(id)])
  )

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
    agentsByWorkspace,
    detachedAgents: tracker.getDetached(),
    previousSnapshot: null,
    settings: {
      language: 'en',
      enableCliDiscovery: true,
      showUnassignedByDefault: false,
      enableWorkflowFeed: false,
      enableGitHubSync: false
    }
  })

  return { ...base, ...overrides }
}

const activeMultiIssue = buildSyntheticSnapshot()

const longTitleSnapshot = buildSyntheticSnapshot({
  issues: activeMultiIssue.issues.map((issue, idx) =>
    idx === 0
      ? {
          ...issue,
          title:
            'Investigate very long synthetic issue title describing multi-worktree reconnection, narrow sidebar wrapping, and session preservation across restarts'
        }
      : issue
  )
})

const degradedSnapshot = buildSyntheticSnapshot({
  sourceHealth: {
    ...activeMultiIssue.sourceHealth,
    cli: 'unavailable',
    degradedReason: 'cli-not-found'
  }
})

export default defineCheck({
  // Exercises the real worker end-to-end with CLI discovery disabled (Host API fallback mode)
  workerFallbackEmpty: {
    settings: { enableCliDiscovery: false },
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false }
    }
  },
  // Rich synthetic multi-issue light theme state
  attentionLight: {
    theme: 'light',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => activeMultiIssue
    }
  },
  // Dark theme with long title for narrow sidebar check
  longTitleDark: {
    theme: 'dark',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => longTitleSnapshot
    }
  },
  // Degraded CLI unavailable banner
  degradedCli: {
    theme: 'dark',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => degradedSnapshot
    }
  },
  // Simplified Chinese locale scenario
  zhCnAttention: {
    theme: 'light',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => ({
        ...activeMultiIssue,
        settings: { ...activeMultiIssue.settings, language: 'zh-CN' as const }
      })
    }
  },
  // Workflow stages, revision 2 pending decision, and retained superseded run
  workflowStagesDark: {
    theme: 'dark',
    settings: { enableCliDiscovery: false, enableWorkflowFeed: true },
    requests: {
      'issues.snapshot': () => {
        const tracker = new ActivityTracker()
        for (const [workspaceId, agents] of Object.entries(SYNTHETIC_AGENTS_BY_WORKSPACE)) {
          tracker.reconcileWorkspaceAgents(workspaceId, agents, SYNTHETIC_BASE_TIME, true)
        }
        const betaReady = parseWorkflowEvent({
          ...WORKFLOW_FIXTURE_FINALIZATION,
          eventId: 'evt-beta42-ready',
          issue: {
            provider: 'github',
            host: 'github.com',
            owner: 'acme',
            repo: 'beta',
            number: 42,
            title: 'Fix incremental sync cursor drift in beta service',
            url: 'https://github.com/acme/beta/issues/42'
          },
          run: { id: 'run-beta42-1', label: 'Run 1' },
          candidate: {
            id: 'cand-beta-rev2',
            commitSha: 'c0ffee1',
            branch: 'fix/issue-42-sync',
            worktreePath: '/synthetic/wt/beta-42',
            worktreeDirty: false
          },
          outcome: {
            status: 'ready',
            independentReview: 'passed',
            finalizationPassed: true,
            blockers: [],
            checks: [
              { name: 'unit-tests', status: 'passed' },
              { name: 'windows-smoke', status: 'unverified' }
            ]
          }
        })
        const events = parseSyntheticWorkflowEvents()
        if (betaReady.ok) events.push(betaReady.event)
        return reconcileSnapshot({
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
          workflowEvents: events,
          workflowFeedStale: false,
          agentsByWorkspace: new Map(
            Object.keys(SYNTHETIC_AGENTS_BY_WORKSPACE).map((id) => [
              id,
              tracker.getForWorkspace(id)
            ])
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
      }
    }
  }
})
