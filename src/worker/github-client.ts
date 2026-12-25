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
import { GITHUB_FRESH_MS } from '../domain/issue-status'
import type { GitHubErrorKind, SourceStatus } from '../protocol'

export interface GitHubIssueQueryTarget {
  host: string
  owner: string
  repo: string
  repoFullName: string
  number: number
  candidates?: readonly number[]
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

const DEFAULT_RATE_LIMIT_BACKOFF_MS = 120_000
const DEFAULT_TIMEOUT_MS = 8_000
const MAX_ISSUES_PER_BATCH = 25

const runGh: GhExecutor = async ({ ghPath, args, timeoutMs }) => {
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

// A local worktree must not choose an arbitrary endpoint for local gh
// credentials. Enterprise sites require a locally configured gh account.
export const defaultGhExecutor: GhExecutor = async options => {
  const host = options.args[options.args.indexOf('--hostname') + 1]
  if (host !== 'github.com') {
    const configured = await runGh({ ...options, args: ['config', 'get', 'user', '--host', host] })
    if (!configured.ok || !configured.stdout.trim()) {
      return { ok: false, stdout: '', stderr: 'not logged in', errorCode: configured.errorCode }
    }
  }
  return runGh(options)
}

export function classifyGitHubError(
  stderr: string,
  errorCode?: string | number | null,
  killed?: boolean
): GitHubErrorKind {
  if (errorCode === 'HOST_UNAVAILABLE') return 'host-unavailable'
  if (errorCode === 'ENOENT') return 'cli-not-found'
  const lower = stderr.toLowerCase()
  if (lower.includes('could not resolve to a') || lower.includes('not_found') ||
      lower.includes('http 404')) return 'not-found'
  if (
    lower.includes('rate_limited') ||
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

export function buildBatchedRepoGraphQLQuery(issueNumbers: readonly number[], candidates: readonly number[] = []): string {
  const issueFields = issueNumbers
    .map(
      (num) => `
    i_${num}: issue(number: ${num}) {
      number
      state
      stateReason
      closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
        pageInfo { hasNextPage }
        nodes { ...DeliveryPr }
      }
    }`
    )
    .join('\n')

  return `
query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    ${issueFields}${candidates.map(n => `\n    p_${n}: pullRequest(number: ${n}) { ...DeliveryPr }`).join('')}
  }
}
fragment DeliveryPr on PullRequest {
  repository { nameWithOwner }
  number
  url
  isDraft
  state
  mergeable
  mergeStateStatus
  reviewDecision
  headRefOid
  commits(last: 1) {
    nodes {
      commit {
        oid
        statusCheckRollup {
          state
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
  errors?: Array<{ message?: string; type?: string; path?: unknown[] }>
}

export function parseBatchedRepoGraphQLResponse(
  stdout: string,
  host: string,
  repoFullName: string,
  issueNumbers: readonly number[],
  syncedAt: number,
  candidates: readonly number[] = []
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
  // gh can exit nonzero for one inaccessible alias in an otherwise valid
  // response. Discard that alias completely. Unscoped errors fail the batch.
  const issueErrors = new Map<number, GitHubErrorKind>()
  const candidateErrors = new Map<number, GitHubErrorKind>()
  for (const error of Array.isArray(parsed?.errors) ? parsed.errors : []) {
    const errorKind = classifyGitHubError(`${error?.type ?? ''} ${error?.message ?? ''}`)
    const candidate = candidates.find(num => error?.path?.[1] === `p_${num}`)
    if (candidate && repo && error.path?.[0] === 'repository' && errorKind !== 'rate-limited') {
      candidateErrors.set(candidate, errorKind)
      continue
    }
    const n = issueNumbers.find(num => error?.path?.[1] === `i_${num}`)
    if (!repo || !n || error.path?.[0] !== 'repository' || errorKind === 'rate-limited') {
      return { ok: false, errorKind }
    }
    issueErrors.set(n, errorKind)
  }
  if (!repo) return { ok: false, errorKind: 'query-failed' }

  const issues = new Map<number, RawGitHubIssueRecord>()
  const rawPrNodes = new Map<number, Record<string, unknown>>()
  for (const num of issueNumbers) {
    if (issueErrors.has(num)) continue
    const rawIssue = repo[`i_${num}`] as
      | {
          number?: number
          state?: string
          stateReason?: string | null
          title?: string | null
          url?: string | null
          closedByPullRequestsReferences?: {
            pageInfo?: { hasNextPage?: boolean }
            nodes?: Array<{ number?: number; repository?: { nameWithOwner?: string } }>
          }
        }
      | null
      | undefined
    if (!rawIssue || rawIssue.number !== num ||
        (rawIssue.state !== 'OPEN' && rawIssue.state !== 'CLOSED')) continue
    const links = rawIssue.closedByPullRequestsReferences
    const linkedPrNumbers: number[] = []
    let linksIncomplete = !Array.isArray(links?.nodes) || links?.pageInfo?.hasNextPage === true
    for (const node of Array.isArray(links?.nodes) ? links.nodes : []) {
      if (!node?.number || !Number.isSafeInteger(node.number) ||
          node.repository?.nameWithOwner?.toLowerCase() !== repoFullName.toLowerCase()) {
        linksIncomplete = true
        continue
      }
      rawPrNodes.set(node.number, node)
      linkedPrNumbers.push(node.number)
    }

    issues.set(rawIssue.number, {
      number: rawIssue.number,
      state: rawIssue.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
      stateReason: rawIssue.stateReason ?? null,
      title: rawIssue.title ?? null,
      url: rawIssue.url ?? null,
      linkedPrNumbers, linksIncomplete
    })
  }

  for (const n of candidates) {
    if (candidateErrors.has(n)) continue
    const node = repo[`p_${n}`] as { number?: number; repository?: { nameWithOwner?: string } } | null
    if (!node || node.number !== n || node.repository?.nameWithOwner?.toLowerCase() !== repoFullName.toLowerCase()) {
      candidateErrors.set(n, node ? 'query-failed' : 'not-found')
      continue
    }
    rawPrNodes.set(n, node)
  }
  const pullRequests: RawGitHubPr[] = []
  for (const node of rawPrNodes.values()) {
    if (typeof node.number !== 'number' || typeof node.url !== 'string') continue
    const commitsNodes = (
      node.commits as
        | {
            nodes?: Array<{
              commit?: {
                oid?: string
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
    const state = node.state
    if (state !== 'MERGED' && state !== 'CLOSED' && state !== 'OPEN') continue
    if (typeof node.isDraft !== 'boolean') continue

    pullRequests.push({
      number: node.number,
      title: typeof node.title === 'string' ? node.title : null,
      url: node.url,
      isDraft: node.isDraft,
      headRefOid: typeof node.headRefOid === 'string' ? node.headRefOid : undefined,
      checksOid: commitsNodes?.[0]?.commit?.oid,
      mergeable: typeof node.mergeable === 'string' ? node.mergeable : undefined,
      mergeStateStatus: typeof node.mergeStateStatus === 'string' ? node.mergeStateStatus : undefined,
      reviewDecision: typeof node.reviewDecision === 'string' || node.reviewDecision === null
        ? node.reviewDecision : undefined,
      state,
      headRepoFullName: headRepoObj?.nameWithOwner ?? null,
      headBranch: typeof node.headRefName === 'string' ? node.headRefName : null,
      closingIssueNumbers: [],
      checks: parseGraphQLChecks(rollup?.contexts?.nodes),
      rollupState: rollup?.state ?? null
    })
  }
  const seen = new Set(pullRequests.map(p => p.number))
  for (const n of candidates) if (!seen.has(n) && !candidateErrors.has(n)) candidateErrors.set(n, 'query-failed')
  for (const issue of issues.values()) {
    if (issue.linkedPrNumbers?.some(n => !seen.has(n))) issue.linksIncomplete = true
  }

  return {
    ok: true,
    snapshot: {
      host,
      repoFullName,
      syncedAt,
      issues, issueErrors, candidateErrors, issueScoped: true,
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
    this.cacheTtlMs = options?.cacheTtlMs ?? GITHUB_FRESH_MS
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
    isolateRefresh?: boolean
  }): Promise<GitHubSyncResult> {
    if (options.isolateRefresh) this.repoCache.clear()
    if (!options.enabled) {
      this.repoCache.clear()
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

    // IDs are metadata, including from paired hosts. Never pass file or
    // placeholder syntax through gh's typed (-F) field expansion.
    const grouped = new Map<string, { target: GitHubIssueQueryTarget; numbers: Set<number>; candidates: Set<number> }>()
    for (const t of options.targets) {
      const key = this.repoKey(t.host, t.repoFullName)
      const group = grouped.get(key) ?? { target: t, numbers: new Set<number>(), candidates: new Set<number>() }
      group.numbers.add(t.number)
      for (const n of t.candidates ?? []) group.candidates.add(n)
      grouped.set(key, group)
    }

    for (const key of this.repoCache.keys()) if (!grouped.has(key)) this.repoCache.delete(key)
    let queriesExecuted = 0
    let anyOk = false
    let lastErrorKind: GitHubErrorKind | null = null
    let latestSyncAt: number | null = null
    for (const [key, { target, numbers, candidates }] of grouped) {
      const { host, owner, repo, repoFullName } = target
      const cached = this.repoCache.get(key)
      if (!candidates.size && !options.force && cached && !cached.stale && nowMs >= cached.syncedAt &&
          nowMs - cached.syncedAt < this.cacheTtlMs && cached.issues.size === numbers.size &&
          [...numbers].every(n => cached.issues.has(n))) {
        resultRepos.set(key, cached)
        latestSyncAt = Math.max(latestSyncAt ?? 0, cached.syncedAt)
        anyOk = true
        continue
      }

      const issues = new Map<number, RawGitHubIssueRecord>()
      const prs = new Map<number, RawGitHubPr>()
      const issueErrors = new Map<number, GitHubErrorKind>()
      const candidateErrors = new Map<number, GitHubErrorKind>()
      const sorted = [...numbers].sort((a, b) => a - b)
      const syncedAt = this.now()
      // Resolve issue links first. Never fetch a PR twice within this host/repository.
      for (const phase of ['issues', 'candidates'] as const) {
        const candidatePhase = phase === 'candidates'
        const pending = candidatePhase ? [...candidates].filter(n => !prs.has(n)).sort((a,b) => a-b) : sorted
        if (candidatePhase && !issues.size) continue
        for (let offset = 0; offset < pending.length; offset += MAX_ISSUES_PER_BATCH) {
          const batch = pending.slice(offset, offset + MAX_ISSUES_PER_BATCH)
          const issueBatch = candidatePhase ? [] : batch
          const candidateBatch = candidatePhase ? batch : []
          let error: GitHubErrorKind | null = null
          if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host) || !/^[a-z0-9-]+$/i.test(owner) ||
              !/^[a-z0-9_.-]+$/i.test(repo) || repoFullName.toLowerCase() !== (owner + '/' + repo).toLowerCase() ||
              batch.some(n => !Number.isSafeInteger(n) || n < 1)) {
            error = 'query-failed'
          } else if (this.now() < this.rateLimitedUntil) {
            error = 'rate-limited'
          } else {
            queriesExecuted++
            const response = await this.executor({
              ghPath: options.ghPath, timeoutMs: this.timeoutMs,
              args: ['api', 'graphql', '--hostname', host.toLowerCase(),
                '-f', `query=${buildBatchedRepoGraphQLQuery(issueBatch, candidateBatch)}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`]
            })
            const parsed = parseBatchedRepoGraphQLResponse(response.stdout, host, repoFullName, issueBatch, syncedAt, candidateBatch)
            if (!response.ok && !(parsed.ok && (parsed.snapshot.issueErrors?.size || parsed.snapshot.candidateErrors?.size))) {
              error = classifyGitHubError(response.stderr, response.errorCode, response.killed)
            } else if (!parsed.ok) {
              error = parsed.errorKind
            } else {
              for (const [n, issue] of parsed.snapshot.issues) issues.set(n, issue)
              for (const [n, kind] of parsed.snapshot.issueErrors ?? []) issueErrors.set(n, kind)
              for (const [n, kind] of parsed.snapshot.candidateErrors ?? []) candidateErrors.set(n, kind)
              for (const pr of parsed.snapshot.pullRequests) prs.set(pr.number, pr)
            }
          }
          if (error === 'rate-limited' && this.now() >= this.rateLimitedUntil) {
            this.rateLimitedUntil = this.now() + this.rateLimitBackoffMs
          }
          for (const n of batch) {
            if (candidatePhase ? prs.has(n) : issues.has(n)) continue
            const failures = candidatePhase ? candidateErrors : issueErrors
            lastErrorKind = error ?? failures.get(n) ?? 'not-found'
            failures.set(n, lastErrorKind)
          }
        }
      }

      // Never mix timestamps or use cached PRs to fill gaps in a fresh page.
      const result: RawGitHubRepoSnapshot = !issues.size && cached && sorted.some(n => cached.issues.has(n))
        ? { ...cached, stale: true, errorKind: lastErrorKind, issueErrors }
        : { host, repoFullName, syncedAt: issues.size ? syncedAt : 0, issues, issueErrors, candidateErrors, issueScoped: true,
            pullRequests: [...prs.values()], stale: false, errorKind: issues.size ? null : lastErrorKind }
      if (issues.size) anyOk = true
      if (result.syncedAt) latestSyncAt = Math.max(latestSyncAt ?? 0, result.syncedAt)
      resultRepos.set(key, result)
      if (!options.isolateRefresh && !candidates.size && result.syncedAt) this.repoCache.set(key, result)
    }

    const status: SourceStatus = anyOk ? lastErrorKind ? 'partial' : 'ok'
      : latestSyncAt !== null ? 'stale' : 'unavailable'
    return { status, repos: resultRepos, errorKind: lastErrorKind, lastSyncAt: latestSyncAt, queriesExecuted }
  }
}
