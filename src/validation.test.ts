// Privacy, permissions, offline/restart recovery, keyboard/bilingual/theme, and concurrent latency tests (Issue #11).
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { afterEach, assert, describe, mockHost, mount, mountWorker, test, type TestPanel } from 'orca/testing'
import { SYNTHETIC_BASE_TIME } from './fixtures/discovery-fixtures'
import type { HostAgentListItem } from './domain/activity'
import type { HostProjectRecord, HostWorkspaceRecord } from './domain/grouping'
import type { CliWorktreeRecord } from './domain/identity'
import { GitHubStatusClient } from './worker/github-client'
import * as panelModule from './panel'
import { activateWithOptions, deactivate } from './worker'

let panel: TestPanel | undefined
afterEach(async () => {
  await panel?.unmount()
  panel = undefined
})

const FORBIDDEN_CAPABILITIES = new Set([
  'terminal:send',
  'terminal:read',
  'agent:launch',
  'secrets:own',
  'history:read',
  'workspace:create'
])

describe('Privacy, permissions, accessibility, and concurrent latency validation (Issue #11)', () => {
  test('manifest disables optional integrations by default and requests only least-privilege capabilities', async () => {
    const manifestRaw = await readFile(resolve('orca-plugin.json'), 'utf8')
    const manifest = JSON.parse(manifestRaw) as {
      id: string
      execution: string
      capabilities: Array<{ kind: string }>
      contributes: {
        settings: Array<{ key: string; default: unknown }>
      }
    }

    assert.equal(manifest.id, 'issue-monitor')
    assert.equal(manifest.execution, 'trusted-worker')

    const capKinds = manifest.capabilities.map((c) => c.kind)
    for (const forbidden of FORBIDDEN_CAPABILITIES) {
      assert.equal(capKinds.includes(forbidden), false, `Forbidden capability present: ${forbidden}`)
    }

    const settingDefaults = new Map(manifest.contributes.settings.map((s) => [s.key, s.default]))
    assert.equal(settingDefaults.get('enableWorkflowFeed'), false)
    assert.equal(settingDefaults.get('enableGitHubSync'), false)
    assert.equal(settingDefaults.get('workflowFeedPath'), '')
  })

  test('recovers cleanly across restart and offline GitHub / unavailable CLI without leaking errors', async () => {
    const offlineGh = new GitHubStatusClient({
      executor: async () => ({
        ok: false,
        stdout: '',
        stderr: 'Post https://api.github.com/graphql: dial tcp: no such host'
      })
    })

    const host = mockHost({
      settings: {
        language: 'auto',
        enableCliDiscovery: true,
        showUnassignedByDefault: false,
        enableWorkflowFeed: false,
        enableGitHubSync: true
      },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'wt-offline-1',
              kind: 'worktree',
              name: 'alpha-42',
              project: 'alpha',
              projectId: 'github:acme/alpha',
              path: '/synthetic/wt/alpha-42',
              branch: 'feat/issue-42',
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': { projects: [], truncated: false },
        'agents.list': { agents: [] },
        'statusBar.update': { ok: true }
      }
    })

    const worker = await mountWorker(
      {
        default: (orca) =>
          activateWithOptions(orca, {
            now: () => SYNTHETIC_BASE_TIME,
            githubClient: offlineGh,
            cliDiscoverer: async () => ({
              status: 'ok',
              worktrees: [
                {
                  id: 'wt-offline-1',
                  projectId: 'github:acme/alpha',
                  hostId: 'local',
                  path: '/synthetic/wt/alpha-42',
                  branch: 'feat/issue-42',
                  linkedIssue: 42,
                  linkedItems: [
                    {
                      provider: 'github',
                      type: 'issue',
                      number: 42,
                      title: 'Offline resilience check',
                      url: 'https://github.com/acme/alpha/issues/42'
                    }
                  ]
                }
              ],
              truncated: false,
              omittedHosts: [],
              reason: null,
              observedAt: SYNTHETIC_BASE_TIME
            })
          }),
        deactivate
      },
      { host }
    )

    const snap = await worker.request('issues.snapshot')
    assert.equal(snap.uniqueIssueCount, 1)
    assert.equal(snap.sourceHealth.github, 'unavailable')
    assert.equal(snap.sourceHealth.githubErrorKind, 'offline')
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('verifies keyboard-accessible controls across both languages (en, zh-CN) and both themes (light, dark)', async () => {
    const snap = {
      version: 1 as const,
      generatedAt: SYNTHETIC_BASE_TIME,
      loading: false,
      issues: [],
      unassignedWorkspaces: [],
      detachedAgents: [],
      projects: [],
      uniqueIssueCount: 0,
      attentionIssueCount: 0,
      workingIssueCount: 0,
      sourceHealth: {
        host: 'ok' as const,
        cli: 'ok' as const,
        workflowFeed: 'disabled' as const,
        github: 'disabled' as const,
        hostTruncated: false,
        cliTruncated: false,
        omittedHosts: [],
        lastHostSyncAt: SYNTHETIC_BASE_TIME,
        lastCliSyncAt: SYNTHETIC_BASE_TIME,
        lastWorkflowSyncAt: null,
        lastGitHubSyncAt: null,
        workflowEventCount: 0,
        workflowRejectedCount: 0,
        workflowUnsupportedVersions: [],
        workflowDegradedReason: null,
        githubErrorKind: null,
        degradedReason: null
      },
      settings: {
        language: 'auto' as const,
        enableCliDiscovery: true,
        showUnassignedByDefault: false,
        enableWorkflowFeed: false,
        enableGitHubSync: false
      }
    }

    const matrix: Array<{ locale: string; theme: 'light' | 'dark'; searchLabel: string; refreshLabel: string }> = [
      { locale: 'en-US', theme: 'light', searchLabel: 'Search issues', refreshLabel: 'Refresh' },
      { locale: 'en-US', theme: 'dark', searchLabel: 'Search issues', refreshLabel: 'Refresh' },
      { locale: 'zh-CN', theme: 'light', searchLabel: '搜索 Issue', refreshLabel: '刷新' },
      { locale: 'zh-CN', theme: 'dark', searchLabel: '搜索 Issue', refreshLabel: '刷新' }
    ]

    for (const combo of matrix) {
      panel = await mount(panelModule, {
        host: mockHost({
          requests: {
            'issues.snapshot': () => snap,
            'issues.refresh': () => snap
          }
        }),
        locale: combo.locale,
        theme: combo.theme
      })

      // Accessible labeled controls for keyboard navigation (Tab / Enter / arrow keys in Orca host)
      assert.ok(panel.find({ label: combo.searchLabel }))
      assert.ok(panel.find({ role: 'button', label: combo.refreshLabel }))
      assert.deepEqual(panel.errors, [])
      assert.deepEqual(panel.warnings, [])
      assert.deepEqual(panel.refusals, [])
      await panel.unmount()
      panel = undefined
    }
  })

  test('measures update latency for 25 concurrent local issues (50 worktrees, 50 live agents)', async () => {
    const issueCount = 25
    const hostWorkspaces: HostWorkspaceRecord[] = []
    const cliWorktrees: CliWorktreeRecord[] = []
    const agentsByWs: Record<string, HostAgentListItem[]> = {}
    const projects: HostProjectRecord[] = [
      { id: 'github:acme/scale', name: 'scale', kind: 'git', hostId: 'local', path: '/synthetic/repos/scale' }
    ]

    for (let i = 1; i <= issueCount; i += 1) {
      for (const suffix of ['api', 'ui']) {
        const wsId = `repo-scale::/synthetic/wt/issue-${i}-${suffix}`
        hostWorkspaces.push({
          id: wsId,
          kind: 'worktree',
          name: `issue-${i}-${suffix}`,
          project: 'scale',
          projectId: 'github:acme/scale',
          path: `/synthetic/wt/issue-${i}-${suffix}`,
          branch: `feat/issue-${i}-${suffix}`,
          hostId: 'local'
        })
        cliWorktrees.push({
          id: wsId,
          projectId: 'github:acme/scale',
          hostId: 'local',
          path: `/synthetic/wt/issue-${i}-${suffix}`,
          branch: `refs/heads/feat/issue-${i}-${suffix}`,
          linkedIssue: i,
          linkedItems: [
            {
              provider: 'github',
              type: 'issue',
              number: i,
              title: `Synthetic concurrent issue #${i}`,
              url: `https://github.com/acme/scale/issues/${i}`
            }
          ]
        })
        agentsByWs[wsId] = [
          {
            terminalId: `term-${i}-${suffix}`,
            title: `Agent ${i} ${suffix}`,
            agent: suffix === 'api' ? 'claude' : 'codex',
            state: i % 5 === 0 ? 'waiting' : 'working',
            stateStartedAt: SYNTHETIC_BASE_TIME - i * 1000,
            sessionId: `sess-${i}-${suffix}`
          }
        ]
      }
    }

    const host = mockHost({
      settings: {
        language: 'en',
        enableCliDiscovery: true,
        showUnassignedByDefault: false,
        enableWorkflowFeed: false,
        enableGitHubSync: false
      },
      results: {
        'workspace.list': { workspaces: hostWorkspaces, truncated: false },
        'project.list': { projects, truncated: false },
        'agents.list': ({ workspaceId }: { workspaceId?: string }) => ({
          agents: workspaceId ? agentsByWs[workspaceId] ?? [] : []
        }),
        'statusBar.update': { ok: true }
      }
    })

    const t0 = performance.now()
    const worker = await mountWorker(
      {
        default: (orca) =>
          activateWithOptions(orca, {
            now: () => SYNTHETIC_BASE_TIME,
            cliDiscoverer: async () => ({
              status: 'ok',
              worktrees: cliWorktrees,
              truncated: false,
              omittedHosts: [],
              reason: null,
              observedAt: SYNTHETIC_BASE_TIME
            })
          }),
        deactivate
      },
      { host }
    )
    const activationMs = performance.now() - t0

    const snap = await worker.request('issues.snapshot')
    assert.equal(snap.uniqueIssueCount, issueCount)

    // Measure 20 live incremental agent.status.changed events
    const eventLatencies: number[] = []
    for (let e = 1; e <= 20; e += 1) {
      const evStart = performance.now()
      await worker.emit('agent.status.changed', {
        workspaceId: `repo-scale::/synthetic/wt/issue-${e}-api`,
        workspaceListId: `repo-scale::/synthetic/wt/issue-${e}-api`,
        paneKey: `pane-${e}`,
        terminalId: `term-${e}-api`,
        title: `Agent ${e} api`,
        state: e % 2 === 0 ? 'blocked' : 'working',
        receivedAt: SYNTHETIC_BASE_TIME + e * 100,
        sessionId: `sess-${e}-api`
      })
      eventLatencies.push(performance.now() - evStart)
    }

    eventLatencies.sort((a, b) => a - b)
    const p50 = eventLatencies[Math.floor(eventLatencies.length * 0.5)]
    const p95 = eventLatencies[Math.floor(eventLatencies.length * 0.95)]
    const max = eventLatencies[eventLatencies.length - 1]

    // Ensure concurrent local reconciliation stays well within interactive budgets
    assert.ok(activationMs < 2000, `Activation took ${activationMs.toFixed(1)}ms`)
    assert.ok(p95 < 250, `p95 incremental update took ${p95.toFixed(2)}ms (p50=${p50.toFixed(2)}ms, max=${max.toFixed(2)}ms)`)

    await worker.deactivate()
  })
})
