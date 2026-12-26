// Shared panel <-> worker protocol and domain types for Orca Issue Monitor.
// Every type sent across plugin.request / orca.panels.post is plain JSON.

import type { AgentArtwork } from './domain/agent-artwork'
import type {
  WorkflowActorKind,
  WorkflowCandidateRef,
  WorkflowDecisionScope,
  WorkflowHandoffState,
  WorkflowOutcomeStatus,
  WorkflowStage
} from './domain/workflow-events'

export type {
  WorkflowActorKind,
  WorkflowCandidateRef,
  WorkflowDecisionScope,
  WorkflowHandoffState,
  WorkflowOutcomeStatus,
  WorkflowStage
}

export type ActivityState = 'blocked' | 'waiting' | 'working' | 'idle' | 'unknown'

export type WorkflowStageKind = 'local-preview' | WorkflowStage

export type WorkflowPauseKind =
  | 'none'
  | 'decision'
  | 'agent-prompt'
  | 'workflow-blockage'
  | 'uncertain-handoff'

export type NextActionKind =
  | 'jump-decision'
  | 'jump-handoff'
  | 'jump-blockage'
  | 'jump-blocked'
  | 'jump-waiting'
  | 'monitor-working'
  | 'inspect-unknown'
  | 'review-idle'
  | 'inspect-empty'

export interface WorkflowConversationTarget {
  workspaceId: string | null
  terminalId: string | null
  sessionId: string | null
  actorName: string | null
}

export interface WorkflowPendingPause {
  kind: Exclude<WorkflowPauseKind, 'none'>
  label: string | null
  detail: string | null
  decisionScope: WorkflowDecisionScope | null
  handoffState: WorkflowHandoffState | null
  revision: number
  blockers: string[]
  conversationTarget: WorkflowConversationTarget | null
}

export interface WorkflowStageHistoryEntry {
  eventId: string
  runId: string
  sequence: number
  stage: WorkflowStage
  revision: number
  observedAt: number
  summary: string
  outcomeStatus: WorkflowOutcomeStatus
  actorName: string | null
  actorKind: WorkflowActorKind
  candidateId: string | null
  superseded: boolean
}

export interface WorkflowRunSummary {
  runId: string
  label: string | null
  superseded: boolean
  retired: boolean
  supersededByRunId: string | null
  latestStage: WorkflowStage
  latestRevision: number
  latestObservedAt: number
  eventCount: number
}

export type LocalPrReadinessState =
  | 'ready'
  | 'not-ready'
  | 'invalidated'
  | 'not-applicable'

export type LocalPrReadinessReason =
  | 'no-workflow-evidence'
  | 'run-retired-or-superseded'
  | 'missing-candidate'
  | 'missing-explicit-ready'
  | 'missing-independent-review'
  | 'conditional-review-or-outcome'
  | 'missing-finalization'
  | 'unresolved-blockers'
  | 'unresolved-handoff'
  | 'pending-decision'
  | 'newer-revision'
  | 'changed-work-dirty'
  | 'changed-work-candidate-mismatch'
  | 'active-work-after-finalization'
  | 'stale-evidence'
  | 'failed-or-pending-checks'

export interface LocalPrReadiness {
  state: LocalPrReadinessState
  candidateId: string | null
  commitSha: string | null
  revision: number | null
  runId: string | null
  reasons: LocalPrReadinessReason[]
  blockers: string[]
  unverifiedChecks: string[]
  failedChecks: string[]
  existingPrNumbers: number[]
  remoteDeliveryNote: 'existing-pr-detected' | 'no-pr-detected'
}

export interface IssueWorkflowProgress {
  activeRunId: string
  activeRunLabel: string | null
  activeRunRetired: boolean
  stage: WorkflowStage
  revision: number
  reviewRounds: number
  lastMeaningfulUpdate: string | null
  lastObservedAt: number
  outcomeStatus: WorkflowOutcomeStatus
  pause: WorkflowPendingPause | null
  candidate: WorkflowCandidateRef | null
  activeEvents: WorkflowStageHistoryEntry[]
  supersededRuns: WorkflowRunSummary[]
  supersededEvents: WorkflowStageHistoryEntry[]
  stale: boolean
}

export type SourceStatus = 'ok' | 'partial' | 'stale' | 'unavailable' | 'disabled'

export type LanguageSetting = 'auto' | 'en' | 'zh-CN'
export type ResolvedLocale = 'en' | 'zh-CN'

export interface NormalizedIssueRef {
  canonicalKey: string
  provider: 'github'
  host: string
  owner: string
  repo: string
  repoFullName: string
  number: number
  title: string | null
  url: string | null
}

export interface NormalizedPrRef {
  provider: 'github'
  host: string
  owner: string
  repo: string
  repoFullName: string
  number: number
  title: string | null
  url: string | null
}

export interface AgentRecord {
  // A host-qualified read-only record is never an action target.
  remoteHostId?: string
  pairedSessionKnown?: boolean
  // One-based position in a single tab group. Never a session identity or action target.
  pairedTab?: { index: number; total: number }
  sessionKey: string
  sessionId: string | null
  workspaceId: string | null
  terminalId: string | null
  paneKey: string | null
  title: string | null
  agentKind: string | null
  taskTitle: string | null
  activityState: ActivityState
  rawState: 'working' | 'blocked' | 'waiting' | 'done' | 'unknown'
  turnEnded: boolean
  lastOutcome: string | null
  // Only explicit, identified done events can stamp a result. Older caches have no stamp.
  outcomeStartedAt?: number | null
  stateStartedAt: number | null
  lastObservedAt: number
  live: boolean
  stale: boolean
  paneReused: boolean
  detached: boolean
}

export interface WorktreeSummary {
  observedAt?: number
  workspaceId: string
  kind: 'worktree' | 'folder'
  name: string
  branch: string | null
  path: string
  hostId: string | null
  projectId: string | null
  projectName: string | null
  pullRequests: NormalizedPrRef[]
  agents: AgentRecord[]
  stale: boolean
  lastObservedAt: number
}

export interface UnassignedWorkspace {
  // Only set after a paired folder's real path was checked against the whole Bots directory.
  folderOutsideBots?: true
  isMainWorktree?: boolean
  workspaceId: string
  kind: 'worktree' | 'folder'
  name: string
  branch: string | null
  path: string
  hostId: string | null
  projectId: string | null
  projectName: string | null
  pullRequestNumbers?: number[]
  reason: 'unlinked' | 'ambiguous'
  detail: string | null
  agents: AgentRecord[]
  stale: boolean
  lastObservedAt: number
}

export interface ActivityCounts {
  blocked: number
  waiting: number
  working: number
  idle: number
  unknown: number
}

export type GitHubIssueState = 'open' | 'closed' | 'unknown'

export type GitHubPrState = 'draft' | 'open' | 'closed-unmerged' | 'merged'

export type GitHubCiState = 'passing' | 'pending' | 'failing' | 'none' | 'unknown'

export type GitHubMatchConfidence = 'explicit-link' | 'exact-head-branch' | 'ambiguous'

export type GitHubErrorKind =
  | 'host-unavailable'
  | 'not-found'
  | 'credentials-unavailable'
  | 'permission-denied'
  | 'rate-limited'
  | 'offline'
  | 'cli-not-found'
  | 'query-failed'

export type GitHubDeliveryPhase =
  | 'preparing-pr'
  | 'draft-pr'
  | 'waiting-checks'
  | 'checks-failing'
  | 'awaiting-merge'
  | 'open-unverified'
  | 'closed-without-merge'
  | 'merged-with-blocker'
  | 'merged-open-issue'
  | 'closed-no-pr'
  | 'released'
  | 'ambiguous-pr'
  | 'unavailable'

export interface GitHubPrSummary {
  number: number
  title: string | null
  url: string
  state: GitHubPrState
  ciState: GitHubCiState
  headSha?: string | null
  mergeGate?: 'ready' | 'conflict' | 'changes-requested' | 'unverified'
  headRepoFullName: string | null
  headBranch: string | null
  matchConfidence: GitHubMatchConfidence
  // Issue-scoped GitHub link, distinct from a PR attached to a shared worktree.
  linkedByGitHub?: boolean
  registeredOnWorktree?: boolean
  reviewDecision?: string | null
  mergeable?: string
  mergeStateStatus?: string
  checksMatchHead?: boolean
  failedChecks: string[]
  pendingChecks: string[]
}

export interface GitHubIssueDeliveryStatus {
  linksIncomplete?: boolean
  candidateErrors?: { number: number; kind: GitHubErrorKind }[]
  issueState: GitHubIssueState
  issueClosedReason: string | null
  matchedPrs: GitHubPrSummary[]
  ambiguousPrs: GitHubPrSummary[]
  primaryPr: GitHubPrSummary | null
  deliveryPhase: GitHubDeliveryPhase
  hasRemainingWorkflowBlocker: boolean
  stale: boolean
  syncedAt: number | null
  errorKind: GitHubErrorKind | null
}

export interface IssueGroup {
  canonicalKey: string
  provider: 'github'
  host: string
  owner: string
  repo: string
  repoFullName: string
  number: number
  title: string | null
  url: string | null
  workflowStage: WorkflowStageKind
  workflow: IssueWorkflowProgress | null
  localReadiness: LocalPrReadiness
  github: GitHubIssueDeliveryStatus | null
  githubSources?: { hostId: string; status: GitHubIssueDeliveryStatus }[]
  githubConflict?: boolean
  completed: boolean
  primaryActivity: ActivityState
  needsAttention: boolean
  hasConcurrentWork: boolean
  counts: ActivityCounts
  nextAction: NextActionKind
  worktrees: WorktreeSummary[]
  agents: AgentRecord[]
  stale: boolean
  lastObservedAt: number
}

export interface SourceHealth {
  githubHosts?: { hostId: string; status: SourceStatus; errorKind: GitHubErrorKind | null; queries: number }[]
  hosts?: HostObservation[]
  host: SourceStatus
  cli: SourceStatus
  workflowFeed: SourceStatus
  github: SourceStatus
  hostTruncated: boolean
  cliTruncated: boolean
  omittedHosts: string[]
  verifiedLocalWorkspaces?: string[]
  lastHostSyncAt: number | null
  lastCliSyncAt: number | null
  lastWorkflowSyncAt: number | null
  lastGitHubSyncAt: number | null
  workflowEventCount: number
  workflowRejectedCount: number
  workflowUnsupportedVersions: Array<string | number>
  workflowDegradedReason: string | null
  githubErrorKind: GitHubErrorKind | null
  degradedReason: string | null
}

export interface HostObservation {
  id: string
  name: string | null
  state: 'local' | 'visible' | 'omitted' | 'truncated' | 'unknown' | 'paired' | 'partial' | 'unavailable'
  folderAgents?: number
  unmatchedAgents?: number
  agentCoverageMissing?: boolean
  observedAt: number | null
  worktrees: number
  agents: number
}

export interface MonitorSettingsSnapshot {
  language: LanguageSetting
  enableCliDiscovery: boolean
  showUnassignedByDefault: boolean
  enableWorkflowFeed: boolean
  enableGitHubSync: boolean
}

export interface IsolationRequest {
  scope: string
  workspaceId: string
  instance: string
  sessionKey: string | null
  stage: 'prepare' | 'confirm' | 'cancel'
  nonce: string
}
export type IsolationReply =
  | { status: 'prepared'; nonce: string }
  | { status: 'closed' | 'deleted' | 'dirty' | 'blocked' | 'unknown' | 'unsynced' }

export interface MonitorSnapshot {
  // Display hint only. Never persisted or accepted as proof of eligibility.
  isolation?: { workspaceId: string; instance: string; sessions: string[] }
  agentArtwork?: AgentArtwork[]
  version: 1
  generatedAt: number
  loading: boolean
  issues: IssueGroup[]
  unassignedWorkspaces: UnassignedWorkspace[]
  detachedAgents: AgentRecord[]
  projects: string[]
  uniqueIssueCount: number
  attentionIssueCount: number
  workingIssueCount: number
  sourceHealth: SourceHealth
  settings: MonitorSettingsSnapshot
}

export interface AgentActionRequest {
  action: 'locate-to-close' | 'dismiss-stale' | 'close-idle'
  issueKey: string
  targets: { sessionKey: string; revision: string }[]
  confirmed: boolean
}

export type AgentActionResult =
  | 'located' | 'removed' | 'changed' | 'incomplete' | 'unavailable'
  | 'closed' | 'closeUnknown' | 'closeUnsynced'

// Only the worker retains the original record. The panel can return a receipt
// for its last single removal, never supply session data to restore.
export type AgentActionReply = AgentActionResult | { status: 'removed'; undoId: string; cacheWarning?: boolean }
export type UndoRemovalResult = 'restored' | 'restoredUncached' | 'expired' | 'changed' | 'incomplete' | 'unavailable'

export interface NavigationDestination {
  kind: 'terminal' | 'workspace'
  workspaceId: string
  workspaceName: string
  branch: string | null
  terminalId: string | null
  sessionId: string | null
  agentTitle: string | null
  activityState: ActivityState | null
  label: string
}

export interface NavigateRequest {
  issueKey?: string | null
  workspaceId?: string | null
  terminalId?: string | null
  sessionId?: string | null
  preferWorkspaceOnly?: boolean
}

export type NavigateResult =
  | {
      status: 'focused'
      kind: 'terminal' | 'workspace'
      workspaceId: string
      terminalId: string | null
      sessionId: string | null
    }
  | {
      status: 'choose'
      reason: 'multiple-targets'
      targets: NavigationDestination[]
    }
  | {
      status: 'stale'
      reason:
        | 'pane-reused'
        | 'session-missing'
        | 'terminal-missing'
        | 'workspace-missing'
        | 'focus-unavailable'
        | 'permission-denied'
      message: string
      fallbackWorkspaceId: string | null
      fallbackWorkspaceName: string | null
    }

export type SessionComparison = 'match' | 'mismatch' | 'unverified'
export interface SessionCandidate {
  issueKey: string
  hostId: string
  sessionKey: string
  observedAt: number
  candidate: string
}

declare module 'orca' {
  interface PluginRequests {
    'issues.snapshot': {
      input: { force?: boolean; locale?: string } | undefined
      output: MonitorSnapshot
    }
    'issues.githubSync': {
      input: { enabled: boolean; scope: 'all-monitored-issues' }
      output: boolean
    }
    'issues.refresh': {
      input: { reason?: string; locale?: string } | undefined
      output: MonitorSnapshot
    }
    'issues.compareSession': { input: SessionCandidate; output: SessionComparison }
    'issues.navigate': { input: NavigateRequest; output: NavigateResult }
    'issues.isolation': { input: IsolationRequest; output: IsolationReply }
    'issues.agentAction': { input: AgentActionRequest; output: AgentActionReply }
    'issues.undoRemoval': { input: { undoId: string }; output: UndoRemovalResult }
  }
  interface PluginPanelEvents {
    'issues.updated': MonitorSnapshot
  }
}
