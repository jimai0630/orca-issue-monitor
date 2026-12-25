import { multiHostSnapshot, labWorkspace } from '../fixtures/panel-fixtures'
import { assert, describe, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { resolveAndNavigate } from './navigation'
import { ActivityTracker } from './activity'
import { reconcileSnapshot } from './grouping'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE,
  SYNTHETIC_BASE_TIME,
  SYNTHETIC_CLI_WORKTREES,
  SYNTHETIC_HOST_WORKSPACES,
  SYNTHETIC_PROJECTS
} from '../fixtures/discovery-fixtures'

function makeSnapshot() {
  const tracker = new ActivityTracker()
  for (const [workspaceId, agents] of Object.entries(SYNTHETIC_AGENTS_BY_WORKSPACE)) {
    tracker.reconcileWorkspaceAgents(workspaceId, agents, SYNTHETIC_BASE_TIME, true)
  }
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
    agentsByWorkspace: new Map(
      Object.keys(SYNTHETIC_AGENTS_BY_WORKSPACE).map((id) => [id, tracker.getForWorkspace(id)])
    ),
    detachedAgents: [],
    previousSnapshot: null,
    settings: {
      language: 'en',
      enableCliDiscovery: true,
      showUnassignedByDefault: false,
      enableWorkflowFeed: false,
      enableGitHubSync: false
    }
  })
}

async function createRuntime(results: Record<string, unknown>, capabilities?: string[]) {
  let captured: OrcaWorkerApi | null = null
  const host = mockHost({
    capabilities: capabilities ?? ['workspace:read', 'workspace:write', 'agent:read'],
    results
  })
  const worker = await mountWorker(
    {
      default(orca) {
        captured = orca
      }
    },
    { host, events: [], commands: [] }
  )
  assert.ok(captured)
  return { orca: captured as OrcaWorkerApi, host, worker }
}

describe('Safe workspace and agent navigation (Issue #5)', () => {
  test('re-resolves live terminal on click using current workspace and session without sending input', async () => {
    const { orca, host, worker } = await createRuntime({
      'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
      'terminal.list': {
        terminals: [{ id: 'term-beta-42-reconnected', title: 'Codex Sync' }],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-beta-42-reconnected',
            title: 'Codex Sync',
            agent: 'codex',
            state: 'waiting',
            stateStartedAt: SYNTHETIC_BASE_TIME,
            sessionId: 'sess-beta-42'
          }
        ]
      },
      'terminal.focus': { focused: true }
    })

    // Cached terminalId was 'term-beta-42', but after reconnect session moved to 'term-beta-42-reconnected'
    const res = await resolveAndNavigate(orca, makeSnapshot(), {
      workspaceId: 'repo-beta::/synthetic/wt/beta-42',
      terminalId: 'term-beta-42',
      sessionId: 'sess-beta-42'
    })

    assert.deepEqual(res, {
      status: 'focused',
      kind: 'terminal',
      workspaceId: 'repo-beta::/synthetic/wt/beta-42',
      terminalId: 'term-beta-42-reconnected',
      sessionId: 'sess-beta-42'
    })
    assert.equal(host.callsOf('terminal.focus').length, 1)
    assert.deepEqual(host.callsOf('terminal.focus')[0], {
      terminalId: 'term-beta-42-reconnected'
    })
    assert.equal(host.callsOf('terminal.sendText').length, 0)
    assert.equal(host.callsOf('agent.launch').length, 0)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('never focuses a replacement agent on a reused pane', async () => {
    const { orca, host, worker } = await createRuntime({
      'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
      'terminal.list': {
        terminals: [{ id: 'term-reused-1', title: 'Replacement Agent' }],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-reused-1',
            title: 'Replacement Agent',
            agent: 'claude',
            state: 'working',
            stateStartedAt: SYNTHETIC_BASE_TIME,
            sessionId: 'sess-replacement'
          }
        ]
      },
      'terminal.focus': { focused: true }
    })

    const res = await resolveAndNavigate(orca, makeSnapshot(), {
      workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
      terminalId: 'term-reused-1',
      sessionId: 'sess-original'
    })

    assert.equal(res.status, 'stale')
    if (res.status === 'stale') {
      assert.equal(res.reason, 'pane-reused')
      assert.equal(res.fallbackWorkspaceId, 'repo-alpha::/synthetic/wt/alpha-42-api')
    }
    assert.equal(host.callsOf('terminal.focus').length, 0)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('lets the user choose when multiple live destinations match an issue', async () => {
    const { orca, host, worker } = await createRuntime({
      'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
      'terminal.list': ({ workspaceId }: { workspaceId: string }) => {
        if (workspaceId === 'repo-alpha::/synthetic/wt/alpha-42-api') {
          return {
            terminals: [
              { id: 'term-alpha-42-waiting', title: 'Claude API' },
              { id: 'term-alpha-42-worker', title: 'Codex Tests' }
            ],
            truncated: false
          }
        }
        return {
          terminals: [{ id: 'term-alpha-42-ui', title: 'Claude UI' }],
          truncated: false
        }
      },
      'agents.list': ({ workspaceId }: { workspaceId?: string }) => ({
        agents: workspaceId ? SYNTHETIC_AGENTS_BY_WORKSPACE[workspaceId] ?? [] : []
      })
    })

    const res = await resolveAndNavigate(orca, makeSnapshot(), {
      issueKey: 'github:github.com:acme/alpha#42'
    })

    assert.equal(res.status, 'choose')
    if (res.status === 'choose') {
      assert.equal(res.targets.length, 3)
      // Attention-first ordering in the destination chooser
      assert.equal(res.targets[0].terminalId, 'term-alpha-42-waiting')
    }
    assert.equal(host.callsOf('terminal.focus').length, 0)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('handles unavailable desktop focus and missing permissions cleanly with workspace fallback', async () => {
    const { orca, host, worker } = await createRuntime({
      'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
      'terminal.list': {
        terminals: [{ id: 'term-beta-42', title: 'Codex Sync' }],
        truncated: false
      },
      'agents.list': {
        agents: SYNTHETIC_AGENTS_BY_WORKSPACE['repo-beta::/synthetic/wt/beta-42']
      },
      'terminal.focus': { focused: false },
      'workspace.open': { opened: true }
    })

    const unavailable = await resolveAndNavigate(orca, makeSnapshot(), {
      workspaceId: 'repo-beta::/synthetic/wt/beta-42',
      terminalId: 'term-beta-42',
      sessionId: 'sess-beta-42'
    })
    assert.equal(unavailable.status, 'stale')
    if (unavailable.status === 'stale') {
      assert.equal(unavailable.reason, 'focus-unavailable')
      assert.equal(unavailable.fallbackWorkspaceId, 'repo-beta::/synthetic/wt/beta-42')
    }

    // User chooses explicit workspace fallback
    const opened = await resolveAndNavigate(orca, makeSnapshot(), {
      workspaceId: 'repo-beta::/synthetic/wt/beta-42',
      preferWorkspaceOnly: true
    })
    assert.deepEqual(opened, {
      status: 'focused',
      kind: 'workspace',
      workspaceId: 'repo-beta::/synthetic/wt/beta-42',
      terminalId: null,
      sessionId: null
    })
    assert.equal(host.callsOf('workspace.open').length, 1)
    await worker.deactivate()

    // Permission denied case
    const deniedRuntime = await createRuntime({
      'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
      'workspace.open': () => {
        throw hostError('capability_denied', 'workspace:write denied')
      }
    })
    const denied = await resolveAndNavigate(deniedRuntime.orca, makeSnapshot(), {
      workspaceId: 'repo-beta::/synthetic/wt/beta-42',
      preferWorkspaceOnly: true
    })
    assert.equal(denied.status, 'stale')
    if (denied.status === 'stale') {
      assert.equal(denied.reason, 'permission-denied')
    }
    await deniedRuntime.worker.deactivate()
  })
})

test('never guesses a terminal when identity or enumeration is ambiguous', async () => {
  const workspaceId = 'repo-beta::/synthetic/wt/beta-42'
  const agent = SYNTHETIC_AGENTS_BY_WORKSPACE[workspaceId][0]
  for (const problem of ['duplicate', 'shared', 'truncated', 'anonymous', 'missing-list']) {
    const { orca, host, worker } = await createRuntime({
      'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
      'terminal.list': () => {
        if (problem === 'missing-list') throw Error('offline')
        return { terminals: [{ id: agent.terminalId }, { id: 'other' }], truncated: problem === 'truncated' }
      },
      'agents.list': { agents: [agent,
        ...(problem === 'duplicate' ? [{ ...agent, terminalId: 'other' }] : []),
        ...(problem === 'shared' ? [{ ...agent, sessionId: 'other' }] : [])] },
      'terminal.focus': { focused: true }
    })
    try {
      const result = await resolveAndNavigate(orca, makeSnapshot(), {
        workspaceId, sessionId: problem === 'anonymous' ? null : agent.sessionId, terminalId: agent.terminalId
      })
      assert.equal(result.status, 'stale', problem)
      assert.equal(host.callsOf('terminal.focus').length, 0)
    } finally { await worker.deactivate() }
  }
})

test('one visible session with another workspace unavailable requires a choice', async () => {
  const { orca, host, worker } = await createRuntime({
    'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
    'terminal.list': { terminals: [{ id: 'term-alpha-42-ui' }], truncated: false },
    'agents.list': ({ workspaceId }: { workspaceId: string }) => {
      if (workspaceId.endsWith('-api')) throw Error('offline')
      return { agents: SYNTHETIC_AGENTS_BY_WORKSPACE[workspaceId] }
    },
    'terminal.focus': { focused: true }
  })
  try {
    const result = await resolveAndNavigate(orca, makeSnapshot(), { issueKey: 'github:github.com:acme/alpha#42' })
    assert.equal(result.status, 'choose')
    assert.equal(host.callsOf('terminal.focus').length, 0)
  } finally { await worker.deactivate() }
})

test('blocks direct remote navigation and ignores remote targets on mixed cards', async () => {
  const snap = multiHostSnapshot()
  const issue = snap.issues.find(i => i.repo === 'beta')!
  const local = issue.worktrees.find(w => w.hostId === 'local')!
  const { host, orca, worker } = await createRuntime({
    'workspace.list': { workspaces: [...SYNTHETIC_HOST_WORKSPACES, labWorkspace], truncated: false },
    'agents.list': { agents: SYNTHETIC_AGENTS_BY_WORKSPACE[local.workspaceId] },
    'terminal.list': { terminals: [{ id: 'term-beta-42' }], truncated: false },
    'workspace.open': { opened: true }, 'terminal.focus': { focused: true }
  })
  try {
    const denied = await resolveAndNavigate(orca, snap, { workspaceId: labWorkspace.id })
    assert.equal(denied.status, 'stale')
    assert.equal(host.callsOf('workspace.list').length, 0)
    await resolveAndNavigate(orca, snap, { issueKey: issue.canonicalKey })
    assert.deepEqual(host.callsOf('agents.list'), [{ workspaceId: local.workspaceId }])
    assert.equal(host.callsOf('terminal.focus').length, 0)
  } finally { await worker.deactivate() }
})
