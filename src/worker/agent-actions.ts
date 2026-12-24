import type { OrcaWorkerApi } from 'orca/worker'
import { buildSessionKey, type HostAgentListItem } from '../domain/activity'
import {
  agentTarget, canCleanRecords, hasCompleteHost, hasLiveIdentity, isEndedTurn, isRemovable, isStale
} from '../domain/agent-display'
import type { AgentActionRequest, AgentActionResult, AgentRecord, MonitorSnapshot } from '../protocol'

function matchesEndedTurn(agent: AgentRecord, rows: readonly HostAgentListItem[]) {
  const matches = rows.filter((row) => row.sessionId === agent.sessionId ||
    (agent.terminalId && row.terminalId === agent.terminalId))
  return matches.length === 1 && matches[0].sessionId === agent.sessionId &&
    matches[0].terminalId === agent.terminalId && matches[0].state === 'done' &&
    matches[0].stateStartedAt === agent.stateStartedAt
}

// The panel proposes identities, never a list of terminal handles to act on.
// Check the worker's own snapshot and fresh host evidence before any effect.
export async function runAgentAction(
  orca: Pick<OrcaWorkerApi, 'host' | 'api'>,
  snapshot: MonitorSnapshot,
  request: AgentActionRequest,
  stillCurrent: () => boolean,
  forget: (records: AgentRecord[]) => Promise<void>
): Promise<AgentActionResult> {
  if (request?.confirmed !== true || !Array.isArray(request.targets) ||
    !request.targets.length || !['remove', 'clean-stale', 'locate-to-close'].includes(request.action) ||
    (request.action !== 'clean-stale' && request.targets.length !== 1)) return 'changed'

  const issue = snapshot.issues.find((i) => i.canonicalKey === request.issueKey)
  if (!issue || !stillCurrent()) return 'changed'
  const locate = request.action === 'locate-to-close'
  if (!hasCompleteHost(snapshot) || issue.stale || (!locate && !canCleanRecords(snapshot))) {
    return 'incomplete'
  }
  const { host, api } = orca
  if (api.minor < 10 || !host.has('agents.list') || !host.has('workspace.list')) return 'unavailable'

  const targets = new Map<string, AgentRecord>()
  const workspaces = new Set<string>()
  for (const ref of request.targets) {
    const agent = issue.agents.find((a) => a.sessionKey === ref?.sessionKey)
    if (!agent?.workspaceId || agent.detached || agentTarget(agent).revision !== ref.revision ||
      targets.has(agent.sessionKey) || agent.sessionKey.startsWith('ws-status:')) return 'changed'
    if (locate) {
      if (!isEndedTurn(agent) || !hasLiveIdentity(agent)) return 'changed'
    } else if (!isRemovable(agent) || (request.action === 'clean-stale' && !isStale(agent))) {
      return 'changed'
    }
    targets.set(agent.sessionKey, agent)
    workspaces.add(agent.workspaceId)
  }

  const agents = [...targets.values()]
  try {
    const ws = await host.call('workspace.list')
    if (ws.truncated || [...workspaces].some((id) => !ws.workspaces.some((w) => w.id === id))) {
      return 'incomplete'
    }
    const first = agents[0]
    if (locate) {
      if (!first.terminalId || !first.workspaceId || !host.has('terminal.list') ||
        !host.has('terminal.focus')) return 'unavailable'
      const result = await host.call('terminal.list', { workspaceId: first.workspaceId })
      if (result.truncated) return 'incomplete'
      if (result.terminals.filter((t) => t.id === first.terminalId).length !== 1) return 'changed'
    }

    const live = new Map<string, HostAgentListItem[]>()
    for (const workspaceId of workspaces) {
      const result = await host.call('agents.list', { workspaceId })
      live.set(workspaceId, result.agents)
    }
    for (const agent of agents) {
      const rows = live.get(agent.workspaceId!)!
      if (isStale(agent)) {
        // Anonymous sessions cannot be matched across a new pane occupancy.
        if (rows.some((row) => buildSessionKey({ ...row, workspaceId: agent.workspaceId }) ===
          agent.sessionKey || (agent.terminalId && row.terminalId === agent.terminalId && !agent.paneReused))) {
          return 'changed'
        }
      } else if (!matchesEndedTurn(agent, rows)) return 'changed'
    }
    if (!stillCurrent()) return 'changed'
    if (locate) {
      // terminal.close requires terminal:send and takes no expected session ID.
      // No permission escalation, CLI fallback, input or destructive call here.
      const result = await host.call('terminal.focus', { terminalId: first.terminalId! })
      return result.focused ? 'located' : 'unavailable'
    }
    await forget(agents)
    return 'removed'
  } catch {
    return 'unavailable'
  }
}
