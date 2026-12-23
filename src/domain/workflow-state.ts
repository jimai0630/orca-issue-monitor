// Derives current workflow stage, review rounds, pending pauses, active vs superseded runs,
// and stage history from normalized WorkflowEventV1 records (Issue #8).

import type {
  AgentRecord,
  IssueWorkflowProgress,
  WorkflowPauseKind,
  WorkflowPendingPause,
  WorkflowRunSummary,
  WorkflowStageHistoryEntry
} from '../protocol'
import {
  compareEventsWithinRun,
  normalizeAndOrderWorkflowEvents,
  type WorkflowEventV1
} from './workflow-events'

function selectActiveAndSupersededRuns(events: readonly WorkflowEventV1[]): {
  activeRunId: string
  activeEvents: WorkflowEventV1[]
  supersededRuns: WorkflowRunSummary[]
  supersededEvents: WorkflowEventV1[]
} | null {
  if (events.length === 0) return null

  const byRun = new Map<string, WorkflowEventV1[]>()
  for (const ev of events) {
    const list = byRun.get(ev.run.id) ?? []
    list.push(ev)
    byRun.set(ev.run.id, list)
  }

  for (const list of byRun.values()) {
    list.sort(compareEventsWithinRun)
  }

  // Track explicit supersession edges: targetRunId -> supersedingRunId
  const supersededBy = new Map<string, string>()
  for (const [runId, list] of byRun.entries()) {
    for (const ev of list) {
      if (ev.run.supersedesRunId && ev.run.supersedesRunId !== runId) {
        supersededBy.set(ev.run.supersedesRunId, runId)
      }
    }
  }

  interface RunMeta {
    runId: string
    label: string | null
    events: WorkflowEventV1[]
    latest: WorkflowEventV1
    retired: boolean
    explicitlySuperseded: boolean
  }

  const metas: RunMeta[] = []
  for (const [runId, list] of byRun.entries()) {
    const latest = list[list.length - 1]
    const retired =
      list.some((e) => e.run.retired || e.outcome.status === 'retired' || e.outcome.status === 'superseded')
    const label = [...list].reverse().find((e) => e.run.label)?.run.label ?? null
    metas.push({
      runId,
      label,
      events: list,
      latest,
      retired,
      explicitlySuperseded: supersededBy.has(runId)
    })
  }

  // Pick the most recent valid (non-retired, non-superseded) run; fall back to latest run if all retired
  const rankRuns = (a: RunMeta, b: RunMeta): number => {
    const aValid = !a.retired && !a.explicitlySuperseded
    const bValid = !b.retired && !b.explicitlySuperseded
    if (aValid !== bValid) return Number(bValid) - Number(aValid)
    if (b.latest.observedAt !== a.latest.observedAt) {
      return b.latest.observedAt - a.latest.observedAt
    }
    return b.runId.localeCompare(a.runId)
  }

  metas.sort(rankRuns)
  const active = metas[0]
  const supersededMetas = metas.slice(1)

  const supersededRuns: WorkflowRunSummary[] = supersededMetas.map((meta) => ({
    runId: meta.runId,
    label: meta.label,
    superseded: true,
    retired: meta.retired,
    supersededByRunId: supersededBy.get(meta.runId) ?? active.runId,
    latestStage: meta.latest.stage,
    latestRevision: meta.latest.revision,
    latestObservedAt: meta.latest.observedAt,
    eventCount: meta.events.length
  }))

  const supersededEvents: WorkflowEventV1[] = supersededMetas
    .flatMap((m) => m.events)
    .sort((a, b) => b.observedAt - a.observedAt || b.sequence - a.sequence)

  return {
    activeRunId: active.runId,
    activeEvents: active.events,
    supersededRuns,
    supersededEvents
  }
}

function toHistoryEntry(ev: WorkflowEventV1, superseded: boolean): WorkflowStageHistoryEntry {
  return {
    eventId: ev.eventId,
    runId: ev.run.id,
    sequence: ev.sequence,
    stage: ev.stage,
    revision: ev.revision,
    observedAt: ev.observedAt,
    summary: ev.summary,
    outcomeStatus: ev.outcome.status,
    actorName: ev.actor.name,
    actorKind: ev.actor.kind,
    candidateId: ev.candidate?.id ?? null,
    superseded
  }
}

function resolveConversationTarget(
  latest: WorkflowEventV1,
  activeEvents: readonly WorkflowEventV1[]
): WorkflowPendingPause['conversationTarget'] {
  // Prefer latest event's actor hints; fall back to most recent active event with a workspace/session hint
  const candidates = [latest, ...[...activeEvents].reverse()]
  for (const ev of candidates) {
    if (ev.actor.workspaceId || ev.actor.sessionId || ev.actor.terminalId) {
      return {
        workspaceId: ev.actor.workspaceId,
        terminalId: ev.actor.terminalId,
        sessionId: ev.actor.sessionId,
        actorName: ev.actor.name
      }
    }
  }
  return null
}

function derivePendingPause(
  latest: WorkflowEventV1,
  activeEvents: readonly WorkflowEventV1[],
  liveAgents: readonly AgentRecord[]
): WorkflowPendingPause | null {
  const target = resolveConversationTarget(latest, activeEvents)

  // 1. Uncertain or interrupted handoff
  if (
    latest.action.kind === 'handoff' ||
    latest.outcome.status === 'handoff-interrupted'
  ) {
    return {
      kind: 'uncertain-handoff',
      label: latest.action.label,
      detail: latest.action.detail ?? (latest.summary || null),
      decisionScope: null,
      handoffState:
        latest.action.handoffState ??
        (latest.outcome.status === 'handoff-interrupted' ? 'interrupted' : 'uncertain'),
      revision: latest.revision,
      blockers: [...latest.outcome.blockers],
      conversationTarget: target
    }
  }

  // 2. Explicit requested decision (plan-decision, review-decision, or action.kind === 'decision')
  if (
    latest.action.kind === 'decision' ||
    latest.outcome.status === 'waiting-decision' ||
    ((latest.stage === 'plan-decision' || latest.stage === 'review-decision') &&
      latest.outcome.status !== 'ready')
  ) {
    const inferredScope =
      latest.action.decisionScope ??
      (latest.stage === 'plan-decision'
        ? 'plan'
        : latest.stage === 'review-decision'
          ? 'review'
          : 'other')
    return {
      kind: 'decision',
      label: latest.action.label,
      detail: latest.action.detail ?? (latest.summary || null),
      decisionScope: inferredScope,
      handoffState: null,
      revision: latest.revision,
      blockers: [...latest.outcome.blockers],
      conversationTarget: target
    }
  }

  // 3. Workflow blockage (review returned for fixes, explicit blockage, failed outcome, or open blockers)
  if (
    latest.action.kind === 'blockage' ||
    latest.outcome.status === 'blocked' ||
    latest.outcome.status === 'changes-requested' ||
    latest.outcome.status === 'failed' ||
    latest.outcome.blockers.length > 0
  ) {
    return {
      kind: 'workflow-blockage',
      label: latest.action.label,
      detail: latest.action.detail ?? (latest.summary || null),
      decisionScope: null,
      handoffState: null,
      revision: latest.revision,
      blockers: [...latest.outcome.blockers],
      conversationTarget: target
    }
  }

  // 4. Agent prompt (explicitly reported by workflow or observed from live waiting/blocked agent)
  if (latest.action.kind === 'prompt') {
    return {
      kind: 'agent-prompt',
      label: latest.action.label,
      detail: latest.action.detail ?? (latest.summary || null),
      decisionScope: null,
      handoffState: null,
      revision: latest.revision,
      blockers: [],
      conversationTarget: target
    }
  }

  const waitingAgent = liveAgents.find(
    (a) => a.live && (a.activityState === 'blocked' || a.activityState === 'waiting')
  )
  if (waitingAgent) {
    return {
      kind: 'agent-prompt',
      label: waitingAgent.title ?? waitingAgent.agentKind ?? null,
      detail: null,
      decisionScope: null,
      handoffState: null,
      revision: latest.revision,
      blockers: [],
      conversationTarget: {
        workspaceId: waitingAgent.workspaceId,
        terminalId: waitingAgent.terminalId,
        sessionId: waitingAgent.sessionId,
        actorName: waitingAgent.title ?? waitingAgent.agentKind
      }
    }
  }

  return null
}

export function pauseNeedsAttention(pause: WorkflowPendingPause | null): boolean {
  if (!pause) return false
  const attentionKinds: readonly WorkflowPauseKind[] = [
    'decision',
    'agent-prompt',
    'workflow-blockage',
    'uncertain-handoff'
  ]
  return attentionKinds.includes(pause.kind)
}

/**
 * Derives IssueWorkflowProgress for a single canonical issue from all workflow events for that issue.
 */
export function deriveIssueWorkflowProgress(
  issueEvents: readonly WorkflowEventV1[],
  liveAgents: readonly AgentRecord[],
  feedStale: boolean
): IssueWorkflowProgress | null {
  const ordered = normalizeAndOrderWorkflowEvents(issueEvents)
  const selected = selectActiveAndSupersededRuns(ordered)
  if (!selected) return null

  const { activeRunId, activeEvents, supersededRuns, supersededEvents } = selected
  const latest = activeEvents[activeEvents.length - 1]
  const activeRunLabel =
    [...activeEvents].reverse().find((e) => e.run.label)?.run.label ?? null
  const activeRunRetired = activeEvents.some(
    (e) => e.run.retired || e.outcome.status === 'retired' || e.outcome.status === 'superseded'
  )

  // Count distinct revisions that entered review or rework in the active run
  const reviewRevisions = new Set<number>()
  for (const ev of activeEvents) {
    if (
      ev.stage === 'review' ||
      ev.stage === 'review-decision' ||
      ev.stage === 'rework' ||
      ev.outcome.independentReview !== null
    ) {
      reviewRevisions.add(ev.revision)
    }
  }

  const lastMeaningfulUpdate =
    [...activeEvents].reverse().find((e) => e.summary.trim().length > 0)?.summary ?? null

  // Latest candidate reported for the current revision (never inherit an older revision's candidate)
  const currentRevCandidate =
    [...activeEvents]
      .reverse()
      .find((e) => e.revision === latest.revision && e.candidate !== null)?.candidate ?? null

  const pause = derivePendingPause(latest, activeEvents, liveAgents)

  return {
    activeRunId,
    activeRunLabel,
    activeRunRetired,
    stage: latest.stage,
    revision: latest.revision,
    reviewRounds: reviewRevisions.size,
    lastMeaningfulUpdate,
    lastObservedAt: latest.observedAt,
    outcomeStatus: latest.outcome.status,
    pause,
    candidate: currentRevCandidate,
    activeEvents: activeEvents.map((e) => toHistoryEntry(e, false)),
    supersededRuns,
    supersededEvents: supersededEvents.map((e) => toHistoryEntry(e, true)),
    stale: feedStale
  }
}
