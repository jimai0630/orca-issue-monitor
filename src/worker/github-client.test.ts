import { assert, describe, test } from 'orca/testing'
import { classifyGitHubError, GitHubStatusClient, type GitHubIssueQueryTarget } from './github-client'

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
        closedByPullRequestsReferences: { nodes: [{ number: 101 }] }
      },
      i_43: {
        number: 43,
        state: 'CLOSED',
        stateReason: 'COMPLETED',
        title: 'Audit retry backoff',
        url: 'https://github.com/acme/alpha/issues/43',
        closedByPullRequestsReferences: { nodes: [] }
      },
      pullRequests: {
        nodes: [
          {
            number: 101,
            title: 'Fix reconnect queue',
            url: 'https://github.com/acme/alpha/pull/101',
            isDraft: false,
            state: 'OPEN',
            headRefName: 'feat/issue-42-api',
            headRepository: { nameWithOwner: 'acme/alpha' },
            closingIssuesReferences: { nodes: [{ number: 42 }] },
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
