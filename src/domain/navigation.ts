import { sharedTerminal } from './hosts'
import type { HostApi, HostApiVersion, HostCallError } from 'orca/host'
import type {
  MonitorSnapshot,
  NavigateRequest,
  NavigateResult,
  NavigationDestination
} from '../protocol'
import { activityPriority, mapRawAgentState, type HostAgentListItem } from './activity'

export interface LiveNavigationHost {
  api: HostApiVersion
  host: HostApi<'worker'>
}

interface LiveWorkspaceSummary {
  id: string
  name: string
  branch: string | null
}

function getErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as HostCallError).code === 'string') {
    return (err as HostCallError).code
  }
  return 'action_failed'
}

function isPermissionError(code: string): boolean {
  return code === 'capability_denied' || code === 'consent_required'
}

async function listLiveWorkspaces(
  runtime: LiveNavigationHost
): Promise<{ ok: true; workspaces: LiveWorkspaceSummary[] } | { ok: false; code: string }> {
  try {
    const res = await runtime.host.call('workspace.list')
    if (res.truncated) return { ok: false, code: 'truncated' }
    return {
      ok: true,
      workspaces: res.workspaces.filter(ws => ws.hostId === 'local' &&
        res.workspaces.filter(w => w.id === ws.id).length === 1).map((ws) => ({
        id: ws.id,
        name: ws.name,
        branch: ws.branch
      }))
    }
  } catch (err) {
    return { ok: false, code: getErrorCode(err) }
  }
}

async function listLiveTerminals(
  runtime: LiveNavigationHost,
  workspaceId: string
): Promise<Map<string, string | null> | null> {
  if (!runtime.host.has('terminal.list')) return null
  try {
    const res = await runtime.host.call('terminal.list', { workspaceId })
    if (res.truncated) return null
    const map = new Map<string, string | null>()
    for (const term of res.terminals) {
      if (map.has(term.id)) return null
      map.set(term.id, term.title ?? null)
    }
    return map
  } catch {
    return null
  }
}

async function listLiveAgents(
  runtime: LiveNavigationHost,
  workspaceId: string
): Promise<HostAgentListItem[] | null> {
  if (!runtime.host.has('agents.list')) return null
  try {
    if (runtime.api.minor >= 10) {
      const res = await runtime.host.call('agents.list', { workspaceId })
      return res.agents
    }
    const ctx = await runtime.host.call('workspace.readContext')
    if (ctx && ctx.workspaceId === workspaceId) {
      const res = await runtime.host.call('agents.list')
      return (await runtime.host.call('workspace.readContext'))?.workspaceId === workspaceId ? res.agents : null
    }
    return null
  } catch {
    return null
  }
}

export function uniqueLiveSession(agents: readonly HostAgentListItem[], sessionId: string) {
  if (!sessionId.trim()) return null
  const matches = agents.filter(a => a.sessionId === sessionId)
  if (matches.length !== 1 || !matches[0].terminalId?.trim()) return null
  const match = matches[0]
  return agents.some(a => a !== match && a.terminalId === match.terminalId) ? null : match
}

async function focusVerifiedTerminal(
  runtime: LiveNavigationHost,
  workspace: LiveWorkspaceSummary,
  terminalId: string,
  sessionId: string | null
): Promise<NavigateResult> {
  if (!runtime.host.has('terminal.focus')) {
    return {
      status: 'stale',
      reason: 'focus-unavailable',
      message: 'Direct terminal focus is unavailable on this Orca version.',
      fallbackWorkspaceId: workspace.id,
      fallbackWorkspaceName: workspace.name
    }
  }
  try {
    const result = await runtime.host.call('terminal.focus', { terminalId })
    if (result.focused) {
      return {
        status: 'focused',
        kind: 'terminal',
        workspaceId: workspace.id,
        terminalId,
        sessionId
      }
    }
    return {
      status: 'stale',
      reason: 'focus-unavailable',
      message: 'Orca desktop window did not focus the terminal.',
      fallbackWorkspaceId: workspace.id,
      fallbackWorkspaceName: workspace.name
    }
  } catch (err) {
    const code = getErrorCode(err)
    if (isPermissionError(code)) {
      return {
        status: 'stale',
        reason: 'permission-denied',
        message: 'Workspace write permission is required to focus terminals.',
        fallbackWorkspaceId: null,
        fallbackWorkspaceName: null
      }
    }
    return {
      status: 'stale',
      reason: 'focus-unavailable',
      message: `Could not focus terminal (${code}).`,
      fallbackWorkspaceId: workspace.id,
      fallbackWorkspaceName: workspace.name
    }
  }
}

async function openVerifiedWorkspace(
  runtime: LiveNavigationHost,
  workspace: LiveWorkspaceSummary
): Promise<NavigateResult> {
  if (!runtime.host.has('workspace.open')) {
    return {
      status: 'stale',
      reason: 'focus-unavailable',
      message: 'Opening workspaces is unavailable on this Orca host.',
      fallbackWorkspaceId: null,
      fallbackWorkspaceName: null
    }
  }
  try {
    await runtime.host.call('workspace.open', { workspaceId: workspace.id })
    return {
      status: 'focused',
      kind: 'workspace',
      workspaceId: workspace.id,
      terminalId: null,
      sessionId: null
    }
  } catch (err) {
    const code = getErrorCode(err)
    if (isPermissionError(code)) {
      return {
        status: 'stale',
        reason: 'permission-denied',
        message: 'Workspace write permission is required to open workspaces.',
        fallbackWorkspaceId: null,
        fallbackWorkspaceName: null
      }
    }
    return {
      status: 'stale',
      reason: 'focus-unavailable',
      message: `Could not open workspace (${code}).`,
      fallbackWorkspaceId: null,
      fallbackWorkspaceName: null
    }
  }
}

/**
 * Re-resolves target workspaces, terminals, and agent sessions live before focusing.
 *
 * Safety invariants (Issue #5):
 * - Never trusts a cached terminalId/paneKey without verifying live session identity.
 * - Never focuses a replacement agent on a reused pane/terminal.
 * - Never launches, approves, or sends input to any terminal.
 * - Lets the user choose when multiple live destinations match an issue.
 */
export async function resolveAndNavigate(
  runtime: LiveNavigationHost,
  snapshot: MonitorSnapshot | null,
  request: NavigateRequest
): Promise<NavigateResult> {
  if (request.workspaceId && snapshot) {
    const known = [...snapshot.issues.flatMap(i => i.worktrees), ...snapshot.unassignedWorkspaces]
    if (known.some(w => w.workspaceId === request.workspaceId && w.hostId !== 'local')) {
      return { status: 'stale', reason: 'workspace-missing', message: 'Read-only host.',
        fallbackWorkspaceId: null, fallbackWorkspaceName: null }
    }
  }
  const liveWorkspacesRes = await listLiveWorkspaces(runtime)
  if (!liveWorkspacesRes.ok) {
    return {
      status: 'stale',
      reason: isPermissionError(liveWorkspacesRes.code)
        ? 'permission-denied'
        : 'focus-unavailable',
      message: `Unable to verify live workspaces (${liveWorkspacesRes.code}).`,
      fallbackWorkspaceId: null,
      fallbackWorkspaceName: null
    }
  }

  const liveById = new Map<string, LiveWorkspaceSummary>()
  for (const ws of liveWorkspacesRes.workspaces) {
    liveById.set(ws.id, ws)
  }

  // Case 1: Explicit workspace-only fallback open
  if (request.preferWorkspaceOnly && request.workspaceId) {
    const liveWs = liveById.get(request.workspaceId)
    if (!liveWs) {
      return {
        status: 'stale',
        reason: 'workspace-missing',
        message: 'Workspace no longer exists in Orca.',
        fallbackWorkspaceId: null,
        fallbackWorkspaceName: null
      }
    }
    return openVerifiedWorkspace(runtime, liveWs)
  }

  // Case 2: Explicit target workspace + session or terminal
  if (request.workspaceId && (request.sessionId || request.terminalId)) {
    const liveWs = liveById.get(request.workspaceId)
    if (!liveWs) {
      return {
        status: 'stale',
        reason: 'workspace-missing',
        message: 'Workspace no longer exists in Orca.',
        fallbackWorkspaceId: null,
        fallbackWorkspaceName: null
      }
    }

    const [liveTerminals, liveAgents] = await Promise.all([
      listLiveTerminals(runtime, liveWs.id),
      listLiveAgents(runtime, liveWs.id)
    ])

    if (request.sessionId) {
      if (!liveAgents) {
        return {
          status: 'stale',
          reason: 'session-missing',
          message: 'Could not verify the target agent session live.',
          fallbackWorkspaceId: liveWs.id,
          fallbackWorkspaceName: liveWs.name
        }
      }

      const exactSession = uniqueLiveSession(liveAgents, request.sessionId)
      if (!exactSession) {
        // Check if the previously known terminal now runs a DIFFERENT session (reused pane!)
        const occupant = request.terminalId
          ? liveAgents.find((a) => a.terminalId === request.terminalId)
          : undefined
        if (occupant && occupant.sessionId && occupant.sessionId !== request.sessionId) {
          return {
            status: 'stale',
            reason: 'pane-reused',
            message:
              'That pane is now running a different agent session. Refusing to focus the replacement.',
            fallbackWorkspaceId: liveWs.id,
            fallbackWorkspaceName: liveWs.name
          }
        }
        return {
          status: 'stale',
          reason: 'session-missing',
          message: 'Target agent session is no longer running in this workspace.',
          fallbackWorkspaceId: liveWs.id,
          fallbackWorkspaceName: liveWs.name
        }
      }

      const liveTerminalId = exactSession.terminalId
      if (!liveTerminalId || !liveTerminals?.has(liveTerminalId) || sharedTerminal(snapshot, liveTerminalId)) {
        return {
          status: 'stale',
          reason: 'terminal-missing',
          message: 'The agent session no longer has an active terminal pane.',
          fallbackWorkspaceId: liveWs.id,
          fallbackWorkspaceName: liveWs.name
        }
      }

      return focusVerifiedTerminal(runtime, liveWs, liveTerminalId, request.sessionId)
    }

    // A terminal handle alone cannot prove that the original occupant is still there.
    return {
      status: 'stale', reason: 'session-missing',
      message: 'Cannot verify the original session.', fallbackWorkspaceId: liveWs.id,
      fallbackWorkspaceName: liveWs.name
    }
  }

  // Case 3: Direct workspace click (no terminal/session specified, no issueKey)
  if (request.workspaceId && !request.issueKey) {
    const liveWs = liveById.get(request.workspaceId)
    if (!liveWs) {
      return {
        status: 'stale',
        reason: 'workspace-missing',
        message: 'Workspace no longer exists in Orca.',
        fallbackWorkspaceId: null,
        fallbackWorkspaceName: null
      }
    }
    return openVerifiedWorkspace(runtime, liveWs)
  }

  // Case 4: Issue-level click -> gather ALL live verified destinations across linked worktrees
  if (request.issueKey) {
    const issue = snapshot?.issues.find((i) => i.canonicalKey === request.issueKey)
    if (!issue) {
      return {
        status: 'stale',
        reason: 'workspace-missing',
        message: 'Issue is no longer present in the current snapshot. Refresh to update.',
        fallbackWorkspaceId: null,
        fallbackWorkspaceName: null
      }
    }

    const liveWorktrees: LiveWorkspaceSummary[] = []
    const localWorktrees = issue.worktrees.filter(w => w.hostId === 'local' && !w.stale)
    for (const wt of localWorktrees) {
      const liveWs = liveById.get(wt.workspaceId)
      if (liveWs) liveWorktrees.push(liveWs)
    }

    if (liveWorktrees.length === 0) {
      return {
        status: 'stale',
        reason: 'workspace-missing',
        message: 'None of the worktrees linked to this issue exist anymore.',
        fallbackWorkspaceId: null,
        fallbackWorkspaceName: null
      }
    }

    const terminalTargets: NavigationDestination[] = []
    let incomplete = liveWorktrees.length !== localWorktrees.length
    for (const ws of liveWorktrees) {
      const [liveTerminals, liveAgents] = await Promise.all([
        listLiveTerminals(runtime, ws.id),
        listLiveAgents(runtime, ws.id)
      ])
      if (!liveAgents || !liveTerminals) {
        incomplete = true
        continue
      }
      for (const agent of liveAgents) {
        if (!agent.sessionId || !agent.terminalId || !liveTerminals.has(agent.terminalId) ||
            !uniqueLiveSession(liveAgents, agent.sessionId) || sharedTerminal(snapshot, agent.terminalId)) {
          incomplete = true
          continue
        }
        const { activityState } = mapRawAgentState(agent.state)
        const agentLabel = agent.title || agent.agent || 'Agent'
        terminalTargets.push({
          kind: 'terminal',
          workspaceId: ws.id,
          workspaceName: ws.name,
          branch: ws.branch,
          terminalId: agent.terminalId,
          sessionId: agent.sessionId ?? null,
          agentTitle: agentLabel,
          activityState,
          label: `${ws.name} · ${agentLabel}`
        })
      }
    }
    // Offer workspaces if enumerating even one of the linked destinations failed.
    if (incomplete) terminalTargets.length = 0

    terminalTargets.sort((a, b) => {
      const aPrio = a.activityState ? activityPriority(a.activityState) : 0
      const bPrio = b.activityState ? activityPriority(b.activityState) : 0
      if (bPrio !== aPrio) return bPrio - aPrio
      return a.label.localeCompare(b.label)
    })

    if (terminalTargets.length === 1) {
      const only = terminalTargets[0]
      const ws = liveById.get(only.workspaceId)!
      return focusVerifiedTerminal(runtime, ws, only.terminalId!, only.sessionId)
    }

    if (terminalTargets.length > 1) {
      return {
        status: 'choose',
        reason: 'multiple-targets',
        targets: terminalTargets
      }
    }

    // No live agent terminals: fall back to workspace destinations
    if (liveWorktrees.length === 1) {
      return openVerifiedWorkspace(runtime, liveWorktrees[0])
    }

    return {
      status: 'choose',
      reason: 'multiple-targets',
      targets: liveWorktrees.map((ws) => ({
        kind: 'workspace',
        workspaceId: ws.id,
        workspaceName: ws.name,
        branch: ws.branch,
        terminalId: null,
        sessionId: null,
        agentTitle: null,
        activityState: null,
        label: ws.branch ? `${ws.name} (${ws.branch})` : ws.name
      }))
    }
  }

  return {
    status: 'stale',
    reason: 'workspace-missing',
    message: 'No target workspace or issue was specified.',
    fallbackWorkspaceId: null,
    fallbackWorkspaceName: null
  }
}
