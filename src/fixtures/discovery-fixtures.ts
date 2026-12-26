// 100% synthetic test fixtures covering Issue #1, #2, #3, #4 and #5 edge cases.
// Never store private repository names, paths, tokens, or conversation transcripts here.

import type { HostAgentListItem, RawAgentStatusEvent } from '../domain/activity'
import type { HostProjectRecord, HostWorkspaceRecord } from '../domain/grouping'
import type { CliWorktreeRecord } from '../domain/identity'

export const SYNTHETIC_BASE_TIME = 1_760_000_000_000

export const SYNTHETIC_PROJECTS: HostProjectRecord[] = [
  {
    id: 'github:acme/alpha',
    name: 'alpha',
    kind: 'git',
    hostId: 'local',
    path: '/synthetic/repos/alpha'
  },
  {
    id: 'github:acme/beta',
    name: 'beta',
    kind: 'git',
    hostId: 'local',
    path: '/synthetic/repos/beta'
  }
]

/**
 * Synthetic workspace list covering:
 * - Two repositories with the same issue number (#42 in acme/alpha and acme/beta)
 * - Two worktrees contributing to the same issue (acme/alpha#42)
 * - One worktree with multiple linked issues (#42 and #43) plus a PR (#101)
 * - One unlinked workspace
 * - One ambiguous workspace (bare linkedIssue without repo identity)
 */
export const SYNTHETIC_HOST_WORKSPACES: HostWorkspaceRecord[] = [
  {
    id: 'repo-alpha::/synthetic/wt/alpha-42-api',
    kind: 'worktree',
    name: 'alpha-42-api',
    project: 'alpha',
    projectId: 'github:acme/alpha',
    path: '/synthetic/wt/alpha-42-api',
    branch: 'feat/issue-42-api',
    hostId: 'local',
    status: {
      state: 'permission',
      unread: true,
      terminalCount: 2,
      lastActivityAt: SYNTHETIC_BASE_TIME - 12_000
    }
  },
  {
    id: 'repo-alpha::/synthetic/wt/alpha-42-ui',
    kind: 'worktree',
    name: 'alpha-42-ui',
    project: 'alpha',
    projectId: 'github:acme/alpha',
    path: '/synthetic/wt/alpha-42-ui',
    branch: 'feat/issue-42-ui',
    hostId: 'local',
    status: {
      state: 'working',
      unread: false,
      terminalCount: 1,
      lastActivityAt: SYNTHETIC_BASE_TIME - 5_000
    }
  },
  {
    id: 'repo-beta::/synthetic/wt/beta-42',
    kind: 'worktree',
    name: 'beta-42-sync',
    project: 'beta',
    projectId: 'github:acme/beta',
    path: '/synthetic/wt/beta-42',
    branch: 'fix/issue-42-sync',
    hostId: 'local',
    status: {
      state: 'done',
      unread: false,
      terminalCount: 1,
      lastActivityAt: SYNTHETIC_BASE_TIME - 60_000
    }
  },
  {
    id: 'repo-alpha::/synthetic/wt/alpha-scratch',
    kind: 'worktree',
    name: 'alpha-scratch',
    project: 'alpha',
    projectId: 'github:acme/alpha',
    path: '/synthetic/wt/alpha-scratch',
    branch: 'chore/scratch',
    hostId: 'local',
    status: {
      state: 'inactive',
      unread: false,
      terminalCount: 0,
      lastActivityAt: SYNTHETIC_BASE_TIME - 300_000
    }
  },
  {
    id: 'repo-local::/synthetic/wt/ambiguous-99',
    kind: 'worktree',
    name: 'ambiguous-99',
    project: 'local-only',
    projectId: 'local:custom-repo',
    path: '/synthetic/wt/ambiguous-99',
    branch: 'issue-99',
    hostId: 'local',
    status: {
      state: 'active',
      unread: false,
      terminalCount: 1,
      lastActivityAt: SYNTHETIC_BASE_TIME - 90_000
    }
  }
]

export const SYNTHETIC_CLI_WORKTREES: CliWorktreeRecord[] = [
  {
    id: 'repo-alpha::/synthetic/wt/alpha-42-api',
    projectId: 'github:acme/alpha',
    hostId: 'local',
    path: '/synthetic/wt/alpha-42-api',
    branch: 'refs/heads/feat/issue-42-api',
    displayName: 'alpha-42-api',
    linkedIssue: 42,
    linkedWorkItem: {
      provider: 'github',
      type: 'issue',
      number: 42,
      title: 'Stabilize reconnect queue across concurrent sessions',
      url: 'https://github.com/acme/alpha/issues/42'
    },
    linkedItems: [
      {
        provider: 'github',
        type: 'issue',
        number: 42,
        title: 'Stabilize reconnect queue across concurrent sessions',
        url: 'https://github.com/acme/alpha/issues/42'
      },
      {
        provider: 'github',
        type: 'issue',
        number: 43,
        title: 'Audit retry backoff defaults',
        url: 'https://github.com/acme/alpha/issues/43'
      },
      {
        provider: 'github',
        type: 'pr',
        number: 101,
        title: 'WIP: reconnect queue',
        url: 'https://github.com/acme/alpha/pull/101'
      }
    ],
    lastActivityAt: SYNTHETIC_BASE_TIME - 12_000
  },
  {
    id: 'repo-alpha::/synthetic/wt/alpha-42-ui',
    projectId: 'github:acme/alpha',
    hostId: 'local',
    path: '/synthetic/wt/alpha-42-ui',
    branch: 'refs/heads/feat/issue-42-ui',
    displayName: 'alpha-42-ui',
    linkedIssue: 42,
    linkedItems: [
      {
        provider: 'github',
        type: 'issue',
        number: 42,
        title: 'Stabilize reconnect queue across concurrent sessions',
        url: 'https://github.com/acme/alpha/issues/42'
      }
    ],
    lastActivityAt: SYNTHETIC_BASE_TIME - 5_000
  },
  {
    id: 'repo-beta::/synthetic/wt/beta-42',
    projectId: 'github:acme/beta',
    hostId: 'local',
    path: '/synthetic/wt/beta-42',
    branch: 'refs/heads/fix/issue-42-sync',
    displayName: 'beta-42-sync',
    linkedIssue: 42,
    linkedWorkItem: {
      provider: 'github',
      type: 'issue',
      number: 42,
      title: 'Fix incremental sync cursor drift in beta service',
      url: 'https://github.com/acme/beta/issues/42'
    },
    linkedItems: [
      {
        provider: 'github',
        type: 'issue',
        number: 42,
        title: 'Fix incremental sync cursor drift in beta service',
        url: 'https://github.com/acme/beta/issues/42'
      }
    ],
    lastActivityAt: SYNTHETIC_BASE_TIME - 60_000
  },
  {
    id: 'repo-alpha::/synthetic/wt/alpha-scratch',
    projectId: 'github:acme/alpha',
    hostId: 'local',
    path: '/synthetic/wt/alpha-scratch',
    branch: 'refs/heads/chore/scratch',
    displayName: 'alpha-scratch',
    linkedIssue: null,
    linkedItems: [],
    lastActivityAt: SYNTHETIC_BASE_TIME - 300_000
  },
  {
    id: 'repo-local::/synthetic/wt/ambiguous-99',
    projectId: 'local:custom-repo',
    hostId: 'local',
    path: '/synthetic/wt/ambiguous-99',
    branch: 'refs/heads/issue-99',
    displayName: 'ambiguous-99',
    linkedIssue: 99,
    linkedItems: [],
    lastActivityAt: SYNTHETIC_BASE_TIME - 90_000
  }
]

export const SYNTHETIC_AGENTS_BY_WORKSPACE: Record<string, HostAgentListItem[]> = {
  'repo-alpha::/synthetic/wt/alpha-42-api': [
    {
      terminalId: 'term-alpha-42-waiting',
      title: 'Claude API',
      agent: 'claude',
      state: 'waiting',
      stateStartedAt: SYNTHETIC_BASE_TIME - 12_000,
      sessionId: 'sess-alpha-42-api'
    },
    {
      terminalId: 'term-alpha-42-worker',
      title: 'Codex Tests',
      agent: 'codex',
      state: 'working',
      stateStartedAt: SYNTHETIC_BASE_TIME - 8_000,
      sessionId: 'sess-alpha-42-tests'
    }
  ],
  'repo-alpha::/synthetic/wt/alpha-42-ui': [
    {
      terminalId: 'term-alpha-42-ui',
      title: 'Claude UI',
      agent: 'claude',
      state: 'working',
      stateStartedAt: SYNTHETIC_BASE_TIME - 5_000,
      sessionId: 'sess-alpha-42-ui'
    }
  ],
  'repo-beta::/synthetic/wt/beta-42': [
    {
      terminalId: 'term-beta-42',
      title: 'Codex Sync',
      agent: 'codex',
      state: 'done',
      stateStartedAt: SYNTHETIC_BASE_TIME - 60_000,
      sessionId: 'sess-beta-42'
    }
  ]
}

export const SYNTHETIC_DETACHED_EVENT: RawAgentStatusEvent = {
  workspaceId: null,
  paneKey: 'tab-detached:pane-1',
  terminalId: 'term-detached-1',
  title: 'Detached Agent',
  state: 'blocked',
  receivedAt: SYNTHETIC_BASE_TIME - 2_000,
  sessionId: 'sess-detached-1'
}

export const SYNTHETIC_REUSED_PANE_EVENTS: [RawAgentStatusEvent, RawAgentStatusEvent] = [
  {
    workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
    workspaceListId: 'repo-alpha::/synthetic/wt/alpha-42-api',
    paneKey: 'tab-1:pane-reused',
    terminalId: 'term-reused-1',
    title: 'Original Agent',
    state: 'waiting',
    receivedAt: SYNTHETIC_BASE_TIME - 20_000,
    sessionId: 'sess-original'
  },
  {
    workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
    workspaceListId: 'repo-alpha::/synthetic/wt/alpha-42-api',
    paneKey: 'tab-1:pane-reused',
    terminalId: 'term-reused-1',
    title: 'Replacement Agent',
    state: 'working',
    receivedAt: SYNTHETIC_BASE_TIME - 3_000,
    sessionId: 'sess-replacement'
  }
]
