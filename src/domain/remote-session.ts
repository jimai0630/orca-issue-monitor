import type { AgentRecord, HostObservation, IssueGroup } from '../protocol'
import { isStale } from './agent-display'
import { REMOTE_FRESH_MS } from './hosts'

type Availability = { observedAt: number; reason?: never } | {
  observedAt?: never
  reason: 'remoteUnavailable' | 'remotePartial' | 'remoteUnpaired' | 'remoteExpired' |
    'remoteTree' | 'remoteInactive' | 'remoteNoId'
}

// The sidebar describes the same evidence that the worker requires. The
// worker additionally binds the submitted ID to the exact host, row and time.
export function remoteSessionAvailability(
  issue: IssueGroup, agent: AgentRecord, hosts: HostObservation[], now: number
): Availability {
  const hostId = agent.remoteHostId
  const matches = hosts.filter(h => h.id === hostId)
  const host = matches[0]
  if (matches.length > 1) return { reason: 'remotePartial' }
  if (!host || host.state === 'unavailable') return { reason: 'remoteUnavailable' }
  if (host.state === 'omitted') return { reason: 'remotePartial' }
  if (host.state === 'visible') return { reason: 'remoteUnpaired' }
  const at = host.observedAt
  if (!at || !Number.isFinite(at) || at < 0 || at > now || !Number.isFinite(now) ||
      host.state === 'partial' || host.state === 'truncated') return { reason: 'remotePartial' }
  // observeHosts changes an expired paired observation to "unknown".
  if (now - at >= REMOTE_FRESH_MS) return { reason: 'remoteExpired' }
  if (host.state !== 'paired' || issue.agents.filter(a =>
    a.remoteHostId === hostId && a.sessionKey === agent.sessionKey).length !== 1) return { reason: 'remotePartial' }
  const trees = issue.worktrees.filter(w => w.hostId === hostId && w.workspaceId === agent.workspaceId)
  if (!agent.workspaceId || trees.length !== 1 || trees[0].stale) return { reason: 'remoteTree' }
  if (isStale(agent) || agent.detached) return { reason: 'remoteInactive' }
  return agent.pairedSessionKnown === true ? { observedAt: at } : { reason: 'remoteNoId' }
}
