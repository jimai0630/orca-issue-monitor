import type { MonitorSnapshot, UnassignedWorkspace } from '../protocol'

// Shared with the paired jq filter. Scope the entire Bots folder to the
// user's Orca home. Git worktrees and similarly named projects are separate.
export const botHomePath = /^(?:~|\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:\/Users\/[^/]+)\/[.]orca\/bots(?:\/(?![.]{1,2}(?:\/|$))[^/]+)*\/?$/

export function isBotHome(ws: { kind: string; path: string; folderOutsideBots?: true }) {
  return ws.kind === 'folder' && !ws.folderOutsideBots && botHomePath.test(ws.path.replace(/\\/g, '/'))
}

// CLI isolation creates a probe with the same random suffix as its parent.
// A repository name by itself is never evidence that a checkout is temporary.
const cliProbePath = /^(?:~|\/Users\/[^/]+)\/Library\/Application Support\/orca\/chat-scratch\/[0-9a-f]{32}\/cli-isolation-([A-Za-z0-9_-]+)\/orca-probe-\1\/?$/

export function hiddenWorkspace(ws: UnassignedWorkspace) {
  if (ws.kind === 'worktree') {
    return ws.hostId === 'local' && ws.reason === 'unlinked' && !ws.pullRequestNumbers?.length &&
      (!ws.projectId || ws.projectId.startsWith('repo:')) && cliProbePath.test(ws.path)
  }
  // Paired snapshots carry a label in place of a path. Older folderVerified
  // flags only ruled out direct children. Wait for a fresh full-scope check.
  return isBotHome(ws) || (ws.workspaceId.startsWith('paired:') && !ws.folderOutsideBots)
}

export function filterCachedWorkspaces(snapshot: MonitorSnapshot): MonitorSnapshot {
  const hidden = snapshot.unassignedWorkspaces.filter(hiddenWorkspace)
  if (!hidden.length) return snapshot
  const hosts = snapshot.sourceHealth.hosts?.map(h => {
    const removed = hidden.filter(w => w.hostId === h.id)
    const agents = removed.reduce((total, w) => total + w.agents.length, 0)
    const paired = removed.filter(w => w.workspaceId.startsWith('paired:'))
    const folderAgents = paired.reduce((total, w) => total + w.agents.length, 0)
    return {
      ...h, agents: Math.max(0, h.agents - agents),
      // Paired worktree counts already exclude folders.
      worktrees: Math.max(0, h.worktrees - (removed.length - paired.length)),
      ...(h.folderAgents != null ? { folderAgents: Math.max(0, h.folderAgents - folderAgents) } : {})
    }
  })
  return {
    ...snapshot,
    unassignedWorkspaces: snapshot.unassignedWorkspaces.filter(w => !hiddenWorkspace(w)),
    sourceHealth: hosts ? { ...snapshot.sourceHealth, hosts } : snapshot.sourceHealth
  }
}
