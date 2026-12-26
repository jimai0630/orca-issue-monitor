// Named scenarios for `orca plugin check`.
// Every scenario uses 100% synthetic data and never touches real user repositories or CLI state.
import { defineCheck } from 'orca/testing'
import { artworkKeys } from './domain/agent-artwork'
import {
  agentMenuSnapshot,
  buildSnapshot,
  completedSnapshot,
  mergeSnapshot,
  multiHostSnapshot,
  runningPartialSnapshot,
  turnResultsSnapshot,
  workflowDeliverySnapshot
} from './fixtures/panel-fixtures'

const activeMultiIssue = buildSnapshot()
const agentsWithIcons = () => ({ ...agentMenuSnapshot(), agentArtwork: artworkKeys })

const longTitleSnapshot = buildSnapshot({
  issues: activeMultiIssue.issues.map((issue, idx) =>
    idx === 0
      ? {
          ...issue,
          title:
            'Investigate very long synthetic issue title describing multi-worktree reconnection, narrow sidebar wrapping, and session preservation across restarts'
        }
      : issue
  )
})

const degradedSnapshot = buildSnapshot({
  sourceHealth: {
    ...activeMultiIssue.sourceHealth,
    cli: 'unavailable',
    degradedReason: 'cli-not-found'
  }
})

export default defineCheck({
  treesOnly: {
    theme: 'dark', requests: { 'issues.snapshot': () => buildSnapshot({ issues: [], uniqueIssueCount: 0 }) }
  },
  mixedProjects: {
    theme: 'light', requests: { 'issues.snapshot': () => {
      const snapshot = completedSnapshot()
      const tree = snapshot.unassignedWorkspaces[0]
      tree.agents = [{ ...snapshot.issues[0].agents[0], activityState: 'working', live: true, stale: false }]
      return snapshot
    } }
  },
  multiHost: {
    theme: 'dark', requests: { 'issues.snapshot': () => multiHostSnapshot() }
  },
  readyToMerge: {
    theme: 'light', requests: { 'issues.snapshot': mergeSnapshot }
  },
  // Exercises the real worker end-to-end with CLI discovery disabled (Host API fallback mode)
  workerFallbackEmpty: {
    settings: { enableCliDiscovery: false },
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false }
    }
  },
  // Rich synthetic multi-issue light theme state
  attentionLight: {
    theme: 'light',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => activeMultiIssue
    }
  },
  // Dark theme with long title for narrow sidebar check
  longTitleDark: {
    theme: 'dark',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => longTitleSnapshot
    }
  },
  runningPartial: {
    theme: 'light',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': runningPartialSnapshot
    }
  },
  completedOnly: {
    theme: 'light',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => {
        const snap = completedSnapshot()
        return {
          ...snap,
          issues: snap.issues.filter((issue) => issue.completed),
          uniqueIssueCount: 1,
          attentionIssueCount: 0,
          workingIssueCount: 0
        }
      }
    }
  },
  turnResults: {
    theme: 'light',
    settings: { enableCliDiscovery: false },
    requests: { 'issues.snapshot': () => ({ ...turnResultsSnapshot(), agentArtwork: artworkKeys }) }
  },
  agentTypes: {
    theme: 'dark',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': agentsWithIcons
    }
  },
  agentMenuLight: {
    theme: 'light',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': agentsWithIcons
    }
  },
  // Degraded CLI unavailable disclosure
  degradedCli: {
    theme: 'dark',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => degradedSnapshot
    }
  },
  // Simplified Chinese locale scenario
  zhCnAttention: {
    theme: 'light',
    settings: { enableCliDiscovery: false },
    requests: {
      'issues.snapshot': () => ({
        ...activeMultiIssue,
        settings: { ...activeMultiIssue.settings, language: 'zh-CN' as const }
      })
    }
  },
  // Workflow stages, revision 2 pending decision, and retained superseded run
  workflowStagesDark: {
    theme: 'dark',
    settings: { enableCliDiscovery: false, enableWorkflowFeed: true },
    requests: {
      'issues.snapshot': workflowDeliverySnapshot
    }
  }
})
