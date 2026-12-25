// Reconciles opt-in read-only GitHub issue, PR, and CI status with local progress (Issue #10).
// Rules:
// - Prefer explicit relationships first, then exact head repository + branch match.
// - Surface ambiguous matches without guessing.
// - Distinguish draft, open, closed-without-merge, merged PRs, CI pending/failing, and closed issues without PR.
// - A merged PR must NEVER hide a remaining workflow blocker or mark a blocked issue complete.

import type {
  AgentRecord,
  GitHubCiState,
  GitHubDeliveryPhase,
  GitHubErrorKind,
  GitHubIssueDeliveryStatus,
  GitHubIssueState,
  GitHubPrState,
  GitHubPrSummary,
  IssueWorkflowProgress,
  LocalPrReadiness,
  WorktreeSummary
} from '../protocol'

export interface RawGitHubCheck {
  name: string
  status: 'passing' | 'pending' | 'failing' | 'neutral'
}

export interface RawGitHubPr {
  number: number
  title: string | null
  url: string
  isDraft: boolean
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  headRepoFullName: string | null
  headBranch: string | null
  closingIssueNumbers: number[]
  mentionedIssueNumbers?: number[]
  checks: RawGitHubCheck[]
  headRefOid?: string
  checksOid?: string
  mergeable?: string
  mergeStateStatus?: string
  reviewDecision?: string | null
  rollupState?: 'SUCCESS' | 'PENDING' | 'EXPECTED' | 'FAILURE' | 'ERROR' | null
}

export interface RawGitHubIssueRecord {
  number: number
  state: 'OPEN' | 'CLOSED'
  stateReason: string | null
  title: string | null
  url: string | null
  linkedPrNumbers?: number[]
  linksIncomplete?: boolean
}

export interface RawGitHubRepoSnapshot {
  host: string
  repoFullName: string
  syncedAt: number
  issues: Map<number, RawGitHubIssueRecord>
  issueErrors?: Map<number, GitHubErrorKind>
  candidateErrors?: Map<number, GitHubErrorKind>
  issueScoped?: boolean
  pullRequests: RawGitHubPr[]
  stale: boolean
  errorKind: GitHubErrorKind | null
}

const DEFAULT_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'trunk'])

export function mapRawPrState(pr: Pick<RawGitHubPr, 'state' | 'isDraft'>): GitHubPrState {
  if (pr.state === 'MERGED') return 'merged'
  if (pr.state === 'CLOSED') return 'closed-unmerged'
  if (pr.isDraft) return 'draft'
  return 'open'
}

export function deriveCiState(pr: Pick<RawGitHubPr, 'checks' | 'rollupState'>): {
  ciState: GitHubCiState
  failedChecks: string[]
  pendingChecks: string[]
} {
  const failedChecks: string[] = []
  const pendingChecks: string[] = []
  let passingCount = 0

  for (const check of pr.checks) {
    if (check.status === 'failing') failedChecks.push(check.name)
    else if (check.status === 'pending') pendingChecks.push(check.name)
    else if (check.status === 'passing') passingCount += 1
  }

  failedChecks.sort((a, b) => a.localeCompare(b))
  pendingChecks.sort((a, b) => a.localeCompare(b))

  // Prefer a failing or pending rollup even if a fixture supplies only green contexts.
  const rollup = pr.rollupState
  const ciState = failedChecks.length || rollup === 'FAILURE' || rollup === 'ERROR' ? 'failing'
    : pendingChecks.length || rollup === 'PENDING' || rollup === 'EXPECTED' ? 'pending'
    : passingCount || rollup === 'SUCCESS' ? 'passing' : 'none'
  return { ciState, failedChecks, pendingChecks }
}

function mergeGate(pr: RawGitHubPr, ci: GitHubCiState): GitHubPrSummary['mergeGate'] {
  if (pr.state !== 'OPEN') return 'unverified'
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return 'conflict'
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'changes-requested'
  if (pr.isDraft !== false || pr.mergeable !== 'MERGEABLE' || pr.mergeStateStatus !== 'CLEAN' ||
      pr.reviewDecision !== 'APPROVED' ||
      !pr.headRefOid || pr.headRefOid !== pr.checksOid ||
      ci !== 'passing' || pr.rollupState !== 'SUCCESS') return 'unverified'
  return 'ready'
}

function prSortScore(pr: GitHubPrSummary): number {
  const confidenceScore =
    pr.matchConfidence === 'explicit-link'
      ? 100
      : pr.matchConfidence === 'exact-head-branch'
        ? 50
        : 0
  const stateScore =
    pr.state === 'open'
      ? 40
      : pr.state === 'draft'
        ? 30
        : pr.state === 'merged'
          ? 20
          : 10
  return confidenceScore + stateScore
}

function toPrSummary(
  pr: RawGitHubPr,
  matchConfidence: GitHubPrSummary['matchConfidence']
): GitHubPrSummary {
  const { ciState, failedChecks, pendingChecks } = deriveCiState(pr)
  const sameHead = !pr.headRefOid || pr.checksOid === pr.headRefOid
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: mapRawPrState(pr),
    ciState: sameHead ? ciState : 'unknown',
    headSha: pr.headRefOid ?? null,
    ...(pr.reviewDecision !== undefined ? { reviewDecision: pr.reviewDecision } : {}),
    ...(pr.mergeable ? { mergeable: pr.mergeable } : {}),
    ...(pr.mergeStateStatus ? { mergeStateStatus: pr.mergeStateStatus } : {}),
    checksMatchHead: !!pr.headRefOid && pr.checksOid === pr.headRefOid,
    mergeGate: matchConfidence === 'explicit-link' ? mergeGate(pr, ciState) : 'unverified',
    headRepoFullName: pr.headRepoFullName,
    headBranch: pr.headBranch,
    matchConfidence,
    failedChecks,
    pendingChecks
  }
}

export function detectRemainingWorkflowBlocker(
  workflow: IssueWorkflowProgress | null,
  localReadiness: LocalPrReadiness,
  agents: readonly AgentRecord[]
): boolean {
  if (workflow?.pause !== null && workflow?.pause !== undefined) return true
  if (
    workflow &&
    (workflow.outcomeStatus === 'blocked' ||
      workflow.outcomeStatus === 'changes-requested' ||
      workflow.outcomeStatus === 'failed' ||
      workflow.outcomeStatus === 'handoff-interrupted')
  ) {
    return true
  }
  if (localReadiness.blockers.length > 0) return true
  if (agents.some((a) => a.live && (a.activityState === 'blocked' || a.activityState === 'waiting'))) {
    return true
  }
  return false
}

export interface ReconcileGitHubIssueInput {
  issueNumber: number
  repoFullName: string
  repoSnapshot: RawGitHubRepoSnapshot | null
  worktrees: readonly WorktreeSummary[]
  workflow: IssueWorkflowProgress | null
  localReadiness: LocalPrReadiness
  agents: readonly AgentRecord[]
}

export function reconcileGitHubIssueStatus(
  input: ReconcileGitHubIssueInput
): GitHubIssueDeliveryStatus | null {
  const { issueNumber, repoFullName, repoSnapshot, worktrees, workflow, localReadiness, agents } =
    input
  if (!repoSnapshot) return null

  const hasRemainingWorkflowBlocker = detectRemainingWorkflowBlocker(
    workflow,
    localReadiness,
    agents
  )

  const issueRecord = repoSnapshot.issues.get(issueNumber) ?? null
  if (!issueRecord) {
    return {
      issueState: 'unknown',
      issueClosedReason: null,
      matchedPrs: [],
      ambiguousPrs: [],
      primaryPr: null,
      deliveryPhase: 'unavailable',
      hasRemainingWorkflowBlocker,
      stale: false,
      syncedAt: null,
      errorKind: repoSnapshot.issueErrors?.get(issueNumber) ?? repoSnapshot.errorKind ?? 'query-failed'
    }
  }

  const issueState: GitHubIssueState = issueRecord.state === 'CLOSED' ? 'closed' : 'open'

  // Collect explicit PR numbers from local Orca links, workflow candidate, and GitHub issue links
  const explicitPrNumbers = new Set<number>()
  for (const wt of worktrees) {
    for (const pr of wt.pullRequests) {
      if (!wt.stale && pr.host.toLowerCase() === repoSnapshot.host.toLowerCase() &&
          pr.repoFullName.toLowerCase() === repoFullName.toLowerCase()) {
        explicitPrNumbers.add(pr.number)
      }
    }
  }
  const registered = new Set(explicitPrNumbers)
  if (workflow?.candidate?.existingPrNumber) {
    explicitPrNumbers.add(workflow.candidate.existingPrNumber)
  }
  if (issueRecord?.linkedPrNumbers) {
    for (const num of issueRecord.linkedPrNumbers) explicitPrNumbers.add(num)
  }

  // Collect local non-default branch names for exact (headRepo, headBranch) matching
  const localBranches = new Set<string>()
  for (const wt of worktrees) {
    if (!wt.stale && wt.branch && !DEFAULT_BRANCHES.has(wt.branch.toLowerCase())) {
      localBranches.add(wt.branch)
    }
  }
  if (workflow?.candidate?.branch && !DEFAULT_BRANCHES.has(workflow.candidate.branch.toLowerCase())) {
    localBranches.add(workflow.candidate.branch)
  }

  const targetRepoLower = repoFullName.toLowerCase()
  const explicitMatched: GitHubPrSummary[] = []
  const branchExactMatched: GitHubPrSummary[] = []
  const ambiguousMatched: GitHubPrSummary[] = []

  for (const pr of repoSnapshot.pullRequests) {
    // The scoped query returns a union of the monitored issues' linked PRs.
    // Include only this issue's closing links and scoped worktree registrations.
    // A registration never becomes a GitHub closing relationship.
    if (repoSnapshot.issueScoped && !issueRecord.linkedPrNumbers?.includes(pr.number) && !registered.has(pr.number)) continue
    const isExplicit =
      explicitPrNumbers.has(pr.number) || pr.closingIssueNumbers.includes(issueNumber)
    if (isExplicit) {
      const summary = toPrSummary(pr, 'explicit-link')
      // Preserve both origins when a registered PR also closes this issue.
      summary.linkedByGitHub = !!issueRecord?.linkedPrNumbers?.includes(pr.number) ||
        pr.closingIssueNumbers.includes(issueNumber)
      summary.registeredOnWorktree = !!repoSnapshot.issueScoped && registered.has(pr.number)
      if (!summary.linkedByGitHub && !summary.registeredOnWorktree) summary.mergeGate = 'unverified'
      explicitMatched.push(summary)
      continue
    }

    const headBranchMatches = pr.headBranch !== null && localBranches.has(pr.headBranch)
    const headRepoMatches =
      pr.headRepoFullName !== null && pr.headRepoFullName.toLowerCase() === targetRepoLower

    if (headBranchMatches && headRepoMatches) {
      branchExactMatched.push(toPrSummary(pr, 'exact-head-branch'))
      continue
    }

    // Branch matches from a DIFFERENT head repo (fork/repo mismatch), OR PR merely mentions the issue without closing link
    const mentionsIssue = pr.mentionedIssueNumbers?.includes(issueNumber) ?? false
    if (headBranchMatches || mentionsIssue) {
      ambiguousMatched.push(toPrSummary(pr, 'ambiguous'))
    }
  }

  // If multiple PRs matched ONLY via branch/heuristic with no explicit link, surface as ambiguous instead of guessing
  let matchedPrs: GitHubPrSummary[]
  const ambiguousPrs: GitHubPrSummary[] = [...ambiguousMatched]

  if (explicitMatched.length > 0) {
    matchedPrs = [...explicitMatched, ...branchExactMatched]
  } else if (branchExactMatched.length === 1) {
    matchedPrs = [...branchExactMatched]
  } else if (branchExactMatched.length > 1) {
    matchedPrs = []
    for (const pr of branchExactMatched) {
      ambiguousPrs.push({ ...pr, matchConfidence: 'ambiguous' })
    }
  } else {
    matchedPrs = []
  }

  matchedPrs.sort((a, b) => prSortScore(b) - prSortScore(a) || b.number - a.number)
  ambiguousPrs.sort((a, b) => b.number - a.number)

  const primaryPr = matchedPrs[0] ?? null

  let deliveryPhase: GitHubDeliveryPhase
  if (!primaryPr && ambiguousPrs.length > 0) {
    deliveryPhase = 'ambiguous-pr'
  } else if (primaryPr) {
    if (primaryPr.state === 'merged') {
      if (hasRemainingWorkflowBlocker) {
        deliveryPhase = 'merged-with-blocker'
      } else if (issueState === 'closed') {
        deliveryPhase = 'released'
      } else {
        deliveryPhase = 'merged-open-issue'
      }
    } else if (primaryPr.state === 'draft') {
      deliveryPhase = 'draft-pr'
    } else if (primaryPr.state === 'open') {
      if (primaryPr.ciState === 'failing') {
        deliveryPhase = 'checks-failing'
      } else if (primaryPr.ciState === 'pending') {
        deliveryPhase = 'waiting-checks'
      } else {
        deliveryPhase = primaryPr.mergeGate === 'ready' ? 'awaiting-merge' : 'open-unverified'
      }
    } else {
      // closed-unmerged
      if (issueState === 'closed' && !hasRemainingWorkflowBlocker) {
        deliveryPhase = 'closed-without-merge'
      } else {
        deliveryPhase = 'closed-without-merge'
      }
    }
  } else if (issueState === 'closed') {
    deliveryPhase = 'closed-no-pr'
  } else {
    deliveryPhase = 'preparing-pr'
  }

  return {
    issueState,
    issueClosedReason: issueRecord.stateReason,
    linksIncomplete: !!issueRecord.linksIncomplete,
    candidateErrors: repoSnapshot.issueScoped ? [...registered].flatMap(number =>
      matchedPrs.some(p => p.number === number) ? [] : [
        { number, kind: repoSnapshot.candidateErrors?.get(number) ?? 'query-failed' as const }
      ]) : [],
    matchedPrs,
    ambiguousPrs,
    primaryPr,
    deliveryPhase,
    hasRemainingWorkflowBlocker,
    stale: repoSnapshot.stale,
    syncedAt: repoSnapshot.syncedAt || null,
    errorKind: repoSnapshot.errorKind
  }
}
