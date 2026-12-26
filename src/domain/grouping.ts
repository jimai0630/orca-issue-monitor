import type {
  AgentRecord,
  GitHubErrorKind,
  GitHubIssueDeliveryStatus,
  HostObservation,
  IssueGroup,
  MonitorSettingsSnapshot,
  MonitorSnapshot,
  NextActionKind,
  SourceHealth,
  SourceStatus,
  UnassignedWorkspace,
  WorktreeSummary
} from '../protocol'
import { hostKey, observeHosts, REMOTE_FRESH_MS } from './hosts'
import { classifyIssue, selectGitHubEvidence } from './issue-status'
import { agentMatchesSearch, isStale } from './agent-display'
import { activityPriority, sortAgents, summarizeIssueActivity, type HostWorkspaceStatus } from './activity'
import { reconcileGitHubIssueStatus, type RawGitHubRepoSnapshot } from './github-reconcile'
import { hiddenWorkspace, isBotHome } from './bot-homes'
import { extractWorktreeIssueLinks, type CliWorktreeRecord } from './identity'
import type { WorkflowEventV1 } from './workflow-events'
import { deriveLocalPrReadiness } from './pr-readiness'
import { deriveIssueWorkflowProgress } from './workflow-state'

export interface HostWorkspaceRecord {
  folderOutsideBots?: true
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
  paired?: HostObservation
  excludedFolderKeys?: ReadonlySet<string>
  now: number
  hostWorkspaces: readonly HostWorkspaceRecord[]
  hostProjects: readonly HostProjectRecord[]
  hostTruncated: boolean
  hostStatus: SourceStatus
  cliWorktrees: readonly CliWorktreeRecord[] | null
  cliHosts?: { id: string; name: string | null }[]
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
  githubResults?: ReadonlyMap<string, {
    repos: ReadonlyMap<string, RawGitHubRepoSnapshot>
    errorKind: GitHubErrorKind | null
    queriesExecuted: number
    status: SourceStatus
  }>
  agentsByWorkspace: ReadonlyMap<string, readonly AgentRecord[]>
  detachedAgents: readonly AgentRecord[]
  previousSnapshot: MonitorSnapshot | null
  localHistoryChange?: { record: AgentRecord; restore: boolean }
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
  // During incomplete discovery the prior tree, rather than the tracker,
  // supplies the rows. Apply the same one-record edit to that fallback.
  function historicalRows(tree: WorktreeSummary | UnassignedWorkspace) {
    const change = input.localHistoryChange
    let rows = tree.agents
    if (change && tree.hostId === 'local' && tree.workspaceId === change.record.workspaceId) {
      rows = rows.filter(a => a.sessionKey !== change.record.sessionKey)
      if (change.restore) rows = sortAgents([...rows, change.record])
    }
    return rows.map(a => ({ ...a, stale: true, live: false }))
  }

  const projectNameById = new Map<string, string>()
  for (const project of input.hostProjects) {
    projectNameById.set(hostKey(project.hostId, project.id), project.name)
  }

  const cliById = new Map<string, CliWorktreeRecord>()
  const cliByHostPath = new Map<string, CliWorktreeRecord>()
  const ambiguousIds = new Set<string>()
  const ambiguousPaths = new Set<string>()
  if (input.cliWorktrees) {
    for (const wt of input.cliWorktrees) {
      if (!wt.hostId || (wt.identity?.executionHostId && wt.identity.executionHostId !== wt.hostId)) continue
      const ids = new Set([wt.id])
      if (wt.identity?.key) {
        ids.add(`identity:${wt.identity.key}`)
        ids.add(wt.identity.key)
      }
      for (const id of ids) {
        const key = hostKey(wt.hostId, id)
        if (cliById.has(key)) ambiguousIds.add(key)
        cliById.set(key, wt)
      }
      const path = hostKey(wt.hostId, wt.path)
      if (cliByHostPath.has(path)) ambiguousPaths.add(path)
      cliByHostPath.set(path, wt)
    }
  }
  const omittedHostSet = new Set(input.omittedHosts)
  const currentHosts = new Set(input.hostWorkspaces.map(w => w.hostId))
  const seenIds = new Set<string>()
  const duplicateIds = new Set<string>()
  for (const w of input.hostWorkspaces) {
    if (seenIds.has(w.id)) duplicateIds.add(w.id)
    seenIds.add(w.id)
  }
  const verifiedLocalWorkspaces: string[] = []

  const isHostComplete = input.hostStatus === 'ok' && !input.hostTruncated
  const isCliComplete =
    input.cliStatus === 'ok' && !input.cliTruncated && input.omittedHosts.length === 0

  // Map previous worktree -> issue bindings so temporary CLI outage keeps stale links instead of dropping them
  const priorIssueRefsByWorkspace = new Map<string, IssueGroup[]>()
  if (input.previousSnapshot) {
    for (const issue of input.previousSnapshot.issues) {
      for (const wt of issue.worktrees) {
        const key = hostKey(wt.hostId, wt.workspaceId)
        const list = priorIssueRefsByWorkspace.get(key) ?? []
        list.push(issue)
        priorIssueRefsByWorkspace.set(key, list)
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
      worktrees: new Map(),
      stale: ref.stale ?? false
    }
    issueBuckets.set(ref.canonicalKey, created)
    return created
  }

  for (const ws of input.hostWorkspaces) {
    const key = hostKey(ws.hostId, ws.id)
    const pathKey = hostKey(ws.hostId, ws.path)
    seenWorkspaceIds.add(key)
    if (isBotHome(ws)) continue
    const byId = cliById.get(key)
    const byPath = cliByHostPath.get(pathKey)
    const ambiguous = ambiguousIds.has(key) || (!byId && ambiguousPaths.has(pathKey)) ||
      (byId && byPath && byId !== byPath)
    const cliMatch = ambiguous || omittedHostSet.has(ws.hostId ?? '') ? null : byId ?? byPath
    const paired = ws.hostId === input.paired?.id ? input.paired : undefined
    const observedAt = paired ? paired.observedAt : input.lastHostSyncAt
    const expired = !!ws.hostId && ws.hostId !== 'local' &&
      (!observedAt || observedAt > input.now || input.now - observedAt >= REMOTE_FRESH_MS)
    const unavailable = expired || (!paired && (input.hostStatus === 'unavailable' || input.hostStatus === 'stale')) ||
      duplicateIds.has(ws.id) || omittedHostSet.has(ws.hostId ?? '')
    const source = duplicateIds.has(ws.id) ? [] : input.agentsByWorkspace.get(ws.id) ?? []
    const agents = sortAgents(source.map(a => {
      const row = unavailable ? { ...a, stale: true, live: false } : a
      return ws.hostId && ws.hostId !== 'local'
        ? { ...row, remoteHostId: ws.hostId, sessionKey: 'remote:' + hostKey(ws.hostId, a.sessionKey) }
        : row
    }))
    if (paired && paired.state !== 'paired') {
      const previous = priorIssueRefsByWorkspace.get(key)?.[0]?.worktrees.find(
        w => w.hostId === ws.hostId && w.workspaceId === ws.id)
      const old = previous ?? input.previousSnapshot?.unassignedWorkspaces.find(
        w => w.hostId === ws.hostId && w.workspaceId === ws.id)
      const seen = new Set(agents.map(a => a.sessionKey))
      for (const a of old?.agents ?? []) {
        if (!seen.has(a.sessionKey)) agents.push({ ...a, stale: true, live: false })
      }
    }
    const projectId = cliMatch?.projectId ?? ws.projectId ?? null
    const projectName =
      ws.project ?? (projectId ? projectNameById.get(hostKey(ws.hostId, projectId)) ?? null : null)
    const maxKnownActivityAt = Math.max(
      ws.status?.lastActivityAt ?? 0,
      cliMatch?.lastActivityAt ?? 0,
      ...agents.map((a) => a.lastObservedAt)
    )
    const lastObservedAt = maxKnownActivityAt > 0 ? maxKnownActivityAt : input.now
    const hostId = ws.hostId ?? cliMatch?.hostId ?? null

    if (cliMatch) {
      const extracted = extractWorktreeIssueLinks(cliMatch)
      if (extracted.issues.length > 0) {
        // Only a unique, current, direct local binding can survive an unrelated host omission.
        if (input.cliStatus === 'partial' && !input.cliTruncated && omittedHostSet.size &&
            !omittedHostSet.has('local') && ws.hostId === 'local' && cliMatch.hostId === 'local' &&
            (cliMatch.identity?.executionHostId ?? 'local') === 'local' &&
            byId === cliMatch && !ambiguousIds.has(key) &&
            cliMatch.path === ws.path && !ambiguousPaths.has(pathKey)) {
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
          stale: unavailable,
          observedAt: observedAt ?? undefined,
          lastObservedAt
        }
        for (const issueRef of extracted.issues) {
          const bucket = ensureBucket(issueRef)
          const pullRequests = extracted.pullRequests.filter(pr =>
            pr.host.toLowerCase() === issueRef.host.toLowerCase() &&
            pr.repoFullName.toLowerCase() === issueRef.repoFullName.toLowerCase())
          bucket.worktrees.set(key, { ...wtSummary, pullRequests })
        }
      } else {
        unassignedMap.set(key, {
          workspaceId: ws.id,
          ...(ws.folderOutsideBots ? { folderOutsideBots: true } : {}),
          kind: ws.kind,
          isMainWorktree: ws.kind === 'worktree' && cliMatch.isMainWorktree === true,
          name: ws.name || cliMatch.displayName || ws.path,
          branch: cleanBranchName(ws.branch ?? cliMatch.branch),
          path: ws.path,
          hostId: ws.hostId ?? cliMatch.hostId ?? null,
          projectId,
          projectName,
          pullRequestNumbers: extracted.pullRequests.map(pr => pr.number),
          reason: extracted.ambiguousReason ? 'ambiguous' : 'unlinked',
          detail: extracted.ambiguousReason,
          agents,
          stale: unavailable,
          lastObservedAt
        })
      }
      continue
    }

    // No CLI match for this workspace: if CLI was degraded/partial and we had prior issue bindings, preserve them as stale
    const priorIssues = !isCliComplete || ambiguous ? priorIssueRefsByWorkspace.get(key) : undefined
    if (priorIssues && priorIssues.length > 0) {
      const priorTree = priorIssues[0].worktrees.find(w => hostKey(w.hostId, w.workspaceId) === key)!
      const wtSummary: WorktreeSummary = {
        ...priorTree,
        workspaceId: ws.id,
        kind: ws.kind,
        name: ws.name,
        branch: cleanBranchName(ws.branch),
        path: ws.path,
        hostId: ws.hostId,
        projectId,
        projectName,
        agents: historicalRows(priorTree),
        stale: true,
        lastObservedAt: priorTree.lastObservedAt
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
          stale: true
        })
        bucket.stale = true
        bucket.worktrees.set(key, wtSummary)
      }
    } else {
      unassignedMap.set(key, {
        workspaceId: ws.id,
        ...(ws.folderOutsideBots ? { folderOutsideBots: true } : {}),
        kind: ws.kind,
        name: ws.name,
        branch: cleanBranchName(ws.branch),
        path: ws.path,
        hostId: ws.hostId,
        projectId,
        projectName,
        reason: ambiguous ? 'ambiguous' : 'unlinked',
        detail:
          input.cliStatus === 'unavailable' || input.cliStatus === 'disabled'
            ? input.cliStatus
            : null,
        agents,
        stale: unavailable || (!isCliComplete && input.cliStatus !== 'disabled'),
        lastObservedAt
      })
    }
  }

  // If the host workspace list was incomplete/truncated, preserve previously known issues/worktrees as stale
  // so an incomplete result can NEVER remove an issue or mark it complete.
  const preserve = (host: string | null) => !isHostComplete || omittedHostSet.has(host ?? '') ||
    (host === input.paired?.id && input.paired.state !== 'paired') ||
    (!!host && host !== 'local' && !currentHosts.has(host))
  if (input.previousSnapshot) {
    for (const prevIssue of input.previousSnapshot.issues) {
      for (const prevWt of prevIssue.worktrees) {
        const key = hostKey(prevWt.hostId, prevWt.workspaceId)
        if (seenWorkspaceIds.has(key) || !preserve(prevWt.hostId)) continue
        const bucket = ensureBucket({
          canonicalKey: prevIssue.canonicalKey,
          host: prevIssue.host,
          owner: prevIssue.owner,
          repo: prevIssue.repo,
          repoFullName: prevIssue.repoFullName,
          number: prevIssue.number,
          title: prevIssue.title,
          url: prevIssue.url,
          stale: true
        })
        bucket.stale = true
        bucket.worktrees.set(key, {
          ...prevWt,
          agents: historicalRows(prevWt),
          stale: true
        })
      }
    }

    for (const prevUnassigned of input.previousSnapshot.unassignedWorkspaces) {
      const key = hostKey(prevUnassigned.hostId, prevUnassigned.workspaceId)
      if (seenWorkspaceIds.has(key) || !preserve(prevUnassigned.hostId) || input.excludedFolderKeys?.has(key)) continue
      unassignedMap.set(key, {
        ...prevUnassigned,
        agents: historicalRows(prevUnassigned),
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
      allAgents.filter(a => !isStale(a)),
      fallbackObservedAt > 0 ? fallbackObservedAt : input.now
    )
    const issueWfEvents = workflowEventsByIssue.get(bucket.canonicalKey) ?? []
    const localTrees = worktrees.filter(w => w.hostId === 'local' && !w.stale)
    const localIds = new Set(localTrees.map(w => w.workspaceId))
    const localAgents = allAgents.filter(a => !a.remoteHostId && !isStale(a) &&
      a.workspaceId && localIds.has(a.workspaceId))
    const workflow = deriveIssueWorkflowProgress(
      issueWfEvents,
      localAgents,
      Boolean(input.workflowFeedStale)
    )
    const activeRunEvents = workflow
      ? issueWfEvents.filter((ev) => ev.run.id === workflow.activeRunId)
      : []
    const localReadiness = deriveLocalPrReadiness({
      workflow,
      activeRunEvents,
      worktrees: localTrees,
      agents: localAgents,
      feedStale: Boolean(input.workflowFeedStale)
    })

    const linked = new Set(localReadiness.existingPrNumbers)
    for (const tree of worktrees) for (const pr of tree.pullRequests) linked.add(pr.number)
    localReadiness.existingPrNumbers = [...linked].sort((a, b) => a - b)

    const ghRepoKey = `${bucket.host.toLowerCase()}::${bucket.repoFullName.toLowerCase()}`
    const githubSources: { hostId: string; status: GitHubIssueDeliveryStatus }[] = []
    const sources = new Set(worktrees.filter(w => !w.stale && w.hostId).map(w => w.hostId!))
    if (workflow && !workflow.stale) sources.add('local')
    for (const hostId of sources) {
      const result = input.githubResults?.get(hostId)
      const repoSnapshot = result?.repos.get(ghRepoKey) ??
        (hostId === 'local' ? input.githubRepos?.get(ghRepoKey) : null)
      if (!repoSnapshot && !result) continue
      const status = reconcileGitHubIssueStatus({
        issueNumber: bucket.number,
        repoFullName: bucket.repoFullName,
        repoSnapshot: repoSnapshot ?? {
          host: bucket.host, repoFullName: bucket.repoFullName, issues: new Map(), pullRequests: [],
          errorKind: result?.errorKind ?? 'host-unavailable', syncedAt: 0, stale: false
        },
        worktrees: worktrees.filter(w => w.hostId === hostId),
        workflow, localReadiness, agents: allAgents
      })
      if (status) githubSources.push({ hostId, status })
    }
    const { github, githubConflict } = selectGitHubEvidence(githubSources, input.now)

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

    projectSet.add(projectKey(bucket))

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
      github, githubSources, githubConflict,
      // classifyIssue sets the delivery flags after source health is known.
      completed: false,
      primaryActivity: summary.primaryActivity,
      needsAttention: false,
      hasConcurrentWork: false,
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

  // Filter current and carried-over entries together, before counting workspaces per host.
  const unassignedWorkspaces = Array.from(unassignedMap.values()).filter(w => !hiddenWorkspace(w)).sort((a, b) => {
    const reasonDiff = Number(b.reason === 'ambiguous') - Number(a.reason === 'ambiguous')
    if (reasonDiff !== 0) return reasonDiff
    const aPrio = a.agents[0] ? activityPriority(a.agents[0].activityState) : 0
    const bPrio = b.agents[0] ? activityPriority(b.agents[0].activityState) : 0
    if (bPrio !== aPrio) return bPrio - aPrio
    return a.name.localeCompare(b.name)
  })

  const sourceHealth: SourceHealth = {
    hosts: observeHosts(input, issues, unassignedWorkspaces),
    host: input.hostTruncated ? 'partial' : input.hostStatus,
    cli: input.cliTruncated && input.cliStatus === 'ok' ? 'partial' : input.cliStatus,
    workflowFeed: input.workflowFeedStatus ?? 'disabled',
    githubHosts: Array.from(input.githubResults ?? [], ([hostId, result]) => ({
      hostId, status: result.status, errorKind: result.errorKind, queries: result.queriesExecuted
    })),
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

  // The status bar counts the same mutually exclusive buckets as the panel.
  let attentionIssueCount = 0
  let workingIssueCount = 0
  for (const issue of issues) {
    const status = classifyIssue(issue, sourceHealth, input.now)
    issue.completed = status.kind === 'completed'
    issue.needsAttention = status.kind === 'attention'
    issue.hasConcurrentWork = issue.needsAttention && status.running > 0
    if (issue.needsAttention) attentionIssueCount++
    if (status.kind === 'progress') workingIssueCount++
  }
  const sortedIssues = sortIssuesAttentionFirst(issues)
  const uniqueIssueCount = sortedIssues.length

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

export function projectKey(issue: Pick<IssueGroup, 'host' | 'repoFullName'>) {
  const domain = issue.host.toLowerCase()
  return domain === 'github.com' ? issue.repoFullName : domain + '/' + issue.repoFullName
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
    if (projectFilter && projectFilter !== 'all' && projectKey(issue) !== projectFilter) {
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
