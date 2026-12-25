import { assert, describe, test } from 'orca/testing'
import { parseBatchedRepoGraphQLResponse, classifyGitHubError, GitHubStatusClient, type GitHubIssueQueryTarget } from './github-client'

const TARGETS: GitHubIssueQueryTarget[] = [
  { host: 'github.com', owner: 'acme', repo: 'alpha', repoFullName: 'acme/alpha', number: 42 },
  { host: 'github.com', owner: 'acme', repo: 'alpha', repoFullName: 'acme/alpha', number: 43 }
]

const SAMPLE_GRAPHQL_OK = JSON.stringify({
  data: {
    repository: {
      i_42: {
        number: 42,
        state: 'OPEN',
        stateReason: null,
        title: 'Stabilize reconnect queue',
        url: 'https://github.com/acme/alpha/issues/42',
        closedByPullRequestsReferences: {
          nodes: [
            {
              number: 101,
              title: 'Fix reconnect queue',
              url: 'https://github.com/acme/alpha/pull/101',
              isDraft: false,
              state: 'OPEN',
              headRefName: 'feat/issue-42-api',
              headRepository: { nameWithOwner: 'acme/alpha' },
              repository: { nameWithOwner: 'acme/alpha' },
              commits: {
                nodes: [
                  {
                    commit: {
                      statusCheckRollup: {
                        state: 'PENDING',
                        contexts: {
                          nodes: [
                            { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
                            { __typename: 'CheckRun', name: 'e2e', status: 'IN_PROGRESS', conclusion: null }
                          ]
                        }
                      }
                    }
                  }
                ]
              }
            }
          ]
        }
      },
      i_43: {
        number: 43,
        state: 'CLOSED',
        stateReason: 'COMPLETED',
        title: 'Audit retry backoff',
        url: 'https://github.com/acme/alpha/issues/43',
        closedByPullRequestsReferences: { nodes: [] }
      },
    }
  }
})

describe('Opt-in batched & cached GitHub status client (Issue #10)', () => {
  test('stays disabled when opt-in is off and executes zero queries', async () => {
    let calls = 0
    const client = new GitHubStatusClient({
      executor: async () => {
        calls += 1
        return { ok: true, stdout: SAMPLE_GRAPHQL_OK, stderr: '' }
      }
    })
    const res = await client.sync({ enabled: false, ghPath: '', targets: TARGETS })
    assert.equal(res.status, 'disabled')
    assert.equal(calls, 0)
  })

  test('batches multiple issues per repository into 1 GraphQL call and serves subsequent reads from TTL cache', async () => {
    let clock = 1_760_000_000_000
    let calls = 0
    const client = new GitHubStatusClient({
      now: () => clock,
      cacheTtlMs: 60_000,
      executor: async () => {
        calls += 1
        return { ok: true, stdout: SAMPLE_GRAPHQL_OK, stderr: '' }
      }
    })

    // First sync: 2 issues in acme/alpha -> 1 batched GraphQL query
    const first = await client.sync({ enabled: true, ghPath: '', targets: TARGETS })
    assert.equal(first.status, 'ok')
    assert.equal(first.queriesExecuted, 1)
    assert.equal(calls, 1)
    const repoSnap = first.repos.get('github.com::acme/alpha')
    assert.equal(repoSnap?.issues.get(42)?.state, 'OPEN')
    assert.equal(repoSnap?.issues.get(43)?.state, 'CLOSED')
    assert.equal(repoSnap?.pullRequests.length, 1)

    // Second sync within TTL -> 0 queries executed (served from cache)
    clock += 10_000
    const second = await client.sync({ enabled: true, ghPath: '', targets: TARGETS })
    assert.equal(second.status, 'ok')
    assert.equal(second.queriesExecuted, 0)
    assert.equal(calls, 1)
  })

  test('handles unavailable credentials, permission denied, rate limits with backoff, and offline mode gracefully while preserving stale cache', async () => {
    assert.equal(classifyGitHubError('To get started with GitHub CLI, please run: gh auth login'), 'credentials-unavailable')
    assert.equal(classifyGitHubError('HTTP 403: Resource not accessible by integration'), 'permission-denied')
    assert.equal(classifyGitHubError('API rate limit exceeded for user'), 'rate-limited')
    assert.equal(classifyGitHubError('Post https://api.github.com/graphql: dial tcp: lookup api.github.com: no such host'), 'offline')
    assert.equal(classifyGitHubError('', 'ENOENT'), 'cli-not-found')

    let clock = 1_760_000_100_000
    let mode: 'ok' | 'rate-limit' | 'offline' | 'unauth' | 'perm' = 'ok'
    let calls = 0

    const client = new GitHubStatusClient({
      now: () => clock,
      cacheTtlMs: 1_000,
      rateLimitBackoffMs: 60_000,
      executor: async () => {
        calls += 1
        if (mode === 'ok') return { ok: true, stdout: SAMPLE_GRAPHQL_OK, stderr: '' }
        if (mode === 'rate-limit') {
          return { ok: false, stdout: '', stderr: 'HTTP 429: API rate limit exceeded' }
        }
        if (mode === 'offline') {
          return { ok: false, stdout: '', stderr: 'dial tcp: no such host' }
        }
        if (mode === 'unauth') {
          return { ok: false, stdout: '', stderr: 'gh auth login required' }
        }
        return { ok: false, stdout: '', stderr: 'HTTP 403: Forbidden' }
      }
    })

    // Seed valid cache
    const seeded = await client.sync({ enabled: true, ghPath: '', targets: TARGETS })
    assert.equal(seeded.status, 'ok')
    assert.equal(calls, 1)

    // Hit rate limit -> preserves cached snapshot as stale and activates backoff
    clock += 5_000
    mode = 'rate-limit'
    const limited = await client.sync({ enabled: true, ghPath: '', targets: TARGETS, force: true })
    assert.equal(limited.status, 'stale')
    assert.equal(limited.errorKind, 'rate-limited')
    assert.equal(limited.repos.get('github.com::acme/alpha')?.stale, true)
    assert.equal(limited.repos.get('github.com::acme/alpha')?.issues.get(42)?.state, 'OPEN')
    assert.equal(calls, 2)

    // Subsequent call during backoff window executes 0 gh calls!
    clock += 5_000
    const duringBackoff = await client.sync({ enabled: true, ghPath: '', targets: TARGETS, force: true })
    assert.equal(duringBackoff.status, 'stale')
    assert.equal(duringBackoff.queriesExecuted, 0)
    assert.equal(calls, 2)

    // After backoff expires, test offline mode -> preserves stale data
    clock += 70_000
    mode = 'offline'
    const offlineRes = await client.sync({ enabled: true, ghPath: '', targets: TARGETS })
    assert.equal(offlineRes.status, 'stale')
    assert.equal(offlineRes.errorKind, 'offline')

    // Fresh client with unavailable credentials & permission denied -> unavailable
    const freshUnauth = new GitHubStatusClient({
      executor: async () => ({ ok: false, stdout: '', stderr: 'not logged into any GitHub hosts' })
    })
    const unauthRes = await freshUnauth.sync({ enabled: true, ghPath: '', targets: TARGETS })
    assert.equal(unauthRes.status, 'unavailable')
    assert.equal(unauthRes.errorKind, 'credentials-unavailable')

    const freshPerm = new GitHubStatusClient({
      executor: async () => ({ ok: false, stdout: '', stderr: 'HTTP 403: insufficient scope' })
    })
    const permRes = await freshPerm.sync({ enabled: true, ghPath: '', targets: TARGETS })
    assert.equal(permRes.status, 'unavailable')
    assert.equal(permRes.errorKind, 'permission-denied')
  })
})

test('cross-repository links with equal numbers and partial GraphQL errors cannot prove delivery', () => {
  const obj = JSON.parse(SAMPLE_GRAPHQL_OK)
  const repo = obj.data.repository
  const pr = repo.i_42.closedByPullRequestsReferences.nodes[0]
  repo.i_42.closedByPullRequestsReferences.nodes[0].repository.nameWithOwner = 'acme/other'
  const head = 'a'.repeat(40)
  Object.assign(pr, { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, headRefOid: head })
  pr.commits.nodes[0].commit.oid = head
  const parse = () => parseBatchedRepoGraphQLResponse(JSON.stringify(obj), 'github.com', 'acme/alpha', [42], 100)
  const data = parse()
  assert.ok(data.ok)
  assert.equal(data.snapshot.pullRequests.length, 0)
  pr.repository.nameWithOwner = 'acme/alpha'
  const sameRepo = parse()
  assert.ok(sameRepo.ok)
  const parsed = sameRepo.snapshot.pullRequests[0]
  assert.deepEqual(data.snapshot.issues.get(42)?.linkedPrNumbers, [])
  assert.deepEqual(parsed.closingIssueNumbers, [])
  assert.equal(parsed.headRefOid, parsed.checksOid)
  assert.equal(parsed.mergeStateStatus, 'CLEAN')
  assert.equal(parsed.reviewDecision, null)
  obj.errors = [{ message: 'partial response' }]
  assert.equal(parse().ok, false)
})

test('queries only the tracked issue links, including later batches, and isolates sites and failures', async () => {
  const calls: string[][] = []
  const client = new GitHubStatusClient({ executor: async ({ args }) => {
    calls.push([...args])
    if (args.includes('example.test')) return { ok: false, stdout: '', stderr: 'Could not resolve to a Repository' }
    const query = args.find(a => a.startsWith('query='))!
    const repository = Object.fromEntries([...query.matchAll(/i_(\d+): issue/g)].map(([, n]) =>
      ['i_' + n, { number: Number(n), state: 'OPEN', closedByPullRequestsReferences: { nodes: [] } }]))
    return { ok: true, stdout: JSON.stringify({ data: { repository } }), stderr: '' }
  } })
  const targets = Array.from({ length: 28 }, (_, i) => ({ ...TARGETS[0], number: i + 1 }))
  const r = await client.sync({ enabled: true, ghPath: '', targets: [...targets, targets[0],
    { ...targets[0], host: 'example.test' }] })
  assert.equal(r.status, 'partial')
  assert.equal(r.repos.get('github.com::acme/alpha')!.issues.size, 28)
  assert.equal(r.repos.get('example.test::acme/alpha')!.errorKind, 'not-found')
  assert.equal(calls.length, 3)
  assert.ok(calls.every(args => args.join(' ').includes('closedByPullRequestsReferences') &&
    !/\bpullRequests\(|mutation|\bbody\b/.test(args.join(' '))))
  assert.equal(calls.flat().join(' ').match(/i_1:/g)?.length, 2)
})

test('reads explicit PR evidence from the issue, rejects cross-repo links and missing issue aliases', async () => {
  const repo = JSON.parse(SAMPLE_GRAPHQL_OK).data.repository
  const pr = repo.i_42.closedByPullRequestsReferences.nodes[0]
  repo.i_42.closedByPullRequestsReferences.nodes = [
    { ...pr, repository: { nameWithOwner: 'acme/alpha' } },
    { ...pr, number: 999, repository: { nameWithOwner: 'acme/beta' } }]
  const client = new GitHubStatusClient({ executor: async () =>
    ({ ok: true, stdout: JSON.stringify({ data: { repository: repo } }), stderr: '' }) })
  const result = await client.sync({ enabled: true, ghPath: '', targets: [...TARGETS, { ...TARGETS[0], number: 99 }] })
  assert.equal(result.status, 'partial')
  const snap = result.repos.get('github.com::acme/alpha')!
  assert.deepEqual(snap.issues.get(42)?.linkedPrNumbers, [101])
  assert.deepEqual(snap.pullRequests.map(p => p.number), [101])
  assert.equal(snap.pullRequests[0].rollupState, 'PENDING')
})

test('one inaccessible alias cannot poison other issues or authorize a missing issue from another PR', async () => {
  const payload = JSON.parse(SAMPLE_GRAPHQL_OK)
  payload.errors = [{ type: 'NOT_FOUND', path: ['repository', 'i_42'] }]
  const client = new GitHubStatusClient({ executor: async () =>
    ({ ok: false, stdout: JSON.stringify(payload), stderr: 'graphql error' }) })
  const r = await client.sync({ enabled: true, ghPath: '', targets: TARGETS })
  const repo = r.repos.get('github.com::acme/alpha')!
  assert.equal(r.status, 'partial')
  assert.equal(repo.issues.get(43)?.state, 'CLOSED')
  assert.equal(repo.issues.has(42), false)
  assert.equal(repo.issueErrors?.get(42), 'not-found')
  assert.equal(repo.pullRequests.length, 0)
})

test('invalid host and field syntax do not reach gh, truncated links cannot prove a unique PR', async () => {
  let calls = 0
  const client = new GitHubStatusClient({ executor: async () => {
    calls++
    return { ok: true, stdout: SAMPLE_GRAPHQL_OK, stderr: '' }
  } })
  const r = await client.sync({ enabled: true, ghPath: '', targets: [
    { ...TARGETS[0], host: 'user@github.com' }, { ...TARGETS[0], owner: '@sensitive' }] })
  assert.equal(calls, 0)
  assert.equal(r.status, 'unavailable')
  const payload = JSON.parse(SAMPLE_GRAPHQL_OK)
  payload.data.repository.i_42.closedByPullRequestsReferences.pageInfo = { hasNextPage: true }
  const parsed = parseBatchedRepoGraphQLResponse(JSON.stringify(payload), 'github.com', 'acme/alpha', [42], 100)
  assert.ok(parsed.ok)
  assert.equal(parsed.snapshot.issues.get(42)?.linksIncomplete, true)
})

test('batches registered PRs once, isolates candidate failures, never changes the issue state or explicit links', async () => {
  const calls: string[] = []
  const payload = JSON.parse(SAMPLE_GRAPHQL_OK)
  const client = new GitHubStatusClient({ executor: async ({ args }) => {
    calls.push(args[5])
    if (!args[5].includes('p_105:')) return { ok: true, stdout: SAMPLE_GRAPHQL_OK, stderr: '' }
    const pr = payload.data.repository.i_42.closedByPullRequestsReferences.nodes[0]
    return { ok: false, stderr: '', stdout: JSON.stringify({ data: { repository: {
      p_105: { ...pr, number: 105, state: 'MERGED' }, p_106: null,
      p_107: { ...pr, number: 107, repository: { nameWithOwner: 'other/repo' } }
    } }, errors: [{ type: 'FORBIDDEN', path: ['repository', 'p_106'] }] }) }
  } })
  const r = await client.sync({ enabled: true, ghPath: '', targets: TARGETS.map(t =>
    ({ ...t, candidates: [101,105,106,107,105] })) })
  const repo = r.repos.get('github.com::acme/alpha')!
  assert.equal(calls.length, 2)
  assert.equal(calls[1].includes('p_101:'), false)
  assert.equal(calls[1].match(/p_105:/g)?.length, 1)
  assert.deepEqual(repo.issues.get(42)?.linkedPrNumbers, [101])
  assert.equal(repo.issues.get(42)?.state, 'OPEN')
  assert.equal(repo.candidateErrors?.get(106), 'permission-denied')
  assert.equal(repo.candidateErrors?.get(107), 'query-failed')
  assert.deepEqual(repo.pullRequests.map(p => p.number), [101,105])
  assert.equal(r.status, 'partial')
})
