import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildSnapshot, completedSnapshot, labId, labTree, labWorkspace } from './fixtures/panel-fixtures'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE as agents, SYNTHETIC_BASE_TIME as base,
  SYNTHETIC_CLI_WORKTREES as worktrees, SYNTHETIC_HOST_WORKSPACES as workspaces,
  SYNTHETIC_PROJECTS as projects
} from './fixtures/discovery-fixtures'
import { activateWithOptions, deactivate } from './worker'
import { agentStatus } from './domain/agent-display'
import { ActivityTracker } from './domain/activity'
import type { AgentRecord, MonitorSnapshot } from './protocol'

const alpha = 'repo-alpha::/synthetic/wt/alpha-42-api'
const beta = 'repo-beta::/synthetic/wt/beta-42'
const context = { workspaceId: alpha, branch: 'test', displayName: 'A', terminals: [] }

async function start(cliTrees = worktrees, cached?: AgentRecord[]) {
  let online = true
  const host = mockHost({
    storage: cached && { 'issueMonitor.agents.v1': { agents: cached.map(a => ({ ...a })) } },
    settings: { language: 'en', enableCliDiscovery: true },
    results: {
      'workspace.list': { workspaces, truncated: false },
      'project.list': { projects },
      'workspace.readContext': context,
      'agents.list': ({ workspaceId }: { workspaceId?: string } = {}) => ({
        agents: agents[workspaceId ?? beta] ?? []
      }),
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker({
    default: orca => activateWithOptions(orca, {
      now: () => base,
      cliDiscoverer: async () => ({
        status: online ? 'ok' : 'unavailable', worktrees: online ? cliTrees : null,
        truncated: false, omittedHosts: [], reason: online ? null : 'cli-not-found', observedAt: base
      })
    }), deactivate
  }, { host })
  return { host, worker, disconnect: () => { online = false } }
}

test('restart hides only corroborated anonymous startup rows, even after the live turn changed', async () => {
  const row = agents[beta][0]
  const pane = { workspaceId: beta, terminalId: row.terminalId!, paneKey: 'p', state: 'working' as const }
  const original = new ActivityTracker()
  original.applyEvent({ ...pane, receivedAt: base - 120_000 })
  const placeholder = { ...original.getAll()[0], agentKind: 'codex', terminalId: null,
    live: false, stale: true, paneReused: true, activityState: 'unknown' as const }
  original.applyEvent({ ...pane, sessionId: row.sessionId!, receivedAt: base - 119_479 })
  const named = { ...original.getAll()[0], agentKind: 'codex' }
  const history = { ...placeholder, sessionKey: 'session:prior', sessionId: 'prior' }
  const cases: [AgentRecord[], number][] = [
    [[placeholder], 1],
    [[{ ...placeholder, agentKind: 'claude' }], 2],
    [[{ ...placeholder, paneKey: 'other' }], 2],
    [[{ ...placeholder, sessionKey: 'terminal:other:t' }], 2],
    [[{ ...placeholder, taskTitle: 'Distinct task' }], 2],
    [[{ ...placeholder, rawState: 'done', turnEnded: true, lastOutcome: 'success' }], 2],
    [[history], 2],
    [[history, placeholder], 3]
  ]
  for (const [older, expected] of cases) {
    const { worker, host } = await start(worktrees, [...older, named])
    try {
      const issue = async () => (await worker.request('issues.snapshot')).issues.find(i => i.repo === 'beta')!
      const current = await issue()
      assert.equal(current.agents.length, expected)
      assert.equal(current.worktrees[0].agents.length, expected)
      assert.equal(agentStatus(current.agents[0]), 'idle')
      assert.equal(current.agents[0].lastOutcome, null)
      await worker.command('issue-monitor.refresh')
      assert.equal((await issue()).agents.length, expected)
      const stored = host.data().storage['issueMonitor.agents.v1'] as { agents: AgentRecord[] }
      assert.equal(stored.agents.filter(a => a.workspaceId === beta).length, older.length + 1)
      assert.deepEqual(host.callsOf('terminal.close'), [])
      assert.deepEqual(host.callsOf('terminal.focus'), [])
    } finally { await worker.deactivate() }
  }
})

test('the worker publishes current turn results without ever marking the linked issue complete', async () => {
  const { host, worker } = await start()
  const row = { ...agents[beta][0], stateStartedAt: base - 500 }
  host.respond('agents.list', ({ workspaceId }: { workspaceId: string }) => ({
    agents: workspaceId === beta ? [row] : agents[workspaceId] ?? []
  }))
  const issue = async () => (await worker.request('issues.snapshot')).issues.find(i => i.repo === 'beta')!
  try {
    assert.equal(agentStatus((await issue()).agents[0]), 'idle')
    for (const outcome of ['success', 'failure', 'cancellation'] as const) {
      row.stateStartedAt += 100
      await worker.emit('agent.status.changed', {
        workspaceId: beta, sessionId: 'sess-beta-42', terminalId: 'term-beta-42', paneKey: 'p',
        receivedAt: row.stateStartedAt + 10, state: 'done',
        mainAgent: { state: 'done', stateStartedAt: row.stateStartedAt, outcome }
      })
      const expected = outcome === 'success' ? 'completed' : outcome === 'failure' ? 'failed' : 'idle'
      assert.equal(agentStatus((await issue()).agents[0]), expected)
      await worker.command('issue-monitor.refresh')
      const after = await issue()
      assert.equal(agentStatus(after.agents[0]), expected)
      assert.equal(after.completed, false)
      assert.equal(after.counts.idle, 1)
      assert.equal(after.needsAttention, outcome === 'failure')
    }
  } finally { await worker.deactivate() }
})

test('a changed focus cannot attach agents from another workspace', async () => {
  const { host, worker } = await start()
  try {
    await worker.emit('workspace.changed', { context })
    const snap = await worker.request('issues.snapshot')
    assert.deepEqual(host.callsOf('agents.list').at(-1), { workspaceId: alpha })
    assert.ok(snap.issues.find(i => i.repo === 'beta')?.agents.some(a => a.live && a.sessionId === 'sess-beta-42'))
  } finally { await worker.deactivate() }
})

test('losing the CLI after a successful read marks cached links stale', async () => {
  const { worker, disconnect } = await start()
  try {
    disconnect()
    await worker.command('issue-monitor.refresh')
    const snap = await worker.request('issues.snapshot')
    assert.equal(snap.issues.length, 3)
    assert.ok(snap.issues.every(i => i.stale && i.worktrees.every(w => w.stale)))
  } finally { await worker.deactivate() }
})

test('new live requests override cached completion during partial discovery', () => {
  for (const state of ['working', 'blocked', 'waiting'] as const) {
    const snap = buildSnapshot({}, {
      previousSnapshot: completedSnapshot(), cliStatus: 'partial', cliTruncated: true,
      cliWorktrees: worktrees.filter(w => w.id !== beta)
    }, { ...agents, [beta]: [{ ...agents[beta][0], state }] })
    const issue = snap.issues.find(i => i.repo === 'beta')!
    assert.equal(issue.completed, false)
    assert.ok(issue.stale)
    assert.equal(snap.workingIssueCount, 0)
    assert.equal(snap.attentionIssueCount, 2)
    assert.equal(issue.needsAttention, false)
  }
})

test('an in-flight empty list cannot expire an event even in the same clock tick', async () => {
  const { host, worker } = await start()
  let release!: () => void
  let entered!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  const queried = new Promise<void>(resolve => { entered = resolve })
  host.respond('agents.list', async ({ workspaceId }: { workspaceId: string }) => {
    if (workspaceId === beta) {
      entered()
      await paused
      return { agents: [] }
    }
    return { agents: agents[workspaceId] ?? [] }
  })
  try {
    const refresh = worker.command('issue-monitor.refresh')
    await queried
    const event = worker.emit('agent.status.changed', {
      workspaceId: beta, sessionId: 'sess-beta-42', paneKey: 'p', terminalId: 'term-beta-42',
      state: 'blocked', receivedAt: base
    })
    await Promise.resolve()
    release()
    await Promise.all([refresh, event])
    const snap = await worker.request('issues.snapshot')
    const current = snap.issues.find(i => i.repo === 'beta')?.agents[0]
    assert.ok(current?.live && !current.stale && current.activityState === 'blocked')
  } finally {
    release()
    await worker.deactivate()
  }
})

test('a burst of new sessions fetches missing artwork metadata once for that worktree', async () => {
  const { worker, host } = await start()
  const before = host.callsOf('agents.list').length
  const rows = [0, 1].map(i => ({
    ...agents[beta][0], agent: 'claude', sessionId: 'new-' + i, terminalId: 'new-term-' + i,
    state: 'working' as const, stateStartedAt: base
  }))
  host.respond('agents.list', { agents: rows })
  try {
    for (const row of rows) {
      await worker.emit('agent.status.changed', {
        workspaceId: beta, paneKey: row.terminalId, terminalId: row.terminalId, sessionId: row.sessionId,
        state: 'blocked', receivedAt: base + 100
      })
    }
    await new Promise(resolve => setTimeout(resolve, 160))
    const snapshot = await worker.request('issues.snapshot')
    const current = snapshot.issues.find(i => i.repo === 'beta')!.agents
    assert.deepEqual(host.callsOf('agents.list').slice(before), [{ workspaceId: beta }])
    assert.equal(current.filter(a => a.agentKind === 'claude' && a.activityState === 'blocked').length, 2)
    assert.ok(current.some(a => a.sessionId === 'sess-beta-42' && a.live))
  } finally { await worker.deactivate() }
})

test('an Agent event replaces the workspace fallback in its Issue and counts before the next refresh', async () => {
  const { worker, host } = await start()
  try {
    host.respond('agents.list', ({ workspaceId }: { workspaceId: string }) => ({
      agents: workspaceId === beta ? [] : agents[workspaceId] ?? []
    }))
    for (const [state, next] of [['permission', 'working'], ['working', 'done']] as const) {
      host.respond('workspace.list', { workspaces: workspaces.map(w => w.id === beta
        ? { ...w, status: { ...w.status, state } } : w), truncated: false })
      const initial = await worker.request('issues.refresh', { reason: 'test' })
      const fallback = initial.issues.find(i => i.repo === 'beta')!
      assert.equal(fallback.primaryActivity, state === 'permission' ? 'waiting' : 'working')
      const reads = host.callsOf('workspace.list').length
      const event = { workspaceId: beta, paneKey: 'p',
        terminalId: 'term-beta-42', sessionId: 'sess-beta-42', state: next }
      await worker.emit('agent.status.changed', { ...event, receivedAt: base - 120_000 })
      assert.deepEqual((await worker.request('issues.snapshot')).issues.find(i => i.repo === 'beta'), fallback)
      await worker.emit('agent.status.changed', { ...event, receivedAt: next === 'working' ? base : base + 1 })
      const snap = await worker.request('issues.snapshot')
      const issue = snap.issues.find(i => i.repo === 'beta')!
      assert.equal(issue.primaryActivity, next === 'working' ? 'working' : 'idle')
      assert.deepEqual(issue.agents.map(a => a.sessionId), ['sess-beta-42'])
      assert.equal(issue.worktrees[0].agents.length, 1)
      assert.equal(issue.needsAttention, false)
      assert.equal(snap.attentionIssueCount, 2)
      assert.equal(snap.workingIssueCount, next === 'working' ? 1 : 0)
      assert.equal(host.callsOf('workspace.list').length, reads)
    }
  } finally { await worker.deactivate() }
})

test('each change of Agent activity immediately moves the Issue and its counts together', async () => {
  const { worker, host } = await start()
  const before = host.callsOf('agents.list').length
  let receivedAt = base
  try {
    for (const state of ['working', 'waiting', 'working', 'done'] as const) {
      await worker.emit('agent.status.changed', { workspaceId: beta, sessionId: 'sess-beta-42',
        terminalId: 'term-beta-42', paneKey: 'p', state, receivedAt: ++receivedAt })
      const snap = worker.posts.at(-1)!.payload as MonitorSnapshot
      const issue = snap.issues.find(i => i.repo === 'beta')!
      assert.equal(issue.agents[0].rawState, state)
      assert.equal(issue.needsAttention, state === 'waiting')
      assert.equal(snap.attentionIssueCount, state === 'waiting' ? 3 : 2)
      assert.equal(snap.workingIssueCount, state === 'working' ? 1 : 0)
      assert.equal(issue.completed, false)
    }
    assert.equal(host.callsOf('agents.list').length, before)
  } finally { await worker.deactivate() }
})

test('a refresh returns the latest Issue group when an event arrives during the cache write', async () => {
  const { worker, host } = await start()
  let release!: () => void
  let entered!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  const writing = new Promise<void>(resolve => { entered = resolve })
  host.respond('storage.set', async () => {
    entered()
    await paused
    return { ok: true }
  })
  try {
    const pending = worker.request('issues.refresh', { reason: 'panel-button' })
    await Promise.race([writing, pending.then(() => { throw new Error('refresh skipped the cache write') })])
    const event = worker.emit('agent.status.changed', { workspaceId: beta, sessionId: 'sess-beta-42',
      terminalId: 'term-beta-42', paneKey: 'p', state: 'working', receivedAt: base + 1 })
    await Promise.resolve()
    release()
    const [result] = await Promise.all([pending, event])
    assert.equal(result.workingIssueCount, 1)
    assert.equal(result.attentionIssueCount, 2)
    assert.deepEqual(result, await worker.request('issues.snapshot'))
  } finally {
    release()
    await worker.deactivate()
  }
})

test('coalesces repeated status and cache writes but publishes a new blocker immediately', async () => {
  const { worker, host } = await start()
  const before = [worker.posts.length, host.callsOf('statusBar.update').length, host.callsOf('storage.set').length]
  const event = { workspaceId: beta, sessionId: 'sess-beta-42', terminalId: 'term-beta-42', paneKey: 'p' }
  try {
    for (let i = 0; i < 20; i++) {
      await worker.emit('agent.status.changed', { ...event, state: 'working', receivedAt: base + i })
    }
    await worker.emit('agent.status.changed', { ...event, state: 'blocked', receivedAt: base + 20 })
    assert.equal((worker.posts.at(-1)?.payload as { attentionIssueCount: number }).attentionIssueCount, 3)
    await new Promise(resolve => setTimeout(resolve, 180))
    assert.ok(worker.posts.length - before[0] <= 4)
    assert.ok(host.callsOf('statusBar.update').length - before[1] <= 2)
    assert.ok(host.callsOf('storage.set').length - before[2] <= 6)
    const cached = host.data().storage['issueMonitor.snapshot.v1'] as { attentionIssueCount: number }
    assert.equal(cached.attentionIssueCount, 3)
  } finally { await worker.deactivate() }
})

test('a local CLI identity alias needs a unique matching path and execution host', () => {
  const original = worktrees.find(w => w.id === beta)!
  const local = { ...original, id: 'cli-id', identity: { key: 'stable', executionHostId: 'local' } }
  const source = {
    hostWorkspaces: workspaces.map(w => w.id === beta ? { ...w, id: 'identity:stable' } : w),
    cliStatus: 'partial' as const, omittedHosts: ['offline-remote']
  }
  const verified = (items: typeof local[]) => buildSnapshot({}, { ...source, cliWorktrees: items })
    .sourceHealth.verifiedLocalWorkspaces
  assert.deepEqual(verified([local]), ['identity:stable'])
  assert.deepEqual(verified([local, { ...local, id: 'cli-duplicate' }]), [])
  assert.deepEqual(verified([{ ...local, path: '/synthetic/different' }]), [])
  assert.deepEqual(verified([{ ...local, identity: { key: 'stable', executionHostId: 'remote' } }]), [])
  assert.deepEqual(verified([{ ...local, identity: { key: 'other', executionHostId: 'local' } }]), [])
})

test('repeated signals from an already blocked session use one update window', async () => {
  const { worker } = await start()
  const before = worker.posts.length
  try {
    for (let i = 0; i < 12; i++) {
      await worker.emit('agent.status.changed', { workspaceId: beta, sessionId: 'sess-beta-42',
        paneKey: 'p', terminalId: 'term-beta-42', state: 'blocked', receivedAt: base + i })
      if (i === 0) assert.equal(worker.posts.length, before + 1)
    }
    await new Promise(resolve => setTimeout(resolve, 130))
    assert.ok(worker.posts.length - before <= 3)
  } finally { await worker.deactivate() }
})

test('host-scoped workers isolate duplicate session and pane ids and retire lost host observations', async () => {
  const { worker, host } = await start([...worktrees, labTree])
  try {
    host.respond('workspace.list', { workspaces: [...workspaces, labWorkspace], truncated: false })
    host.respond('agents.list', ({ workspaceId }: { workspaceId: string }) => ({
      agents: workspaceId === labWorkspace.id ? [{ ...agents[beta][0], state: 'waiting' }] : agents[workspaceId] ?? []
    }))
    const refresh = async () => {
      await worker.command('issue-monitor.refresh')
      return (await worker.request('issues.snapshot')).issues.find(i => i.repo === 'beta')!
    }
    const mixed = await refresh()
    assert.equal(mixed.needsAttention, true)
    assert.equal(mixed.agents.length, 2)
    assert.equal(mixed.agents.find(a => a.remoteHostId === labId)?.activityState, 'waiting')
    assert.equal(mixed.agents.find(a => !a.remoteHostId)?.activityState, 'idle')
    host.respond('workspace.list', { workspaces, truncated: false })
    const after = await refresh()
    assert.ok(after.agents.some(a => a.remoteHostId === labId && a.stale && !a.live))
    assert.equal(after.needsAttention, false)
    assert.equal(after.completed, false)
  } finally { await worker.deactivate() }
})
