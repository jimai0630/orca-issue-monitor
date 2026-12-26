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

const scratch = 'repo-alpha::/synthetic/wt/alpha-scratch'
const workspace = 'repo-beta::/synthetic/wt/beta-42'
const beta = SYNTHETIC_AGENTS_BY_WORKSPACE[workspace][0]
const extra = { ...beta, sessionId: 'session-2', terminalId: 'term-2' }

function request(issue: IssueGroup, action: AgentActionRequest['action']): AgentActionRequest {
  return {
    issueKey: issue.canonicalKey, action, confirmed: action === 'locate-to-close',
    targets: issue.agents.filter((a) => !a.sessionKey.startsWith('ws-status:')).map(agentTarget)
  }
}

function receipt(result: AgentActionReply) {
  assert.ok(typeof result === 'object' && result.status === 'removed' && result.undoId)
  return { undoId: result.undoId }
}

async function setup(rows: HostAgentListItem[] = [beta], closeCli?: (args: string[]) => Promise<unknown>) {
  let runtime!: OrcaWorkerApi
  const state = {
    rejectCache: false, cliUnavailable: false,
    scratchRows: [] as HostAgentListItem[], rows, partial: false, omittedHosts: [] as string[], unavailable: false, truncated: false,
    terminals: [{ id: beta.terminalId! }]
  }
  const host = mockHost({
    settings: { enableCliDiscovery: true },
    results: {
      'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
      'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
      'agents.list': async ({ workspaceId }: { workspaceId: string }) => {
        if (workspaceId === scratch) return { agents: state.scratchRows }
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
      const scoped = { ...orca, storage: { ...orca.storage, set: async (key: string, value: Parameters<typeof orca.storage.set>[1]) => {
        if (state.rejectCache && key === 'issueMonitor.agents.v1') throw new Error('unavailable')
        return orca.storage.set(key, value)
      } } }
      return activateWithOptions(scoped, {
        closeCli,
        now: () => SYNTHETIC_BASE_TIME,
        cliDiscoverer: async () => ({
          runtimeId: 'runtime', hosts: [{ id: 'local', name: null }],
          status: state.cliUnavailable ? 'unavailable' : state.partial || state.omittedHosts.length ? 'partial' : 'ok',
          worktrees: state.cliUnavailable ? null : SYNTHETIC_CLI_WORKTREES.map(w => w.id === workspace ?
            { ...w, identity: { key: 'wt2:local:example', executionHostId: 'local' } } : w), truncated: state.partial,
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
  async function closeScenario(withStartupRow = false) {
    const issued: string[][] = []
    const handle = 'term_idle'
    const tab = { handle, tabId: 'tab', leafId: 'leaf', ptyId: 'pty', incarnationId: 'instance',
      executionHostId: 'local', worktreeId: workspace, worktreePath: '/synthetic/wt/beta-42',
      connected: true, writable: true, orphaned: false, agentIdentity: 'codex' }
    const a = { orcaSessionId: 'example-id', hostId: 'local', worktreeId: workspace, paneKey: 'tab:leaf',
      state: 'done', mainAgentState: 'done', updatedAt: beta.stateStartedAt, agent: 'codex', kind: 'terminal' }
    const tree = { id: workspace, path: tab.worktreePath, branch: 'refs/heads/fix/issue-42-sync', hostId: 'local',
      identity: { executionHostId: 'local', key: 'wt2:local:example' } }
    let fault = ''
    let closed = false
    let probes = 0
    const runner = async (args: string[]) => {
      const cmd = args.slice(0, 2).join(' ')
      const scope = { truncated: fault === 'partial', hostScope: {
        hostIds: fault === 'invalid-scope' ? 'local' : ['local'], omittedHostIds: ['remote'] } }
      let result
      if (cmd === 'worktree show') result = { worktree: { ...tree, hostId: fault === 'remote' ? 'other' : 'local' } }
      if (cmd === 'terminal list') {
        probes++
        const current = fault === 'reused' && probes > 1 ? { ...tab, incarnationId: 'another' } : tab
        result = { ...scope, terminals: closed ? [] : fault === 'shared' ? [tab, { ...tab, handle: 'other' }] : [current] }
      }
      if (cmd === 'agent list') result = { ...scope, agents: [{ ...a, state: fault === 'busy' ? 'working' : 'done' }] }
      if (cmd === 'agent show') {
        if (fault === 'late') state.rows[0] = { ...state.rows[0], state: 'working' }
        if (fault === 'provider') state.rows[0] = { ...state.rows[0], agent: 'other' }
        result = { orcaSessionId: a.orcaSessionId, places: closed && fault === 'invalid-places' ? '' :
          closed && fault !== 'still-live' ? [] :
          fault === 'many' ? [a, a] : [{ ...a, mainAgentState: fault === 'waiting' ? 'waiting' : 'done' }] }
      }
      if (cmd === 'terminal close') {
        issued.push(args)
        if (fault === 'timeout') throw Error('outcome unknown')
        closed = true
        state.rows = [extra]
        state.terminals = [{ id: extra.terminalId }]
        if (withStartupRow) await issue(true)
        result = { close: { handle, ptyKilled: fault !== 'no-exit' } }
      }
      return { ok: true, _meta: { runtimeId: fault === 'runtime' ? 'other' : 'runtime' }, result }
    }
    const target = { ...beta, terminalId: handle }
    const started = beta.stateStartedAt - 5000
    const startup = { ...target, sessionId: null, state: 'working' as const, stateStartedAt: started }
    const fixture = await setup([withStartupRow ? startup : target, extra], runner)
    const { worker, issue, state } = fixture
    state.terminals = [{ id: handle }, { id: extra.terminalId }]
    if (withStartupRow) {
      const pane = { workspaceId: workspace, terminalId: handle, paneKey: a.paneKey }
      await worker.emit('agent.status.changed', { ...pane, state: 'working', receivedAt: started })
      await worker.emit('agent.status.changed', { ...pane, sessionId: target.sessionId!,
        state: 'done', receivedAt: target.stateStartedAt })
      state.rows = [target, extra]
      await issue(true)
    }
    const initial = await issue()
    const original = initial.agents.find(r => r.terminalId === handle)!
    const req = request({ ...initial, agents: [original] }, 'close-idle')
    const act = () => worker.request('issues.agentAction', req)
    const inject = (problem: string) => {
      fault = problem
      probes = 0
      state.rows = [target, extra]
    }
    return { ...fixture, act, inject, target, issued, initial, handle }
  }

  test('one click verifies the exact idle terminal, closes once and preserves the sibling and cache', async () => {
    const { worker, issue, runtime, noDestructiveCalls, act, inject, target, issued, initial, handle } = await closeScenario()
    try {
      assert.equal(await worker.request('issues.agentAction', request(initial, 'close-idle')), 'changed')
      for (const fault of ['runtime', 'remote', 'partial', 'shared', 'busy', 'waiting', 'many', 'reused', 'late',
        'provider', 'invalid-scope']) {
        inject(fault)
        const result = await act()
        assert.ok(result === 'changed' || result === 'incomplete' || result === 'unavailable')
        assert.equal(issued.length, 0, fault)
      }
      inject('')
      const results = await Promise.all([act(), act()])
      assert.deepEqual(results.sort(), ['changed', 'closed'])
      assert.deepEqual(issued, [['terminal', 'close', '--terminal', handle, '--environment', 'local', '--json']])
      assert.deepEqual((await issue(true)).agents.map(x => x.sessionId), [extra.sessionId])
      const cache = await runtime.storage.get('issueMonitor.agents.v1') as unknown as { agents: {sessionId: string}[] }
      assert.equal(cache.agents.some(x => x.sessionId === target.sessionId), false)
      assert.equal(await act(), 'changed')
      assert.equal(issued.length, 1)
      noDestructiveCalls()
    } finally { await worker.deactivate() }
  })

  test('a refresh during close cannot resurrect a hidden expired startup row', async () => {
    const { act, worker, runtime, initial, issue } = await closeScenario(true)
    try {
      const cache = await runtime.storage.get('issueMonitor.agents.v1') as unknown as {
        agents: { workspaceId: string; sessionId: string | null }[] }
      assert.ok(cache.agents.some(r => r.workspaceId === workspace && !r.sessionId))
      assert.equal(initial.agents.length, 2)
      assert.equal(await act(), 'closed')
      assert.deepEqual((await issue(true)).agents.map(a => a.sessionId), [extra.sessionId])
    } finally { await worker.deactivate() }
  })

  for (const fault of ['timeout', 'no-exit', 'still-live', 'invalid-places']) {
    test('uncertain idle close retains the record and never reissues the write: ' + fault, async () => {
      const { act, worker, issue, issued, inject, target } = await closeScenario()
      try {
        inject(fault)
        assert.equal(await act(), 'closeUnknown')
        assert.ok((await issue()).agents.some(a => a.sessionId === target.sessionId))
        assert.equal(await act(), 'closeUnknown')
        assert.equal(issued.length, 1)
      } finally { await worker.deactivate() }
    })
  }

  test('a cache failure after a verified close is reported without retry or undo', async () => {
    const { act, worker, state, issued } = await closeScenario()
    try {
      state.rejectCache = true
      assert.equal(await act(), 'closeUnsynced')
      assert.equal(await act(), 'changed')
      assert.equal(issued.length, 1)
    } finally { await worker.deactivate() }
  })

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
      assert.equal(await check(missing, 'locate-to-close'), 'changed')
      assert.equal(await check(issue, 'locate-to-close', true), 'incomplete')
      assert.equal(await check(issue, 'dismiss-stale'), 'changed')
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
      assert.equal(await worker.request('issues.agentAction', request(await issue(), 'dismiss-stale')), 'changed')
      assert.deepEqual(host.callsOf('terminal.focus'), [])
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
  })

  test('dismisses a single historical record without host access, persists it and supports undo', async () => {
    const { worker, state, issue, host, noDestructiveCalls, start } = await setup()
    try {
      state.rows = []
      state.terminals = []
      const old = await issue(true)
      const clear = request(old, 'dismiss-stale')
      const before = host.callsOf('agents.list').length
      const undo = receipt(await worker.request('issues.agentAction', clear))
      assert.equal((await issue()).agents.filter(a => a.sessionId === beta.sessionId).length, 0)
      assert.equal(await worker.request('issues.agentAction', clear), 'changed')
      assert.equal(await worker.request('issues.undoRemoval', undo), 'restored')
      assert.equal((await issue()).agents.find(a => a.sessionId)?.sessionId, beta.sessionId)
      assert.equal(await worker.request('issues.undoRemoval', undo), 'expired')
      assert.equal(host.callsOf('agents.list').length, before)
      assert.deepEqual(host.callsOf('terminal.list'), [])
      receipt(await worker.request('issues.agentAction', clear))
      noDestructiveCalls()
    } finally { await worker.deactivate() }
    const restarted = await start()
    try {
      const read = async () => (await restarted.request('issues.snapshot', { force: true })).issues.find(i => i.repo === 'beta')!
      assert.equal((await read()).agents.filter(a => a.sessionId === beta.sessionId).length, 0)
      state.rows = [{ ...beta, state: 'working', stateStartedAt: SYNTHETIC_BASE_TIME + 1 }]
      assert.equal((await read()).agents[0].activityState, 'working')
    } finally { await restarted.deactivate() }
  })

  test('a new turn prevents both undo and a delayed stale-row click', async () => {
    const { worker, state, issue, noDestructiveCalls } = await setup()
    try {
      state.rows = []
      const old = request(await issue(true), 'dismiss-stale')
      const undo = receipt(await worker.request('issues.agentAction', old))
      state.rows = [{ ...beta, state: 'working', stateStartedAt: SYNTHETIC_BASE_TIME + 1 }]
      await issue(true)
      assert.equal(await worker.request('issues.undoRemoval', undo), 'changed')
      assert.equal(await worker.request('issues.agentAction', old), 'changed')
      assert.equal((await issue()).primaryActivity, 'working')
      noDestructiveCalls()
    } finally { await worker.deactivate() }
  })

  test('rejects legacy removal and batch requests', async () => {
    const { worker, issue, noDestructiveCalls } = await setup([beta, extra])
    try {
      const current = await issue()
      for (const action of ['remove', 'clean-stale', 'terminal.close', 'verify-missing', 'clear-missing', 'dismiss-stale']) {
        const req = { ...request(current, 'dismiss-stale'), action } as AgentActionRequest
        assert.equal(await worker.request('issues.agentAction', req), 'changed')
      }
      assert.equal((await issue()).agents.length, 2)
      noDestructiveCalls()
    } finally { await worker.deactivate() }
  })

  test('does not treat failed agent discovery as a complete snapshot or clear an uncertain row', async () => {
    const { worker, issue, state, noDestructiveCalls } = await setup()
    try {
      state.unavailable = true
      const uncertain = await issue(true)
      assert.equal(uncertain.agents[0].stale, true)
      assert.equal((await worker.request('issues.snapshot')).sourceHealth.host, 'partial')
      assert.equal(await worker.request('issues.agentAction', request(uncertain, 'dismiss-stale')), 'changed')
      state.unavailable = false
      assert.equal((await issue(true)).agents[0].stale, false)
      assert.equal(await worker.request('issues.agentAction', request(uncertain, 'dismiss-stale')), 'changed')
      noDestructiveCalls()
    } finally {
      await worker.deactivate()
    }
  })

  for (const anonymous of [false, true]) {
    test('only the expired record leaves a reused pane, anonymous=' + anonymous, async () => {
      const original = anonymous ? { ...beta, sessionId: null } : beta
      const { worker, issue, state, host, noDestructiveCalls } = await setup([original])
      try {
        state.rows = [{ ...beta, sessionId: 'replacement', state: 'working', stateStartedAt: SYNTHETIC_BASE_TIME + 1 }]
        state.omittedHosts = ['offline-remote']
        const snapshot = await issue(true)
        const old = { ...snapshot, agents: snapshot.agents.filter(a => a.paneReused) }
        assert.equal(old.agents.length, 1)
        assert.equal(old.agents[0].sessionId, original.sessionId)
        assert.equal(await worker.request('issues.agentAction', request(old, 'locate-to-close')), 'changed')
        const before = host.callsOf('agents.list').length
        const undo = receipt(await worker.request('issues.agentAction', request(old, 'dismiss-stale')))
        assert.equal(host.callsOf('agents.list').length, before)
        assert.deepEqual((await issue(true)).agents.map(a => a.sessionId), ['replacement'])
        assert.equal(await worker.request('issues.undoRemoval', undo), 'restored')
        const restored = await issue(true)
        assert.equal(restored.agents.length, 2)
        assert.equal(restored.agents.find(a => a.live)?.sessionId, 'replacement')
        assert.equal(restored.agents.find(a => a.paneReused)?.sessionKey, old.agents[0].sessionKey)
        assert.deepEqual(host.callsOf('terminal.focus'), [])
        noDestructiveCalls()
      } finally { await worker.deactivate() }
    })
  }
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
    ['dismiss-stale', [remote]], ['locate-to-close', [remote]], ['close-idle', [remote]], ['dismiss-stale', old],
    ['dismiss-stale', [stale, ...old]], ['locate-to-close', [local]]
  ] as const) {
    const result = await runAgentAction(api, snap, {
      issueKey: issue.canonicalKey, confirmed: action === 'locate-to-close', action, targets: agents.map(agentTarget)
    }, () => true, async () => { actions++ })
    assert.ok(result === 'changed' || result === 'incomplete')
  }
  assert.equal(actions, 0)
})

test('unlinked tree uses its exact local idle turn for focus, removal and undo, never batch cleanup', async () => {
  const { worker, state, host, noDestructiveCalls } = await setup()
  try {
    const row = { ...extra, terminalId: 'scratch-terminal', sessionId: 'scratch-session' }
    state.scratchRows = [row]
    state.terminals = [{ id: row.terminalId }]
    const current = async (force = false) => (await worker.request('issues.snapshot', { force }))
      .unassignedWorkspaces.find(w => w.workspaceId === scratch)!.agents
    const [agent] = await current(true)
    const req: AgentActionRequest = { action: 'dismiss-stale', confirmed: false, targets: [agentTarget(agent)],
      issueKey: 'workspace:' + JSON.stringify(['local', scratch]) }
    const act = (overrides: Partial<AgentActionRequest> = {}) =>
      worker.request('issues.agentAction', { ...req, ...overrides })
    assert.equal(await act({ issueKey: 'workspace:' + JSON.stringify(['remote', scratch]) }), 'changed')
    assert.equal(await act({ action: 'dismiss-stale' }), 'changed')
    state.scratchRows = [{ ...row, state: 'working' }]
    assert.equal(await act(), 'changed')
    state.scratchRows = [row]
    assert.equal(await act({ action: 'locate-to-close', confirmed: true }), 'located')
    assert.equal(host.callsOf('terminal.focus').length, 1)
    assert.equal(await act({ action: 'dismiss-stale', confirmed: false }), 'changed')
    state.scratchRows = []
    state.terminals = []
    req.targets = [agentTarget((await current(true))[0])]
    const undo = receipt(await act())
    assert.equal((await current()).length, 0)
    assert.equal(await worker.request('issues.undoRemoval', undo), 'restored')
    assert.equal((await current())[0].sessionKey, agent.sessionKey)
    noDestructiveCalls()
  } finally { await worker.deactivate() }
})

test('an unavailable CLI cannot resurrect dismissed history through the previous issue tree', async () => {
  const { worker, issue, state, noDestructiveCalls } = await setup()
  try {
    state.rows = []
    await issue(true)
    state.cliUnavailable = true
    const previous = await issue(true)
    assert.ok(previous.stale)
    const undo = receipt(await worker.request('issues.agentAction', request(previous, 'dismiss-stale')))
    assert.ok(!(await issue(true)).agents.some(a => a.sessionId === beta.sessionId))
    assert.equal(await worker.request('issues.undoRemoval', undo), 'restored')
    assert.ok((await issue(true)).agents.some(a => a.sessionId === beta.sessionId))
    noDestructiveCalls()
  } finally { await worker.deactivate() }
})

test('reports failed cache writes separately from the visible removal and undo', async () => {
  const { worker, issue, state, noDestructiveCalls } = await setup()
  try {
    state.rows = []
    const prior = await issue(true)
    state.rejectCache = true
    const reply = await worker.request('issues.agentAction', request(prior, 'dismiss-stale'))
    assert.ok(typeof reply === 'object' && reply.cacheWarning)
    assert.ok(!(await issue()).agents.some(a => a.sessionId === beta.sessionId))
    assert.equal(await worker.request('issues.undoRemoval', receipt(reply)), 'restoredUncached')
    assert.ok((await issue()).agents.some(a => a.sessionId === beta.sessionId))
    noDestructiveCalls()
  } finally { await worker.deactivate() }
})
