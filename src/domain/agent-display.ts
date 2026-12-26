import type { AgentScope } from './agent-scope'
import type { AgentRecord, IssueGroup, MonitorSnapshot } from '../protocol'

const agentNames = new Map([
  ['codex', 'Codex'], ['claude', 'Claude Code'], ['claude-code', 'Claude Code'],
  ['antigravity', 'Antigravity'], ['agy', 'Antigravity'], ['gemini', 'Gemini CLI'],
  ['gemini-cli', 'Gemini CLI'], ['opencode', 'OpenCode'], ['opencode2', 'OpenCode'],
  ['copilot', 'Copilot'], ['cursor', 'Cursor'], ['qwen-code', 'Qwen Code'],
  ['kiro', 'Kiro'], ['codebuddy', 'CodeBuddy'], ['qoder', 'Qoder'], ['qoder-cn', 'Qoder'],
  ['pi', 'Pi'], ['mimo-code', 'MiMo Code'], ['droid', 'Droid'], ['grok', 'Grok'],
  ['devin', 'Devin'], ['omp', 'OMP'], ['prime-agent', 'Prime Agent'], ['kimi', 'Kimi'],
  ['muse', 'Muse'], ['zcode', 'ZCode'], ['dsh', 'DSH'], ['jcode', 'JCode'], ['hermes', 'Hermes'],
  ['claude-agent-teams', 'Claude Agent Teams'], ['openclaude', 'OpenClaude'], ['dsb', 'DSB'],
  ['ante', 'Ante'], ['trae', 'Trae'], ['reasonix', 'Reasonix'], ['autohand', 'Autohand Code'],
  ['minimax-code', 'MiniMax Code'], ['aider', 'Aider'], ['goose', 'Goose'], ['amp', 'Amp'],
  ['kilo', 'Kilocode'], ['crush', 'Charm'], ['aug', 'Auggie'], ['cline', 'Cline'],
  ['codebuff', 'Codebuff'], ['freebuff', 'Freebuff'], ['command-code', 'Command Code'],
  ['continue', 'Continue'], ['mistral-vibe', 'Mistral Vibe'], ['rovo', 'Rovo Dev'], ['openclaw', 'OpenClaw']
])

export function providerName(agent: AgentRecord): string {
  const kind = agent.agentKind?.trim() ?? ''
  return agentNames.get(kind.toLowerCase()) ?? kind
}

export function isTerminal(agent: AgentRecord): boolean {
  const kind = agent.agentKind?.trim().toLowerCase()
  return kind === 'terminal' || kind === 'shell' ||
    (!kind && !agent.sessionId && (!!agent.terminalId || agent.sessionKey.startsWith('terminal:')) &&
      /^terminal(?:\s+\d+)?$/i.test(agent.title ?? ''))
}

export function isStale(agent: AgentRecord): boolean {
  return agent.stale || agent.paneReused || !agent.live
}

export function isEndedTurn(agent: AgentRecord): boolean {
  return !isStale(agent) && agent.rawState === 'done' && agent.turnEnded &&
    agent.activityState === 'idle' && !!agent.sessionId?.trim() &&
    Number.isFinite(agent.stateStartedAt) && (agent.stateStartedAt ?? 0) > 0
}

// Issue grouping uses the underlying activity. One-click close also requires the Idle label.
export function agentStatus(agent: AgentRecord) {
  if (isStale(agent)) return 'stale'
  if (agent.activityState === 'waiting' || agent.activityState === 'blocked') return 'waiting'
  if (agent.activityState === 'working') return 'running'
  if (isEndedTurn(agent) && hasLiveIdentity(agent) && agent.outcomeStartedAt === agent.stateStartedAt) {
    if (agent.lastOutcome === 'success') return 'completed'
    if (agent.lastOutcome === 'failure') return 'failed'
  }
  return 'idle'
}

export function agentTarget(agent: AgentRecord) {
  const revision = JSON.stringify([
    agent.workspaceId, agent.sessionId, agent.terminalId, agent.paneKey, agent.agentKind,
    agent.rawState, agent.activityState, agent.stateStartedAt, agent.lastObservedAt,
    agent.live, agent.stale, agent.paneReused, agent.turnEnded, agent.lastOutcome, agent.outcomeStartedAt
  ])
  return { sessionKey: agent.sessionKey, revision }
}

export function canCloseIdle(agent: AgentRecord, snapshot: MonitorSnapshot) {
  const health = snapshot.sourceHealth
  return !snapshot.isolation && snapshot.settings.enableCliDiscovery && hasCompleteHost(snapshot) &&
    (health.cli === 'ok' || health.cli === 'partial') && !health.cliTruncated &&
    !health.omittedHosts.includes('local') && !agent.remoteHostId && hasLiveIdentity(agent) &&
    !!agent.agentKind && !isTerminal(agent) && isEndedTurn(agent) && agentStatus(agent) === 'idle'
}

export function compactAgentName(agent: AgentRecord, issue?: IssueGroup): string {
  let text = (agent.title || agent.taskTitle || '').replace(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⟳↻◐◓◑◒✢✳✶✻✽✦]/gu, ' ')
  if (issue) {
    const wt = issue.worktrees.find((w) => w.workspaceId === agent.workspaceId)
    if (wt?.name) {
      const escaped = wt.name.replace(/[.*+?^$|{}()[\]\\]/g, '\\$&')
      text = text.replace(new RegExp('(^|[\\s\\[（(|·:/])' + escaped + '(?=$|[\\s\\]）)|·:/])', 'gi'), '$1 ')
    }
    // Strip only this issue's number. Keep PR references, other numbers and branch names.
    text = text.replace(/(?:\bissue[\s:-]*#?|问题\s*#?|#)\s*(\d+)\b/gi,
      (token, number, offset) => Number(number) === issue.number &&
        !/\bPR\s*$/i.test(text.slice(0, offset)) ? ' ' : token)
  }
  return text.replace(/\[\s*\]|\(\s*\)|（\s*）/g, ' ')
    .replace(/^[\s·:|/—–-]+|[\s·:|/—–-]+$/g, '').replace(/\s+/g, ' ')
}

export function agentMatchesSearch(agent: AgentRecord, issue: IssueGroup | undefined, query: string): boolean {
  if (!query || /^(?:#|pr\s*#?\s*)\d+$/i.test(query)) return false
  if (query === 'is:stale') return isStale(agent)
  if (query === 'is:waiting') {
    return !isStale(agent) && (agent.activityState === 'waiting' || agent.activityState === 'blocked')
  }
  return [agent.agentKind, providerName(agent), agent.title, agent.taskTitle, compactAgentName(agent, issue)]
    .some((field) => field?.toLowerCase().includes(query))
}

export function hasLiveIdentity(agent: AgentRecord): boolean {
  return !isStale(agent) && !agent.detached && !!agent.workspaceId &&
    !!agent.sessionId?.trim() && !!agent.terminalId?.trim()
}

export function hasCompleteHost(snapshot: MonitorSnapshot): boolean {
  return !snapshot.loading && snapshot.sourceHealth.host === 'ok' && !snapshot.sourceHealth.hostTruncated
}

export function isRemovable(agent: AgentRecord): boolean {
  if (agent.remoteHostId || !agent.workspaceId || agent.detached || agent.sessionKey.startsWith('ws-status:')) return false
  // A failed refresh can mark a live turn stale. Only historical records
  // may be dismissed. Neither a pane nor a provider session ID is required.
  return !agent.live && !!agent.sessionKey.trim() && !agent.workspaceId.startsWith('paired:')
}

export function canDismissRecord(scope: AgentScope, record: AgentRecord): boolean {
  if (!isRemovable(record)) return false
  const trees = scope.worktrees.filter(tree => tree.workspaceId === record.workspaceId)
  return trees.length === 1 && trees[0].hostId === 'local'
}
