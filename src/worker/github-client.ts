// Opt-in, read-only, batched & cached GitHub status client using local `gh api graphql` (Issue #10).
// Never writes to GitHub, never stores/logs tokens, enforces per-repo batching, TTL caching,
// rate-limit backoff, and stale cache preservation on errors/offline mode.

import { execFile } from 'node:child_process'
import type {
  RawGitHubCheck,
  RawGitHubIssueRecord,
  RawGitHubPr,
  RawGitHubRepoSnapshot
} from '../domain/github-reconcile'
import type { GitHubErrorKind, SourceStatus } from '../protocol'

export interface GitHubIssueQueryTarget {
  host: string
  owner: string
  repo: string
  repoFullName: string
  number: number
}

export interface GhExecResult {
  ok: boolean
  stdout: string
  stderr: string
  errorCode?: string | number | null
  killed?: boolean
}

export type GhExecutor = (options: {
  ghPath: string
  args: readonly string[]
  timeoutMs: number
}) => Promise<GhExecResult>

export interface GitHubSyncResult {
  status: SourceStatus
  repos: Map<string, RawGitHubRepoSnapshot>
  errorKind: GitHubErrorKind | null
  lastSyncAt: number | null
  queriesExecuted: number
}

const DEFAULT_CACHE_TTL_MS = 60_000
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 120_000
const DEFAULT_TIMEOUT_MS = 8_000
const MAX_ISSUES_PER_BATCH = 25

export const defaultGhExecutor: GhExecutor = async ({ ghPath, args, timeoutMs }) => {
  const executable = ghPath.trim().length > 0 ? ghPath.trim() : 'gh'
  return new Promise<GhExecResult>((resolve) => {
    execFile(
      executable,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            ok: false,
            stdout: stdout ?? '',
            stderr: stderr ?? error.message ?? '',
            errorCode: error.code,
            killed: error.killed
          })
          return
        }
        resolve({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' })
      }
    )
  })
}

export function classifyGitHubError(
  stderr: string,
  errorCode?: string | number | null,
  killed?: boolean
): GitHubErrorKind {
  if (errorCode === 'ENOENT') return 'cli-not-found'
  const lower = stderr.toLowerCase()
  if (
    lower.includes('rate limit') ||
    lower.includes('secondary rate') ||
    lower.includes('http 429') ||
    lower.includes('status 429')
  ) {
    return 'rate-limited'
  }
  if (
    lower.includes('not logged') ||
    lower.includes('gh auth login') ||
    lower.includes('bad credentials') ||
    lower.includes('http 401') ||
    lower.includes('authentication') ||
    lower.includes('no oauth token')
  ) {
    return 'credentials-unavailable'
  }
  if (
    lower.includes('http 403') ||
    lower.includes('forbidden') ||
    lower.includes('resource not accessible') ||
    lower.includes('insufficient scope') ||
    lower.includes('permission')
  ) {
    return 'permission-denied'
  }
  if (
    killed ||
    lower.includes('enotfound') ||
    lower.includes('eai_again') ||
    lower.includes('econnrefused') ||
    lower.includes('etimedout') ||
    lower.includes('could not resolve host') ||
    lower.includes('dial tcp') ||
    lower.includes('no such host') ||
    lower.includes('network is unreachable') ||
    lower.includes('offline')
  ) {
    return 'offline'
  }
  return 'query-failed'
}

function buildBatchedRepoGraphQLQuery(issueNumbers: readonly number[]): string {
  const issueFields = issueNumbers
    .map(
      (num) => `
    i_${num}: issue(number: ${num}) {
      number
      state
      stateReason
      title
      url
      closedByPullRequestsReferences(first: 10) {
        nodes { number }
      }
    }`
    )
    .join('\n')

  return `
query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    ${issueFields}
    pullRequests(first: 40, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number
        title
        url
        isDraft
        state
        headRefName
        headRepository { nameWithOwner }
        closingIssuesReferences(first: 10) {
          nodes { number }
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                state
                contexts(first: 30) {
                  nodes {
                    __typename
                    ... on CheckRun { name status conclusion }
                    ... on StatusContext { context state }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
`.trim()
}

interface GraphQLContextNode {
  __typename?: string
  name?: string
  status?: string
  conclusion?: string | null
  context?: string
  state?: string
}

function parseGraphQLChecks(nodes: readonly GraphQLContextNode[] | undefined): RawGitHubCheck[] {
  if (!Array.isArray(nodes)) return []
  const checks: RawGitHubCheck[] = []
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    if (node.__typename === 'CheckRun' && typeof node.name === 'string') {
      const status = (node.status ?? '').toUpperCase()
      const conclusion = (node.conclusion ?? '').toUpperCase()
      if (status !== 'COMPLETED') {
        checks.push({ name: node.name, status: 'pending' })
      } else if (
        conclusion === 'FAILURE' ||
        conclusion === 'TIMED_OUT' ||
        conclusion === 'ACTION_REQUIRED' ||
        conclusion === 'CANCELLED'
      ) {
        checks.push({ name: node.name, status: 'failing' })
      } else if (conclusion === 'SUCCESS') {
        checks.push({ name: node.name, status: 'passing' })
      } else {
        checks.push({ name: node.name, status: 'neutral' })
      }
    } else if (node.__typename === 'StatusContext' && typeof node.context === 'string') {
      const state = (node.state ?? '').toUpperCase()
      if (state === 'FAILURE' || state === 'ERROR') {
        checks.push({ name: node.context, status: 'failing' })
      } else if (state === 'PENDING' || state === 'EXPECTED') {
        checks.push({ name: node.context, status: 'pending' })
      } else if (state === 'SUCCESS') {
        checks.push({ name: node.context, status: 'passing' })
      } else {
        checks.push({ name: node.context, status: 'neutral' })
      }
    }
  }
  return checks
}

interface RawGraphQLResponse {
  data?: {
    repository?: Record<string, unknown> | null
  }
  errors?: Array<{ message?: string; type?: string }>
}

export function parseBatchedRepoGraphQLResponse(
  stdout: string,
  host: string,
  repoFullName: string,
  issueNumbers: readonly number[],
  syncedAt: number
):
  | { ok: true; snapshot: RawGitHubRepoSnapshot }
  | { ok: false; errorKind: GitHubErrorKind } {
  let parsed: RawGraphQLResponse
  try {
    parsed = JSON.parse(stdout) as RawGraphQLResponse
  } catch {
    return { ok: false, errorKind: 'query-failed' }
  }

  const repo = parsed?.data?.repository
  if (!repo) {
    const errMsg = parsed?.errors?.map((e) => `${e.type ?? ''} ${e.message ?? ''}`).join('; ') ?? ''
    if (errMsg) {
      return { ok: false, errorKind: classifyGitHubError(errMsg) }
    }
    return { ok: false, errorKind: 'query-failed' }
  }

  const issues = new Map<number, RawGitHubIssueRecord>()
  for (const num of issueNumbers) {
    const rawIssue = repo[`i_${num}`] as
      | {
          number?: number
          state?: string
          stateReason?: string | null
          title?: string | null
          url?: string | null
          closedByPullRequestsReferences?: { nodes?: Array<{ number?: number }> }
        }
      | null
      | undefined
    if (!rawIssue || typeof rawIssue.number !== 'number') continue
    const linkedPrNumbers = (rawIssue.closedByPullRequestsReferences?.nodes ?? [])
      .map((n) => n?.number)
      .filter((n): n is number => typeof n === 'number' && n > 0)

    issues.set(rawIssue.number, {
      number: rawIssue.number,
      state: rawIssue.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
      stateReason: rawIssue.stateReason ?? null,
      title: rawIssue.title ?? null,
      url: rawIssue.url ?? null,
      linkedPrNumbers
    })
  }

  const rawPrNodes = (
    repo.pullRequests as { nodes?: Array<Record<string, unknown>> } | undefined
  )?.nodes
  const pullRequests: RawGitHubPr[] = []

  if (Array.isArray(rawPrNodes)) {
    for (const node of rawPrNodes) {
      if (!node || typeof node.number !== 'number' || typeof node.url !== 'string') continue
      const closingNodes = (
        node.closingIssuesReferences as { nodes?: Array<{ number?: number }> } | undefined
      )?.nodes
      const closingIssueNumbers = Array.isArray(closingNodes)
        ? closingNodes
            .map((n) => n?.number)
            .filter((n): n is number => typeof n === 'number' && n > 0)
        : []

      const commitsNodes = (
        node.commits as
          | {
              nodes?: Array<{
                commit?: {
                  statusCheckRollup?: {
                    state?: RawGitHubPr['rollupState']
                    contexts?: { nodes?: GraphQLContextNode[] }
                  } | null
                }
              }>
            }
          | undefined
      )?.nodes
      const rollup = commitsNodes?.[0]?.commit?.statusCheckRollup ?? null

      const headRepoObj = node.headRepository as { nameWithOwner?: string | null } | null | undefined
      const stateRaw = typeof node.state === 'string' ? node.state.toUpperCase() : 'OPEN'
      const state: RawGitHubPr['state'] =
        stateRaw === 'MERGED' ? 'MERGED' : stateRaw === 'CLOSED' ? 'CLOSED' : 'OPEN'

      pullRequests.push({
        number: node.number,
        title: typeof node.title === 'string' ? node.title : null,
        url: node.url,
        isDraft: node.isDraft === true,
        state,
        headRepoFullName: headRepoObj?.nameWithOwner ?? null,
        headBranch: typeof node.headRefName === 'string' ? node.headRefName : null,
        closingIssueNumbers,
        checks: parseGraphQLChecks(rollup?.contexts?.nodes),
        rollupState: rollup?.state ?? null
      })
    }
  }

  return {
    ok: true,
    snapshot: {
      host,
      repoFullName,
      syncedAt,
      issues,
      pullRequests,
      stale: false,
      errorKind: null
    }
  }
}

export class GitHubStatusClient {
  private readonly executor: GhExecutor
  private readonly now: () => number
  private readonly cacheTtlMs: number
  private readonly rateLimitBackoffMs: number
  private readonly timeoutMs: number
  private readonly repoCache = new Map<string, RawGitHubRepoSnapshot>()
  private rateLimitedUntil = 0

  constructor(options?: {
    executor?: GhExecutor
    now?: () => number
    cacheTtlMs?: number
    rateLimitBackoffMs?: number
    timeoutMs?: number
  }) {
    this.executor = options?.executor ?? defaultGhExecutor
    this.now = options?.now ?? (() => Date.now())
    this.cacheTtlMs = options?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.rateLimitBackoffMs = options?.rateLimitBackoffMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  private repoKey(host: string, repoFullName: string): string {
    return `${host.toLowerCase()}::${repoFullName.toLowerCase()}`
  }

  async sync(options: {
    enabled: boolean
    ghPath: string
    targets: readonly GitHubIssueQueryTarget[]
    force?: boolean
  }): Promise<GitHubSyncResult> {
    if (!options.enabled) {
      return {
        status: 'disabled',
        repos: new Map(),
        errorKind: null,
        lastSyncAt: null,
        queriesExecuted: 0
      }
    }

    const nowMs = this.now()
    const resultRepos = new Map<string, RawGitHubRepoSnapshot>()
    if (options.targets.length === 0) {
      return {
        status: 'ok',
        repos: resultRepos,
        errorKind: null,
        lastSyncAt: nowMs,
        queriesExecuted: 0
      }
    }

    // Group active issue numbers by (host, owner, repo) so each repo executes 1 batched GraphQL query
    const grouped = new Map<
      string,
      { host: string; owner: string; repo: string; repoFullName: string; numbers: Set<number> }
    >()
    for (const t of options.targets) {
      const key = this.repoKey(t.host, t.repoFullName)
      const bucket = grouped.get(key) ?? {
        host: t.host,
        owner: t.owner,
        repo: t.repo,
        repoFullName: t.repoFullName,
        numbers: new Set<number>()
      }
      bucket.numbers.add(t.number)
      grouped.set(key, bucket)
    }

    let queriesExecuted = 0
    let anyStale = false
    let anyOk = false
    let lastErrorKind: GitHubErrorKind | null = null
    let latestSyncAt: number | null = null

    for (const [key, group] of grouped.entries()) {
      const cached = this.repoCache.get(key)
      const neededNumbers = Array.from(group.numbers)
        .sort((a, b) => a - b)
        .slice(0, MAX_ISSUES_PER_BATCH)

      const allCachedPresent =
        cached !== undefined &&
        !cached.stale &&
        neededNumbers.every((n) => cached.issues.has(n))

      // Honor TTL cache when not forced
      if (!options.force && cached && allCachedPresent && nowMs - cached.syncedAt < this.cacheTtlMs) {
        resultRepos.set(key, cached)
        anyOk = true
        latestSyncAt = Math.max(latestSyncAt ?? 0, cached.syncedAt)
        continue
      }

      // Honor rate-limit backoff window — preserve cached data as stale without calling gh
      if (nowMs < this.rateLimitedUntil) {
        anyStale = true
        lastErrorKind = 'rate-limited'
        const fallback: RawGitHubRepoSnapshot = cached
          ? { ...cached, stale: true, errorKind: 'rate-limited' }
          : {
              host: group.host,
              repoFullName: group.repoFullName,
              syncedAt: 0,
              issues: new Map(),
              pullRequests: [],
              stale: true,
              errorKind: 'rate-limited'
            }
        resultRepos.set(key, fallback)
        if (cached?.syncedAt) latestSyncAt = Math.max(latestSyncAt ?? 0, cached.syncedAt)
        continue
      }

      const query = buildBatchedRepoGraphQLQuery(neededNumbers)
      const args = [
        'api',
        'graphql',
        '--hostname',
        group.host,
        '-f',
        `query=${query}`,
        '-F',
        `owner=${group.owner}`,
        '-F',
        `repo=${group.repo}`
      ]

      queriesExecuted += 1
      const execRes = await this.executor({
        ghPath: options.ghPath,
        args,
        timeoutMs: this.timeoutMs
      })

      if (!execRes.ok) {
        const errKind = classifyGitHubError(execRes.stderr, execRes.errorCode, execRes.killed)
        lastErrorKind = errKind
        anyStale = true
        if (errKind === 'rate-limited') {
          this.rateLimitedUntil = nowMs + this.rateLimitBackoffMs
        }
        const fallback: RawGitHubRepoSnapshot = cached
          ? { ...cached, stale: true, errorKind: errKind }
          : {
              host: group.host,
              repoFullName: group.repoFullName,
              syncedAt: 0,
              issues: new Map(),
              pullRequests: [],
              stale: true,
              errorKind: errKind
            }
        resultRepos.set(key, fallback)
        if (cached?.syncedAt) latestSyncAt = Math.max(latestSyncAt ?? 0, cached.syncedAt)
        continue
      }

      const parsed = parseBatchedRepoGraphQLResponse(
        execRes.stdout,
        group.host,
        group.repoFullName,
        neededNumbers,
        nowMs
      )

      if (!parsed.ok) {
        lastErrorKind = parsed.errorKind
        anyStale = true
        if (parsed.errorKind === 'rate-limited') {
          this.rateLimitedUntil = nowMs + this.rateLimitBackoffMs
        }
        const fallback: RawGitHubRepoSnapshot = cached
          ? { ...cached, stale: true, errorKind: parsed.errorKind }
          : {
              host: group.host,
              repoFullName: group.repoFullName,
              syncedAt: 0,
              issues: new Map(),
              pullRequests: [],
              stale: true,
              errorKind: parsed.errorKind
            }
        resultRepos.set(key, fallback)
        if (cached?.syncedAt) latestSyncAt = Math.max(latestSyncAt ?? 0, cached.syncedAt)
        continue
      }

      this.repoCache.set(key, parsed.snapshot)
      resultRepos.set(key, parsed.snapshot)
      anyOk = true
      latestSyncAt = Math.max(latestSyncAt ?? 0, nowMs)
    }

    const status: SourceStatus =
      anyOk && !anyStale
        ? 'ok'
        : anyOk && anyStale
          ? 'partial'
          : latestSyncAt !== null
            ? 'stale'
            : 'unavailable'

    return {
      status,
      repos: resultRepos,
      errorKind: lastErrorKind,
      lastSyncAt: latestSyncAt,
      queriesExecuted
    }
  }
}
