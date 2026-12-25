import { assert, test } from 'orca/testing'
import { SYNTHETIC_BASE_TIME as now, SYNTHETIC_HOST_WORKSPACES } from '../fixtures/discovery-fixtures'
import { buildSnapshot, completedSnapshot, labId, labWorkspace, mergeSnapshot, multiHostSnapshot,
  workflowDeliverySnapshot } from '../fixtures/panel-fixtures'
import { byHost, REMOTE_FRESH_MS } from './hosts'
import { classifyIssue, GITHUB_FRESH_MS, nextEvidenceExpiry, WORKFLOW_FRESH_MS } from './issue-status'
import type { MonitorSnapshot } from '../protocol'

function beta(snap: MonitorSnapshot) {
  const issue = snap.issues.find(i => i.repo === 'beta')!
  return { issue, status: (at = now) => classifyIssue(issue, snap.sourceHealth, at) }
}

test('a PR, a successful turn, expired data and local readiness do not imply delivery', () => {
  const local = beta(buildSnapshot())
  const a = local.issue.agents[0]
  a.stateStartedAt = a.outcomeStartedAt = now
  a.lastOutcome = 'success'
  assert.equal(local.status().kind, 'unknown')
  local.issue.localReadiness.state = 'ready'
  assert.equal(local.status().reason, 'local')
  const snap = mergeSnapshot()
  const { issue, status } = beta(snap)
  assert.equal(status().kind, 'merge')
  assert.equal(nextEvidenceExpiry(snap.issues, now), now + GITHUB_FRESH_MS)
  assert.equal(status(now + GITHUB_FRESH_MS).reason, 'staleGitHub')
  assert.equal(status(now - 1).kind, 'unknown')
  snap.sourceHealth.cliTruncated = true
  assert.equal(status().kind, 'unknown')
  snap.sourceHealth.cliTruncated = false
  const pr = issue.github!.matchedPrs[0]
  pr.linkedByGitHub = false
  assert.equal(status().kind, 'unknown')
  pr.linkedByGitHub = true
  pr.state = 'draft'
  assert.equal(status().reason, 'draft')
  pr.state = 'open'
  pr.ciState = 'pending'
  assert.equal(status().reason, 'checks')
  pr.ciState = 'failing'
  assert.equal(status().kind, 'attention')
  pr.ciState = 'passing'
  pr.mergeGate = 'changes-requested'
  assert.equal(status().reason, 'changes')
  pr.mergeGate = 'conflict'
  assert.equal(status().reason, 'conflict')
  pr.matchConfidence = 'exact-head-branch'
  assert.equal(status().kind, 'unknown')
  issue.github!.ambiguousPrs = [pr]
  assert.equal(status().reason, 'ambiguous')
})

test('current workflow progress expires and a verified closure wins over live agents', () => {
  const { issue, status } = beta(workflowDeliverySnapshot())
  issue.github = null
  issue.workflow!.outcomeStatus = 'in-progress'
  issue.workflow!.lastObservedAt = now
  assert.equal(status().reason, 'workflow')
  assert.equal(status(now + WORKFLOW_FRESH_MS).reason, 'staleWorkflow')
  issue.workflow!.activeRunRetired = true
  assert.equal(status().kind, 'unknown')
  const done = beta(completedSnapshot())
  assert.equal(done.status().kind, 'completed')
  done.issue.agents[0].activityState = 'working'
  assert.equal(done.status().kind, 'completed')
  done.issue.agents[0].activityState = 'waiting'
  assert.equal(done.status().kind, 'completed')
  done.issue.agents[0].stale = true
  done.issue.stale = true
  assert.equal(done.status().kind, 'completed')
  assert.equal(done.status(now + GITHUB_FRESH_MS).kind, 'unknown')
})

test('identical names, paths and sessions remain distinct, while issues are unique across hosts', () => {
  const snap = multiHostSnapshot()
  const { issue, status } = beta(snap)
  assert.equal(snap.uniqueIssueCount, 3)
  assert.equal(snap.issues.filter(i => i.number === 42).length, 2)
  assert.equal(issue.worktrees.length, 2)
  assert.equal(issue.agents.length, 5)
  assert.equal(new Set(issue.agents.map(a => a.sessionKey)).size, 5)
  assert.equal(status().reason, 'prompt')
  assert.equal(classifyIssue(byHost(issue, 'local')!, snap.sourceHealth, now).kind, 'unknown')
  assert.equal(byHost(issue, labId)!.agents.length, 4)
  assert.equal(snap.sourceHealth.hosts?.find(h => h.id === labId)?.state, 'visible')
  const collision = buildSnapshot({}, {
    hostWorkspaces: [...SYNTHETIC_HOST_WORKSPACES, { ...labWorkspace, id: byHost(issue, 'local')!.worktrees[0].workspaceId }]
  })
  assert.equal(beta(collision).issue.agents.length, 0)
  assert.ok(collision.unassignedWorkspaces.some(w => w.hostId === labId && !w.agents.length))
})

test('lost coverage preserves previous remote evidence without resurrecting prompts or advancing time', () => {
  const previousSnapshot = multiHostSnapshot()
  for (const state of ['omitted', 'unknown', 'truncated'] as const) {
    const snap = buildSnapshot({}, {
      previousSnapshot, now: now + 4000, lastHostSyncAt: now + 4000,
      hostTruncated: state === 'truncated', omittedHosts: state === 'omitted' ? [labId] : []
    })
    const host = snap.sourceHealth.hosts!.find(h => h.id === labId)!
    assert.equal(host.state, state)
    assert.equal(host.name, 'Lab')
    assert.equal(host.observedAt, now)
    const { issue, status } = beta(snap)
    assert.equal(status().kind, 'unknown')
    const cached = byHost(issue, labId)!
    assert.ok(cached.stale && cached.agents.length === 4 && cached.agents.every(a => a.stale && !a.live))
  }
})

test('a silent remote host cannot keep a prompt live indefinitely', () => {
  const snap = multiHostSnapshot(now + REMOTE_FRESH_MS)
  const { issue, status } = beta(snap)
  assert.equal(status(now + REMOTE_FRESH_MS).kind, 'unknown')
  assert.ok(byHost(issue, labId)!.agents.every(a => !a.live && a.stale))
  assert.equal(byHost(issue, 'local')!.agents[0].live, true)
  const lab = snap.sourceHealth.hosts!.find(h => h.id === labId)!
  assert.equal(lab.state, 'unknown')
  assert.equal(lab.observedAt, now)
})

test('unavailable, stale and incomplete GitHub evidence remain distinct from a verified open issue', () => {
  const { issue, status } = beta(mergeSnapshot())
  const github = issue.github!
  github.linksIncomplete = true
  assert.equal(status().reason, 'incompleteLinks')
  github.linksIncomplete = false
  github.matchedPrs = []
  github.primaryPr = null
  issue.localReadiness.existingPrNumbers = []
  assert.equal(status().reason, 'openIssue')
  github.errorKind = 'offline'
  assert.equal(status().reason, 'staleGitHub')
  github.syncedAt = null
  assert.equal(status().reason, 'githubUnavailable')
  github.errorKind = 'not-found'
  assert.equal(status().reason, 'githubNotFound')
  issue.agents[0].activityState = 'working'
  assert.equal(status().kind, 'progress')
  assert.equal(status().githubCurrent, false)
})

test('verified closure overrides live work and open issues require evidence before entering Start', () => {
  const { issue, status } = beta(mergeSnapshot())
  const gh = issue.github!
  const pr = gh.matchedPrs[0]
  gh.issueState = 'closed'
  issue.agents[0].activityState = 'working'
  assert.equal(status().kind, 'completed')
  assert.equal(status().running, 1)
  issue.agents[0].activityState = 'waiting'
  assert.equal(status().kind, 'completed')
  gh.issueState = 'open'
  assert.equal(status().kind, 'attention')
  issue.agents[0].activityState = 'idle'
  pr.state = 'draft'
  assert.equal(status().kind, 'progress')
  pr.state = 'merged'
  issue.localReadiness.existingPrNumbers = []
  assert.equal(status().kind, 'start')
  gh.matchedPrs = []
  gh.primaryPr = null
  assert.equal(status().kind, 'start')
  assert.equal(status(now + GITHUB_FRESH_MS).kind, 'unknown')
  issue.githubConflict = true
  assert.equal(status().reason, 'inconsistent')
})

test('worktree candidates require an affirmative review and current matching checks', () => {
  const { issue, status } = beta(mergeSnapshot())
  const gh = issue.github!
  const pr = gh.matchedPrs[0]
  pr.linkedByGitHub = false
  pr.registeredOnWorktree = true
  assert.equal(status().kind, 'merge')
  pr.reviewDecision = null
  assert.equal(status().reason, 'reviewUnknown')
  delete pr.reviewDecision
  assert.equal(status().kind, 'progress')
  pr.reviewDecision = 'REVIEW_REQUIRED'
  assert.equal(status().reason, 'reviewRequired')
  pr.reviewDecision = 'APPROVED'
  pr.checksMatchHead = false
  assert.equal(status().kind, 'progress')
  gh.matchedPrs.push({ ...pr, number: 72, state: 'draft', ciState: 'failing' })
  assert.equal(status().reason, 'ciFailed')
  gh.matchedPrs = []
  gh.candidateErrors = [{ number: 72, kind: 'permission-denied' }]
  assert.equal(status().reason, 'candidateFailure')
  assert.equal(status().kind, 'unknown')
  gh.issueState = 'closed'
  assert.equal(status().kind, 'completed')
})
