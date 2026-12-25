import { assert, test } from 'orca/testing'
import { byHost } from '../domain/hosts'
import { selectGitHubEvidence } from '../domain/issue-status'
import { labId, mergeSnapshot, multiHostSnapshot } from '../fixtures/panel-fixtures'
import { buildBatchedRepoGraphQLQuery, GitHubStatusClient } from './github-client'
import { syncGitHubHosts } from './github-hosts'
import { guestCommand, verifiedBinding } from './guest-github'
import type { PairedSnapshot } from './paired'

test('only a pinned runtime, guest, console user and exact read-only query are accepted', () => {
  const uuid = '00000000-0000-0000-0000-000000000001'
  const binding = { hostId: 'runtime:' + uuid, runtimeId: uuid, vm: uuid, uid: 501 }
  const paired: PairedSnapshot = { runtimeId: uuid, host: { id: binding.hostId, name: 'Lab', observedAt: 9,
    state: 'paired', worktrees: 1, agents: 1 }, workspaces: [], worktrees: [], agents: new Map() }
  assert.deepEqual(verifiedBinding(binding, paired), binding)
  for (const invalid of [{ hostId: ['bad'] }, { hostId: 'local' }, { runtimeId: uuid.slice(0,-1) + '2' },
    { vm: 'Lab' }, { uid: 0 }, { uid: '501' }]) {
    assert.equal(verifiedBinding({ ...binding, ...invalid }, paired), null)
  }
  const args = ['api', 'graphql', '--hostname', 'github.com', '-f', 'query=' + buildBatchedRepoGraphQLQuery([42]),
    '-f', 'owner=acme', '-f', 'repo=beta']
  const cmd = guestCommand(binding, args)
  assert.ok(cmd.includes('length == 1') && cmd.includes('runtimeId') && cmd.includes('/dev/console'))
  assert.ok(!/auth token|auth switch|lastAssistantMessage|headRefName|body|author|title/.test(cmd))
  for (const [i, value] of [[3, '-x'], [5, args[5] + ' mutation{}'], [7, "owner=acme'; id"], [9, 'repo=@file']] as const) {
    const bad = [...args]
    bad[i] = value
    assert.throws(() => guestCommand(binding, bad))
  }
})

test('disabled sync has no probes and a failed identity cannot reuse a previous login within TTL', async () => {
  const beta = multiHostSnapshot().issues.find(i => i.repo === 'beta')!
  const calls: string[] = []
  const local = new GitHubStatusClient({ now: () => 20, executor: async () => {
    calls.push('local')
    const repository = { i_42: { number: 42, state: 'CLOSED', closedByPullRequestsReferences: { nodes: [] } } }
    return calls.length === 1 ? { ok: true, stdout: JSON.stringify({ data: { repository } }), stderr: '' }
      : { ok: false, stdout: '', stderr: 'HTTP 404' }
  } })
  let probes = 0
  const run = (enabled: boolean) => syncGitHubHosts([beta], enabled, 'gh', local, async () => {
    probes++
    throw new Error('guest unavailable')
  })
  assert.equal((await run(false)).status, 'disabled')
  assert.equal(probes, 0)
  assert.equal(calls.length, 0)
  const first = await run(true)
  assert.equal(first.status, 'partial')
  assert.equal(first.results.get(labId)?.errorKind, 'host-unavailable')
  assert.equal(first.results.get('local')?.status, 'ok')
  const second = await run(true)
  assert.equal(second.status, 'unavailable')
  assert.equal(second.results.get('local')?.errorKind, 'not-found')
  assert.equal(calls.length, 2)
})

test('scope never borrows another account and conflicting current evidence has no winner', () => {
  const beta = multiHostSnapshot().issues.find(i => i.repo === 'beta')!
  const status = mergeSnapshot().issues.find(i => i.repo === 'beta')!.github!
  beta.githubSources = [{ hostId: 'local', status }, { hostId: labId,
    status: { ...status, issueState: 'unknown', errorKind: 'not-found', syncedAt: null } }]
  assert.equal(byHost(beta, labId)?.github?.issueState, 'unknown')
  assert.equal(selectGitHubEvidence(beta.githubSources, status.syncedAt!).github, status)
  beta.githubSources[1].status = { ...status, issueState: 'closed' }
  assert.deepEqual(selectGitHubEvidence(beta.githubSources, status.syncedAt!), { github: null, githubConflict: true })
})

test('only current same-site, same-repository PRs reach their source login', async () => {
  const issue = multiHostSnapshot().issues.find(i => i.repo === 'beta')!
  const calls: Record<string, string[]> = { local: [], remote: [] }
  for (const w of issue.worktrees) {
    const base = { provider: 'github' as const, host: issue.host, owner: issue.owner, repo: issue.repo,
      repoFullName: issue.repoFullName, number: w.hostId === 'local' ? 101 : 202, title: null, url: null }
    w.pullRequests = [base, base, { ...base, host: 'other.test', number: 303 },
      { ...base, repoFullName: 'other/project', number: 404 }]
  }
  const mock = (id: string) => new GitHubStatusClient({ executor: async ({ args }) => {
    calls[id].push(args[5])
    const repository = { i_42: { number: 42, state: 'OPEN', closedByPullRequestsReferences: { nodes: [] } } }
    return { ok: true, stdout: JSON.stringify({ data: { repository } }), stderr: '' }
  } })
  await syncGitHubHosts([issue], true, '', mock('local'), async () => mock('remote'))
  assert.deepEqual(calls.local.join('').match(/p_\d+:/g), ['p_101:'])
  assert.deepEqual(calls.remote.join('').match(/p_\d+:/g), ['p_202:'])
})

test('two hosts may have distinct worktree candidates while divergent states for the same PR conflict', () => {
  const gh = mergeSnapshot().issues.find(i => i.repo === 'beta')!.github!
  const remote = { ...gh, matchedPrs: [{ ...gh.matchedPrs[0], number: 109, registeredOnWorktree: true, linkedByGitHub: false }] }
  const inputs = [{ hostId: 'local', status: gh }, { hostId: labId, status: remote }]
  const result = selectGitHubEvidence(inputs, gh.syncedAt!)
  assert.equal(result.github?.matchedPrs.length, 2)
  remote.matchedPrs[0].number = gh.matchedPrs[0].number
  remote.matchedPrs[0].state = 'merged'
  assert.equal(selectGitHubEvidence(inputs, gh.syncedAt!).githubConflict, true)
})
