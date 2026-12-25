// Derives strict local PR readiness from current workflow review evidence (Issue #9).
// Prevents obsolete approvals, partial delivery, changed work, or a completed agent turn
// from appearing as a green light to open a pull request.
// Keeps local readiness strictly distinct from remote GitHub delivery.

import type {
  AgentRecord,
  IssueWorkflowProgress,
  LocalPrReadiness,
  LocalPrReadinessReason,
  WorktreeSummary
} from '../protocol'
import { compareEventsWithinRun, type WorkflowEventV1 } from './workflow-events'

export interface DeriveReadinessInput {
  workflow: IssueWorkflowProgress | null
  activeRunEvents: readonly WorkflowEventV1[]
  worktrees: readonly WorktreeSummary[]
  agents: readonly AgentRecord[]
  feedStale: boolean
}

const INVALIDATION_REASONS = new Set<LocalPrReadinessReason>([
  'run-retired-or-superseded',
  'changed-work-dirty',
  'changed-work-candidate-mismatch',
  'active-work-after-finalization',
  'stale-evidence',
  'newer-revision',
  'unresolved-handoff'
])

function collectExistingPrNumbers(
  activeRunEvents: readonly WorkflowEventV1[],
  worktrees: readonly WorktreeSummary[]
): number[] {
  const nums = new Set<number>()
  for (const ev of activeRunEvents) {
    if (ev.candidate?.existingPrNumber) {
      nums.add(ev.candidate.existingPrNumber)
    }
  }
  for (const wt of worktrees) {
    for (const pr of wt.pullRequests) {
      nums.add(pr.number)
    }
  }
  return Array.from(nums).sort((a, b) => a - b)
}

export function deriveLocalPrReadiness(input: DeriveReadinessInput): LocalPrReadiness {
  const { workflow, worktrees, agents, feedStale } = input
  const existingPrNumbers = collectExistingPrNumbers(input.activeRunEvents, worktrees)
  const remoteDeliveryNote =
    existingPrNumbers.length > 0 ? 'existing-pr-detected' : 'no-pr-detected'

  if (!workflow || input.activeRunEvents.length === 0) {
    return {
      state: 'not-applicable',
      candidateId: null,
      commitSha: null,
      revision: null,
      runId: null,
      reasons: ['no-workflow-evidence'],
      blockers: [],
      unverifiedChecks: [],
      failedChecks: [],
      existingPrNumbers,
      remoteDeliveryNote
    }
  }

  const ordered = [...input.activeRunEvents].sort(compareEventsWithinRun)
  const latest = ordered[ordered.length - 1]
  const currentRevision = workflow.revision
  const currentCandidate = workflow.candidate
  const reasons = new Set<LocalPrReadinessReason>()

  // 1. Retired or superseded active run can never be ready
  if (workflow.activeRunRetired) {
    reasons.add('run-retired-or-superseded')
  }

  // 2. Stale feed evidence invalidates readiness
  if (feedStale || workflow.stale) {
    reasons.add('stale-evidence')
  }

  // 3. Unresolved handoff or pending decision blocks/invalidates readiness
  if (workflow.pause?.kind === 'uncertain-handoff') {
    reasons.add('unresolved-handoff')
  }
  if (workflow.pause?.kind === 'decision') {
    reasons.add('pending-decision')
  }

  // 4. Candidate presence & dirty worktree check
  if (!currentCandidate) {
    reasons.add('missing-candidate')
  } else if (currentCandidate.worktreeDirty) {
    reasons.add('changed-work-dirty')
  }

  // Gather events matching exact same (runId, revision, candidate.id)
  const matchingEvents = currentCandidate
    ? ordered.filter(
        (ev) =>
          ev.run.id === workflow.activeRunId &&
          ev.revision === currentRevision &&
          ev.candidate?.id === currentCandidate.id
      )
    : []

  // Detect whether an older revision had passing review/finalization that no longer applies
  const hadOlderRevisionPassing = ordered.some(
    (ev) =>
      ev.revision < currentRevision &&
      (ev.outcome.independentReview === 'passed' ||
        ev.outcome.finalizationPassed === true ||
        ev.outcome.status === 'ready')
  )

  // Detect whether same revision had passing review/finalization for a DIFFERENT candidate or commitSha
  const hadDifferentCandidatePassing =
    currentCandidate !== null &&
    ordered.some(
      (ev) =>
        ev.revision === currentRevision &&
        ev.candidate !== null &&
        (ev.candidate.id !== currentCandidate.id ||
          (ev.candidate.commitSha !== null &&
            currentCandidate.commitSha !== null &&
            ev.candidate.commitSha !== currentCandidate.commitSha)) &&
        (ev.outcome.independentReview === 'passed' ||
          ev.outcome.finalizationPassed === true ||
          ev.outcome.status === 'ready')
    )

  // Check if a commitSha mismatch exists even within matching candidateId events
  const reviewedEvent = [...matchingEvents]
    .reverse()
    .find((ev) => ev.outcome.independentReview !== null)
  const finalizedEvent = [...matchingEvents]
    .reverse()
    .find((ev) => ev.stage === 'finalization' && ev.outcome.finalizationPassed === true)

  if (
    currentCandidate?.commitSha &&
    ((reviewedEvent?.candidate?.commitSha &&
      reviewedEvent.candidate.commitSha !== currentCandidate.commitSha) ||
      (finalizedEvent?.candidate?.commitSha &&
        finalizedEvent.candidate.commitSha !== currentCandidate.commitSha))
  ) {
    reasons.add('changed-work-candidate-mismatch')
  }

  // Check if any matching worktree branch drifted away from the reviewed candidate branch
  if (currentCandidate?.branch && worktrees.length > 0) {
    const matchingWorktree = currentCandidate.worktreePath
      ? worktrees.find((w) => w.path === currentCandidate.worktreePath)
      : worktrees.length === 1
        ? worktrees[0]
        : undefined
    if (
      matchingWorktree?.branch &&
      matchingWorktree.branch !== currentCandidate.branch
    ) {
      reasons.add('changed-work-candidate-mismatch')
    }
  }

  // 5. Explicit ready outcome check (must be latest outcome on current run/revision/candidate)
  const latestOutcome = latest.outcome.status
  if (latestOutcome === 'conditional' || reviewedEvent?.outcome.independentReview === 'conditional') {
    reasons.add('conditional-review-or-outcome')
  } else if (latestOutcome !== 'ready') {
    reasons.add('missing-explicit-ready')
  }

  // 6. Passing independent review for same run, revision, and candidate (with matching commitSha)
  const reviewCommitMatches =
    !currentCandidate?.commitSha ||
    !reviewedEvent?.candidate?.commitSha ||
    reviewedEvent.candidate.commitSha === currentCandidate.commitSha

  const hasPassingReview =
    reviewedEvent?.outcome.independentReview === 'passed' && reviewCommitMatches

  if (!hasPassingReview) {
    if (reviewedEvent?.outcome.independentReview === 'conditional') {
      reasons.add('conditional-review-or-outcome')
    } else {
      reasons.add('missing-independent-review')
    }
    if (hadOlderRevisionPassing) reasons.add('newer-revision')
    if (hadDifferentCandidatePassing) reasons.add('changed-work-candidate-mismatch')
  }

  // 7. Passing finalization for same run, revision, and candidate (with matching commitSha)
  const finalizationCommitMatches =
    !currentCandidate?.commitSha ||
    !finalizedEvent?.candidate?.commitSha ||
    finalizedEvent.candidate.commitSha === currentCandidate.commitSha

  const hasPassingFinalization = Boolean(finalizedEvent) && finalizationCommitMatches

  if (!hasPassingFinalization) {
    reasons.add('missing-finalization')
    if (hadOlderRevisionPassing) reasons.add('newer-revision')
    if (hadDifferentCandidatePassing) reasons.add('changed-work-candidate-mismatch')
  }

  // 8. Unresolved blockers check
  const blockers = [...latest.outcome.blockers]
  if (
    blockers.length > 0 ||
    latestOutcome === 'blocked' ||
    latestOutcome === 'changes-requested' ||
    latestOutcome === 'failed' ||
    workflow.pause?.kind === 'workflow-blockage'
  ) {
    reasons.add('unresolved-blockers')
  }

  // 9. Active live work after finalization invalidates local readiness
  const finalizationObservedAt = finalizedEvent?.observedAt ?? latest.observedAt
  const hasActiveWorkAfterFinalization = agents.some(
    (a) =>
      a.live &&
      a.activityState === 'working' &&
      (a.lastObservedAt >= finalizationObservedAt ||
        (a.stateStartedAt !== null && a.stateStartedAt >= finalizationObservedAt))
  )
  if (hasActiveWorkAfterFinalization) {
    reasons.add('active-work-after-finalization')
  }

  // 10. Checks evaluation for current (run, revision, candidate)
  const latestCheckByName = new Map<string, WorkflowEventV1['outcome']['checks'][number]['status']>()
  for (const ev of matchingEvents) {
    for (const check of ev.outcome.checks) {
      latestCheckByName.set(check.name, check.status)
    }
  }

  const unverifiedChecks: string[] = []
  const failedChecks: string[] = []
  for (const [name, status] of latestCheckByName.entries()) {
    if (status === 'failed' || status === 'pending') {
      failedChecks.push(name)
    } else if (status === 'unverified' || status === 'skipped') {
      unverifiedChecks.push(name)
    }
  }
  unverifiedChecks.sort((a, b) => a.localeCompare(b))
  failedChecks.sort((a, b) => a.localeCompare(b))

  if (failedChecks.length > 0) {
    reasons.add('failed-or-pending-checks')
  }

  const orderedReasons = Array.from(reasons)
  let state: LocalPrReadiness['state']
  if (orderedReasons.length === 0) {
    state = 'ready'
  } else if (orderedReasons.some((r) => INVALIDATION_REASONS.has(r))) {
    state = 'invalidated'
  } else {
    state = 'not-ready'
  }

  return {
    state,
    candidateId: currentCandidate?.id ?? null,
    commitSha: currentCandidate?.commitSha ?? null,
    revision: currentRevision,
    runId: workflow.activeRunId,
    reasons: orderedReasons,
    blockers,
    unverifiedChecks,
    failedChecks,
    existingPrNumbers,
    remoteDeliveryNote
  }
}
