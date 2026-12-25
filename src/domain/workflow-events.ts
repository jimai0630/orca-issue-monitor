// Versioned, opt-in workflow event schema (v1), parser, sanitizer, redaction, and deterministic ordering.
// All text fields are treated strictly as display data. Supplied commands are never executed or retained.

import { formatCanonicalIssueKey, parseGitHubUrl } from './identity'

export const WORKFLOW_SCHEMA_VERSION = 1 as const

export const WORKFLOW_LIMITS = {
  MAX_EVENT_BYTES: 16 * 1024,
  MAX_FEED_BYTES: 2 * 1024 * 1024,
  MAX_EVENTS_PER_FEED: 2_000,
  MAX_SUMMARY_LENGTH: 280,
  MAX_DETAIL_LENGTH: 280,
  MAX_LABEL_LENGTH: 120,
  MAX_ID_LENGTH: 128,
  MAX_WORKSPACE_ID_LENGTH: 256,
  MAX_PATH_LENGTH: 300,
  MAX_TITLE_LENGTH: 200,
  MAX_BLOCKERS: 10,
  MAX_CHECKS: 20
} as const

export const WORKFLOW_STAGES = [
  'analysis',
  'plan-decision',
  'development',
  'review-decision',
  'review',
  'rework',
  'finalization'
] as const

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number]

export const WORKFLOW_ACTOR_KINDS = [
  'agent',
  'reviewer',
  'workflow',
  'human',
  'unknown'
] as const

export type WorkflowActorKind = (typeof WORKFLOW_ACTOR_KINDS)[number]

export const WORKFLOW_ACTION_KINDS = [
  'none',
  'decision',
  'prompt',
  'blockage',
  'handoff'
] as const

export type WorkflowActionKind = (typeof WORKFLOW_ACTION_KINDS)[number]

export type WorkflowDecisionScope = 'plan' | 'review' | 'release' | 'other'
export type WorkflowHandoffState = 'pending' | 'interrupted' | 'uncertain'

export const WORKFLOW_OUTCOME_STATUSES = [
  'in-progress',
  'waiting-decision',
  'blocked',
  'ready',
  'changes-requested',
  'conditional',
  'failed',
  'superseded',
  'retired',
  'handoff-interrupted'
] as const

export type WorkflowOutcomeStatus = (typeof WORKFLOW_OUTCOME_STATUSES)[number]

export type WorkflowReviewVerdict =
  | 'passed'
  | 'failed'
  | 'conditional'
  | 'pending'
  | 'not-started'

export type WorkflowCheckStatus =
  | 'passed'
  | 'failed'
  | 'pending'
  | 'unverified'
  | 'skipped'

export interface WorkflowCheckRecord {
  name: string
  status: WorkflowCheckStatus
}

export interface WorkflowIssueIdentity {
  canonicalKey: string
  provider: 'github'
  host: string
  owner: string
  repo: string
  repoFullName: string
  number: number
  title: string | null
  url: string
}

export interface WorkflowRunRef {
  id: string
  supersedesRunId: string | null
  retired: boolean
  label: string | null
}

export interface WorkflowCandidateRef {
  id: string
  commitSha: string | null
  branch: string | null
  worktreePath: string | null
  worktreeDirty: boolean
  existingPrNumber: number | null
}

export interface WorkflowActorRef {
  kind: WorkflowActorKind
  name: string | null
  role: string | null
  workspaceId: string | null
  terminalId: string | null
  sessionId: string | null
}

export interface WorkflowActionRef {
  kind: WorkflowActionKind
  label: string | null
  detail: string | null
  decisionScope: WorkflowDecisionScope | null
  handoffState: WorkflowHandoffState | null
}

export interface WorkflowOutcomeRef {
  status: WorkflowOutcomeStatus
  independentReview: WorkflowReviewVerdict | null
  finalizationPassed: boolean | null
  blockers: string[]
  checks: WorkflowCheckRecord[]
}

export interface WorkflowEventV1 {
  schemaVersion: 1
  eventId: string
  issue: WorkflowIssueIdentity
  run: WorkflowRunRef
  sequence: number
  stage: WorkflowStage
  revision: number
  candidate: WorkflowCandidateRef | null
  actor: WorkflowActorRef
  observedAt: number
  summary: string
  action: WorkflowActionRef
  outcome: WorkflowOutcomeRef
}

export type WorkflowParseResult =
  | { ok: true; event: WorkflowEventV1; strippedCommandFields: boolean }
  | { ok: false; reason: 'unsupported-version'; detectedVersion: string | number }
  | { ok: false; reason: 'oversized'; bytes: number }
  | { ok: false; reason: 'invalid'; detail: string }

const STAGE_SET = new Set<string>(WORKFLOW_STAGES)
const ACTOR_KIND_SET = new Set<string>(WORKFLOW_ACTOR_KINDS)
const ACTION_KIND_SET = new Set<string>(WORKFLOW_ACTION_KINDS)
const OUTCOME_STATUS_SET = new Set<string>(WORKFLOW_OUTCOME_STATUSES)
const REVIEW_VERDICT_SET = new Set<string>([
  'passed',
  'failed',
  'conditional',
  'pending',
  'not-started'
])
const CHECK_STATUS_SET = new Set<string>([
  'passed',
  'failed',
  'pending',
  'unverified',
  'skipped'
])
const DECISION_SCOPE_SET = new Set<string>(['plan', 'review', 'release', 'other'])
const HANDOFF_STATE_SET = new Set<string>(['pending', 'interrupted', 'uncertain'])

// Forbidden executable keys that are always ignored/dropped on ingest
const FORBIDDEN_COMMAND_KEYS = new Set([
  'command',
  'commands',
  'exec',
  'shell',
  'script',
  'argv',
  'cmd'
])

// ANSI escape sequences (CSI and OSC)
const ANSI_ESCAPE_RE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\))/g
// ASCII control chars except normal space
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F]+/g

// Common secret/credential patterns redacted before display or caching
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]+PRIVATE KEY-----|$)/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  /(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi
]

/**
 * Redacts secrets, strips terminal escape codes/control characters, collapses whitespace,
 * and caps length. Output is strictly inert display text.
 */
export function redactDisplayText(raw: string, maxLength: number): string {
  let text = raw.replace(ANSI_ESCAPE_RE, ' ').replace(CONTROL_CHARS_RE, ' ')

  for (const pattern of SECRET_PATTERNS) {
    if (pattern.source.startsWith('(https?:\\/\\/)')) {
      text = text.replace(pattern, '$1[REDACTED]@')
    } else if (pattern.source.includes('(Bearer')) {
      text = text.replace(pattern, '$1[REDACTED]')
    } else {
      text = text.replace(pattern, '[REDACTED]')
    }
  }

  text = text.replace(/\s+/g, ' ').trim()
  if (text.length <= maxLength) return text
  if (maxLength <= 1) return text.slice(0, maxLength)
  return `${text.slice(0, maxLength - 1).trimEnd()}…`
}

function sanitizeOptionalText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const cleaned = redactDisplayText(value, maxLength)
  return cleaned.length > 0 ? cleaned : null
}

function sanitizeIdentifier(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.replace(ANSI_ESCAPE_RE, '').replace(CONTROL_CHARS_RE, '').trim()
  if (cleaned.length === 0 || cleaned.length > maxLength) return null
  return cleaned
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value > 0) return Math.trunc(value)
    return null
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) {
    return value
  }
  return null
}

function parseNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasForbiddenCommandKey(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_COMMAND_KEYS.has(key.toLowerCase())) {
      return true
    }
  }
  return false
}

function parseIssueIdentity(raw: unknown): WorkflowIssueIdentity | null {
  if (!isRecord(raw)) return null

  const title = sanitizeOptionalText(raw.title, WORKFLOW_LIMITS.MAX_TITLE_LENGTH)

  // Support explicit URL parsing when provided
  if (typeof raw.url === 'string') {
    const parsed = parseGitHubUrl(raw.url)
    if (parsed && parsed.kind === 'issue') {
      return {
        canonicalKey: parsed.ref.canonicalKey,
        provider: 'github',
        host: parsed.ref.host,
        owner: parsed.ref.owner,
        repo: parsed.ref.repo,
        repoFullName: parsed.ref.repoFullName,
        number: parsed.ref.number,
        title,
        url: parsed.ref.url ?? `https://${parsed.ref.host}/${parsed.ref.repoFullName}/issues/${parsed.ref.number}`
      }
    }
  }

  const provider =
    typeof raw.provider === 'string' ? raw.provider.trim().toLowerCase() : 'github'
  if (provider !== 'github') return null

  const host = sanitizeIdentifier(raw.host ?? 'github.com', 128)?.toLowerCase()
  const owner = sanitizeIdentifier(raw.owner, 100)
  const repo = sanitizeIdentifier(raw.repo, 100)?.replace(/\.git$/i, '') ?? null
  const number = parsePositiveInt(raw.number)

  if (!host || !owner || !repo || !number) return null
  if (owner.includes('/') || repo.includes('/') || host.includes('/')) return null

  const repoFullName = `${owner}/${repo}`
  return {
    canonicalKey: formatCanonicalIssueKey(host, owner, repo, number),
    provider: 'github',
    host,
    owner,
    repo,
    repoFullName,
    number,
    title,
    url: `https://${host}/${owner}/${repo}/issues/${number}`
  }
}

function parseCandidate(raw: unknown): WorkflowCandidateRef | null {
  if (!isRecord(raw)) return null
  const id = sanitizeIdentifier(raw.id, WORKFLOW_LIMITS.MAX_ID_LENGTH)
  if (!id) return null

  const commitSha = sanitizeIdentifier(raw.commitSha, 64)
  const branch = sanitizeOptionalText(raw.branch, 160)?.replace(/^refs\/heads\//, '') ?? null
  const worktreePath = sanitizeOptionalText(raw.worktreePath, WORKFLOW_LIMITS.MAX_PATH_LENGTH)
  const worktreeDirty = raw.worktreeDirty === true
  const existingPrNumber = parsePositiveInt(raw.existingPrNumber)

  return {
    id,
    commitSha,
    branch,
    worktreePath,
    worktreeDirty,
    existingPrNumber
  }
}

function parseActor(raw: unknown): WorkflowActorRef {
  if (!isRecord(raw)) {
    return {
      kind: 'unknown',
      name: null,
      role: null,
      workspaceId: null,
      terminalId: null,
      sessionId: null
    }
  }

  const rawKind = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : 'unknown'
  const kind: WorkflowActorKind = ACTOR_KIND_SET.has(rawKind)
    ? (rawKind as WorkflowActorKind)
    : 'unknown'

  return {
    kind,
    name: sanitizeOptionalText(raw.name, WORKFLOW_LIMITS.MAX_LABEL_LENGTH),
    role: sanitizeOptionalText(raw.role, 80),
    workspaceId: sanitizeIdentifier(raw.workspaceId, WORKFLOW_LIMITS.MAX_WORKSPACE_ID_LENGTH),
    terminalId: sanitizeIdentifier(raw.terminalId, WORKFLOW_LIMITS.MAX_ID_LENGTH),
    sessionId: sanitizeIdentifier(raw.sessionId, WORKFLOW_LIMITS.MAX_ID_LENGTH)
  }
}

function parseAction(raw: unknown): { action: WorkflowActionRef; strippedCommand: boolean } {
  if (!isRecord(raw)) {
    return {
      action: {
        kind: 'none',
        label: null,
        detail: null,
        decisionScope: null,
        handoffState: null
      },
      strippedCommand: false
    }
  }

  const strippedCommand = hasForbiddenCommandKey(raw)
  const rawKind = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : 'none'
  const kind: WorkflowActionKind = ACTION_KIND_SET.has(rawKind)
    ? (rawKind as WorkflowActionKind)
    : 'none'

  const rawScope =
    typeof raw.decisionScope === 'string' ? raw.decisionScope.trim().toLowerCase() : null
  const decisionScope =
    rawScope && DECISION_SCOPE_SET.has(rawScope) ? (rawScope as WorkflowDecisionScope) : null

  const rawHandoff =
    typeof raw.handoffState === 'string' ? raw.handoffState.trim().toLowerCase() : null
  const handoffState =
    rawHandoff && HANDOFF_STATE_SET.has(rawHandoff) ? (rawHandoff as WorkflowHandoffState) : null

  return {
    action: {
      kind,
      label: sanitizeOptionalText(raw.label, WORKFLOW_LIMITS.MAX_LABEL_LENGTH),
      detail: sanitizeOptionalText(raw.detail, WORKFLOW_LIMITS.MAX_DETAIL_LENGTH),
      decisionScope,
      handoffState
    },
    strippedCommand
  }
}

function parseOutcome(raw: unknown): WorkflowOutcomeRef {
  if (!isRecord(raw)) {
    return {
      status: 'in-progress',
      independentReview: null,
      finalizationPassed: null,
      blockers: [],
      checks: []
    }
  }

  const rawStatus =
    typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : 'in-progress'
  const status: WorkflowOutcomeStatus = OUTCOME_STATUS_SET.has(rawStatus)
    ? (rawStatus as WorkflowOutcomeStatus)
    : 'in-progress'

  const rawReview =
    typeof raw.independentReview === 'string'
      ? raw.independentReview.trim().toLowerCase()
      : null
  const independentReview =
    rawReview && REVIEW_VERDICT_SET.has(rawReview)
      ? (rawReview as WorkflowReviewVerdict)
      : null

  const finalizationPassed =
    typeof raw.finalizationPassed === 'boolean' ? raw.finalizationPassed : null

  const blockers: string[] = []
  if (Array.isArray(raw.blockers)) {
    for (const item of raw.blockers) {
      if (blockers.length >= WORKFLOW_LIMITS.MAX_BLOCKERS) break
      const cleaned = sanitizeOptionalText(item, WORKFLOW_LIMITS.MAX_LABEL_LENGTH)
      if (cleaned) blockers.push(cleaned)
    }
  }

  const checks: WorkflowCheckRecord[] = []
  if (Array.isArray(raw.checks)) {
    for (const item of raw.checks) {
      if (checks.length >= WORKFLOW_LIMITS.MAX_CHECKS) break
      if (!isRecord(item)) continue
      const name = sanitizeOptionalText(item.name, 80)
      const checkStatus =
        typeof item.status === 'string' ? item.status.trim().toLowerCase() : ''
      if (!name || !CHECK_STATUS_SET.has(checkStatus)) continue
      checks.push({
        name,
        status: checkStatus as WorkflowCheckStatus
      })
    }
  }

  return {
    status,
    independentReview,
    finalizationPassed,
    blockers,
    checks
  }
}

/**
 * Validates, redacts, and normalizes an untrusted workflow event object.
 * Strictly enforces schemaVersion, size limits, required fields, and display-only safety.
 */
export function parseWorkflowEvent(raw: unknown, rawByteLength?: number): WorkflowParseResult {
  if (typeof rawByteLength === 'number' && rawByteLength > WORKFLOW_LIMITS.MAX_EVENT_BYTES) {
    return { ok: false, reason: 'oversized', bytes: rawByteLength }
  }

  if (!isRecord(raw)) {
    return { ok: false, reason: 'invalid', detail: 'event-not-object' }
  }

  // Fallback size check when rawByteLength is omitted
  if (rawByteLength === undefined) {
    try {
      const serializedBytes = new TextEncoder().encode(JSON.stringify(raw)).byteLength
      if (serializedBytes > WORKFLOW_LIMITS.MAX_EVENT_BYTES) {
        return { ok: false, reason: 'oversized', bytes: serializedBytes }
      }
    } catch {
      return { ok: false, reason: 'invalid', detail: 'unserializable-event' }
    }
  }

  const version = raw.schemaVersion
  if (version !== WORKFLOW_SCHEMA_VERSION) {
    if (typeof version === 'number' || typeof version === 'string') {
      return { ok: false, reason: 'unsupported-version', detectedVersion: version }
    }
    return { ok: false, reason: 'invalid', detail: 'missing-schema-version' }
  }

  const issue = parseIssueIdentity(raw.issue)
  if (!issue) {
    return { ok: false, reason: 'invalid', detail: 'invalid-issue-identity' }
  }

  if (!isRecord(raw.run)) {
    return { ok: false, reason: 'invalid', detail: 'missing-run' }
  }
  const runId = sanitizeIdentifier(raw.run.id, WORKFLOW_LIMITS.MAX_ID_LENGTH)
  if (!runId) {
    return { ok: false, reason: 'invalid', detail: 'invalid-run-id' }
  }
  const run: WorkflowRunRef = {
    id: runId,
    supersedesRunId: sanitizeIdentifier(raw.run.supersedesRunId, WORKFLOW_LIMITS.MAX_ID_LENGTH),
    retired: raw.run.retired === true,
    label: sanitizeOptionalText(raw.run.label, WORKFLOW_LIMITS.MAX_LABEL_LENGTH)
  }

  const sequence = parseNonNegativeInt(raw.sequence)
  if (sequence === null) {
    return { ok: false, reason: 'invalid', detail: 'invalid-sequence' }
  }

  const rawStage = typeof raw.stage === 'string' ? raw.stage.trim().toLowerCase() : ''
  if (!STAGE_SET.has(rawStage)) {
    return { ok: false, reason: 'invalid', detail: 'invalid-stage' }
  }
  const stage = rawStage as WorkflowStage

  const revision = parsePositiveInt(raw.revision)
  if (revision === null) {
    return { ok: false, reason: 'invalid', detail: 'invalid-revision' }
  }

  const observedAt = parseTimestamp(raw.observedAt)
  if (observedAt === null) {
    return { ok: false, reason: 'invalid', detail: 'invalid-observed-at' }
  }

  const eventId =
    sanitizeIdentifier(raw.eventId, WORKFLOW_LIMITS.MAX_ID_LENGTH) ??
    `${issue.canonicalKey}::${run.id}::${sequence}`

  const summary =
    typeof raw.summary === 'string'
      ? redactDisplayText(raw.summary, WORKFLOW_LIMITS.MAX_SUMMARY_LENGTH)
      : ''

  const { action, strippedCommand: actionHadCommand } = parseAction(raw.action)
  const strippedCommandFields = hasForbiddenCommandKey(raw) || actionHadCommand

  return {
    ok: true,
    event: {
      schemaVersion: 1,
      eventId,
      issue,
      run,
      sequence,
      stage,
      revision,
      candidate: parseCandidate(raw.candidate),
      actor: parseActor(raw.actor),
      observedAt,
      summary,
      action,
      outcome: parseOutcome(raw.outcome)
    },
    strippedCommandFields
  }
}

/**
 * Deterministic ordering within a single run:
 * sequence ascending, then observedAt, revision, and eventId.
 */
export function compareEventsWithinRun(a: WorkflowEventV1, b: WorkflowEventV1): number {
  if (a.sequence !== b.sequence) return a.sequence - b.sequence
  if (a.observedAt !== b.observedAt) return a.observedAt - b.observedAt
  if (a.revision !== b.revision) return a.revision - b.revision
  return a.eventId.localeCompare(b.eventId)
}

/**
 * Deduplicates by (canonicalKey, run.id, sequence) keeping the most recently observed
 * copy, and returns events in deterministic order.
 */
export function normalizeAndOrderWorkflowEvents(
  events: readonly WorkflowEventV1[]
): WorkflowEventV1[] {
  const deduped = new Map<string, WorkflowEventV1>()
  for (const ev of events) {
    const key = `${ev.issue.canonicalKey}::${ev.run.id}::${ev.sequence}`
    const existing = deduped.get(key)
    if (!existing || ev.observedAt >= existing.observedAt) {
      deduped.set(key, ev)
    }
  }

  return Array.from(deduped.values()).sort((a, b) => {
    const issueDiff = a.issue.canonicalKey.localeCompare(b.issue.canonicalKey)
    if (issueDiff !== 0) return issueDiff
    if (a.run.id === b.run.id) return compareEventsWithinRun(a, b)
    if (a.observedAt !== b.observedAt) return a.observedAt - b.observedAt
    return a.run.id.localeCompare(b.run.id)
  })
}
