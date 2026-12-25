import type { GitHubIssueDeliveryStatus, IssueGroup, SourceHealth } from '../protocol'
import { agentStatus, isStale } from './agent-display'

// The GitHub client uses this same cache lifetime. Workflow files are snapshots,
// so an unchanged in-progress entry cannot advertise progress indefinitely.
export const GITHUB_FRESH_MS = 60_000
export const WORKFLOW_FRESH_MS = 60 * 60_000

export type IssueCategory = 'start' | 'attention' | 'progress' | 'merge' | 'completed' | 'unknown'
export type IssueReason =
  | 'decision' | 'handoff' | 'blockage' | 'prompt' | 'blocked' | 'failed'
  | 'ciFailed' | 'conflict' | 'changes' | 'agent' | 'workflow' | 'checks'
  | 'ready' | 'closed' | 'ambiguous' | 'inconsistent' | 'draft' | 'unverified'
  | 'disabled' | 'candidateFailure' | 'openPr' | 'reviewRequired' | 'reviewUnknown'
  | 'githubUnavailable' | 'githubNotFound' | 'incompleteLinks' | 'openIssue'
  | 'local' | 'staleGitHub' | 'staleWorkflow' | 'staleLink' | 'linked' | 'merged' | 'missing'

export interface IssueStatus {
  kind: IssueCategory
  reason: IssueReason
  workflowCurrent: boolean
  githubCurrent: boolean
  running: number
}

function current(now: number, at: number | null, ttl: number) {
  return at !== null && at > 0 && at <= now && now - at < ttl
}

export function selectGitHubEvidence(sources: NonNullable<IssueGroup['githubSources']>, now: number) {
  const valid = sources.map(s => s.status).filter(gh => gh.issueState !== 'unknown' &&
    !gh.stale && !gh.errorKind && current(now, gh.syncedAt, GITHUB_FRESH_MS))
  const latest = valid.sort((a, b) => b.syncedAt! - a.syncedAt!)[0]
  if (!latest) return { github: sources.find(s => s.status.syncedAt)?.status ?? sources[0]?.status ?? null,
    githubConflict: false }
  const conflict = { github: null, githubConflict: true }
  if (valid.some(s => s.issueState !== latest.issueState)) return conflict
  // Different hosts can register different PRs. Compare only overlapping evidence.
  if (valid.length === 1 || latest.issueState === 'closed') return { github: latest, githubConflict: false }
  const prs = new Map<number, GitHubIssueDeliveryStatus['matchedPrs'][number]>()
  for (const source of valid) for (const p of source.matchedPrs) {
    const prior = prs.get(p.number)
    if (prior && (prior.state !== p.state || prior.headSha !== p.headSha ||
        prior.ciState !== p.ciState || prior.mergeGate !== p.mergeGate)) return conflict
    prs.set(p.number, { ...p, linkedByGitHub: !!(p.linkedByGitHub || prior?.linkedByGitHub),
      registeredOnWorktree: !!(p.registeredOnWorktree || prior?.registeredOnWorktree) })
  }
  const matchedPrs = [...prs.values()].sort((a, b) =>
    Number(['open','draft'].includes(b.state)) - Number(['open','draft'].includes(a.state)))
  return { github: { ...latest, matchedPrs, primaryPr: matchedPrs[0] ?? null,
    linksIncomplete: valid.some(s => s.linksIncomplete),
    candidateErrors: valid.flatMap(s => s.candidateErrors ?? []) }, githubConflict: false }
}

export function nextEvidenceExpiry(issues: readonly IssueGroup[], now: number) {
  let next = Infinity
  for (const { github, workflow, githubSources } of issues) {
    for (const { status } of githubSources ?? []) {
      if (status.syncedAt && current(now, status.syncedAt, GITHUB_FRESH_MS)) {
        next = Math.min(next, status.syncedAt + GITHUB_FRESH_MS)
      }
    }
    if (github?.syncedAt && current(now, github.syncedAt, GITHUB_FRESH_MS)) {
      next = Math.min(next, github.syncedAt + GITHUB_FRESH_MS)
    }
    if (workflow && current(now, workflow.lastObservedAt, WORKFLOW_FRESH_MS)) {
      next = Math.min(next, workflow.lastObservedAt + WORKFLOW_FRESH_MS)
    }
  }
  return next
}

// Issue progress requires affirmative evidence from a current source. A silent
// agent, an old event, a branch match or local readiness cannot prove delivery.
export function classifyIssue(issue: IssueGroup, health: SourceHealth, now: number): IssueStatus {
  const { github: gh, workflow: wf } = issue
  const hostLive = health.host === 'ok' || health.host === 'partial'
  const bound = new Map(issue.worktrees.filter(w => !w.stale).map(w => [w.workspaceId, w.hostId]))
  const live = issue.agents.filter(a => !isStale(a) && !a.detached && a.workspaceId &&
    (hostLive || !!a.remoteHostId) && bound.get(a.workspaceId) === (a.remoteHostId ?? 'local'))
  const partialHost = issue.worktrees.some(w => w.hostId !== 'local' &&
    health.hosts?.some(h => h.id === w.hostId && h.state !== 'paired' && h.state !== 'visible'))
  const running = live.filter(a => a.activityState === 'working').length
  const workflowCurrent = !!wf && health.workflowFeed === 'ok' && !wf.stale && !wf.activeRunRetired &&
    current(now, wf.lastObservedAt, WORKFLOW_FRESH_MS)
  const githubCurrent = !!gh && (health.github === 'ok' || health.github === 'partial') &&
    gh.issueState !== 'unknown' && !gh.stale && !gh.errorKind && current(now, gh.syncedAt, GITHUB_FRESH_MS)
  const status = (kind: IssueCategory, reason: IssueReason): IssueStatus =>
    ({ kind, reason, running, githubCurrent, workflowCurrent })
  if (issue.githubConflict) return status('unknown', 'inconsistent')
  if (githubCurrent && gh?.issueState === 'closed') return status('completed', 'closed')
  const pause = workflowCurrent && wf?.pause
  if (pause) {
    switch (pause.kind) {
      case 'decision': return status('attention', 'decision')
      case 'uncertain-handoff': return status('attention', 'handoff')
      case 'workflow-blockage': return status('attention', 'blockage')
      case 'agent-prompt': return status('attention', 'prompt')
    }
  }
  if (live.some(a => a.activityState === 'blocked')) return status('attention', 'blocked')
  if (live.some(a => a.activityState === 'waiting')) return status('attention', 'prompt')

  const open = githubCurrent ? gh!.matchedPrs.filter(p => p.state === 'open' || p.state === 'draft') : []
  const verified = open.filter(p => p.matchConfidence === 'explicit-link' &&
    (p.linkedByGitHub || p.registeredOnWorktree))
  if (verified.some(p => p.ciState === 'failing')) return status('attention', 'ciFailed')
  if (verified.some(p => p.mergeGate === 'conflict')) return status('attention', 'conflict')
  if (verified.some(p => p.mergeGate === 'changes-requested')) return status('attention', 'changes')
  const trustedScope = !partialHost && health.host === 'ok' && !health.hostTruncated && !health.cliTruncated &&
    (health.cli === 'ok' || health.cli === 'disabled' ||
      (health.cli === 'partial' && health.omittedHosts.length > 0 && !health.omittedHosts.includes('local'))) &&
    (health.workflowFeed === 'ok' || health.workflowFeed === 'disabled')
  const workflowActive = workflowCurrent && wf?.outcomeStatus === 'in-progress'
  if (workflowActive) return status('progress', 'workflow')
  if (running) return status('progress', 'agent')
  const latest = live.reduce((at, a) => Math.max(at, a.lastObservedAt), 0)
  if (live.some(a => agentStatus(a) === 'failed' && a.lastObservedAt === latest &&
      (!workflowCurrent || wf!.lastObservedAt <= latest))) return status('attention', 'failed')
  if (gh && !githubCurrent && !gh.syncedAt) {
    return status('unknown', gh.errorKind === 'not-found' ? 'githubNotFound' : 'githubUnavailable')
  }
  if (gh && !githubCurrent) return status('unknown', 'staleGitHub')
  if (issue.stale) return status('unknown', 'staleLink')
  if (wf && !workflowCurrent) return status('unknown', 'staleWorkflow')
  if (!gh || !githubCurrent) {
    if (issue.localReadiness.state === 'ready') return status('unknown', 'local')
    return status('unknown', health.github === 'disabled' ? 'disabled' : 'githubUnavailable')
  }
  if (gh.linksIncomplete) return status('unknown', 'incompleteLinks')
  if (gh.candidateErrors?.length) return status('unknown', 'candidateFailure')
  if (gh.ambiguousPrs.length || open.length !== verified.length) return status('unknown', 'ambiguous')
  if (verified.some(p => p.state === 'draft')) return status('progress', 'draft')
  if (verified.some(p => p.ciState === 'pending')) return status('progress', 'checks')
  if (!trustedScope) return status('unknown', 'staleLink')
  if (verified.length) {
    const candidate = wf?.candidate
    if (gh.hasRemainingWorkflowBlocker || issue.localReadiness.state === 'invalidated' ||
        (wf && wf.outcomeStatus !== 'ready') ||
        (candidate && !verified.some(pr =>
          (!candidate.commitSha || pr.headSha?.startsWith(candidate.commitSha)) &&
          (!candidate.existingPrNumber || candidate.existingPrNumber === pr.number) &&
          (!candidate.branch || candidate.branch === pr.headBranch)))) return status('unknown', 'inconsistent')
    if (verified.some(pr => pr.reviewDecision === 'REVIEW_REQUIRED')) return status('progress', 'reviewRequired')
    if (verified.some(pr => pr.reviewDecision !== 'APPROVED')) return status('progress', 'reviewUnknown')
    if (verified.every(pr => pr.mergeGate === 'ready' && pr.ciState === 'passing' && pr.headSha && pr.checksMatchHead)) {
      return status('merge', 'ready')
    }
    return status('progress', 'openPr')
  }
  if (gh.issueState !== 'open') return status('unknown', 'inconsistent')
  return status('start', gh.matchedPrs.some(p => p.state === 'merged') ? 'merged' : 'openIssue')
}
