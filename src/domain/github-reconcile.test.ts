import { assert, describe, test } from 'orca/testing'
import { SYNTHETIC_BASE_TIME } from '../fixtures/discovery-fixtures'
import { WORKFLOW_FIXTURE_REVIEW } from '../fixtures/workflow-fixtures'
import type { LocalPrReadiness, WorktreeSummary } from '../protocol'
import {
  reconcileGitHubIssueStatus,
  type RawGitHubPr,
  type RawGitHubRepoSnapshot
} from './github-reconcile'
import { parseWorkflowEvent } from './workflow-events'
import { deriveIssueWorkflowProgress } from './workflow-state'

function makeWorktree(overrides?: Partial<WorktreeSummary>): WorktreeSummary {
  return {
    workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
    kind: 'worktree',
    name: 'alpha-42-api',
    branch: 'feat/issue-42-api',
    path: '/synthetic/wt/alpha-42-api',
    hostId: 'local',
    projectId: 'github:acme/alpha',
    projectName: 'alpha',
    pullRequests: [],
    agents: [],
    stale: false,
    lastObservedAt: SYNTHETIC_BASE_TIME,
    ...overrides
  }
}

const EMPTY_READINESS: LocalPrReadiness = {
  state: 'not-applicable',
  candidateId: null,
  commitSha: null,
  revision: null,
  runId: null,
  reasons: ['no-workflow-evidence'],
  blockers: [],
  unverifiedChecks: [],
  failedChecks: [],
  existingPrNumbers: [],
  remoteDeliveryNote: 'no-pr-detected'
}

function makeRepoSnapshot(
  issues: Array<{ number: number; state: 'OPEN' | 'CLOSED'; linkedPrNumbers?: number[] }>,
  pullRequests: RawGitHubPr[]
): RawGitHubRepoSnapshot {
  const map = new Map()
  for (const i of issues) {
    map.set(i.number, {
      number: i.number,
      state: i.state,
      stateReason: i.state === 'CLOSED' ? 'COMPLETED' : null,
      title: `Synthetic issue #${i.number}`,
      url: `https://github.com/acme/alpha/issues/${i.number}`,
      linkedPrNumbers: i.linkedPrNumbers ?? []
    })
  }
  return {
    host: 'github.com',
    repoFullName: 'acme/alpha',
    syncedAt: SYNTHETIC_BASE_TIME,
    issues: map,
    pullRequests,
    stale: false,
    errorKind: null
  }
}

describe('GitHub issue, PR and CI status reconciliation (Issue #10)', () => {
  test('prefers explicit link and exact head repo + branch match; surfaces ambiguous matches without guessing', () => {
    const repoSnap = makeRepoSnapshot(
      [{ number: 42, state: 'OPEN' }],
      [
        // Fork PR with same branch name but DIFFERENT headRepository -> ambiguous!
        {
          number: 201,
          title: 'Fork PR on same branch name',
          url: 'https://github.com/acme/alpha/pull/201',
          isDraft: false,
          state: 'OPEN',
          headRepoFullName: 'contributor-fork/alpha',
          headBranch: 'feat/issue-42-api',
          closingIssueNumbers: [],
          checks: []
        }
      ]
    )

    const ambiguousRes = reconcileGitHubIssueStatus({
      issueNumber: 42,
      repoFullName: 'acme/alpha',
      repoSnapshot: repoSnap,
      worktrees: [makeWorktree()],
      workflow: null,
      localReadiness: EMPTY_READINESS,
      agents: []
    })

    assert.equal(ambiguousRes?.deliveryPhase, 'ambiguous-pr')
    assert.equal(ambiguousRes?.primaryPr, null)
    assert.equal(ambiguousRes?.ambiguousPrs.length, 1)
    assert.equal(ambiguousRes?.ambiguousPrs[0].number, 201)

    // Exact head repo + branch match succeeds without guessing
    const exactSnap = makeRepoSnapshot(
      [{ number: 42, state: 'OPEN' }],
      [
        {
          number: 202,
          title: 'Exact repo + branch PR',
          url: 'https://github.com/acme/alpha/pull/202',
          isDraft: false,
          state: 'OPEN',
          headRepoFullName: 'acme/alpha',
          headBranch: 'feat/issue-42-api',
          closingIssueNumbers: [],
          checks: [{ name: 'ci', status: 'pending' }]
        }
      ]
    )

    const exactRes = reconcileGitHubIssueStatus({
      issueNumber: 42,
      repoFullName: 'acme/alpha',
      repoSnapshot: exactSnap,
      worktrees: [makeWorktree()],
      workflow: null,
      localReadiness: EMPTY_READINESS,
      agents: []
    })

    assert.equal(exactRes?.deliveryPhase, 'waiting-checks')
    assert.equal(exactRes?.primaryPr?.number, 202)
    assert.equal(exactRes?.primaryPr?.matchConfidence, 'exact-head-branch')
  })

  test('distinguishes draft, open (CI pending/failing/passing), closed-unmerged, closed issue without PR, and multiple PRs', () => {
    // Draft PR
    const draftRes = reconcileGitHubIssueStatus({
      issueNumber: 42,
      repoFullName: 'acme/alpha',
      repoSnapshot: makeRepoSnapshot(
        [{ number: 42, state: 'OPEN' }],
        [
          {
            number: 101,
            title: 'WIP',
            url: 'https://github.com/acme/alpha/pull/101',
            isDraft: true,
            state: 'OPEN',
            headRepoFullName: 'acme/alpha',
            headBranch: 'feat/issue-42-api',
            closingIssueNumbers: [42],
            checks: []
          }
        ]
      ),
      worktrees: [makeWorktree()],
      workflow: null,
      localReadiness: EMPTY_READINESS,
      agents: []
    })
    assert.equal(draftRes?.deliveryPhase, 'draft-pr')
    assert.equal(draftRes?.primaryPr?.state, 'draft')

    // Multiple PRs: older closed-unmerged #90 + newer open #102 with failing CI
    const multiPrRes = reconcileGitHubIssueStatus({
      issueNumber: 42,
      repoFullName: 'acme/alpha',
      repoSnapshot: makeRepoSnapshot(
        [{ number: 42, state: 'OPEN' }],
        [
          {
            number: 90,
            title: 'Abandoned attempt',
            url: 'https://github.com/acme/alpha/pull/90',
            isDraft: false,
            state: 'CLOSED',
            headRepoFullName: 'acme/alpha',
            headBranch: 'feat/old',
            closingIssueNumbers: [42],
            checks: []
          },
          {
            number: 102,
            title: 'Active PR',
            url: 'https://github.com/acme/alpha/pull/102',
            isDraft: false,
            state: 'OPEN',
            headRepoFullName: 'acme/alpha',
            headBranch: 'feat/issue-42-api',
            closingIssueNumbers: [42],
            checks: [
              { name: 'lint', status: 'passing' },
              { name: 'test-suite', status: 'failing' }
            ]
          }
        ]
      ),
      worktrees: [makeWorktree()],
      workflow: null,
      localReadiness: EMPTY_READINESS,
      agents: []
    })
    assert.equal(multiPrRes?.matchedPrs.length, 2)
    assert.equal(multiPrRes?.primaryPr?.number, 102)
    assert.equal(multiPrRes?.deliveryPhase, 'checks-failing')
    assert.deepEqual(multiPrRes?.primaryPr?.failedChecks, ['test-suite'])

    // Closed without merge (only closed PR)
    const closedUnmerged = reconcileGitHubIssueStatus({
      issueNumber: 42,
      repoFullName: 'acme/alpha',
      repoSnapshot: makeRepoSnapshot(
        [{ number: 42, state: 'OPEN' }],
        [
          {
            number: 90,
            title: 'Abandoned attempt',
            url: 'https://github.com/acme/alpha/pull/90',
            isDraft: false,
            state: 'CLOSED',
            headRepoFullName: 'acme/alpha',
            headBranch: 'feat/old',
            closingIssueNumbers: [42],
            checks: []
          }
        ]
      ),
      worktrees: [makeWorktree()],
      workflow: null,
      localReadiness: EMPTY_READINESS,
      agents: []
    })
    assert.equal(closedUnmerged?.deliveryPhase, 'closed-without-merge')
    assert.equal(closedUnmerged?.primaryPr?.state, 'closed-unmerged')

    // Closed issue without a PR
    const closedNoPr = reconcileGitHubIssueStatus({
      issueNumber: 42,
      repoFullName: 'acme/alpha',
      repoSnapshot: makeRepoSnapshot([{ number: 42, state: 'CLOSED' }], []),
      worktrees: [makeWorktree()],
      workflow: null,
      localReadiness: EMPTY_READINESS,
      agents: []
    })
    assert.equal(closedNoPr?.issueState, 'closed')
    assert.equal(closedNoPr?.deliveryPhase, 'closed-no-pr')
    assert.equal(closedNoPr?.matchedPrs.length, 0)
  })

  test('a merged PR never hides a remaining workflow blocker', () => {
    const parsed = parseWorkflowEvent(WORKFLOW_FIXTURE_REVIEW)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    const blockedWorkflow = deriveIssueWorkflowProgress([parsed.event], [], false)

    const mergedWithBlocker = reconcileGitHubIssueStatus({
      issueNumber: 42,
      repoFullName: 'acme/alpha',
      repoSnapshot: makeRepoSnapshot(
        [{ number: 42, state: 'CLOSED' }],
        [
          {
            number: 105,
            title: 'Merged PR',
            url: 'https://github.com/acme/alpha/pull/105',
            isDraft: false,
            state: 'MERGED',
            headRepoFullName: 'acme/alpha',
            headBranch: 'feat/issue-42-api',
            closingIssueNumbers: [42],
            checks: [{ name: 'ci', status: 'passing' }]
          }
        ]
      ),
      worktrees: [makeWorktree()],
      workflow: blockedWorkflow,
      localReadiness: {
        ...EMPTY_READINESS,
        blockers: ['Missing closed-terminal guard on reconnect']
      },
      agents: []
    })

    assert.equal(mergedWithBlocker?.primaryPr?.state, 'merged')
    assert.equal(mergedWithBlocker?.hasRemainingWorkflowBlocker, true)
    assert.equal(mergedWithBlocker?.deliveryPhase, 'merged-with-blocker')
  })
})

test('only current, clean, mergeable PRs with verified head checks can enter the merge queue', () => {
  const head = 'a'.repeat(40)
  function evaluate(overrides: Partial<RawGitHubPr>) {
    const pr: RawGitHubPr = {
      number: 55, title: 'Example', url: 'https://github.com/acme/alpha/pull/55',
      state: 'OPEN', isDraft: false, headRepoFullName: 'acme/alpha', headBranch: 'feat/issue-42-api',
      closingIssueNumbers: [42], headRefOid: head, checksOid: head, reviewDecision: 'APPROVED',
      mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', rollupState: 'SUCCESS',
      checks: [{ name: 'build', status: 'passing' }], ...overrides
    }
    return reconcileGitHubIssueStatus({
      issueNumber: 42, repoFullName: 'acme/alpha',
      repoSnapshot: makeRepoSnapshot([{ number: 42, state: 'OPEN' }], [pr]),
      worktrees: [makeWorktree()], workflow: null, localReadiness: EMPTY_READINESS, agents: []
    })!.primaryPr!
  }
  assert.equal(evaluate({}).mergeGate, 'ready')
  assert.equal(evaluate({ closingIssueNumbers: [] }).mergeGate, 'unverified')
  for (const partial of [{ reviewDecision: undefined }, { reviewDecision: null }, { mergeable: 'UNKNOWN' },
    { checksOid: 'b'.repeat(40) }, { rollupState: undefined }, { mergeStateStatus: 'BLOCKED' },
    { isDraft: true }, { reviewDecision: 'REVIEW_REQUIRED' }]) {
    assert.equal(evaluate(partial).mergeGate, 'unverified')
  }
  assert.equal(evaluate({ rollupState: 'FAILURE' }).ciState, 'failing')
  assert.equal(evaluate({ rollupState: 'PENDING' }).ciState, 'pending')
  assert.equal(evaluate({ mergeStateStatus: 'DIRTY' }).mergeGate, 'conflict')
  assert.equal(evaluate({ reviewDecision: 'CHANGES_REQUESTED' }).mergeGate, 'changes-requested')
})
