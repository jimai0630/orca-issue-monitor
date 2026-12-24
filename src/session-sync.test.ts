import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildSnapshot, completedSnapshot } from './fixtures/panel-fixtures'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE as agents, SYNTHETIC_BASE_TIME as base,
  SYNTHETIC_CLI_WORKTREES as worktrees, SYNTHETIC_HOST_WORKSPACES as workspaces,
  SYNTHETIC_PROJECTS as projects
} from './fixtures/discovery-fixtures'
import { activateWithOptions, deactivate } from './worker'

const alpha = 'repo-alpha::/synthetic/wt/alpha-42-api'
const beta = 'repo-beta::/synthetic/wt/beta-42'
const context = { workspaceId: alpha, branch: 'test', displayName: 'A', terminals: [] }

async function start() {
  let online = true
  const host = mockHost({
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
        status: online ? 'ok' : 'unavailable', worktrees: online ? worktrees : null,
        truncated: false, omittedHosts: [], reason: online ? null : 'cli-not-found', observedAt: base
      })
    }), deactivate
  }, { host })
  return { host, worker, disconnect: () => { online = false } }
}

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
    assert.equal(state === 'working' ? snap.workingIssueCount : snap.attentionIssueCount, 3)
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
