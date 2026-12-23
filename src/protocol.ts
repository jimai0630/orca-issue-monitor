// Shared panel <-> worker protocol and domain types for Orca Issue Monitor (v0.1.0).
// Every type sent across plugin.request / orca.panels.post is plain JSON.

export type ActivityState = 'blocked' | 'waiting' | 'working' | 'idle' | 'unknown'

export type WorkflowStageKind = 'local-preview'

export type NextActionKind =
  | 'jump-blocked'
  | 'jump-waiting'
  | 'monitor-working'
  | 'inspect-unknown'
  | 'review-idle'
  | 'inspect-empty'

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
  stateStartedAt: number | null
  lastObservedAt: number
  live: boolean
  stale: boolean
  paneReused: boolean
  detached: boolean
}

export interface WorktreeSummary {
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
  workspaceId: string
  kind: 'worktree' | 'folder'
  name: string
  branch: string | null
  path: string
  hostId: string | null
  projectId: string | null
  projectName: string | null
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
  host: SourceStatus
  cli: SourceStatus
  workflowFeed: SourceStatus
  hostTruncated: boolean
  cliTruncated: boolean
  omittedHosts: string[]
  lastHostSyncAt: number | null
  lastCliSyncAt: number | null
  lastWorkflowSyncAt: number | null
  workflowEventCount: number
  workflowRejectedCount: number
  workflowUnsupportedVersions: Array<string | number>
  workflowDegradedReason: string | null
  degradedReason: string | null
}

export interface MonitorSettingsSnapshot {
  language: LanguageSetting
  enableCliDiscovery: boolean
  showUnassignedByDefault: boolean
  enableWorkflowFeed: boolean
}

export interface MonitorSnapshot {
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

declare module 'orca' {
  interface PluginRequests {
    'issues.snapshot': {
      input: { force?: boolean; locale?: string } | undefined
      output: MonitorSnapshot
    }
    'issues.refresh': {
      input: { reason?: string; locale?: string } | undefined
      output: MonitorSnapshot
    }
    'issues.navigate': { input: NavigateRequest; output: NavigateResult }
  }
  interface PluginPanelEvents {
    'issues.updated': MonitorSnapshot
  }
}
