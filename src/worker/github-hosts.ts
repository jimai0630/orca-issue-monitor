import type { GitHubErrorKind, IssueGroup, SourceStatus } from '../protocol'
import type { GitHubIssueQueryTarget, GitHubStatusClient, GitHubSyncResult } from './github-client'

export type HostClient = (hostId: string) => Promise<GitHubStatusClient | undefined>

export async function syncGitHubHosts(issues: readonly IssueGroup[], enabled: boolean,
  ghPath: string, local: GitHubStatusClient, remote: HostClient) {
  const targets = new Map<string, GitHubIssueQueryTarget[]>()
  if (enabled) for (const issue of issues) {
    const ids = new Set(issue.worktrees.flatMap(w => !w.stale && w.hostId ? [w.hostId] : []))
    if (issue.workflow && !issue.workflow.stale) ids.add('local')
    const { host, owner, repo, repoFullName, number } = issue
    for (const id of ids) {
      const list = targets.get(id) ?? []
      const candidates = issue.worktrees.filter(w => w.hostId === id && !w.stale)
        .flatMap(w => w.pullRequests.filter(p => p.host.toLowerCase() === host.toLowerCase() &&
          p.repoFullName.toLowerCase() === repoFullName.toLowerCase()).map(p => p.number))
      list.push({ host, owner, repo, repoFullName, number, candidates })
      targets.set(id, list)
    }
  }
  const results = new Map<string, GitHubSyncResult>()
  await Promise.all([...targets].map(async ([id, list]) => {
    try {
      const client = id === 'local' ? local : await remote(id)
      if (client && (id === 'local' || client !== local)) {
        // A login can change between refreshes. Reuse only the active panel
        // snapshot, never a client cache or a failed refresh's prior account.
        results.set(id, await client.sync({ enabled, ghPath: id === 'local' ? ghPath : '',
          targets: list, isolateRefresh: true }))
        return
      }
    } catch {
      // Do not log CLI diagnostics, guest addresses or transport handles.
    }
    results.set(id, { status: 'unavailable', repos: new Map(), errorKind: 'host-unavailable',
      lastSyncAt: null, queriesExecuted: 0 })
  }))
  const rows = [...results.values()]
  const failed = rows.find(r => r.status !== 'ok')
  const status: SourceStatus = !enabled ? 'disabled' : !failed ? 'ok'
    : rows.some(r => r.status === 'ok' || r.status === 'partial') ? 'partial' : 'unavailable'
  const errorKind: GitHubErrorKind | null = failed?.errorKind ?? null
  return { results, status, errorKind, lastSyncAt: Math.max(0, ...rows.map(r => r.lastSyncAt ?? 0)) || null }
}
