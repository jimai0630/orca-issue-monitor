import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { activateWithOptions, deactivate } from '../worker'
import { workspaceScope } from '../domain/agent-scope'
import { resolveTrial, type IsolationBinding } from './isolation'
import type { IsolationRequest } from '../protocol'

async function setup() {
  const instance = 'wt2:local:example'
  const workspaceId = 'identity:' + instance
  const tree = { id: workspaceId, kind: 'worktree' as const, hostId: 'local',
    name: 'example', branch: 'test/example', path: '/synthetic/example' }
  const rows = ['A','B'].map(sessionId => ({ sessionId, terminalId: 'term-' + sessionId,
    agent: 'codex', title: null, state: 'done' as const, stateStartedAt: 1000 }))
  const state = { rows, removed: false, now: 5000, unknown: false, readFailure: false, mutations: 0 }
  const host = mockHost({ results: {
    'workspace.list': () => ({ workspaces: state.removed ? [] : [tree], truncated: false }),
    'project.list': { projects: [], truncated: false },
    'agents.list': () => ({ agents: state.rows }),
    'terminal.list': () => ({ terminals: state.rows.map(a => ({ id: a.terminalId })), truncated: false }),
    'terminal.focus': { focused: true },
    'statusBar.update': { ok: true }
  } })
  let runtime!: OrcaWorkerApi
  const binding: IsolationBinding = {
    workspaceId, instance, path: tree.path, branch: tree.branch, expiresAt: 120000, agents: rows,
    async execute(r) {
      if (r.stage === 'prepare') return { status: 'prepared', nonce: 'single-use' }
      state.mutations++
      if (state.unknown) return { status: 'unknown' }
      if (r.sessionKey) state.rows = state.rows.filter(a => 'session:' + a.sessionId !== r.sessionKey)
      else state.removed = true
      return { status: 'verified' }
    }
  }
  const worker = await mountWorker({ default: orca => {
    runtime = orca
    const storage = {
      ...orca.storage,
      get: (key: string) => {
        if (state.readFailure) throw Error('offline')
        return orca.storage.get(key)
      }
    }
    return activateWithOptions({ ...orca, storage }, {
      isolation: binding, now: () => ++state.now,
      cliDiscoverer: async () => ({ worktrees: state.removed ? [] : [tree], status: 'ok',
        omittedHosts: [], truncated: false, reason: null, observedAt: state.now })
    })
  }, deactivate }, { host })
  const snapshot = () => worker.request('issues.snapshot')
  const initial = await snapshot()
  const scope = workspaceScope(initial.unassignedWorkspaces[0]).canonicalKey
  function req(sessionKey: string | null, stage: IsolationRequest['stage']): IsolationRequest {
    return { sessionKey, stage, workspaceId, instance, scope, nonce: stage === 'prepare' ? '' : 'single-use' }
  }
  const act = (key: string | null, stage: IsolationRequest['stage']) =>
    worker.request('issues.isolation', req(key, stage)).then(r => r.status)
  return { state, worker, initial, snapshot, binding, act, req, runtime }
}

test('only a confirmed exact instance and turn may execute, and a timeout, cancel or changed turn invalidates the ticket', async () => {
  const { worker, initial, act, state, req, binding } = await setup()
  try {
    const a = 'session:A'
    assert.equal(await act(null, 'prepare'), 'blocked')
    assert.equal(await act(a, 'confirm'), 'blocked')
    assert.equal(await act(a, 'prepare'), 'prepared')
    assert.equal(await act('session:B', 'confirm'), 'blocked')
    assert.equal(await act(a, 'confirm'), 'blocked')
    await act(a, 'prepare')
    await act(a, 'cancel')
    assert.equal(await act(a, 'confirm'), 'blocked')
    await act(a, 'prepare')
    state.now += 30000
    assert.equal(await act(a, 'confirm'), 'blocked')
    await act(a, 'prepare')
    state.rows = state.rows.map(row => ({ ...row, stateStartedAt: 1100 }))
    assert.equal(await act(a, 'confirm'), 'blocked')
    const ws = initial.unassignedWorkspaces[0]
    for (const altered of [{ hostId: null }, { hostId: 'other' }, { stale: true },
      { workspaceId: 'identity:wt2:local:replacement' }, { path: '/replacement' }, { kind: 'folder' as const }]) {
      assert.equal(resolveTrial(binding, { ...initial, unassignedWorkspaces: [{ ...ws, ...altered }] },
        req(a, 'prepare'), state.now), undefined)
    }
    for (const altered of [{ activityState: 'working' as const }, { activityState: 'waiting' as const },
      { paneReused: true }, { stale: true }, { terminalId: 'replacement' }, { stateStartedAt: 2000 }]) {
      const agents = ws.agents.map(row => ({ ...row, ...altered }))
      assert.equal(resolveTrial(binding, { ...initial, unassignedWorkspaces: [{ ...ws, agents }] },
        req(a, 'prepare'), state.now), undefined)
    }
    assert.equal(state.mutations, 0)
  } finally { await worker.deactivate() }
})

test('verified closes update both caches, retain the sibling, and only the empty worktree can be removed', async () => {
  const { worker, act, snapshot, runtime, state } = await setup()
  try {
    for (const key of ['session:A', 'session:B', null]) {
      assert.equal(await act(key, 'prepare'), 'prepared')
      assert.equal(await act(key, 'confirm'), key ? 'closed' : 'deleted')
      assert.equal(await act(key, 'confirm'), 'blocked')
      const s = await snapshot()
      assert.equal(s.unassignedWorkspaces.length, key ? 1 : 0)
      assert.equal(s.sourceHealth.hosts?.[0].agents, state.rows.length)
      const cache = await runtime.storage.get('issueMonitor.agents.v1') as unknown as {
        agents: { sessionId: string }[]; dismissed: unknown[] }
      assert.deepEqual(cache.agents.map(a => a.sessionId), state.rows.map(a => a.sessionId))
      assert.equal(cache.dismissed.length, key ? 2 - state.rows.length : 0)
      const snap = await runtime.storage.get('issueMonitor.snapshot.v1') as unknown as typeof s
      assert.equal(snap.isolation, undefined)
      assert.deepEqual(snap.unassignedWorkspaces, s.unassignedWorkspaces)
    }
    assert.equal(state.mutations, 3)
  } finally { await worker.deactivate() }
})

test('an unknown close result locks execution and leaves the original monitor records intact', async () => {
  const { worker, state, act, snapshot } = await setup()
  try {
    state.unknown = true
    await act('session:A', 'prepare')
    assert.equal(await act('session:A', 'confirm'), 'unknown')
    assert.equal(await act('session:A', 'prepare'), 'blocked')
    assert.equal((await snapshot()).unassignedWorkspaces[0].agents.length, 2)
    assert.equal(state.mutations, 1)
  } finally { await worker.deactivate() }
})

test('a refresh consumes the snapshot ticket and an adapter receipt without verification cannot clear the row', async () => {
  const { worker, binding, state, act, snapshot } = await setup()
  try {
    const key = 'session:A'
    await act(key, 'prepare')
    await worker.request('issues.snapshot', { force: true })
    assert.equal(await act(key, 'confirm'), 'blocked')
    assert.equal(state.mutations, 0)
    await act(key, 'prepare')
    binding.execute = async () => ({ status: 'prepared', nonce: 'receipt-only' })
    assert.equal(await act(key, 'confirm'), 'unknown')
    assert.equal((await snapshot()).unassignedWorkspaces[0].agents.length, 2)
  } finally { await worker.deactivate() }
})

test('a verified action with failed storage readback stays locked and never claims cache success', async () => {
  const { worker, act, state } = await setup()
  try {
    const key = 'session:A'
    await act(key, 'prepare')
    state.readFailure = true
    assert.equal(await act(key, 'confirm'), 'unsynced')
    assert.equal(await act(key, 'prepare'), 'blocked')
  } finally { await worker.deactivate() }
})
