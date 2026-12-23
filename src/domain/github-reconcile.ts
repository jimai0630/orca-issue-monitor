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
  rollupState?: 'SUCCESS' | 'PENDING' | 'EXPECTED' | 'FAILURE' | 'ERROR' | null
}

export interface RawGitHubIssueRecord {
  number: number
  state: 'OPEN' | 'CLOSED'
  stateReason: string | null
  title: string | null
  url: string | null
  linkedPrNumbers?: number[]
}

export interface RawGitHubRepoSnapshot {
  host: string
  repoFullName: string
  syncedAt: number
  issues: Map<number, RawGitHubIssueRecord>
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

  if (failedChecks.length > 0) return { ciState: 'failing', failedChecks, pendingChecks }
  if (pendingChecks.length > 0) return { ciState: 'pending', failedChecks, pendingChecks }
  if (passingCount > 0) return { ciState: 'passing', failedChecks, pendingChecks }

  switch (pr.rollupState) {
    case 'FAILURE':
    case 'ERROR':
      return { ciState: 'failing', failedChecks, pendingChecks }
    case 'PENDING':
    case 'EXPECTED':
      return { ciState: 'pending', failedChecks, pendingChecks }
    case 'SUCCESS':
      return { ciState: 'passing', failedChecks, pendingChecks }
    default:
      return { ciState: 'none', failedChecks, pendingChecks }
  }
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
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: mapRawPrState(pr),
    ciState,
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
  if (!issueRecord && repoSnapshot.errorKind && repoSnapshot.pullRequests.length === 0) {
    return {
      issueState: 'unknown',
      issueClosedReason: null,
      matchedPrs: [],
      ambiguousPrs: [],
      primaryPr: null,
      deliveryPhase: 'unavailable',
      hasRemainingWorkflowBlocker,
      stale: repoSnapshot.stale,
      syncedAt: repoSnapshot.syncedAt || null,
      errorKind: repoSnapshot.errorKind
    }
  }

  const issueState: GitHubIssueState = issueRecord
    ? issueRecord.state === 'CLOSED'
      ? 'closed'
      : 'open'
    : 'unknown'

  // Collect explicit PR numbers from local Orca links, workflow candidate, and GitHub issue links
  const explicitPrNumbers = new Set<number>()
  for (const wt of worktrees) {
    for (const pr of wt.pullRequests) {
      if (pr.repoFullName.toLowerCase() === repoFullName.toLowerCase()) {
        explicitPrNumbers.add(pr.number)
      }
    }
  }
  if (workflow?.candidate?.existingPrNumber) {
    explicitPrNumbers.add(workflow.candidate.existingPrNumber)
  }
  if (issueRecord?.linkedPrNumbers) {
    for (const num of issueRecord.linkedPrNumbers) explicitPrNumbers.add(num)
  }

  // Collect local non-default branch names for exact (headRepo, headBranch) matching
  const localBranches = new Set<string>()
  for (const wt of worktrees) {
    if (wt.branch && !DEFAULT_BRANCHES.has(wt.branch.toLowerCase())) {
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
  const seenPrNumbers = new Set<number>()

  for (const pr of repoSnapshot.pullRequests) {
    const isExplicit =
      explicitPrNumbers.has(pr.number) || pr.closingIssueNumbers.includes(issueNumber)
    if (isExplicit) {
      seenPrNumbers.add(pr.number)
      explicitMatched.push(toPrSummary(pr, 'explicit-link'))
      continue
    }

    const headBranchMatches = pr.headBranch !== null && localBranches.has(pr.headBranch)
    const headRepoMatches =
      pr.headRepoFullName !== null && pr.headRepoFullName.toLowerCase() === targetRepoLower

    if (headBranchMatches && headRepoMatches) {
      seenPrNumbers.add(pr.number)
      branchExactMatched.push(toPrSummary(pr, 'exact-head-branch'))
      continue
    }

    // Branch matches from a DIFFERENT head repo (fork/repo mismatch), OR PR merely mentions the issue without closing link
    const mentionsIssue = pr.mentionedIssueNumbers?.includes(issueNumber) ?? false
    if (headBranchMatches || mentionsIssue) {
      seenPrNumbers.add(pr.number)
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
        deliveryPhase = 'awaiting-merge'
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
    issueClosedReason: issueRecord?.stateReason ?? null,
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
