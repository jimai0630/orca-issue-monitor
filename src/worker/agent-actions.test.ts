import { multiHostSnapshot } from '../fixtures/panel-fixtures'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { runAgentAction } from './agent-actions'
import { agentTarget } from '../domain/agent-display'
import type { HostAgentListItem } from '../domain/activity'
import type { AgentActionReply, AgentActionRequest, IssueGroup } from '../protocol'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE, SYNTHETIC_BASE_TIME, SYNTHETIC_CLI_WORKTREES,
  SYNTHETIC_HOST_WORKSPACES, SYNTHETIC_PROJECTS
} from '../fixtures/discovery-fixtures'
import { activateWithOptions, deactivate } from '../worker'

const workspace = 'repo-beta::/synthetic/wt/beta-42'
const beta = SYNTHETIC_AGENTS_BY_WORKSPACE[workspace][0]
const extra = { ...beta, sessionId: 'session-2', terminalId: 'term-2' }

function request(issue: IssueGroup, action: AgentActionRequest['action']): AgentActionRequest {
  return {
    issueKey: issue.canonicalKey, action, confirmed: true,
    targets: issue.agents.filter((a) => !a.sessionKey.startsWith('ws-status:')).map(agentTarget)
  }
}

function receipt(result: AgentActionReply) {
  assert.ok(typeof result === 'object' && result.status === 'removed' && result.undoId)
  return { undoId: result.undoId }
}

async function setup(rows: HostAgentListItem[] = [beta]) {
  let runtime!: OrcaWorkerApi
  const state = {
    rows, partial: false, omittedHosts: [] as string[], unavailable: false, truncated: false,
    terminals: [{ id: beta.terminalId! }]
  }
  const host = mockHost({
    settings: { enableCliDiscovery: true },
    results: {
      'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
      'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
      'agents.list': async ({ workspaceId }: { workspaceId: string }) => {
        if (workspaceId !== workspace) return { agents: SYNTHETIC_AGENTS_BY_WORKSPACE[workspaceId] ?? [] }
        if (state.unavailable) throw new Error('agent list unavailable')
        return { agents: state.rows }
      },
      'terminal.list': () => ({ terminals: state.terminals, truncated: state.truncated }),
      'terminal.focus': { focused: true },
      'statusBar.update': { ok: true }
    }
  })
  const start = () => mountWorker({
    default: (orca) => {
      runtime = orca
      return activateWithOptions(orca, {
        now: () => SYNTHETIC_BASE_TIME,
        cliDiscoverer: async () => ({
          status: state.partial || state.omittedHosts.length ? 'partial' : 'ok',
          worktrees: SYNTHETIC_CLI_WORKTREES, truncated: state.partial,
          omittedHosts: state.omittedHosts, reason: null, observedAt: SYNTHETIC_BASE_TIME
        })
      })
    },
    deactivate
  }, { host })
  const worker = await start()
  const issue = async (refresh = false) => {
    const snap = await worker.request('issues.snapshot', { force: refresh })
    return snap.issues.find((item) => item.repoFullName === 'acme/beta')!
  }
  function noDestructiveCalls() {
    for (const method of ['terminal.close', 'terminal.sendText', 'agent.launch', 'workspace.open']) {
      assert.deepEqual(host.callsOf(method), [])
    }
    assert.deepEqual(worker.refusals, [])
  }
  return { host, worker, start, state, issue, noDestructiveCalls, runtime }
}

describe('Agent actions against a synthetic host', () => {
  test('blocks unverifiable targets and incomplete host evidence even when an old panel submits them', async () => {
    const { worker, runtime, host, noDestructiveCalls } = await setup()
    try {
      const snapshot = await worker.request('issues.snapshot')
      const issue = snapshot.issues.find((item) => item.repoFullName === 'acme/beta')!
      const agent = issue.agents[0]
      let removals = 0
      const check = (item: IssueGroup, action: AgentActionRequest['action'], truncated = false) =>
        runAgentAction(runtime, {
          ...snapshot,
          issues: [item],
          sourceHealth: { ...snapshot.sourceHealth, hostTruncated: truncated }
        }, request(item, action), () => true, async () => { removals++ })
      const missing = { ...issue, agents: [{ ...agent, terminalId: null }] }
      const anonymous = { ...issue, agents: [{
        ...agent, live: false, stale: true, sessionId: null, terminalId: null, sessionKey: 'terminal:anonymous'
      }] }
      for (const action of ['locate-to-close', 'remove'] as const) {
        assert.equal(await check(missing, action), 'changed')
        assert.equal(await check(issue, action, true), 'incomplete')
        assert.equal(await check({ ...issue, stale: true }, action), 'incomplete')
      }
      assert.equal(await check(anonymous, 'remove'), 'changed')
      assert.equal(await check(anonymous, 'clean-stale'), 'changed')
      assert.equal(removals, 0)
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
  })

  test('requires explicit confirmation and the same unique idle turn and terminal, then only focuses', async () => {
    const { worker, issue, state, host, noDestructiveCalls } = await setup()
    try {
      const req = request(await issue(), 'locate-to-close')
      const act = () => worker.request('issues.agentAction', req)
      assert.equal(await worker.request('issues.agentAction', { ...req, confirmed: false }), 'changed')
      for (const rows of [
        [], [{ ...beta, state: 'working' as const }], [{ ...beta, state: 'waiting' as const }],
        [{ ...beta, state: 'blocked' as const }], [{ ...beta, sessionId: 'other-session' }],
        [{ ...beta, sessionId: null }], [{ ...beta, terminalId: 'replacement-terminal' }],
        [{ ...beta, stateStartedAt: beta.stateStartedAt + 1 }],
        [beta, { ...extra, terminalId: beta.terminalId }]
      ]) {
        state.rows = rows
        assert.equal(await act(), 'changed')
      }
      state.rows = [beta]
      state.truncated = true
      assert.equal(await act(), 'incomplete')
      state.truncated = false
      state.terminals = []
      assert.equal(await act(), 'changed')
      state.terminals = [{ id: beta.terminalId! }]
      state.unavailable = true
      assert.equal(await act(), 'unavailable')
      state.unavailable = false
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      assert.equal(await act(), 'located')
      assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: beta.terminalId }])
      assert.equal((await issue()).agents.length, 1)
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
  })

  test('invalidates stale confirmations during and after the live identity check', async () => {
    const { worker, issue, runtime, host, noDestructiveCalls } = await setup()
    try {
      const req = request(await issue(), 'locate-to-close')
      const snap = await worker.request('issues.snapshot')
      let checks = 0
      assert.equal(await runAgentAction(runtime, snap, req, () => ++checks === 1,
        async () => { throw new Error('must not remove') }), 'changed')
      assert.equal(checks, 2)
      await worker.emit('agent.status.changed', {
        workspaceId: workspace, paneKey: 'pane', sessionId: beta.sessionId!,
        terminalId: beta.terminalId!, receivedAt: SYNTHETIC_BASE_TIME + 1, state: 'working'
      })
      assert.equal(await worker.request('issues.agentAction', req), 'changed')
      assert.equal((await issue()).primaryActivity, 'working')
      assert.equal(await worker.request('issues.agentAction', request(await issue(), 'remove')), 'changed')
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
  })

  test('removes an ended turn only locally across refresh and restart, and restores new activity', async () => {
    const { worker, issue, state, start, host, noDestructiveCalls } = await setup()
    try {
      const req = request(await issue(), 'remove')
      receipt(await worker.request('issues.agentAction', req))
      assert.equal((await issue(true)).agents.length, 0)
      assert.equal(await worker.request('issues.agentAction', req), 'changed')
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
    const restarted = await start()
    try {
      const betaIssue = async () => (await restarted.request('issues.snapshot', { force: true }))
        .issues.find((i) => i.repoFullName === 'acme/beta')!
      assert.equal((await betaIssue()).agents.length, 0)
      state.rows = [{ ...beta, state: 'working', stateStartedAt: SYNTHETIC_BASE_TIME + 500 }]
      assert.equal((await betaIssue()).agents[0].activityState, 'working')
    } finally {
      await restarted.deactivate()
    }
  })

  test('rejects single removal when the live turn has changed or restarted during verification', async () => {
    const { worker, state, issue, host, noDestructiveCalls } = await setup()
    try {
      const req = request(await issue(), 'remove')
      for (const rows of [
        [{ ...beta, state: 'working' as const }], [{ ...beta, state: 'waiting' as const }],
        [{ ...beta, state: 'blocked' as const }], [{ ...beta, sessionId: 'replacement' }],
        [{ ...beta, terminalId: 'different' }], [{ ...beta, stateStartedAt: beta.stateStartedAt + 1 }],
        [beta, { ...extra, terminalId: beta.terminalId }], []
      ]) {
        state.rows = rows
        assert.equal(await worker.request('issues.agentAction', req), 'changed')
        assert.equal((await issue()).agents.length, 1)
      }
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally { await worker.deactivate() }
  })

  test('undo restores only the last selected record and the restored turn survives refresh and restart', async () => {
    const { worker, issue, start, state, host, noDestructiveCalls } = await setup([beta, extra])
    try {
      const both = request(await issue(), 'remove')
      assert.equal(await worker.request('issues.agentAction', both), 'changed')
      const remove = async (id: string) => {
        const item = await issue()
        return receipt(await worker.request('issues.agentAction', request({
          ...item, agents: item.agents.filter(a => a.sessionId === id)
        }, 'remove')))
      }
      const first = await remove(beta.sessionId!)
      const last = await remove(extra.sessionId!)
      assert.equal((await issue(true)).agents.length, 0)
      assert.equal(await worker.request('issues.undoRemoval', first), 'expired')
      assert.equal(await worker.request('issues.undoRemoval', { undoId: 'invalid' }), 'expired')
      state.partial = true
      await issue(true)
      assert.equal(await worker.request('issues.undoRemoval', last), 'incomplete')
      state.partial = false
      await issue(true)
      state.unavailable = true
      assert.equal(await worker.request('issues.undoRemoval', last), 'unavailable')
      assert.equal((await issue()).agents.length, 0)
      state.unavailable = false
      assert.equal(await worker.request('issues.undoRemoval', last), 'restored')
      assert.equal(await worker.request('issues.undoRemoval', last), 'expired')
      assert.deepEqual((await issue(true)).agents.map(a => a.sessionId), [extra.sessionId])
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally { await worker.deactivate() }
    const restarted = await start()
    try {
      const snap = await restarted.request('issues.snapshot', { force: true })
      assert.deepEqual(snap.issues.find(i => i.repoFullName === 'acme/beta')?.agents.map(a => a.sessionId),
        [extra.sessionId])
    } finally { await restarted.deactivate() }
  })

  test('undo never overwrites a newer session, a new turn or a reused terminal', async () => {
    const { worker, issue, state, host, noDestructiveCalls } = await setup()
    try {
      const token = receipt(await worker.request('issues.agentAction', request(await issue(), 'remove')))
      state.rows = [{ ...beta, sessionId: 'other', state: 'waiting' }]
      assert.equal(await worker.request('issues.undoRemoval', token), 'changed')
      state.rows = [{ ...beta, state: 'working', stateStartedAt: beta.stateStartedAt + 1 }]
      assert.equal((await issue(true)).agents[0].activityState, 'working')
      assert.equal(await worker.request('issues.undoRemoval', token), 'changed')
      // Even a delayed old host list cannot replace the new tracked turn.
      state.rows = [beta]
      assert.equal(await worker.request('issues.undoRemoval', token), 'changed')
      assert.equal((await issue()).agents[0].activityState, 'working')
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally { await worker.deactivate() }
  })

  test('batch cleanup refuses partial or changed evidence atomically and never removes a replacement', async () => {
    const { worker, issue, state, host, noDestructiveCalls } = await setup([beta, extra])
    try {
      const replacement = { ...beta, sessionId: 'replacement', state: 'working' as const }
      state.rows = [replacement]
      state.partial = true
      const stale = (i: IssueGroup) => ({ ...i, agents: i.agents.filter((a) => a.stale) })
      const old = stale(await issue(true))
      assert.equal(old.agents.length, 2)
      assert.ok(old.agents.some((a) => a.paneReused))
      const req = request(old, 'clean-stale')
      assert.equal(await worker.request('issues.agentAction', req), 'incomplete')
      state.partial = false
      await issue(true)
      state.unavailable = true
      assert.equal(await worker.request('issues.agentAction', req), 'unavailable')
      state.unavailable = false
      state.rows = [replacement, extra]
      assert.equal(await worker.request('issues.agentAction', req), 'changed')
      assert.equal(stale(await issue()).agents.length, 2)
      state.rows = [replacement]
      assert.equal(await worker.request('issues.agentAction', { ...req, confirmed: false }), 'changed')
      assert.equal(stale(await issue()).agents.length, 2)
      assert.equal(await worker.request('issues.agentAction', req), 'removed')
      assert.deepEqual((await issue()).agents.map((a) => a.sessionId), ['replacement'])
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
  })

  test('does not treat failed agent discovery as a complete snapshot or clear an uncertain row', async () => {
    const { worker, issue, state, noDestructiveCalls } = await setup()
    try {
      state.unavailable = true
      const uncertain = await issue(true)
      assert.equal(uncertain.agents[0].stale, true)
      assert.equal((await worker.request('issues.snapshot')).sourceHealth.host, 'partial')
      assert.equal(await worker.request('issues.agentAction', request(uncertain, 'remove')), 'incomplete')
      state.unavailable = false
      assert.equal((await issue(true)).agents[0].stale, false)
      assert.equal(await worker.request('issues.agentAction', request(uncertain, 'remove')), 'changed')
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
  })

  test('only the stale record is removed when another session has taken over its pane', async () => {
    const { worker, issue, state, host, noDestructiveCalls } = await setup()
    try {
      state.rows = [{ ...beta, sessionId: 'replacement', state: 'working' }]
      const snapshot = await issue(true)
      const old = { ...snapshot, agents: snapshot.agents.filter((a) => a.paneReused) }
      assert.equal(old.agents.length, 1)
      assert.equal(await worker.request('issues.agentAction', request(old, 'locate-to-close')), 'changed')
      const token = receipt(await worker.request('issues.agentAction', request(old, 'remove')))
      assert.deepEqual((await issue(true)).agents.map((a) => a.sessionId), ['replacement'])
      assert.equal(await worker.request('issues.undoRemoval', token), 'restored')
      const restored = await issue()
      assert.equal(restored.agents.length, 2)
      assert.deepEqual(restored.agents.find(a => a.paneReused), old.agents[0])
      assert.equal(restored.agents.find(a => a.live)?.sessionId, 'replacement')
      assert.equal((await issue(true)).agents.find(a => a.live)?.sessionId, 'replacement')
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
  })
})

test('an omitted remote host does not prevent rechecking an explicitly matched local tree', async () => {
  const { worker, state, issue, host, noDestructiveCalls } = await setup()
  try {
    state.omittedHosts = ['offline-remote']
    const req = request(await issue(true), 'remove')
    host.respond('workspace.list', { workspaces: SYNTHETIC_HOST_WORKSPACES.map(w =>
      w.id === workspace ? { ...w, hostId: 'offline-remote' } : w), truncated: false })
    assert.equal(await worker.request('issues.agentAction', req), 'incomplete')
    host.respond('workspace.list', { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false })
    receipt(await worker.request('issues.agentAction', req))
    noDestructiveCalls()
  } finally { await worker.deactivate() }
})

test('rejects remote identities and mixed cleanup requests before any host or record action', async () => {
  const snap = multiHostSnapshot()
  const issue = snap.issues.find(i => i.repo === 'beta')!
  const remote = issue.agents.find(a => a.remoteHostId && a.live && a.rawState === 'done')!
  const old = issue.agents.filter(a => a.remoteHostId && !a.live)
  const local = issue.agents.find(a => !a.remoteHostId)!
  const stale = { ...local, stale: true, live: false, sessionKey: 'session:local-old', sessionId: 'local-old' }
  issue.agents.push(stale)
  let actions = 0
  const api = { host: { has: () => { actions++; return false } }, api: { minor: 10 } } as unknown as OrcaWorkerApi
  for (const [action, agents] of [
    ['remove', [remote]], ['locate-to-close', [remote]], ['clean-stale', old],
    ['clean-stale', [stale, ...old]], ['locate-to-close', [local]]
  ] as const) {
    const result = await runAgentAction(api, snap, {
      issueKey: issue.canonicalKey, confirmed: true, action, targets: agents.map(agentTarget)
    }, () => true, async () => { actions++ })
    assert.ok(result === 'changed' || result === 'incomplete')
  }
  assert.equal(actions, 0)
})
