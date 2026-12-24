import type {
  AgentRecord,
  GitHubErrorKind,
  IssueGroup,
  MonitorSettingsSnapshot,
  MonitorSnapshot,
  NextActionKind,
  SourceHealth,
  SourceStatus,
  UnassignedWorkspace,
  WorktreeSummary
} from '../protocol'
import { agentMatchesSearch } from './agent-display'
import { activityPriority, sortAgents, summarizeIssueActivity, type HostWorkspaceStatus } from './activity'
import { reconcileGitHubIssueStatus, type RawGitHubRepoSnapshot } from './github-reconcile'
import { extractWorktreeIssueLinks, type CliWorktreeRecord } from './identity'
import type { WorkflowEventV1 } from './workflow-events'
import { deriveLocalPrReadiness } from './pr-readiness'
import { deriveIssueWorkflowProgress, pauseNeedsAttention } from './workflow-state'

export interface HostWorkspaceRecord {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId: string | null
  status?: HostWorkspaceStatus
}

export interface HostProjectRecord {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  path: string
  hidden?: boolean
}

export interface ReconcileInput {
  now: number
  hostWorkspaces: readonly HostWorkspaceRecord[]
  hostProjects: readonly HostProjectRecord[]
  hostTruncated: boolean
  hostStatus: SourceStatus
  cliWorktrees: readonly CliWorktreeRecord[] | null
  cliTruncated: boolean
  cliStatus: SourceStatus
  omittedHosts: readonly string[]
  degradedReason: string | null
  lastHostSyncAt: number | null
  lastCliSyncAt: number | null
  workflowFeedStatus?: SourceStatus
  lastWorkflowSyncAt?: number | null
  workflowEvents?: readonly WorkflowEventV1[]
  workflowFeedStale?: boolean
  workflowEventCount?: number
  workflowRejectedCount?: number
  workflowUnsupportedVersions?: readonly (string | number)[]
  workflowDegradedReason?: string | null
  githubStatus?: SourceStatus
  lastGitHubSyncAt?: number | null
  githubErrorKind?: GitHubErrorKind | null
  githubRepos?: ReadonlyMap<string, RawGitHubRepoSnapshot>
  agentsByWorkspace: ReadonlyMap<string, readonly AgentRecord[]>
  detachedAgents: readonly AgentRecord[]
  previousSnapshot: MonitorSnapshot | null
  settings: MonitorSettingsSnapshot
}

export interface IssueQuery {
  project: string
  search: string
}

export interface FilteredIssuesResult {
  active: IssueGroup[]
  completed: IssueGroup[]
  matchingSessions: Map<string, Set<string>>
  totalMatching: number
}

function cleanBranchName(branch: string | null | undefined): string | null {
  if (!branch) return null
  return branch.replace(/^refs\/heads\//, '')
}

function sortIssuesAttentionFirst(issues: readonly IssueGroup[]): IssueGroup[] {
  return [...issues].sort((a, b) => {
    const completedDiff = Number(a.completed) - Number(b.completed)
    if (completedDiff !== 0) return completedDiff
    const attentionDiff = Number(b.needsAttention) - Number(a.needsAttention)
    if (attentionDiff !== 0) return attentionDiff
    const prioDiff = activityPriority(b.primaryActivity) - activityPriority(a.primaryActivity)
    if (prioDiff !== 0) return prioDiff
    const timeDiff = b.lastObservedAt - a.lastObservedAt
    if (timeDiff !== 0) return timeDiff
    return a.canonicalKey.localeCompare(b.canonicalKey)
  })
}

function sortWorktreesAttentionFirst(worktrees: readonly WorktreeSummary[]): WorktreeSummary[] {
  return [...worktrees].sort((a, b) => {
    const aPrio = a.agents[0] ? activityPriority(a.agents[0].activityState) : 0
    const bPrio = b.agents[0] ? activityPriority(b.agents[0].activityState) : 0
    if (bPrio !== aPrio) return bPrio - aPrio
    const timeDiff = b.lastObservedAt - a.lastObservedAt
    if (timeDiff !== 0) return timeDiff
    return a.workspaceId.localeCompare(b.workspaceId)
  })
}

/**
 * Reconciles Orca host workspaces, local CLI linked issues, and live agent records into
 * a canonical issue-grouped MonitorSnapshot.
 *
 * Guarantees:
 * - Equally numbered issues in different repos/hosts stay strictly separate.
 * - Every matching worktree & agent is preserved under each linked issue.
 * - Unlinked or ambiguous workspaces stay unassigned and inspectable.
 * - Truncated or degraded refreshes NEVER remove previously known issues or mark them complete.
 */
export function reconcileSnapshot(input: ReconcileInput): MonitorSnapshot {
  const projectNameById = new Map<string, string>()
  for (const project of input.hostProjects) {
    projectNameById.set(project.id, project.name)
  }

  const cliById = new Map<string, CliWorktreeRecord>()
  const cliByHostPath = new Map<string, CliWorktreeRecord>()
  const ambiguousIds = new Set<string>()
  const ambiguousPaths = new Set<string>()
  if (input.cliWorktrees) {
    for (const wt of input.cliWorktrees) {
      const ids = new Set([wt.id])
      if (wt.identity?.key) {
        ids.add(`identity:${wt.identity.key}`)
        ids.add(wt.identity.key)
      }
      for (const id of ids) {
        if (cliById.has(id)) ambiguousIds.add(id)
        cliById.set(id, wt)
      }
      const path = `${wt.hostId ?? 'local'}::${wt.path}`
      if (cliByHostPath.has(path)) ambiguousPaths.add(path)
      cliByHostPath.set(path, wt)
    }
  }
  const omittedHostSet = new Set(input.omittedHosts)
  const verifiedLocalWorkspaces: string[] = []

  const isHostComplete = input.hostStatus === 'ok' && !input.hostTruncated
  const isCliComplete =
    input.cliStatus === 'ok' && !input.cliTruncated && input.omittedHosts.length === 0

  // Map previous worktree -> issue bindings so temporary CLI outage keeps stale links instead of dropping them
  const priorIssueRefsByWorkspace = new Map<string, IssueGroup[]>()
  if (input.previousSnapshot) {
    for (const issue of input.previousSnapshot.issues) {
      for (const wt of issue.worktrees) {
        const list = priorIssueRefsByWorkspace.get(wt.workspaceId) ?? []
        list.push(issue)
        priorIssueRefsByWorkspace.set(wt.workspaceId, list)
      }
    }
  }

  interface MutableIssueBucket {
    canonicalKey: string
    provider: 'github'
    host: string
    owner: string
    repo: string
    repoFullName: string
    number: number
    title: string | null
    url: string | null
    completed: boolean
    worktrees: Map<string, WorktreeSummary>
    stale: boolean
  }

  const issueBuckets = new Map<string, MutableIssueBucket>()
  const unassignedMap = new Map<string, UnassignedWorkspace>()
  const seenWorkspaceIds = new Set<string>()

  const ensureBucket = (ref: {
    canonicalKey: string
    host: string
    owner: string
    repo: string
    repoFullName: string
    number: number
    title: string | null
    url: string | null
    completed?: boolean
    stale?: boolean
  }): MutableIssueBucket => {
    const existing = issueBuckets.get(ref.canonicalKey)
    if (existing) {
      if (!existing.title && ref.title) existing.title = ref.title
      if (!existing.url && ref.url) existing.url = ref.url
      return existing
    }
    const created: MutableIssueBucket = {
      canonicalKey: ref.canonicalKey,
      provider: 'github',
      host: ref.host,
      owner: ref.owner,
      repo: ref.repo,
      repoFullName: ref.repoFullName,
      number: ref.number,
      title: ref.title,
      url: ref.url,
      completed: ref.completed ?? false,
      worktrees: new Map(),
      stale: ref.stale ?? false
    }
    issueBuckets.set(ref.canonicalKey, created)
    return created
  }

  for (const ws of input.hostWorkspaces) {
    seenWorkspaceIds.add(ws.id)
    const cliMatch =
      cliById.get(ws.id) ?? cliByHostPath.get(`${ws.hostId ?? 'local'}::${ws.path}`) ?? null
    const agents = sortAgents(input.agentsByWorkspace.get(ws.id) ?? [])
    const projectId = cliMatch?.projectId ?? ws.projectId ?? null
    const projectName =
      ws.project ?? (projectId ? projectNameById.get(projectId) ?? null : null)
    const maxKnownActivityAt = Math.max(
      ws.status?.lastActivityAt ?? 0,
      cliMatch?.lastActivityAt ?? 0,
      ...agents.map((a) => a.lastObservedAt)
    )
    const lastObservedAt = maxKnownActivityAt > 0 ? maxKnownActivityAt : input.now
    const hostId = ws.hostId ?? cliMatch?.hostId ?? null
    const isHostOmitted = hostId !== null && omittedHostSet.has(hostId)

    if (cliMatch) {
      const extracted = extractWorktreeIssueLinks(cliMatch)
      if (extracted.issues.length > 0) {
        // Only a unique, current, direct local binding can survive an unrelated host omission.
        if (input.cliStatus === 'partial' && !input.cliTruncated && omittedHostSet.size &&
            !omittedHostSet.has('local') && ws.hostId === 'local' && cliMatch.hostId === 'local' &&
            (cliMatch.identity?.executionHostId ?? 'local') === 'local' &&
            cliById.get(ws.id) === cliMatch && !ambiguousIds.has(ws.id) &&
            cliMatch.path === ws.path && !ambiguousPaths.has(`local::${ws.path}`)) {
          verifiedLocalWorkspaces.push(ws.id)
        }
        const wtSummary: WorktreeSummary = {
          workspaceId: ws.id,
          kind: ws.kind,
          name: ws.name || cliMatch.displayName || ws.path,
          branch: cleanBranchName(ws.branch ?? cliMatch.branch),
          path: ws.path,
          hostId,
          projectId,
          projectName,
          pullRequests: extracted.pullRequests,
          agents,
          stale: isHostOmitted,
          lastObservedAt
        }
        for (const issueRef of extracted.issues) {
          const bucket = ensureBucket(issueRef)
          bucket.worktrees.set(ws.id, wtSummary)
        }
      } else {
        unassignedMap.set(ws.id, {
          workspaceId: ws.id,
          kind: ws.kind,
          name: ws.name || cliMatch.displayName || ws.path,
          branch: cleanBranchName(ws.branch ?? cliMatch.branch),
          path: ws.path,
          hostId: ws.hostId ?? cliMatch.hostId ?? null,
          projectId,
          projectName,
          reason: extracted.ambiguousReason ? 'ambiguous' : 'unlinked',
          detail: extracted.ambiguousReason,
          agents,
          stale: false,
          lastObservedAt
        })
      }
      continue
    }

    // No CLI match for this workspace: if CLI was degraded/partial and we had prior issue bindings, preserve them as stale
    const priorIssues = !isCliComplete ? priorIssueRefsByWorkspace.get(ws.id) : undefined
    if (priorIssues && priorIssues.length > 0) {
      const wtSummary: WorktreeSummary = {
        workspaceId: ws.id,
        kind: ws.kind,
        name: ws.name,
        branch: cleanBranchName(ws.branch),
        path: ws.path,
        hostId: ws.hostId,
        projectId,
        projectName,
        pullRequests: [],
        agents,
        stale: true,
        lastObservedAt
      }
      for (const priorIssue of priorIssues) {
        const bucket = ensureBucket({
          canonicalKey: priorIssue.canonicalKey,
          host: priorIssue.host,
          owner: priorIssue.owner,
          repo: priorIssue.repo,
          repoFullName: priorIssue.repoFullName,
          number: priorIssue.number,
          title: priorIssue.title,
          url: priorIssue.url,
          completed: priorIssue.completed,
          stale: true
        })
        bucket.stale = true
        bucket.worktrees.set(ws.id, wtSummary)
      }
    } else {
      unassignedMap.set(ws.id, {
        workspaceId: ws.id,
        kind: ws.kind,
        name: ws.name,
        branch: cleanBranchName(ws.branch),
        path: ws.path,
        hostId: ws.hostId,
        projectId,
        projectName,
        reason: 'unlinked',
        detail:
          input.cliStatus === 'unavailable' || input.cliStatus === 'disabled'
            ? input.cliStatus
            : null,
        agents,
        stale: !isCliComplete && input.cliStatus !== 'disabled',
        lastObservedAt
      })
    }
  }

  // If the host workspace list was incomplete/truncated, preserve previously known issues/worktrees as stale
  // so an incomplete result can NEVER remove an issue or mark it complete.
  if (!isHostComplete && input.previousSnapshot) {
    for (const prevIssue of input.previousSnapshot.issues) {
      for (const prevWt of prevIssue.worktrees) {
        if (seenWorkspaceIds.has(prevWt.workspaceId)) continue
        const bucket = ensureBucket({
          canonicalKey: prevIssue.canonicalKey,
          host: prevIssue.host,
          owner: prevIssue.owner,
          repo: prevIssue.repo,
          repoFullName: prevIssue.repoFullName,
          number: prevIssue.number,
          title: prevIssue.title,
          url: prevIssue.url,
          completed: prevIssue.completed,
          stale: true
        })
        bucket.stale = true
        const latestAgents = sortAgents(
          input.agentsByWorkspace.get(prevWt.workspaceId) ??
            prevWt.agents.map((a) => ({ ...a, stale: true, live: false }))
        )
        bucket.worktrees.set(prevWt.workspaceId, {
          ...prevWt,
          agents: latestAgents,
          stale: true
        })
      }
    }

    for (const prevUnassigned of input.previousSnapshot.unassignedWorkspaces) {
      if (seenWorkspaceIds.has(prevUnassigned.workspaceId)) continue
      if (unassignedMap.has(prevUnassigned.workspaceId)) continue
      unassignedMap.set(prevUnassigned.workspaceId, {
        ...prevUnassigned,
        stale: true
      })
    }
  }

  // Index workflow events by canonical issue key and create buckets for feed-reported issues
  const workflowEventsByIssue = new Map<string, WorkflowEventV1[]>()
  if (input.workflowEvents && input.workflowEvents.length > 0) {
    for (const ev of input.workflowEvents) {
      const list = workflowEventsByIssue.get(ev.issue.canonicalKey) ?? []
      list.push(ev)
      workflowEventsByIssue.set(ev.issue.canonicalKey, list)

      ensureBucket({
        canonicalKey: ev.issue.canonicalKey,
        host: ev.issue.host,
        owner: ev.issue.owner,
        repo: ev.issue.repo,
        repoFullName: ev.issue.repoFullName,
        number: ev.issue.number,
        title: ev.issue.title,
        url: ev.issue.url,
        stale: Boolean(input.workflowFeedStale)
      })
    }
  }

  const issues: IssueGroup[] = []
  const projectSet = new Set<string>()

  for (const bucket of issueBuckets.values()) {
    const worktrees = sortWorktreesAttentionFirst(Array.from(bucket.worktrees.values()))
    const allAgents = sortAgents(worktrees.flatMap((wt) => wt.agents))
    const fallbackObservedAt = worktrees.reduce(
      (max, wt) => Math.max(max, wt.lastObservedAt),
      0
    )
    const summary = summarizeIssueActivity(
      allAgents,
      fallbackObservedAt > 0 ? fallbackObservedAt : input.now
    )
    const issueWfEvents = workflowEventsByIssue.get(bucket.canonicalKey) ?? []
    const workflow = deriveIssueWorkflowProgress(
      issueWfEvents,
      allAgents,
      Boolean(input.workflowFeedStale)
    )
    const activeRunEvents = workflow
      ? issueWfEvents.filter((ev) => ev.run.id === workflow.activeRunId)
      : []
    const localReadiness = deriveLocalPrReadiness({
      workflow,
      activeRunEvents,
      worktrees,
      agents: allAgents,
      feedStale: Boolean(input.workflowFeedStale)
    })

    const ghRepoKey = `${bucket.host.toLowerCase()}::${bucket.repoFullName.toLowerCase()}`
    const repoSnapshot = input.githubRepos?.get(ghRepoKey) ?? null
    const github = reconcileGitHubIssueStatus({
      issueNumber: bucket.number,
      repoFullName: bucket.repoFullName,
      repoSnapshot,
      worktrees,
      workflow,
      localReadiness,
      agents: allAgents
    })

    const workflowAttention = workflow ? pauseNeedsAttention(workflow.pause) : false
    const githubAttention =
      github !== null &&
      (github.deliveryPhase === 'checks-failing' ||
        github.deliveryPhase === 'merged-with-blocker' ||
        github.deliveryPhase === 'ambiguous-pr')
    const needsAttention = summary.needsAttention || workflowAttention || githubAttention
    const hasConcurrentWork = needsAttention && summary.counts.working > 0

    // Issue is marked completed ONLY when GitHub confirms closure, NO workflow blocker remains,
    // and NO active working/attention agent remains. A merged PR NEVER hides a workflow blocker!
    const completed =
      !needsAttention && summary.counts.working === 0 &&
      !github?.hasRemainingWorkflowBlocker &&
      (github ? github.issueState === 'closed' : bucket.completed)

    let nextAction: NextActionKind = summary.nextAction
    if (workflow?.pause) {
      switch (workflow.pause.kind) {
        case 'uncertain-handoff':
          nextAction = 'jump-handoff'
          break
        case 'decision':
          nextAction = 'jump-decision'
          break
        case 'workflow-blockage':
          nextAction = 'jump-blockage'
          break
        case 'agent-prompt':
          nextAction =
            summary.primaryActivity === 'blocked' ? 'jump-blocked' : 'jump-waiting'
          break
      }
    }

    const lastObservedAt = workflow
      ? Math.max(summary.lastObservedAt, workflow.lastObservedAt)
      : summary.lastObservedAt

    projectSet.add(bucket.repoFullName)

    issues.push({
      canonicalKey: bucket.canonicalKey,
      provider: 'github',
      host: bucket.host,
      owner: bucket.owner,
      repo: bucket.repo,
      repoFullName: bucket.repoFullName,
      number: bucket.number,
      title: bucket.title,
      url: bucket.url,
      workflowStage: workflow ? workflow.stage : 'local-preview',
      workflow,
      localReadiness,
      github,
      completed,
      primaryActivity: summary.primaryActivity,
      needsAttention,
      hasConcurrentWork,
      counts: summary.counts,
      nextAction,
      worktrees,
      agents: allAgents,
      stale:
        bucket.stale ||
        worktrees.some((wt) => wt.stale) ||
        Boolean(workflow?.stale && worktrees.length === 0),
      lastObservedAt
    })
  }

  const sortedIssues = sortIssuesAttentionFirst(issues)
  const unassignedWorkspaces = Array.from(unassignedMap.values()).sort((a, b) => {
    const reasonDiff = Number(b.reason === 'ambiguous') - Number(a.reason === 'ambiguous')
    if (reasonDiff !== 0) return reasonDiff
    const aPrio = a.agents[0] ? activityPriority(a.agents[0].activityState) : 0
    const bPrio = b.agents[0] ? activityPriority(b.agents[0].activityState) : 0
    if (bPrio !== aPrio) return bPrio - aPrio
    return a.name.localeCompare(b.name)
  })

  const uniqueIssueCount = sortedIssues.length
  const attentionIssueCount = sortedIssues.filter((i) => !i.completed && i.needsAttention).length
  const workingIssueCount = sortedIssues.filter(
    (i) => !i.completed && i.counts.working > 0
  ).length

  const sourceHealth: SourceHealth = {
    host: input.hostTruncated ? 'partial' : input.hostStatus,
    cli: input.cliTruncated && input.cliStatus === 'ok' ? 'partial' : input.cliStatus,
    workflowFeed: input.workflowFeedStatus ?? 'disabled',
    github: input.githubStatus ?? 'disabled',
    hostTruncated: input.hostTruncated,
    cliTruncated: input.cliTruncated,
    omittedHosts: [...input.omittedHosts],
    verifiedLocalWorkspaces,
    lastHostSyncAt: input.lastHostSyncAt,
    lastCliSyncAt: input.lastCliSyncAt,
    lastWorkflowSyncAt: input.lastWorkflowSyncAt ?? null,
    lastGitHubSyncAt: input.lastGitHubSyncAt ?? null,
    workflowEventCount: input.workflowEventCount ?? 0,
    workflowRejectedCount: input.workflowRejectedCount ?? 0,
    workflowUnsupportedVersions: [...(input.workflowUnsupportedVersions ?? [])],
    workflowDegradedReason: input.workflowDegradedReason ?? null,
    githubErrorKind: input.githubErrorKind ?? null,
    degradedReason: input.degradedReason
  }

  return {
    version: 1,
    generatedAt: input.now,
    loading: false,
    issues: sortedIssues,
    unassignedWorkspaces,
    detachedAgents: sortAgents(input.detachedAgents),
    projects: Array.from(projectSet).sort((a, b) => a.localeCompare(b)),
    uniqueIssueCount,
    attentionIssueCount,
    workingIssueCount,
    sourceHealth,
    settings: input.settings
  }
}

export function selectVisibleIssues(
  issues: readonly IssueGroup[],
  query: IssueQuery
): FilteredIssuesResult {
  const projectFilter = query.project.trim()
  const rawSearch = query.search.trim().toLowerCase()
  const issueNumber = /^#(\d+)$/.exec(rawSearch)
  const prNumber = /^pr\s*#?\s*(\d+)$/.exec(rawSearch)
  const matchingSessions = new Map<string, Set<string>>()

  const matched = issues.filter((issue) => {
    if (projectFilter && projectFilter !== 'all' && issue.repoFullName !== projectFilter) {
      return false
    }
    if (!rawSearch) return true
    if (issueNumber) return issue.number === Number(issueNumber[1])

    const hits = issue.agents.filter((agent) => agentMatchesSearch(agent, issue, rawSearch))
    if (hits.length) {
      matchingSessions.set(issue.canonicalKey, new Set(hits.map((agent) => agent.sessionKey)))
      return true
    }

    if (rawSearch === 'is:waiting' || rawSearch === 'is:stale') return false
    const relatedPrs = issue.github?.matchedPrs ?? []
    const prNumbers = [
      ...issue.worktrees.flatMap((wt) => wt.pullRequests.map((pr) => pr.number)),
      ...issue.localReadiness.existingPrNumbers,
      ...relatedPrs.map((pr) => pr.number)
    ]
    if (prNumber) return prNumbers.includes(Number(prNumber[1]))
    const haystack = [
      issue.repoFullName,
      issue.host,
      `#${issue.number}`,
      String(issue.number),
      issue.title ?? '',
      ...issue.worktrees.map((w) => w.name),
      ...issue.worktrees.map((w) => w.branch ?? ''),
      ...prNumbers.map((number) => `#${number}`),
      ...relatedPrs.map((pr) => pr.headBranch),
      issue.workflow?.candidate?.branch
    ]
      .join(' ')
      .toLowerCase()

    return haystack.includes(rawSearch)
  })

  const sorted = sortIssuesAttentionFirst(matched)
  const active = sorted.filter((i) => !i.completed)
  const completed = sorted.filter((i) => i.completed)

  return {
    active,
    completed,
    matchingSessions,
    totalMatching: sorted.length
  }
}
