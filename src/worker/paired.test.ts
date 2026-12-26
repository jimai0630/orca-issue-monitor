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
  rows: [{ ...tree, isMainWorktree: true }, { ...tree, id: 'not-this-host', hostId: 'ssh:elsewhere' }] }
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
  assert.equal(paired.worktrees[0].isMainWorktree, true)
  assert.equal(paired.host.folderAgents, 1)
  assert.equal(paired.workspaces.length, 2)
  assert.ok(paired.workspaces.every(w => w.hostId === id && w.id !== tree.id))
  const rows = [...paired.agents.values()].flat()
  assert.ok(rows.every(a => a.remoteHostId === id && !a.sessionId && !a.terminalId && !a.paneKey))
  const json = JSON.stringify([paired, rows])
  for (const token of ['not-to-retain', remoteAgent.orcaSessionId, tree.path]) assert.ok(!json.includes(token))
})

const linkedTree = { ...tree, identityKey: 'wt-synthetic-key', executionHostId: 'local' }
const terminal = { ...remoteAgent, kind: 'terminal', paneKey: 'private-tab:private-leaf', orcaSessionId: null }
const tab = { worktreeId: tree.id, paneKey: terminal.paneKey, agent: terminal.agent, index: 3, total: 4 }

test('an anonymous terminal can show its tab but never borrows a sibling ID, and a later report enables checks', async () => {
  let clock = now
  let reported = false
  const sibling = { ...remoteAgent, kind: 'terminal', paneKey: 'other:other', agent: 'antigravity' }
  const reads: (string | undefined)[] = []
  const ownId = 'orca_session_id:12345678-1234-1234-1234-000000000044'
  const host = mockHost({ settings: { enableCliDiscovery: true }, results: {
    'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
    'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
    'agents.list': { agents: [] }, 'statusBar.update': { ok: true }
  } })
  const worker = await mountWorker({
    default: orca => activateWithOptions(orca, {
      now: () => clock, cliDiscoverer: async () => local,
      pairedReader: async input => collectPaired(input, id, '', () => clock, async (_, env, kind, key) => {
        if (kind === 'worktree') return { ...trees, rows: [linkedTree] }
        if (kind === 'agent') return { ...trees, rows: [sibling, reported ? { ...terminal, orcaSessionId: ownId } : terminal] }
        reads.push(env, kind, key)
        return { ...trees, rows: [tab] }
      })
    }), deactivate
  }, { host })
  try {
    const read = async () => {
      const snap = await worker.request('issues.snapshot')
      const issue = snap.issues.find(i => i.repo === 'beta')!
      const row = issue.agents.find(a => a.remoteHostId === id && a.agentKind === 'codex')!
      for (const token of [terminal.paneKey, linkedTree.identityKey, ownId, sibling.orcaSessionId, 'not-to-retain']) {
        assert.ok(!JSON.stringify(snap).includes(token))
      }
      assert.equal(row.paneKey, null)
      assert.equal(row.terminalId, null)
      assert.equal(row.sessionId, null)
      assert.equal(row.rawState, 'waiting')
      assert.equal(snap.sourceHealth.hosts?.find(h => h.id === id)?.state, 'paired')
      return { row, check: (candidate: string) => worker.request('issues.compareSession', {
        hostId: id, issueKey: issue.canonicalKey, sessionKey: row.sessionKey, observedAt: clock, candidate
      }) }
    }
    const first = await read()
    assert.equal(first.row.pairedSessionKnown, false)
    assert.deepEqual(first.row.pairedTab, { index: 3, total: 4 })
    assert.equal(await first.check(sibling.orcaSessionId), 'unverified')
    assert.equal(await first.check(ownId), 'unverified')
    clock += 30_000
    reported = true
    await worker.command('issue-monitor.refresh')
    const second = await read()
    assert.ok(first.row.sessionKey !== second.row.sessionKey)
    assert.equal(second.row.pairedSessionKnown, true)
    assert.equal(second.row.pairedTab, undefined)
    assert.equal(await first.check(ownId), 'unverified')
    assert.equal(await second.check(ownId), 'match')
    assert.equal(await second.check(sibling.orcaSessionId), 'mismatch')
    assert.deepEqual(reads, [id.slice(8), 'layout', linkedTree.identityKey])
  } finally { await worker.deactivate() }
})

test('unavailable, incomplete, ambiguous or unrelated layouts supply no tab and do not degrade the host', async () => {
  const layout = { ...trees, rows: [tab] }
  for (const response of [null, { ...layout, runtimeId: 'another' }, { ...layout, covered: false },
    { ...layout, truncated: true }, { ...layout, rows: [tab, tab] },
    ...[{ worktreeId: 'other' }, { agent: 'claude' }, { paneKey: 'other:tab' }, { index: 0 }, { total: 2 },
      { index: 1.5 }].map(change => ({ ...layout, rows: [{ ...tab, ...change }] }))]) {
    const paired = await collectPaired(local, id, '', () => now, async (_, __, kind) =>
      kind === 'worktree' ? { ...trees, rows: [linkedTree] }
        : kind === 'agent' ? { ...trees, rows: [{ ...terminal, orcaSessionId: 'malformed' }] } : response)
    const row = [...paired!.agents.values()].flat()[0]
    assert.equal(row.pairedTab, undefined)
    assert.equal(row.pairedSessionKnown, false)
    assert.equal(paired?.host.state, 'paired')
  }
})

test('layout reads are shared per tree and anonymous rows do not swap positions when agent order changes', async () => {
  const second = { ...terminal, paneKey: 'private-tab-2:other-leaf' }
  const tabs = [tab, { ...tab, paneKey: second.paneKey, index: 4 }]
  let reads = 0
  async function snapshot(rows: typeof terminal[]) {
    const paired = await collectPaired(local, id, '', () => now, async (_, __, kind) => {
      if (kind === 'worktree') return { ...trees, rows: [linkedTree] }
      if (kind === 'agent') return { ...trees, rows }
      reads++
      return { ...trees, rows: tabs }
    })
    return [...paired!.agents.values()].flat()
  }
  const [a, b] = await snapshot([terminal, second])
  const [nextB, nextA] = await snapshot([second, terminal])
  assert.equal(a.pairedTab?.index, 3)
  assert.equal(b.pairedTab?.index, 4)
  assert.equal(a.sessionKey, nextA.sessionKey)
  assert.equal(b.sessionKey, nextB.sessionKey)
  assert.ok(a.sessionKey !== b.sessionKey)
  const duplicate = await snapshot([terminal, terminal])
  assert.equal(duplicate.length, 2)
  assert.ok(duplicate.every(row => !row.pairedSessionKnown && !row.pairedTab))
  assert.equal(reads, 2)
})

test('layout reads require a unique linked tree, a terminal pane and complete coverage', async () => {
  let extra = 0
  for (const [worktree, session, truncated] of [
    [{ ...linkedTree, identityKey: '/private/path' }, terminal, false],
    [{ ...linkedTree, linkedIssue: null, linkedWorkItem: null, linkedItems: [] }, terminal, false],
    [linkedTree, { ...terminal, kind: 'chat' }, false],
    [linkedTree, { ...terminal, paneKey: null }, false],
    [linkedTree, terminal, true],
    [linkedTree, { ...terminal, orcaSessionId: remoteAgent.orcaSessionId }, false]
  ] as const) {
    await collectPaired(local, id, '', () => now, async (_, __, kind) => {
      if (kind === 'worktree') return { ...trees, rows: [worktree] }
      if (kind === 'agent') return { ...trees, rows: [session], truncated }
      extra++
      return null
    })
  }
  const duplicates = [linkedTree, { ...linkedTree, id: 'another-tree' }]
  await collectPaired(local, id, '', () => now, async (_, __, kind) => {
    if (kind === 'worktree') return { ...trees, rows: duplicates }
    if (kind === 'agent') return { ...trees, rows: [terminal] }
    extra++
    return null
  })
  assert.equal(extra, 0)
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

test('paired activity moves its Issue before a slow GitHub read finishes and the verified closure still wins', async () => {
  let reads = 0
  let entered!: () => void
  let release!: () => void
  const reading = new Promise<void>(resolve => { entered = resolve })
  const paused = new Promise<void>(resolve => { release = resolve })
  const host = mockHost({ settings: { enableCliDiscovery: true, enableGitHubSync: true }, results: {
    'workspace.list': { workspaces: [], truncated: false }, 'project.list': { projects: [], truncated: false },
    'agents.list': { agents: [] }, 'statusBar.update': { ok: true }
  } })
  const worker = await mountWorker({
    default: orca => activateWithOptions(orca, {
      now: () => now, cliDiscoverer: async () => ({ ...local, worktrees: [] }),
      pairedReader: async input => collectPaired(input, id, '', () => now, async (_, __, kind) =>
        kind === 'worktree' ? trees : { ...agents, rows: [{ ...remoteAgent, state: reads ? 'working' : 'waiting' }] }),
      remoteGitHub: async () => new GitHubStatusClient({ now: () => now, executor: async () => {
        if (++reads === 2) { entered(); await paused }
        const repository = { i_42: { number: 42, state: reads === 1 ? 'OPEN' : 'CLOSED',
          closedByPullRequestsReferences: { nodes: [] } } }
        return { ok: true, stdout: JSON.stringify({ data: { repository } }), stderr: '' }
      } })
    }), deactivate
  }, { host })
  try {
    const first = await worker.request('issues.snapshot')
    assert.equal(first.attentionIssueCount, 1)
    const refresh = worker.request('issues.refresh', { reason: 'panel-button' })
    await reading
    const live = await worker.request('issues.snapshot')
    release()
    const final = await refresh
    assert.equal(live.issues[0].agents[0].activityState, 'working')
    assert.equal(live.attentionIssueCount, 0)
    assert.equal(live.workingIssueCount, 1)
    assert.equal(live.issues[0].completed, false)
    assert.deepEqual(worker.posts.at(-2)?.payload, live)
    assert.equal(final.issues[0].completed, true)
    assert.equal(final.workingIssueCount, 0)
    assert.equal(reads, 2)
    const before = worker.posts.length
    await worker.request('issues.refresh', { reason: 'unchanged' })
    assert.equal(worker.posts.length, before + 1)
    assert.equal(reads, 3)
    assert.deepEqual(host.callsOf('agents.list'), [])
  } finally {
    release()
    await worker.deactivate()
  }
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
  assert.equal(paired?.workspaces.find(w => w.kind === 'folder')?.folderOutsideBots, true)
  assert.equal(paired?.worktrees.length, 1)
  assert.ok(!JSON.stringify(paired).includes('folder:home'))
})
