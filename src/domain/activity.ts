import type { PluginEvents } from 'orca/host'
import type {
  ActivityCounts,
  ActivityState,
  AgentRecord,
  NextActionKind
} from '../protocol'

export type RawAgentStatusEvent = PluginEvents['agent.status.changed']

// The first identified working signal can start slightly after the terminal's
// provisional signal. Never use this tolerance for results or named sessions.
const STARTUP_SKEW_MS = 2_000

export interface HostAgentListItem {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  stateStartedAt: number
  sessionId?: string | null
  task?: { title: string } | null
}

export interface HostWorkspaceStatus {
  state: 'working' | 'permission' | 'done' | 'active' | 'inactive'
  unread: boolean
  terminalCount: number
  lastActivityAt: number | null
}

export interface EventApplyResult {
  applied: boolean
  activityChanged?: boolean
  reason: 'applied' | 'duplicate' | 'late-event'
  sessionKey: string
  paneReusedSessionKey: string | null
}

const ACTIVITY_RANK: Record<ActivityState, number> = {
  blocked: 5,
  waiting: 4,
  working: 3,
  unknown: 2,
  idle: 1
}

export function activityPriority(state: ActivityState): number {
  return ACTIVITY_RANK[state]
}

/**
 * Maps Orca's raw agent state to the 5 distinct monitor activity states.
 * Critically, a finished turn (`done`) maps to `idle` — never complete or PR-ready.
 */
export function mapRawAgentState(
  rawState: 'working' | 'blocked' | 'waiting' | 'done' | undefined | null,
  outcome?: string | null
): { activityState: ActivityState; turnEnded: boolean } {
  if (rawState === 'blocked') return { activityState: 'blocked', turnEnded: false }
  if (rawState === 'waiting') return { activityState: 'waiting', turnEnded: false }
  if (rawState === 'working') return { activityState: 'working', turnEnded: false }
  if (rawState === 'done') {
    if (outcome === 'unconfirmed') {
      return { activityState: 'unknown', turnEnded: true }
    }
    return { activityState: 'idle', turnEnded: true }
  }
  return { activityState: 'unknown', turnEnded: false }
}

export function mapWorkspaceFallbackState(
  state: HostWorkspaceStatus['state']
): { activityState: ActivityState; rawState: AgentRecord['rawState']; turnEnded: boolean } {
  switch (state) {
    case 'permission':
      return { activityState: 'waiting', rawState: 'waiting', turnEnded: false }
    case 'working':
      return { activityState: 'working', rawState: 'working', turnEnded: false }
    case 'done':
      return { activityState: 'idle', rawState: 'done', turnEnded: true }
    case 'active':
    case 'inactive':
      return { activityState: 'idle', rawState: 'done', turnEnded: false }
    default:
      return { activityState: 'unknown', rawState: 'unknown', turnEnded: false }
  }
}

export function buildSessionKey(params: {
  sessionId?: string | null
  workspaceId?: string | null
  terminalId?: string | null
  paneKey?: string | null
}): string {
  if (params.sessionId && params.sessionId.trim().length > 0) {
    return `session:${params.sessionId.trim()}`
  }
  const ws = params.workspaceId ?? 'detached'
  if (params.terminalId && params.terminalId.trim().length > 0) {
    return `terminal:${ws}:${params.terminalId.trim()}`
  }
  if (params.paneKey && params.paneKey.trim().length > 0) {
    return `pane:${ws}:${params.paneKey.trim()}`
  }
  return `unknown:${ws}`
}

// Delivery order alone cannot distinguish an old result from a new turn.
// Missing or tied times never let done displace active work. An untimed
// update to an already idle session invalidates its previous result.
function supersededBy(current: AgentRecord, state: HostAgentListItem['state'], startedAt: number) {
  const endingActiveTurn = state === 'done' && !current.turnEnded
  if (!Number.isFinite(startedAt) || startedAt <= 0) return endingActiveTurn
  return startedAt < (current.stateStartedAt ?? 0) ||
    (endingActiveTurn && startedAt === current.stateStartedAt)
}

export class ActivityTracker {
  private readonly sessions = new Map<string, AgentRecord>()
  // Retain the most recent dismissed turn marker, including stale sessions.
  // Anonymous rows match only the same timestamp and state, never a handle alone.
  private readonly dismissed = new Map<string, string>()
  private readonly paneOccupants = new Map<string, string>()
  private readonly terminalOccupants = new Map<string, string>()

  getDismissed(): [string, string][] {
    return [...this.dismissed]
  }

  private dismissal(record: AgentRecord): string | undefined {
    if (!(record.stateStartedAt && record.stateStartedAt > 0)) return
    if (!record.live) {
      // A reused handle alone never identifies the dismissed activity.
      return JSON.stringify([record.workspaceId, null, record.stateStartedAt, record.rawState])
    }
    if (record.sessionId && record.turnEnded && record.rawState === 'done') {
      return JSON.stringify([record.workspaceId, record.terminalId, record.stateStartedAt])
    }
  }

  forgetRecords(records: readonly AgentRecord[]): void {
    // A stale row may already have lost its old terminal ID. Only remove
    // occupancy mappings still owned by these exact records.
    const forgotten = new Set(records.map((record) => record.sessionKey))
    for (const occupants of [this.paneOccupants, this.terminalOccupants]) {
      for (const [id, key] of occupants) {
        if (forgotten.has(key)) occupants.delete(id)
      }
    }
    for (const record of records) {
      const key = record.sessionKey
      const marker = this.dismissal(record)
      if (marker) {
        this.dismissed.set(key, marker)
        if (this.dismissed.size > 200) this.dismissed.delete(this.dismissed.keys().next().value!)
      }
      this.sessions.delete(key)
    }
  }

  // A verified removal retires only the exact closed-turn markers of this
  // isolated instance. Never remove a newer turn or a same-path replacement.
  releaseClosedTurns(workspaceId: string, turns: readonly {
    sessionId: string; terminalId: string; stateStartedAt: number
  }[]) {
    for (const turn of turns) {
      const key = buildSessionKey({ sessionId: turn.sessionId, workspaceId })
      const expected = JSON.stringify([workspaceId, turn.terminalId, turn.stateStartedAt])
      if (this.dismissed.get(key) === expected) this.dismissed.delete(key)
    }
  }

  restoreRemovedRecord(record: AgentRecord): boolean {
    const { sessionKey: key, paneKey, terminalId } = record
    if (this.sessions.has(key)) return false
    const marker = this.dismissal(record)
    if (marker && this.dismissed.get(key) !== marker) return false
    // Historical rows never reclaim a pane or terminal from a newer session.
    if (record.live && !record.stale && !record.paneReused) {
      if ((terminalId && this.terminalOccupants.has(terminalId)) ||
          (paneKey && this.paneOccupants.has(paneKey))) return false
      if (terminalId) this.terminalOccupants.set(terminalId, key)
      if (paneKey) this.paneOccupants.set(paneKey, key)
    }
    this.dismissed.delete(key)
    this.sessions.set(key, record)
    return true
  }

  private dismissedTurn(key: string, workspaceId: string | null, startedAt: number, state: string): boolean {
    const value = this.dismissed.get(key)
    if (!value) return false
    try {
      const [workspace, , endedAt, dismissedState] = JSON.parse(value)
      if (workspace === workspaceId && typeof endedAt === 'number' &&
          (startedAt < endedAt || (startedAt === endedAt && (dismissedState === undefined || state === dismissedState)))) return true
    } catch { /* Ignore malformed cache entries. */ }
    this.dismissed.delete(key)
    return false
  }

  private release(record: AgentRecord) {
    if (record.terminalId && this.terminalOccupants.get(record.terminalId) === record.sessionKey) {
      this.terminalOccupants.delete(record.terminalId)
    }
    if (record.paneKey && this.paneOccupants.get(record.paneKey) === record.sessionKey) {
      this.paneOccupants.delete(record.paneKey)
    }
  }

  // A terminal handle or title alone is never enough to merge two histories.
  private adoptAnonymousTurn(key: string, workspaceId: string | null, terminalId: string | null,
    state: HostAgentListItem['state'], startedAt: number, observedAt: number,
    { paneKey, kind }: { paneKey?: string | null; kind?: string | null }): boolean {
    if (!workspaceId || !terminalId || !key.startsWith('session:') || !Number.isFinite(startedAt) || startedAt <= 0 ||
        this.sessions.has(key)) return false
    const oldKey = buildSessionKey({ workspaceId, terminalId })
    const old = this.sessions.get(oldKey)
    if (!old?.live || old.stale || old.paneReused || old.sessionId || old.rawState !== state ||
        old.workspaceId !== workspaceId || old.terminalId !== terminalId || old.lastObservedAt > observedAt ||
        this.terminalOccupants.get(terminalId) !== oldKey ||
        (old.paneKey && this.paneOccupants.get(old.paneKey) !== oldKey)) return false
    if (paneKey && old.paneKey && old.paneKey !== paneKey) return false
    if (kind && old.agentKind && old.agentKind !== kind) return false
    if (old.stateStartedAt !== startedAt) {
      // Events identify the pane. A unique agents.list row can instead
      // corroborate the provider. Do not infer continuity across a state change.
      const samePane = paneKey && old.paneKey === paneKey
      const sameKind = kind && old.agentKind === kind
      if (state !== 'working' || old.taskTitle || (!samePane && !sameKind) ||
          !old.stateStartedAt || old.stateStartedAt <= 0 || startedAt < old.stateStartedAt ||
          startedAt - old.stateStartedAt > STARTUP_SKEW_MS) return false
    }
    this.release(old)
    this.sessions.delete(oldKey)
    this.sessions.set(key, { ...old, sessionKey: key, sessionId: key.slice('session:'.length) })
    this.terminalOccupants.set(terminalId, key)
    if (old.paneKey) this.paneOccupants.set(old.paneKey, key)
    return true
  }

  needsMetadata(key: string): boolean {
    const a = this.sessions.get(key)
    return !!a?.live && !a.agentKind && !!a.sessionId && !!a.terminalId && !!a.workspaceId
  }

  // This lookup is advisory. Never use it to expire, move or change a turn.
  enrichAgents(workspaceId: string, rows: readonly HostAgentListItem[]) {
    let changed = false
    for (const row of rows) {
      if (!row.agent || !row.sessionId || !row.terminalId) continue
      const key = buildSessionKey(row)
      const a = this.sessions.get(key)
      if (!a || !this.needsMetadata(key) || a.stale || a.workspaceId !== workspaceId ||
          a.terminalId !== row.terminalId ||
          rows.some(r => r !== row && (r.sessionId === row.sessionId || r.terminalId === row.terminalId))) continue
      this.sessions.set(key, { ...a, agentKind: row.agent, title: a.title ?? row.title,
        taskTitle: a.taskTitle ?? row.task?.title ?? null })
      changed = true
    }
    return changed
  }

  applyEvent(event: RawAgentStatusEvent): EventApplyResult {
    const workspaceId = event.workspaceListId ?? event.workspaceId ?? null
    const sessionId =
      typeof event.sessionId === 'string' && event.sessionId.trim().length > 0
        ? event.sessionId.trim()
        : null
    const terminalId =
      typeof event.terminalId === 'string' && event.terminalId.trim().length > 0
        ? event.terminalId.trim()
        : null
    const paneKey =
      typeof event.paneKey === 'string' && event.paneKey.trim().length > 0
        ? event.paneKey.trim()
        : null

    const sessionKey = buildSessionKey({ sessionId, workspaceId, terminalId, paneKey })
    // A terminal still reporting active work cannot be promoted by a nested done report.
    const conflictingDone = event.mainAgent?.state === 'done' && event.state !== 'done'
    const effectiveState = conflictingDone ? event.state : event.mainAgent?.state ?? event.state
    const outcome = effectiveState === 'done' ? event.mainAgent?.outcome ?? null : null
    const stateStartedAt =
      !conflictingDone && typeof event.mainAgent?.stateStartedAt === 'number'
        ? event.mainAgent.stateStartedAt
        : event.receivedAt
    const outcomeStartedAt = outcome && sessionId && terminalId && workspaceId &&
      Number.isFinite(event.mainAgent?.stateStartedAt) && stateStartedAt > 0
      ? stateStartedAt : null
    const { activityState, turnEnded } = mapRawAgentState(effectiveState, outcome)
    if (this.dismissedTurn(sessionKey, workspaceId, stateStartedAt, effectiveState)) {
      return { applied: false, reason: 'duplicate', sessionKey, paneReusedSessionKey: null }
    }

    for (const owner of [paneKey && this.paneOccupants.get(paneKey),
      terminalId && this.terminalOccupants.get(terminalId)]) {
      if (!owner || owner === sessionKey) continue
      const current = this.sessions.get(owner)
      if (current && (current.lastObservedAt > event.receivedAt ||
          (current.stateStartedAt ?? 0) > stateStartedAt ||
          (current.sessionId && current.stateStartedAt === stateStartedAt))) {
        return { applied: false, reason: 'late-event', sessionKey, paneReusedSessionKey: null }
      }
    }
    const adopted = (event.mainAgent || effectiveState === 'working') &&
      this.adoptAnonymousTurn(sessionKey, workspaceId, terminalId, effectiveState, stateStartedAt,
        event.receivedAt, { paneKey })
    const existing = this.sessions.get(sessionKey)
    if (existing) {
      if (
        !adopted && existing.live && !existing.stale && !existing.paneReused &&
        existing.lastObservedAt === event.receivedAt &&
        existing.rawState === effectiveState &&
        existing.lastOutcome === outcome &&
        (existing.outcomeStartedAt ?? null) === outcomeStartedAt &&
        existing.workspaceId === workspaceId &&
        existing.stateStartedAt === stateStartedAt &&
        existing.terminalId === terminalId &&
        existing.paneKey === paneKey
      ) {
        return { applied: false, reason: 'duplicate', sessionKey, paneReusedSessionKey: null }
      }
      if (event.receivedAt < existing.lastObservedAt || supersededBy(existing, effectiveState, stateStartedAt)) {
        return { applied: false, reason: 'late-event', sessionKey, paneReusedSessionKey: null }
      }
    }

    if (existing && (existing.terminalId !== terminalId || (paneKey && existing.paneKey !== paneKey))) {
      this.release(existing)
    }
    let paneReusedSessionKey: string | null = null
    if (paneKey) {
      const priorKey = this.paneOccupants.get(paneKey)
      if (priorKey && priorKey !== sessionKey) {
        const prior = this.sessions.get(priorKey)
        if (prior) {
          this.sessions.set(priorKey, {
            ...prior,
            paneReused: true,
            live: false,
            stale: true,
            terminalId: prior.terminalId === terminalId ? null : prior.terminalId,
            activityState: prior.live ? 'unknown' : prior.activityState
          })
          paneReusedSessionKey = priorKey
        }
      }
      this.paneOccupants.set(paneKey, sessionKey)
    }

    if (terminalId) {
      const priorKey = this.terminalOccupants.get(terminalId)
      if (priorKey && priorKey !== sessionKey) {
        const prior = this.sessions.get(priorKey)
        if (prior) {
          this.sessions.set(priorKey, {
            ...prior,
            paneReused: true,
            live: false,
            stale: true,
            terminalId: null,
            activityState: prior.live ? 'unknown' : prior.activityState
          })
          paneReusedSessionKey = paneReusedSessionKey ?? priorKey
        }
      }
      this.terminalOccupants.set(terminalId, sessionKey)
    }

    const nextRecord: AgentRecord = {
      sessionKey,
      sessionId,
      workspaceId,
      terminalId,
      paneKey: paneKey ?? (existing?.terminalId === terminalId ? existing.paneKey : null),
      title: event.title ?? existing?.title ?? null,
      agentKind: existing?.agentKind ?? null,
      taskTitle: existing?.taskTitle ?? null,
      activityState,
      rawState: effectiveState,
      turnEnded,
      lastOutcome: outcome,
      outcomeStartedAt,
      stateStartedAt,
      lastObservedAt: event.receivedAt,
      live: true,
      stale: false,
      paneReused: false,
      detached: workspaceId === null
    }

    // A workspace summary is only a fallback until the first detailed observation.
    // Retire it after all late-event checks, just as a successful list read does.
    if (workspaceId) this.sessions.delete(`ws-status:${workspaceId}`)
    this.sessions.set(sessionKey, nextRecord)
    const activityChanged = !existing?.live || existing.stale || existing.activityState !== activityState ||
      existing.lastOutcome !== outcome || existing.terminalId !== terminalId || existing.workspaceId !== workspaceId
    return { applied: true, reason: 'applied', sessionKey, paneReusedSessionKey, activityChanged }
  }

  reconcileWorkspaceAgents(
    workspaceId: string,
    agents: readonly HostAgentListItem[],
    observedAt: number,
    complete: boolean
  ): void {
    // Drop synthetic workspace-status fallback whenever real agent rows arrive
    this.sessions.delete(`ws-status:${workspaceId}`)

    const seenKeys = new Set<string>()

    const updates = []
    // First release all movers. A terminal can be reused in this same list,
    // regardless of the order in which the host returned the occupants.
    for (const item of agents) {
      const sessionId = item.sessionId?.trim() || null
      const terminalId = item.terminalId?.trim() || null
      const sessionKey = buildSessionKey({ sessionId, workspaceId, terminalId })
      seenKeys.add(sessionKey)
      if (this.dismissedTurn(sessionKey, workspaceId, item.stateStartedAt, item.state)) continue
      if (complete && sessionId && terminalId && this.terminalOccupants.get(terminalId)?.startsWith('terminal:') &&
          !agents.some(other => other !== item &&
            (other.terminalId?.trim() === terminalId || other.sessionId?.trim() === sessionId))) {
        this.adoptAnonymousTurn(sessionKey, workspaceId, terminalId, item.state, item.stateStartedAt,
          observedAt, { kind: item.agent })
      }
      const existing = this.sessions.get(sessionKey)
      if (existing?.live && (existing.lastObservedAt > observedAt ||
          supersededBy(existing, item.state, item.stateStartedAt))) {
        if (existing.workspaceId === workspaceId && existing.terminalId === terminalId) {
          this.sessions.set(sessionKey, {
            ...existing, agentKind: existing.agentKind ?? item.agent,
            title: existing.title ?? item.title, taskTitle: existing.taskTitle ?? item.task?.title ?? null
          })
        }
        continue
      }
      const owner = terminalId && this.terminalOccupants.get(terminalId)
      if (owner && owner !== sessionKey && (this.sessions.get(owner)?.lastObservedAt ?? 0) > observedAt) continue
      if (existing && existing.terminalId !== terminalId) this.release(existing)
      updates.push({ item, sessionKey, sessionId, terminalId, existing })
    }

    for (const { item, sessionKey, sessionId, terminalId, existing } of updates) {
      // agents.list carries no result. It can corroborate a previously observed
      // event only while this exact done state still owns the terminal.
      // Keep an explicit unconfirmed guard after restart until a different turn is seen.
      const sameDone = existing && !existing.paneReused &&
        (existing.lastOutcome === 'unconfirmed' || (existing.live && !existing.stale)) &&
        existing.workspaceId === workspaceId && existing.sessionId === sessionId &&
        existing.terminalId === terminalId && existing.rawState === 'done' && item.state === 'done' &&
        item.stateStartedAt === existing.stateStartedAt
      const outcome = sameDone ? existing.lastOutcome : null
      const { activityState, turnEnded } = mapRawAgentState(item.state, outcome)
      if (terminalId) {
        const priorKey = this.terminalOccupants.get(terminalId)
        if (priorKey && priorKey !== sessionKey) {
          const prior = this.sessions.get(priorKey)
          if (prior) {
            this.sessions.set(priorKey, {
              ...prior,
              paneReused: true,
              live: false,
              stale: true,
              terminalId: null,
              activityState: 'unknown'
            })
          }
        }
        this.terminalOccupants.set(terminalId, sessionKey)
      }

      const observedFromAgent =
        typeof item.stateStartedAt === 'number' && item.stateStartedAt > 0
          ? item.stateStartedAt
          : observedAt

      this.sessions.set(sessionKey, {
        sessionKey,
        sessionId,
        workspaceId,
        terminalId,
        paneKey: existing?.terminalId === terminalId ? existing.paneKey : null,
        title: item.title ?? existing?.title ?? null,
        agentKind: item.agent ?? existing?.agentKind ?? null,
        taskTitle: item.task?.title ?? existing?.taskTitle ?? null,
        activityState,
        rawState: item.state,
        turnEnded,
        lastOutcome: outcome,
        outcomeStartedAt: sameDone ? existing.outcomeStartedAt : null,
        stateStartedAt: item.stateStartedAt,
        lastObservedAt: Math.max(observedFromAgent, existing?.lastObservedAt ?? 0),
        live: true,
        stale: false,
        paneReused: false,
        detached: false
      })
    }

    // Reconcile sessions previously tied to this workspace that disappeared from a complete snapshot
    for (const [key, record] of this.sessions.entries()) {
      if (record.workspaceId !== workspaceId) continue
      if (seenKeys.has(key) || (record.live && record.lastObservedAt > observedAt)) continue
      if (key.startsWith('ws-status:')) continue

      if (complete) {
        this.release(record)
        this.sessions.set(key, {
          ...record,
          live: false,
          stale: true,
          terminalId: null,
          activityState: 'unknown'
        })
      } else {
        this.sessions.set(key, {
          ...record,
          stale: true
        })
      }
    }
  }

  applyWorkspaceStatusFallback(
    workspaceId: string,
    status: HostWorkspaceStatus,
    observedAt: number
  ): void {
    const hasDetailedLiveAgents = Array.from(this.sessions.values()).some(
      (s) => s.workspaceId === workspaceId && !s.sessionKey.startsWith('ws-status:') && s.live
    )
    if (hasDetailedLiveAgents) return
    if (status.terminalCount === 0 && status.state === 'inactive') return

    const mapped = mapWorkspaceFallbackState(status.state)
    const key = `ws-status:${workspaceId}`
    this.sessions.set(key, {
      sessionKey: key,
      sessionId: null,
      workspaceId,
      terminalId: null,
      paneKey: null,
      title: null,
      agentKind: null,
      taskTitle: null,
      activityState: mapped.activityState,
      rawState: mapped.rawState,
      turnEnded: mapped.turnEnded,
      lastOutcome: null,
      stateStartedAt: status.lastActivityAt,
      lastObservedAt: status.lastActivityAt ?? observedAt,
      live: status.terminalCount > 0,
      stale: false,
      paneReused: false,
      detached: false
    })
  }

  markWorkspaceRemoved(workspaceId: string): void {
    for (const [key, record] of this.sessions.entries()) {
      if (record.workspaceId !== workspaceId) continue
      this.release(record)
      this.sessions.delete(key)
    }
  }

  markAllStale(): void {
    for (const [key, record] of this.sessions.entries()) {
      this.sessions.set(key, { ...record, stale: true })
    }
  }

  restoreFromCache(records: readonly AgentRecord[], dismissed: [string, string][] = []): void {
    this.sessions.clear()
    this.dismissed.clear()
    for (const [key, value] of dismissed.slice(-200)) this.dismissed.set(key, value)
    this.paneOccupants.clear()
    this.terminalOccupants.clear()
    for (const record of records) {
      this.sessions.set(record.sessionKey, {
        ...record,
        live: false,
        stale: true
      })
    }
  }

  getAll(): AgentRecord[] {
    return sortAgents(Array.from(this.sessions.values()))
  }

  // Older caches can contain both a superseded startup row and its identified
  // occupant, already several turns later. Hide only a corroborated placeholder
  // in the snapshot. Keep the raw cache and never copy history onto the occupant.
  getForSnapshot(): AgentRecord[] {
    const byPane = new Map<string, AgentRecord | null>()
    for (const row of this.sessions.values()) {
      if (!row.paneKey || !row.sessionId) continue
      // Multiple identified occupants mean actual reuse. Preserve all history.
      byPane.set(row.paneKey, byPane.has(row.paneKey) ? null : row)
    }
    return this.getAll().filter(old => {
      if (!old.paneReused || !old.stale || old.live || old.sessionId || old.terminalId ||
          !old.paneKey || !old.workspaceId || !old.agentKind || old.rawState !== 'working' ||
          old.taskTitle || old.turnEnded || old.lastOutcome) return true
      const current = byPane.get(old.paneKey)
      if (!current?.live || current.stale || current.paneReused || !current.terminalId ||
          current.workspaceId !== old.workspaceId || current.agentKind !== old.agentKind ||
          current.lastObservedAt < old.lastObservedAt) return true
      return old.sessionKey !== buildSessionKey({ workspaceId: current.workspaceId, terminalId: current.terminalId })
    })
  }

  getForWorkspace(workspaceId: string): AgentRecord[] {
    const matching: AgentRecord[] = []
    for (const record of this.sessions.values()) {
      if (record.workspaceId === workspaceId) matching.push(record)
    }
    return sortAgents(matching)
  }

  getDetached(): AgentRecord[] {
    const detached: AgentRecord[] = []
    for (const record of this.sessions.values()) {
      if (record.detached || record.workspaceId === null) detached.push(record)
    }
    return sortAgents(detached)
  }
}

export function sortAgents(agents: readonly AgentRecord[]): AgentRecord[] {
  return [...agents].sort((a, b) => {
    const liveDiff = Number(b.live) - Number(a.live)
    if (liveDiff !== 0) return liveDiff
    const prioDiff = activityPriority(b.activityState) - activityPriority(a.activityState)
    if (prioDiff !== 0) return prioDiff
    const timeDiff = b.lastObservedAt - a.lastObservedAt
    if (timeDiff !== 0) return timeDiff
    return a.sessionKey.localeCompare(b.sessionKey)
  })
}

export function summarizeIssueActivity(
  agents: readonly AgentRecord[],
  fallbackObservedAt: number
): {
  counts: ActivityCounts
  primaryActivity: ActivityState
  needsAttention: boolean
  hasConcurrentWork: boolean
  nextAction: NextActionKind
  lastObservedAt: number
} {
  const counts: ActivityCounts = {
    blocked: 0,
    waiting: 0,
    working: 0,
    idle: 0,
    unknown: 0
  }

  let lastObservedAt = fallbackObservedAt
  for (const agent of agents) {
    counts[agent.activityState] += 1
    if (agent.lastObservedAt > lastObservedAt) {
      lastObservedAt = agent.lastObservedAt
    }
  }

  let primaryActivity: ActivityState = 'idle'
  if (counts.blocked > 0) primaryActivity = 'blocked'
  else if (counts.waiting > 0) primaryActivity = 'waiting'
  else if (counts.working > 0) primaryActivity = 'working'
  else if (counts.unknown > 0) primaryActivity = 'unknown'
  else primaryActivity = 'idle'

  const needsAttention = counts.blocked > 0 || counts.waiting > 0
  const hasConcurrentWork = needsAttention && counts.working > 0

  const hasTurnEnded = agents.some((a) => a.turnEnded)
  let nextAction: NextActionKind
  switch (primaryActivity) {
    case 'blocked':
      nextAction = 'jump-blocked'
      break
    case 'waiting':
      nextAction = 'jump-waiting'
      break
    case 'working':
      nextAction = 'monitor-working'
      break
    case 'unknown':
      nextAction = 'inspect-unknown'
      break
    default:
      nextAction = agents.length === 0 || !hasTurnEnded ? 'inspect-empty' : 'review-idle'
      break
  }

  return {
    counts,
    primaryActivity,
    needsAttention,
    hasConcurrentWork,
    nextAction,
    lastObservedAt
  }
}
