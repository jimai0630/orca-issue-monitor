// An optional, process-local test seam. There is no CLI executor, setting or
// persistent grant in the shipped worker. Only a developer harness supplies it.
import { findAgentScope } from '../domain/agent-scope'
import { hasCompleteHost, hasLiveIdentity, isEndedTurn } from '../domain/agent-display'
import { localTarget, sharedTerminal } from '../domain/hosts'
import type { IsolationRequest, MonitorSnapshot } from '../protocol'

export interface IsolationBinding {
  instance: string
  workspaceId: string
  path: string
  branch: string
  expiresAt: number
  agents: readonly { sessionId: string; terminalId: string; stateStartedAt: number }[]
  // The adapter must independently pin the CLI runtime, Git checkout, process,
  // pane and turn and verify the result. A command receipt is not sufficient.
  execute(request: IsolationRequest): Promise<{
    status: 'prepared' | 'verified' | 'dirty' | 'blocked' | 'unknown'
    nonce?: string
  }>
}

export function resolveTrial(binding: IsolationBinding, snapshot: MonitorSnapshot,
  request: IsolationRequest, now: number) {
  if (!request || !Number.isFinite(binding.expiresAt) || now >= binding.expiresAt ||
      !binding.instance.startsWith('wt2:local:') || binding.workspaceId !== 'identity:' + binding.instance ||
      !binding.path || !binding.branch || request.instance !== binding.instance ||
      request.workspaceId !== binding.workspaceId || request.workspaceId.startsWith('paired:') ||
      !hasCompleteHost(snapshot) || snapshot.sourceHealth.cliTruncated ||
      !['ok','disabled'].includes(snapshot.sourceHealth.cli) ||
      snapshot.sourceHealth.omittedHosts.length) return
  const scope = findAgentScope(snapshot, request.scope)
  if (!scope || scope.stale) return
  const trees = scope.worktrees.filter(t => t.workspaceId === binding.workspaceId)
  const tree = trees[0]
  if (trees.length !== 1 || tree.kind !== 'worktree' || tree.hostId !== 'local' || tree.stale ||
      !tree.path || tree.path !== binding.path || !tree.branch || tree.branch !== binding.branch) return
  const rows = tree.agents.filter(a => !a.sessionKey.startsWith('ws-status:'))
  if (request.sessionKey === null) {
    if (rows.length || tree.agents.some(a => a.activityState !== 'idle')) return
    return { scope, tree, agent: null }
  }
  const matches = rows.filter(a => a.sessionKey === request.sessionKey)
  const agent = matches[0]
  if (matches.length !== 1 || !isEndedTurn(agent) || !hasLiveIdentity(agent) ||
      !localTarget(scope, agent) || agent.workspaceId !== tree.workspaceId ||
      sharedTerminal(snapshot, agent.terminalId) ||
      rows.some(a => a !== agent && (a.terminalId === agent.terminalId || a.sessionId === agent.sessionId)) ||
      binding.agents.filter(a => a.sessionId === agent.sessionId && a.terminalId === agent.terminalId &&
        a.stateStartedAt === agent.stateStartedAt).length !== 1) return
  return { scope, tree, agent }
}
