// Shared, synthetic snapshots for the panel tests and Orca's render checks.
import { ActivityTracker } from '../domain/activity'
import { reconcileSnapshot, type ReconcileInput } from '../domain/grouping'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE,
  SYNTHETIC_BASE_TIME,
  SYNTHETIC_CLI_WORKTREES,
  SYNTHETIC_DETACHED_EVENT,
  SYNTHETIC_HOST_WORKSPACES,
  SYNTHETIC_PROJECTS
} from './discovery-fixtures'
import {
  WORKFLOW_FIXTURE_ANALYSIS,
  WORKFLOW_FIXTURE_DEVELOPMENT,
  WORKFLOW_FIXTURE_FINALIZATION,
  WORKFLOW_FIXTURE_PLAN_DECISION,
  WORKFLOW_FIXTURE_REVIEW,
  WORKFLOW_FIXTURE_REVIEW_DECISION,
  WORKFLOW_FIXTURE_REWORK,
  WORKFLOW_FIXTURE_SUPERSEDED_RUN
} from './workflow-fixtures'
import { parseWorkflowEvent, type WorkflowEventV1 } from '../domain/workflow-events'
import type { MonitorSnapshot } from '../protocol'

export function workflowSnapshot(betaEvent: unknown, sources: Partial<ReconcileInput> = {}) {
  const raw = [
    WORKFLOW_FIXTURE_SUPERSEDED_RUN,
    WORKFLOW_FIXTURE_ANALYSIS,
    WORKFLOW_FIXTURE_PLAN_DECISION,
    WORKFLOW_FIXTURE_DEVELOPMENT,
    WORKFLOW_FIXTURE_REVIEW_DECISION,
    WORKFLOW_FIXTURE_REVIEW,
    WORKFLOW_FIXTURE_REWORK,
    betaEvent
  ]
  const out: WorkflowEventV1[] = []
  for (const item of raw) {
    const res = parseWorkflowEvent(item)
    if (!res.ok) throw new Error('Invalid synthetic workflow event')
    out.push(res.event)
  }
  return buildSnapshot({}, {
    workflowFeedStatus: 'ok',
    lastWorkflowSyncAt: SYNTHETIC_BASE_TIME,
    workflowEvents: out,
    ...sources
  })
}

export function buildSnapshot(
  overrides?: Partial<MonitorSnapshot>,
  sources: Partial<ReconcileInput> = {},
  agents = SYNTHETIC_AGENTS_BY_WORKSPACE
): MonitorSnapshot {
  const tracker = new ActivityTracker()
  for (const [workspaceId, rows] of Object.entries(agents)) {
    tracker.reconcileWorkspaceAgents(workspaceId, rows, SYNTHETIC_BASE_TIME, true)
  }
  tracker.applyEvent(SYNTHETIC_DETACHED_EVENT)

  const agentsByWorkspace = new Map(
    Object.keys(agents).map((id) => [id, tracker.getForWorkspace(id)])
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
      language: 'auto',
      enableCliDiscovery: true,
      showUnassignedByDefault: false,
      enableWorkflowFeed: Boolean(sources.workflowEvents),
      enableGitHubSync: Boolean(sources.githubRepos)
    },
    ...sources
  })

  return { ...base, ...overrides }
}

export function runningPartialSnapshot(): MonitorSnapshot {
  const beta = 'repo-beta::/synthetic/wt/beta-42'
  return buildSnapshot({}, {
    omittedHosts: ['synthetic-remote'],
    githubStatus: 'stale',
    githubErrorKind: 'offline',
    githubRepos: new Map()
  }, {
    ...SYNTHETIC_AGENTS_BY_WORKSPACE,
    [beta]: [{ ...SYNTHETIC_AGENTS_BY_WORKSPACE[beta][0], state: 'working' }]
  })
}

export function completedSnapshot(): MonitorSnapshot {
  const ui = 'repo-alpha::/synthetic/wt/alpha-42-ui'
  return buildSnapshot({}, {
    githubStatus: 'ok',
    githubRepos: new Map([['github.com::acme/beta', {
      host: 'github.com',
      repoFullName: 'acme/beta',
      syncedAt: SYNTHETIC_BASE_TIME,
      issues: new Map([[42, {
        number: 42, state: 'CLOSED', stateReason: 'COMPLETED', title: null, url: null
      }]]),
      pullRequests: [],
      stale: false,
      errorKind: null
    }]])
  }, {
    ...SYNTHETIC_AGENTS_BY_WORKSPACE,
    [ui]: [{ ...SYNTHETIC_AGENTS_BY_WORKSPACE[ui][0], agent: 'antigravity', title: 'UI review' }]
  })
}

export function agentMenuSnapshot(): MonitorSnapshot {
  const snap = completedSnapshot()
  const issue = snap.issues.find((i) => i.repoFullName === 'acme/alpha' && i.number === 42)!
  const sample = issue.agents[0]
  const old = [false, true].map((paneReused, i) => ({
    ...sample, title: 'Old review ' + i, live: false, stale: true, paneReused,
    terminalId: null, sessionId: 'old-' + i, sessionKey: 'session:old-' + i,
    activityState: 'unknown' as const
  }))
  const gemini = {
    ...sample, sessionId: 'gemini-1', sessionKey: 'session:gemini-1', terminalId: 'gemini-term',
    agentKind: 'gemini', title: '⠋ alpha-42-api · Issue #42 · Write tests',
    rawState: 'done' as const, activityState: 'idle' as const, turnEnded: true
  }
  return {
    ...snap,
    issues: [{ ...issue, agents: [...issue.agents, gemini, ...old] }]
  }
}

export function turnResultsSnapshot(): MonitorSnapshot {
  const snap = agentMenuSnapshot()
  const issue = snap.issues[0]
  const workspaceId = issue.agents[0].workspaceId!
  const tracker = new ActivityTracker()
  for (const outcome of ['success', 'failure'] as const) {
    const terminalId = 'term-' + outcome
    tracker.applyEvent({
      workspaceId, sessionId: outcome, terminalId, paneKey: terminalId,
      title: outcome === 'success' ? 'Tests' : 'Build',
      state: 'done', receivedAt: SYNTHETIC_BASE_TIME,
      mainAgent: { state: 'done', outcome, stateStartedAt: SYNTHETIC_BASE_TIME - 100 }
    })
  }
  issue.agents.push(...tracker.getAll().map(a => ({ ...a, agentKind: 'codex' })))
  return snap
}

export function workflowDeliverySnapshot(): MonitorSnapshot {
  const betaReady = {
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
  }
  return workflowSnapshot(betaReady, {
    githubStatus: 'ok',
    githubRepos: new Map([['github.com::acme/beta', {
      host: 'github.com',
      repoFullName: 'acme/beta',
      syncedAt: SYNTHETIC_BASE_TIME,
      issues: new Map([[42, { number: 42, state: 'OPEN', stateReason: null, title: null, url: null }]]),
      pullRequests: [{
        number: 107,
        title: 'Fix incremental sync',
        url: 'https://github.com/acme/beta/pull/107',
        isDraft: false,
        state: 'OPEN',
        headRepoFullName: 'acme/beta',
        headBranch: 'fix/issue-42-sync',
        closingIssueNumbers: [42],
        checks: [{ name: 'build', status: 'pending' }]
      }],
      stale: false,
      errorKind: null
    }]])
  })
}

export function mergeSnapshot(): MonitorSnapshot {
  const head = 'a'.repeat(40)
  return buildSnapshot({}, {
    githubStatus: 'ok',
    lastGitHubSyncAt: SYNTHETIC_BASE_TIME,
    githubRepos: new Map([['github.com::acme/beta', {
      host: 'github.com', repoFullName: 'acme/beta', syncedAt: SYNTHETIC_BASE_TIME,
      issues: new Map([[42, { number: 42, state: 'OPEN', stateReason: null, title: null, url: null }]]),
      pullRequests: [{
        number: 108, title: 'Sync cursor', url: 'https://github.com/acme/beta/pull/108',
        state: 'OPEN', isDraft: false, headRepoFullName: 'acme/beta', headBranch: 'fix/issue-42-sync',
        closingIssueNumbers: [42], headRefOid: head, checksOid: head,
        mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', reviewDecision: 'APPROVED',
        checks: [{ name: 'build', status: 'passing' }], rollupState: 'SUCCESS'
      }],
      stale: false, errorKind: null
    }]])
  })
}

export const labId = 'runtime:lab'
const localId = 'repo-beta::/synthetic/wt/beta-42'
export const labWorkspace = {
  ...SYNTHETIC_HOST_WORKSPACES.find(w => w.id === localId)!, hostId: labId, id: 'lab-beta'
}
export const labTree = {
  ...SYNTHETIC_CLI_WORKTREES.find(w => w.id === localId)!, hostId: labId, id: labWorkspace.id, identity: null
}

// Same path, name and overlapping session identity, different execution hosts.
export function multiHostSnapshot(now = SYNTHETIC_BASE_TIME): MonitorSnapshot {
  const local = buildSnapshot()
  const agentsByWorkspace = new Map(local.issues.flatMap(i => i.worktrees.map(w => [w.workspaceId, w.agents] as const)))
  const idle = { ...agentsByWorkspace.get(localId)![0], workspaceId: labWorkspace.id, title: 'Lab review' }
  const old = [1, 2].map(n => ({
    ...idle, sessionKey: 'session:old-' + n, sessionId: 'old-' + n, title: 'Archive ' + n,
    terminalId: null, live: false, stale: true, paneReused: n === 2
  }))
  agentsByWorkspace.set(labWorkspace.id, [idle, ...old, {
    ...idle, title: 'Remote approval', sessionKey: 'session:approval', sessionId: 'approval',
    terminalId: 'lab-approval', activityState: 'waiting', rawState: 'waiting', turnEnded: false
  }])
  return buildSnapshot({}, {
    now, agentsByWorkspace,
    hostWorkspaces: [...SYNTHETIC_HOST_WORKSPACES, labWorkspace],
    cliWorktrees: [...SYNTHETIC_CLI_WORKTREES, labTree],
    cliHosts: [{ id: labId, name: 'Lab' }]
  })
}
