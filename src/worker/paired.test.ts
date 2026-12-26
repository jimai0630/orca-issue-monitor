import { GitHubStatusClient } from './github-client'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { SYNTHETIC_AGENTS_BY_WORKSPACE, SYNTHETIC_BASE_TIME as now,
  SYNTHETIC_CLI_WORKTREES, SYNTHETIC_HOST_WORKSPACES, SYNTHETIC_PROJECTS } from '../fixtures/discovery-fixtures'
import { activateWithOptions, deactivate } from '../worker'
import { collectPaired } from './paired'
import type { CliDiscoveryResult } from './cli-discovery'
import { canDismissRecord } from '../domain/agent-display'

const id = 'runtime:00000000-0000-0000-0000-000000000012'
const local: CliDiscoveryResult = {
  status: 'partial', hosts: [{ id, name: 'Example guest' }], runtimeId: 'local-origin',
  worktrees: SYNTHETIC_CLI_WORKTREES, truncated: false, omittedHosts: [id],
  reason: 'cli-omitted-hosts', observedAt: now
}
const tree = SYNTHETIC_CLI_WORKTREES.find(w => w.projectId === 'github:acme/beta')!
const remoteAgent = {
  hostId: 'local', worktreeId: tree.id, orcaSessionId: 'orca_session_id:12345678-1234-1234-1234-123456789012', agent: 'codex',
  state: 'waiting', updatedAt: now - 5, title: 'not-to-retain', lastAssistantMessage: 'not-to-retain'
}
const trees = { runtimeId: 'paired-runtime', covered: true, truncated: false,
  rows: [{ ...tree }, { ...tree, id: 'not-this-host', hostId: 'ssh:elsewhere' }] }
const agents = { ...trees, rows: [remoteAgent, { ...remoteAgent, orcaSessionId: 'folder-agent',
  worktreeId: 'folder:example', folderName: 'Example folder' }] }

const ordinary = { ...trees, rows: [{ id: 'folder:example', botHome: false }] }

test('no name-only, missing, duplicated, mismatched, disabled or unverified pairing can trigger reads', async () => {
  let calls = 0
  const list = async () => { calls++; return null }
  for (const pin of [undefined, '', 'Example guest', id + ' --foo', id.slice(0, -1) + '3']) {
    assert.equal(await collectPaired(local, pin, '', () => now, list), undefined)
  }
  for (const source of [{ ...local, runtimeId: undefined }, { ...local, omittedHosts: [] },
    { ...local, hosts: [{ id: 'other', name: 'Example guest' }] }, { ...local, worktrees: null },
    { ...local, hosts: [...local.hosts!, { id: 'other', name: 'Example guest' }] }]) {
    assert.equal(await collectPaired(source, id, '', () => now, list), undefined)
  }
  assert.equal(calls, 0)
})

test('only pinned metadata survives, and foreign local IDs are never actionable', async () => {
  const requested: string[] = []
  const paired = await collectPaired(local, id, '', () => now, async (_, target, kind) => {
    assert.equal(target, id.slice(8))
    requested.push(kind)
    return kind === 'worktree' ? trees : kind === 'folder' ? ordinary : agents
  })
  assert.ok(paired)
  assert.deepEqual(requested, ['worktree', 'agent', 'folder'])
  assert.equal(paired.host.state, 'paired')
  assert.equal(paired.host.agents, 2)
  assert.equal(paired.host.worktrees, 1)
  assert.equal(paired.host.folderAgents, 1)
  assert.equal(paired.workspaces.length, 2)
  assert.ok(paired.workspaces.every(w => w.hostId === id && w.id !== tree.id))
  const rows = [...paired.agents.values()].flat()
  assert.ok(rows.every(a => a.remoteHostId === id && !a.sessionId && !a.terminalId && !a.paneKey))
  const json = JSON.stringify([paired, rows])
  for (const token of ['not-to-retain', remoteAgent.orcaSessionId, tree.path]) assert.ok(!json.includes(token))
})

test('mismatched runtimes, truncation, ambiguous tree IDs and missing responses are marked explicitly', async () => {
  for (const [ws, sessions, expected] of [
    [null, agents, 'unavailable'], [{ ...trees, runtimeId: local.runtimeId! }, agents, 'unavailable'],
    [trees, null, 'partial'], [trees, { ...agents, runtimeId: 'elsewhere' }, 'partial'],
    [trees, { ...agents, truncated: true }, 'truncated'],
    [{ ...trees, rows: [tree, tree] }, agents, 'partial']
  ] as const) {
    const snap = await collectPaired(local, id, '', () => now, async (_, __, kind) => {
      if (kind === 'folder') return ordinary
      const value = kind === 'worktree' ? ws : sessions
      return value ? { ...value, rows: value.rows.map(row => ({ ...row })) } : null
    })
    assert.equal(snap?.host.state, expected)
    if (expected !== 'truncated') assert.ok(!snap?.worktrees.some(w => snap.agents.get(w.id)?.length))
  }
})

test('paired waiting wins once, incomplete refresh keeps history and local cleanup stays independently verified', async () => {
  let phase: 'ok' | 'partial' | 'lost' = 'ok'
  let clock = now
  const host = mockHost({ settings: { enableCliDiscovery: true }, results: {
    'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
    'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
    'agents.list': ({ workspaceId }: { workspaceId: string }) => ({
      agents: SYNTHETIC_AGENTS_BY_WORKSPACE[workspaceId] ?? []
    }),
    'statusBar.update': { ok: true }
  } })
  const worker = await mountWorker({
    default: orca => activateWithOptions(orca, {
      now: () => clock,
      cliDiscoverer: async () => local,
      pairedReader: async input => collectPaired(input, id, '', () => clock, async (_, __, kind) => {
        if (kind === 'folder') return ordinary
        if (phase === 'lost') return null
        if (kind === 'worktree') return trees
        return phase === 'ok' ? agents : null
      })
    }), deactivate
  }, { host })
  try {
    const get = () => worker.request('issues.snapshot')
    const live = await get()
    const issue = live.issues.find(i => i.repo === 'beta')!
    assert.equal(live.uniqueIssueCount, 3)
    assert.ok(issue.needsAttention)
    assert.equal(issue.worktrees.length, 2)
    assert.equal(issue.agents.length, 2)
    assert.equal(live.unassignedWorkspaces.filter(w => w.hostId === id).length, 1)
    assert.equal(live.sourceHealth.omittedHosts.length, 0)
    const remote = issue.agents.find(a => a.remoteHostId)!
    assert.equal(canDismissRecord(issue, remote), false)
    const request = { hostId: id, issueKey: issue.canonicalKey, sessionKey: remote.sessionKey,
      observedAt: now, candidate: remoteAgent.orcaSessionId }
    const compare = (patch = {}) => worker.request('issues.compareSession', { ...request, ...patch })
    assert.equal(await compare(), 'match')
    assert.equal(await compare({ candidate: 'orca_session_id:12345678-1234-1234-1234-123456789013' }), 'mismatch')
    for (const change of [{ hostId: 'local' }, { sessionKey: issue.agents.find(a => !a.remoteHostId)!.sessionKey },
      { observedAt: now - 1 }, { issueKey: 'elsewhere' }, { candidate: 'codex' }]) {
      assert.equal(await compare(change), 'unverified')
    }
    clock = now + 300000
    assert.equal(await compare(), 'unverified')
    clock = now
    for (const mode of ['partial', 'lost'] as const) {
      phase = mode
      clock += 5000
      await worker.command('issue-monitor.refresh')
      const snap = await get()
      const beta = snap.issues.find(i => i.repo === 'beta')!
      const old = beta.agents.find(a => a.remoteHostId)!
      assert.ok(old.stale && !old.live)
      assert.equal(await compare(), 'unverified')
      assert.equal(beta.needsAttention, false)
      assert.equal(beta.completed, false)
      const observation = snap.sourceHealth.hosts!.find(h => h.id === id)!
      assert.equal(observation.state, phase === 'lost' ? 'unavailable' : 'partial')
      assert.equal(observation.observedAt, now + 5000)
      assert.ok(beta.agents.filter(a => !a.remoteHostId).every(a => canDismissRecord(beta, { ...a, live: false })))
    }
    assert.ok(host.callsOf('agents.list').every(c => !JSON.stringify(c).includes('paired:')))
  } finally { await worker.deactivate() }
})

test('a shared issue is queried once per identity, an unbound host fails closed and never reaches local gh', async () => {
  const remote: string[] = []
  const queries: string[] = []
  const extra = { ...SYNTHETIC_HOST_WORKSPACES[0], id: 'different-host-workspace', hostId: 'ssh:lab',
    path: '/synthetic/extra', projectId: 'github:acme/lab', status: { state: 'done', lastActivityAt: now, unread: false, terminalCount: 0 } }
  const host = mockHost({ settings: { enableCliDiscovery: true, enableGitHubSync: true }, results: {
    'workspace.list': { workspaces: [...SYNTHETIC_HOST_WORKSPACES, extra], truncated: false },
    'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
    'agents.list': { agents: [] }, 'statusBar.update': { ok: true }
  } })
  const worker = await mountWorker({
    default: orca => activateWithOptions(orca, {
      now: () => now, cliDiscoverer: async () => ({ ...local,
        worktrees: [...SYNTHETIC_CLI_WORKTREES, { ...extra, linkedIssue: 42 }] }),
      pairedReader: async input => collectPaired(input, id, '', () => now, async (_, __, kind) =>
        kind === 'worktree' ? { ...trees, rows: [...trees.rows,
          { id: 'unique', hostId: 'local', projectId: 'github:acme/remote', linkedIssue: 42 }] }
          : { ...agents, rows: [] }),
      remoteGitHub: async hostId => hostId === id ? new GitHubStatusClient({
        now: () => now, executor: async ({ args, ghPath }) => {
          remote.push(args.join(' '))
          assert.equal(ghPath, '')
          const repository = { i_42: { number: 42, state: 'CLOSED', closedByPullRequestsReferences: { nodes: [] } } }
          return { ok: true, stdout: JSON.stringify({ data: { repository } }), stderr: '' }
        }
      }) : undefined,
      githubClient: new GitHubStatusClient({ now: () => now, executor: async ({ args }) => {
        queries.push(args.join(' '))
        const repository = { i_42: { number: 42, state: 'CLOSED', closedByPullRequestsReferences: { nodes: [] } },
          i_43: { number: 43, state: 'OPEN', closedByPullRequestsReferences: { nodes: [] } } }
        return { ok: true, stdout: JSON.stringify({ data: { repository } }), stderr: '' }
      } })
    }), deactivate
  }, { host })
  try {
    const snap = await worker.request('issues.snapshot')
    const issue = snap.issues.find(i => i.repo === 'remote')!
    assert.equal(issue.github?.issueState, 'closed')
    assert.equal(issue.completed, true)
    assert.equal(issue.worktrees[0].hostId, id)
    assert.equal(snap.issues.find(i => i.repo === 'lab')?.github?.errorKind, 'host-unavailable')
    assert.equal(snap.sourceHealth.github, 'partial')
    assert.equal(snap.issues.find(i => i.repo === 'beta')?.githubSources?.length, 2)
    assert.equal(queries.length, 3)
    assert.equal(queries.filter(q => q.includes('p_101: pullRequest')).length, 1)
    assert.equal(remote.some(q => q.includes('p_101: pullRequest')), false)
    assert.equal(remote.length, 2)
    assert.equal(queries.some(q => /repo=(remote|lab)/.test(q)), false)
    assert.equal(remote.some(q => /repo=(alpha|lab)/.test(q)), false)
    assert.equal(remote.filter(q => q.includes('repo=beta')).length, 1)
    assert.equal(queries.filter(q => q.includes('repo=beta')).length, 1)
    assert.equal(queries.some(q => q.includes(id) || q.includes('sess-') || q.includes('/synthetic/')), false)
    assert.ok(host.callsOf('agents.list').every(c => !JSON.stringify(c).includes('paired:')))
  } finally { await worker.deactivate() }
})

test('paired folder identity is scoped, deduplicated and independent of display names and Git activity', async () => {
  const calls: string[] = []
  const paired = await collectPaired(local, id, '', () => now, async (_, target, kind, folderId) => {
    assert.equal(target, id.slice(8))
    if (kind === 'worktree') return trees
    if (kind === 'agent') return { ...agents, rows: [remoteAgent, ...['home', 'home', 'safe', 'wrong', 'lost', 'bad'].map((slug, i) =>
      ({ ...remoteAgent, orcaSessionId: String(i), worktreeId: 'folder:' + slug, folderName: 'Same name' }))] }
    calls.push(folderId!)
    if (folderId === 'folder:lost') return null
    return { ...trees, runtimeId: folderId === 'folder:wrong' ? 'elsewhere' : trees.runtimeId,
      rows: [{ id: folderId === 'folder:bad' ? 'folder:another' : folderId, botHome: folderId === 'folder:home' }] }
  })
  assert.equal(calls.length, 5)
  assert.equal(paired?.host.state, 'partial')
  assert.equal(paired?.host.agents, 2)
  assert.equal(paired?.host.folderAgents, 1)
  assert.equal(paired?.workspaces.filter(w => w.kind === 'folder').length, 1)
  assert.equal(paired?.worktrees.length, 1)
  assert.ok(!JSON.stringify(paired).includes('folder:home'))
})
