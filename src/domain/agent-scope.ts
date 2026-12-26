import type { IssueGroup, MonitorSnapshot, UnassignedWorkspace } from '../protocol'
import { hiddenWorkspace } from './bot-homes'
import { hostKey } from './hosts'

// Use the existing action envelope, with a disjoint key for a single workspace.
// No synthetic Issue, repository or association enters the snapshot or counts.
export type AgentScope = IssueGroup | ReturnType<typeof workspaceScope>

function workspaceKey(ws: UnassignedWorkspace) {
  return 'workspace:' + hostKey(ws.hostId, ws.workspaceId)
}

export function workspaceScope(ws: UnassignedWorkspace) {
  return {
    canonicalKey: workspaceKey(ws),
    stale: ws.stale,
    worktrees: [ws],
    agents: ws.agents.filter(a => !a.sessionKey.startsWith('ws-status:'))
  }
}

export function findAgentScope(snapshot: MonitorSnapshot, key: string): AgentScope | undefined {
  if (typeof key !== 'string') return
  if (!key.startsWith('workspace:')) return snapshot.issues.find(i => i.canonicalKey === key)
  const matches = snapshot.unassignedWorkspaces.filter(w => workspaceKey(w) === key)
  if (matches.length !== 1 || hiddenWorkspace(matches[0])) return
  const ws = matches[0]
  if (snapshot.issues.some(i => i.worktrees.some(t =>
    t.hostId === ws.hostId && t.workspaceId === ws.workspaceId))) return
  return workspaceScope(ws)
}
