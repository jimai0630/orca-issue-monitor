import { findAgentScope, type AgentScope } from '../domain/agent-scope'
import { localTarget, sharedTerminal } from '../domain/hosts'
import type { OrcaWorkerApi } from 'orca/worker'
import { uniqueLiveSession } from '../domain/navigation'
import type { HostAgentListItem } from '../domain/activity'
import {
  agentTarget, canCloseIdle, canDismissRecord, hasCompleteHost, hasLiveIdentity, isEndedTurn
} from '../domain/agent-display'
import type { AgentActionRequest, AgentActionResult, AgentRecord, MonitorSnapshot } from '../protocol'

function matchesEndedTurn(agent: AgentRecord, rows: readonly HostAgentListItem[], closing: boolean) {
  const match = agent.sessionId && uniqueLiveSession(rows, agent.sessionId)
  return !!match && match.terminalId === agent.terminalId && match.state === 'done' &&
    match.stateStartedAt === agent.stateStartedAt && (!closing || match.agent === agent.agentKind)
}

// The panel proposes identities, never a list of terminal handles to act on.
// Dismissal targets monitor state only. Focus and close both require fresh host evidence.
export async function runAgentAction(
  orca: Pick<OrcaWorkerApi, 'host' | 'api'>,
  snapshot: MonitorSnapshot,
  request: AgentActionRequest,
  stillCurrent: () => boolean,
  forget: (records: AgentRecord[]) => Promise<void>,
  close?: (scope: AgentScope, agent: AgentRecord) => Promise<AgentActionResult>
): Promise<AgentActionResult> {
  const locate = request?.action === 'locate-to-close'
  const closing = request?.action === 'close-idle'
  if ((!locate && !closing && request?.action !== 'dismiss-stale') || request.confirmed !== locate ||
      !Array.isArray(request.targets) || request.targets.length !== 1) return 'changed'
  const issue = findAgentScope(snapshot, request.issueKey)
  if (!issue || !stillCurrent()) return 'changed'
  const [ref] = request.targets
  const agents = issue.agents.filter(a => a.sessionKey === ref?.sessionKey)
  const agent = agents[0]
  if (agents.length !== 1 || !agent.workspaceId || agent.detached || agent.workspaceId.startsWith('paired:') ||
      agentTarget(agent).revision !== ref.revision || agent.sessionKey.startsWith('ws-status:')) return 'changed'
  if (request.action === 'dismiss-stale') {
    if (!canDismissRecord(issue, agent) || !stillCurrent()) return 'changed'
    await forget(agents)
    return 'removed'
  }
  if (!hasCompleteHost(snapshot)) return 'incomplete'
  if (!isEndedTurn(agent) || !hasLiveIdentity(agent)) return 'changed'
  if (closing && (!canCloseIdle(agent, snapshot) || issue.stale)) return 'incomplete'
  const failure = await verifyIdleTarget(orca, snapshot, issue, agent, closing)
  if (failure) return failure
  try {
    if (!stillCurrent()) return 'changed'
    if (closing) return close ? close(issue, agent) : 'incomplete'
    const result = await orca.host.call('terminal.focus', { terminalId: agent.terminalId! })
    return result.focused ? 'located' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export async function verifyIdleTarget(
  orca: Pick<OrcaWorkerApi, 'host' | 'api'>, snapshot: MonitorSnapshot, issue: AgentScope,
  agent: AgentRecord, closing = false
): Promise<'incomplete' | 'changed' | 'unavailable' | null> {
  const { host, api } = orca
  if (!localTarget(issue, agent) || sharedTerminal(snapshot, agent.terminalId)) return 'incomplete'
  if (api.minor < 10 || !host.has('agents.list') || !host.has('workspace.list') ||
      !agent.workspaceId || !host.has('terminal.list') || !agent.terminalId || !host.has('terminal.focus')) return 'unavailable'
  const workspaceId = agent.workspaceId
  try {
    const ws = await host.call('workspace.list')
    const matches = ws.workspaces.filter(w => w.id === workspaceId)
    const tree = issue.worktrees.find(w => w.workspaceId === workspaceId)
    if (ws.truncated !== false || matches.length !== 1 || matches[0].hostId !== 'local' ||
        !tree?.path || matches[0].path !== tree.path) return 'incomplete'
    const result = await host.call('terminal.list', { workspaceId })
    if (result.truncated !== false) return 'incomplete'
    if (result.terminals.filter(t => t.id === agent.terminalId).length !== 1) return 'changed'
    const { agents: rows } = await host.call('agents.list', { workspaceId })
    return matchesEndedTurn(agent, rows, closing) ? null : 'changed'
  } catch {
    return 'unavailable'
  }
}
