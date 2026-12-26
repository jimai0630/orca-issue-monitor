import { agentMatchesSearch, agentStatus } from './agent-display'
import { hiddenWorkspace } from './bot-homes'
import { projectKey } from './grouping'
import { hostKey, unknownHost } from './hosts'
import { parseGitHubProjectId } from './identity'
import type { MonitorSnapshot, UnassignedWorkspace } from '../protocol'

export const otherProjects = '@other'

export function projectTrees(snap: MonitorSnapshot | null) {
  const seen = new Set<string>()
  const repos = new Map<string, string>()
  for (const issue of snap?.issues ?? []) {
    const key = projectKey(issue)
    repos.set(key.toLowerCase(), key)
    for (const w of issue.worktrees) seen.add(hostKey(w.hostId, w.workspaceId))
  }
  const counts = new Map<string, number>()
  const rows = (snap?.unassignedWorkspaces ?? []).flatMap(ws => {
    const key = hostKey(ws.hostId, ws.workspaceId)
    if (seen.has(key) || hiddenWorkspace(ws)) return []
    seen.add(key)
    // Only use explicit repository identity. Display names, branches and PR
    // titles cannot identify a project, especially across execution hosts.
    const repo = parseGitHubProjectId(ws.projectId)
    let project = otherProjects
    if (repo) {
      const canonical = projectKey(repo)
      project = repos.get(canonical.toLowerCase()) ?? canonical
      repos.set(canonical.toLowerCase(), project)
    }
    counts.set(ws.name, (counts.get(ws.name) ?? 0) + 1)
    const running = !ws.stale && ws.agents.some(a => agentStatus(a) === 'running')
    const waiting = !ws.stale && ws.agents.some(a => agentStatus(a) === 'waiting')
    const state: 'stale' | 'running' | 'waiting' | 'idle' = ws.stale ? 'stale' : running ? 'running' : waiting ? 'waiting' : 'idle'
    // A workspace status fallback is activity evidence, not an agent identity.
    const agents = ws.agents.filter(a => !a.sessionKey.startsWith('ws-status:'))
    return [{ ws, agents, key, project, host: ws.hostId ?? unknownHost, state, running, suffix: '' }]
  })
  for (const row of rows) {
    if (counts.get(row.ws.name)! < 2) continue
    row.suffix = treeLocation(row.ws)
    // Paired paths are intentionally replaced by opaque workspace IDs.
    if (row.ws.hostId !== 'local' && /^paired:[0-9a-f]{64}$/.test(row.ws.workspaceId)) {
      row.suffix = [row.suffix, row.ws.workspaceId.slice(-6)].filter(Boolean).join(' · ')
    }
  }
  return rows
}

export function treeLocation(ws: UnassignedWorkspace) {
  return ws.hostId === 'local' ? ws.path.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : ws.branch ?? ''
}

export type ProjectTree = ReturnType<typeof projectTrees>[number]

export function matchTree(tree: ProjectTree, query: string, onlyMatches: boolean, project: string, host: string) {
  const { ws } = tree
  const hits = query ? tree.agents.filter(a => agentMatchesSearch(a, undefined, query)) : []
  if (onlyMatches && !hits.length) return null
  const pr = /^pr\s*#?\s*(\d+)$/.exec(query)
  if (pr) return ws.pullRequestNumbers?.includes(Number(pr[1])) ? { ...tree, hits } : null
  if (/^#\d+$/.test(query)) return null
  if (query && !hits.length && (/^is:(waiting|stale)$/.test(query) ||
    ![project, host, ws.name, ws.branch, treeLocation(ws), tree.suffix].some(v => v?.toLowerCase().includes(query)))) return null
  return { ...tree, hits }
}

export type MatchedTree = NonNullable<ReturnType<typeof matchTree>>
