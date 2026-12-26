import type { AgentScope } from './agent-scope'
import type { AgentRecord, HostObservation, IssueGroup, MonitorSnapshot, WorktreeSummary } from '../protocol'
import type { ReconcileInput } from './grouping'

// A remote row is an observation, not a heartbeat. Expire it locally if the
// next host snapshot never arrives. Expiry does not request a remote refresh.
export const REMOTE_FRESH_MS = 5 * 60_000
export const unknownHost = 'unattributed'
export function hostKey(host: string | null | undefined, id: string) {
  return JSON.stringify([host ?? unknownHost, id])
}

// terminal.focus takes only a handle, so a known collision cannot be disambiguated
// by passing a workspace or host. Workspace navigation remains a safe fallback.
export function sharedTerminal(snapshot: MonitorSnapshot | null, terminalId: string | null) {
  if (!snapshot || !terminalId || !snapshot.sourceHealth.hosts?.some(h => h.id !== 'local' && h.agents)) return false
  const matches = (tree: WorktreeSummary | MonitorSnapshot['unassignedWorkspaces'][number]) =>
    tree.hostId !== 'local' && tree.agents.some(a => a.terminalId === terminalId)
  return snapshot.issues.some(i => i.worktrees.some(matches)) || snapshot.unassignedWorkspaces.some(matches)
}

export function localTarget(issue: AgentScope, agent: AgentRecord) {
  if (agent.remoteHostId || !agent.workspaceId || agent.detached) return false
  if (issue.stale && !issue.worktrees.some(w => w.stale && w.hostId !== 'local')) return false
  const trees = issue.worktrees.filter(w => w.workspaceId === agent.workspaceId)
  return trees.length === 1 && trees[0].hostId === 'local' && !trees[0].stale
}

// Connection health is not part of workspace.list. A returned remote row only
// proves coverage, and an omitted environment is not proof of disconnection.
export function observeHosts(input: ReconcileInput, issues: readonly IssueGroup[],
  unassigned: MonitorSnapshot['unassignedWorkspaces']): HostObservation[] {
  const prior = new Map(input.previousSnapshot?.sourceHealth.hosts?.map(h => [h.id, h]))
  const names = new Map(input.cliHosts?.map(h => [h.id, h.name]))
  const ids = new Set(['local', ...names.keys(), ...input.omittedHosts])
  for (const project of input.hostProjects) if (project.hostId) ids.add(project.hostId)
  const trees = new Map<string, Map<string, WorktreeSummary | typeof unassigned[number]>>()
  for (const tree of [...issues.flatMap(i => i.worktrees), ...unassigned]) {
    // Project folders without a host are not additional machines.
    const id = tree.hostId
    if (!id) continue
    ids.add(id)
    const group = trees.get(id) ?? new Map()
    group.set(tree.workspaceId, tree)
    trees.set(id, group)
  }
  if (input.cliStatus === 'unavailable' || input.hostStatus === 'unavailable' ||
      input.cliTruncated || input.hostTruncated) {
    for (const id of prior.keys()) ids.add(id)
  }
  const result: HostObservation[] = []
  for (const id of ids) {
    const rows = [...(trees.get(id)?.values() ?? [])]
    const visible = rows.some(t => !t.stale)
    const state = input.omittedHosts.includes(id) ? 'omitted'
      : input.hostTruncated || input.cliTruncated ? 'truncated'
      : input.hostStatus === 'unavailable' || input.hostStatus === 'stale' ? 'unknown'
      : id === 'local' ? 'local' : visible && id !== unknownHost ? 'visible' : 'unknown'
    const previous = prior.get(id)
    const observed = Math.max(0, ...rows.map(t => 'observedAt' in t ? t.observedAt ?? 0 : 0))
    if (input.paired?.id === id) {
      const paired = input.paired
      const seen = paired.observedAt ?? previous?.observedAt ?? null
      const expired = seen && input.now - seen >= REMOTE_FRESH_MS
      result.push({
        ...paired, state: expired && paired.observedAt ? 'unknown' : paired.state,
        observedAt: seen,
        worktrees: paired.observedAt ? paired.worktrees : rows.filter(w => w.kind === 'worktree').length,
        folderAgents: paired.observedAt ? paired.folderAgents : previous?.folderAgents,
        agents: paired.observedAt ? paired.agents : rows.reduce((sum, w) => sum + w.agents.length, 0)
      })
      continue
    }
    result.push({
      id, name: names.get(id) || previous?.name || null, state,
      worktrees: rows.length, agents: rows.reduce((sum, tree) => sum + tree.agents.length, 0),
      observedAt: state === 'local' || state === 'visible' || (state === 'truncated' && visible)
        ? input.lastHostSyncAt : previous?.observedAt ?? (observed || null)
    })
  }
  return result
}

export function byHost(issue: IssueGroup, id: string): IssueGroup | null {
  if (id === 'all') return issue
  const worktrees = issue.worktrees.filter(w => (w.hostId ?? unknownHost) === id)
  if (!worktrees.length && !(id === 'local' && issue.workflow)) return null
  const workspaceIds = new Set(worktrees.map(w => w.workspaceId))
  const agents = issue.agents.filter(a => a.workspaceId && workspaceIds.has(a.workspaceId) &&
    (a.remoteHostId ?? 'local') === id)
  const selected = { ...issue, worktrees, agents,
    stale: worktrees.length && issue.worktrees.some(w => w.stale) ? worktrees.some(w => w.stale) : issue.stale,
    lastObservedAt: worktrees.length ? Math.max(...worktrees.map(w => w.lastObservedAt)) : issue.lastObservedAt }
  // Global blockers survive filtering, access and PR evidence do not.
  if (issue.githubSources) {
    selected.githubSources = issue.githubSources.filter(source => source.hostId === id)
    selected.github = selected.githubSources[0]?.status ?? null
  }
  if (id === 'local' && issue.worktrees.length === worktrees.length) return selected
  const numbers = new Set(worktrees.flatMap(w => w.pullRequests.map(p => p.number)))
  if (id === 'local') {
    const pr = issue.workflow?.candidate?.existingPrNumber
    if (pr) numbers.add(pr)
    selected.localReadiness = { ...selected.localReadiness, existingPrNumbers: [...numbers] }
    return selected
  }
  // The optional workflow file belongs to this device. Do not present its
  // run, local checks or conversation controls as a remote host's work.
  selected.workflow = null
  selected.workflowStage = 'local-preview'
  selected.localReadiness = {
    ...selected.localReadiness, state: 'not-applicable',
    existingPrNumbers: [...numbers]
  }
  return selected
}
