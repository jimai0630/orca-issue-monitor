import type { MonitorSnapshot, UnassignedWorkspace } from '../protocol'

// Orca reserves ~/.orca/bots/<slug> for the Bot's own folder. Neither a
// display name nor botOwned identifies it: Git development can be Bot-owned.
export const botHomePath = /^(?:~|\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:\/Users\/[^/]+)\/[.]orca\/bots\/[^/]+\/?$/

export function isBotHome(ws: { kind: string; path: string; folderVerified?: true }) {
  return ws.kind === 'folder' && !ws.folderVerified && botHomePath.test(ws.path.replace(/\\/g, '/'))
}

export function hiddenFolder(ws: UnassignedWorkspace) {
  // Earlier paired snapshots only carried a label instead of a path. Wait
  // for an identity-checked read before displaying these anonymous folders.
  return isBotHome(ws) || (ws.kind === 'folder' && ws.workspaceId.startsWith('paired:') && !ws.folderVerified)
}

export function filterCachedFolders(snapshot: MonitorSnapshot): MonitorSnapshot {
  const hidden = snapshot.unassignedWorkspaces.filter(hiddenFolder)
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
    unassignedWorkspaces: snapshot.unassignedWorkspaces.filter(w => !hiddenFolder(w)),
    sourceHealth: hosts ? { ...snapshot.sourceHealth, hosts } : snapshot.sourceHealth
  }
}
