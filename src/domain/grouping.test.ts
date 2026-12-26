import { buildSnapshot } from '../fixtures/panel-fixtures'
import { filterCachedWorkspaces, isBotHome } from './bot-homes'
import { hostKey } from './hosts'
import { assert, describe, test } from 'orca/testing'
import { ActivityTracker } from './activity'
import { reconcileSnapshot, selectVisibleIssues } from './grouping'
import { extractWorktreeIssueLinks, parseGitHubProjectId, parseGitHubUrl } from './identity'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE,
  SYNTHETIC_BASE_TIME,
  SYNTHETIC_CLI_WORKTREES,
  SYNTHETIC_HOST_WORKSPACES,
  SYNTHETIC_PROJECTS
} from '../fixtures/discovery-fixtures'

const DEFAULT_SETTINGS = {
  language: 'en' as const,
  enableCliDiscovery: true,
  showUnassignedByDefault: false,
  enableWorkflowFeed: false,
  enableGitHubSync: false
}

function buildAgentsMap() {
  const tracker = new ActivityTracker()
  for (const [workspaceId, agents] of Object.entries(SYNTHETIC_AGENTS_BY_WORKSPACE)) {
    tracker.reconcileWorkspaceAgents(workspaceId, agents, SYNTHETIC_BASE_TIME, true)
  }
  return new Map(
    Object.keys(SYNTHETIC_AGENTS_BY_WORKSPACE).map((id) => [id, tracker.getForWorkspace(id)])
  )
}

describe('GitHub issue identity and grouping (Issues #1 & #2)', () => {
  test('parses github.com and GHE issue/PR URLs and projectIds strictly', () => {
    const issue = parseGitHubUrl('https://github.com/Acme/Alpha/issues/42#issuecomment-1')
    assert.ok(issue && issue.kind === 'issue')
    assert.equal(issue.ref.canonicalKey, 'github:github.com:acme/alpha#42')

    const ghe = parseGitHubUrl('https://ghe.example.com/Acme/Alpha/issues/42')
    assert.ok(ghe && ghe.kind === 'issue')
    assert.equal(ghe.ref.canonicalKey, 'github:ghe.example.com:acme/alpha#42')
    assert.notEqual(issue.ref.canonicalKey, ghe.ref.canonicalKey)

    const pr = parseGitHubUrl('https://github.com/acme/alpha/pull/101')
    assert.ok(pr && pr.kind === 'pr')
    assert.equal(pr.ref.number, 101)

    const repo = parseGitHubProjectId('github:acme/alpha')
    assert.deepEqual(repo, {
      host: 'github.com',
      owner: 'acme',
      repo: 'alpha',
      repoFullName: 'acme/alpha'
    })
    assert.equal(parseGitHubProjectId('local:custom-repo'), null)
  })

  test('keeps equally numbered issues in different repositories separate and preserves all worktrees & agents', () => {
    const snap = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME,
      hostWorkspaces: SYNTHETIC_HOST_WORKSPACES,
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: false,
      hostStatus: 'ok',
      cliWorktrees: SYNTHETIC_CLI_WORKTREES,
      cliTruncated: false,
      cliStatus: 'ok',
      omittedHosts: [],
      degradedReason: null,
      lastHostSyncAt: SYNTHETIC_BASE_TIME,
      lastCliSyncAt: SYNTHETIC_BASE_TIME,
      agentsByWorkspace: buildAgentsMap(),
      detachedAgents: [],
      previousSnapshot: null,
      settings: DEFAULT_SETTINGS
    })

    // 3 unique issues: acme/alpha#42, acme/alpha#43, acme/beta#42
    assert.equal(snap.uniqueIssueCount, 3)

    const alpha42 = snap.issues.find((i) => i.canonicalKey === 'github:github.com:acme/alpha#42')
    const alpha43 = snap.issues.find((i) => i.canonicalKey === 'github:github.com:acme/alpha#43')
    const beta42 = snap.issues.find((i) => i.canonicalKey === 'github:github.com:acme/beta#42')

    assert.ok(alpha42)
    assert.ok(alpha43)
    assert.ok(beta42)

    // acme/alpha#42 has TWO worktrees and THREE agents (1 waiting + 2 working)
    assert.equal(alpha42.worktrees.length, 2)
    assert.equal(alpha42.agents.length, 3)
    assert.equal(alpha42.needsAttention, true)
    assert.equal(alpha42.hasConcurrentWork, true)
    assert.equal(alpha42.counts.waiting, 1)
    assert.equal(alpha42.counts.working, 2)
    assert.equal(alpha42.worktrees[0].pullRequests.length, 1)

    // acme/beta#42 is completely separate from acme/alpha#42
    assert.equal(beta42.worktrees.length, 1)
    assert.equal(beta42.primaryActivity, 'idle')
    assert.equal(beta42.completed, false)

    // Attention-first order puts waiting issues before idle ones
    assert.equal(snap.issues[0].canonicalKey, 'github:github.com:acme/alpha#42')

    // Unassigned workspaces preserve both unlinked and ambiguous with distinct reasons
    assert.equal(snap.unassignedWorkspaces.length, 2)
    const ambiguous = snap.unassignedWorkspaces.find((w) => w.reason === 'ambiguous')
    const unlinked = snap.unassignedWorkspaces.find((w) => w.reason === 'unlinked')
    assert.ok(ambiguous)
    assert.equal(ambiguous.detail, 'missing-repository-identity')
    assert.ok(unlinked)
  })

  test('only explicit main worktrees get the marker and linked ones stay under their issue', () => {
    const scratch = SYNTHETIC_HOST_WORKSPACES.find(w => w.name === 'alpha-scratch')!
    const linked = SYNTHETIC_HOST_WORKSPACES.find(w => w.name === 'beta-42-sync')!
    const snap = buildSnapshot({}, {
      cliWorktrees: SYNTHETIC_CLI_WORKTREES.map(t => ({
        ...t, isMainWorktree: t.id === scratch.id || t.id === linked.id
      }))
    })
    assert.equal(snap.unassignedWorkspaces.find(w => w.workspaceId === scratch.id)?.isMainWorktree, true)
    assert.ok(snap.issues.find(i => i.repo === 'beta')?.worktrees.some(w => w.workspaceId === linked.id))
    assert.ok(!snap.unassignedWorkspaces.some(w => w.workspaceId === linked.id))

    const main = { ...scratch, name: 'main', branch: 'main' }
    for (const isMainWorktree of [false, undefined]) {
      const ordinary = buildSnapshot({}, {
        hostWorkspaces: [main], cliWorktrees: [{ ...main, isMainWorktree }]
      })
      assert.ok(!ordinary.unassignedWorkspaces[0].isMainWorktree)
    }
  })

  test('never marks issues complete or drops them when host or CLI results are truncated', () => {
    const initial = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME,
      hostWorkspaces: SYNTHETIC_HOST_WORKSPACES,
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: false,
      hostStatus: 'ok',
      cliWorktrees: SYNTHETIC_CLI_WORKTREES,
      cliTruncated: false,
      cliStatus: 'ok',
      omittedHosts: [],
      degradedReason: null,
      lastHostSyncAt: SYNTHETIC_BASE_TIME,
      lastCliSyncAt: SYNTHETIC_BASE_TIME,
      agentsByWorkspace: buildAgentsMap(),
      detachedAgents: [],
      previousSnapshot: null,
      settings: DEFAULT_SETTINGS
    })

    // Truncated refresh drops beta-42 from the returned page
    const truncated = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME + 10_000,
      hostWorkspaces: SYNTHETIC_HOST_WORKSPACES.slice(0, 2),
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: true,
      hostStatus: 'partial',
      cliWorktrees: SYNTHETIC_CLI_WORKTREES.slice(0, 2),
      cliTruncated: true,
      cliStatus: 'partial',
      omittedHosts: ['runtime:remote-1'],
      degradedReason: 'cli-truncated',
      lastHostSyncAt: SYNTHETIC_BASE_TIME + 10_000,
      lastCliSyncAt: SYNTHETIC_BASE_TIME + 10_000,
      agentsByWorkspace: buildAgentsMap(),
      detachedAgents: [],
      previousSnapshot: initial,
      settings: DEFAULT_SETTINGS
    })

    assert.equal(truncated.uniqueIssueCount, 3)
    const preservedBeta = truncated.issues.find(
      (i) => i.canonicalKey === 'github:github.com:acme/beta#42'
    )
    const freshAlpha = truncated.issues.find(
      (i) => i.canonicalKey === 'github:github.com:acme/alpha#42'
    )
    assert.ok(preservedBeta)
    assert.equal(preservedBeta.stale, true)
    assert.equal(preservedBeta.completed, false)
    assert.ok(freshAlpha)
    assert.equal(freshAlpha.stale, false)
    assert.equal(truncated.sourceHealth.host, 'partial')
    assert.equal(truncated.sourceHealth.cli, 'partial')
  })

  test('joins workspace.list identity:<key> with CLI identity.key and preserves real historical timestamps', () => {
    const historicalTs = SYNTHETIC_BASE_TIME - 3_600_000
    const snap = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME,
      hostWorkspaces: [
        {
          id: 'identity:wt2:local:synthetic-id-1',
          kind: 'worktree',
          name: 'alpha-88',
          project: 'alpha',
          projectId: 'github:acme/alpha',
          path: '/synthetic/wt/alpha-88',
          branch: 'feat/issue-88',
          hostId: 'local',
          status: {
            state: 'inactive',
            unread: false,
            terminalCount: 0,
            lastActivityAt: historicalTs
          }
        }
      ],
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: false,
      hostStatus: 'ok',
      cliWorktrees: [
        {
          id: 'repo-alpha::/synthetic/wt/alpha-88',
          identity: { key: 'wt2:local:synthetic-id-1' },
          projectId: 'github:acme/alpha',
          hostId: 'local',
          path: '/synthetic/wt/alpha-88-different-symlink',
          branch: 'refs/heads/feat/issue-88',
          displayName: 'alpha-88',
          linkedIssue: 88,
          linkedItems: [
            {
              provider: 'github',
              type: 'issue',
              number: 88,
              title: 'Verify identity join key',
              url: 'https://github.com/acme/alpha/issues/88'
            }
          ],
          lastActivityAt: historicalTs
        }
      ],
      cliTruncated: false,
      cliStatus: 'partial',
      omittedHosts: ['runtime:remote-1'],
      degradedReason: 'cli-omitted-hosts',
      lastHostSyncAt: SYNTHETIC_BASE_TIME,
      lastCliSyncAt: SYNTHETIC_BASE_TIME,
      agentsByWorkspace: new Map(),
      detachedAgents: [],
      previousSnapshot: null,
      settings: DEFAULT_SETTINGS
    })

    assert.equal(snap.uniqueIssueCount, 1)
    assert.equal(snap.issues[0].stale, false)
    assert.equal(snap.issues[0].lastObservedAt, historicalTs)
    assert.equal(snap.issues[0].nextAction, 'inspect-empty')
  })

  test('removes a deleted workspace only on a complete snapshot', () => {
    const initial = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME,
      hostWorkspaces: SYNTHETIC_HOST_WORKSPACES,
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: false,
      hostStatus: 'ok',
      cliWorktrees: SYNTHETIC_CLI_WORKTREES,
      cliTruncated: false,
      cliStatus: 'ok',
      omittedHosts: [],
      degradedReason: null,
      lastHostSyncAt: SYNTHETIC_BASE_TIME,
      lastCliSyncAt: SYNTHETIC_BASE_TIME,
      agentsByWorkspace: buildAgentsMap(),
      detachedAgents: [],
      previousSnapshot: null,
      settings: DEFAULT_SETTINGS
    })

    const afterRemoval = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME + 15_000,
      hostWorkspaces: SYNTHETIC_HOST_WORKSPACES.filter(
        (w) => w.id !== 'repo-beta::/synthetic/wt/beta-42'
      ),
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: false,
      hostStatus: 'ok',
      cliWorktrees: SYNTHETIC_CLI_WORKTREES.filter(
        (w) => w.id !== 'repo-beta::/synthetic/wt/beta-42'
      ),
      cliTruncated: false,
      cliStatus: 'ok',
      omittedHosts: [],
      degradedReason: null,
      lastHostSyncAt: SYNTHETIC_BASE_TIME + 15_000,
      lastCliSyncAt: SYNTHETIC_BASE_TIME + 15_000,
      agentsByWorkspace: buildAgentsMap(),
      detachedAgents: [],
      previousSnapshot: initial,
      settings: DEFAULT_SETTINGS
    })

    assert.equal(afterRemoval.uniqueIssueCount, 2)
    assert.equal(
      afterRemoval.issues.find((i) => i.canonicalKey === 'github:github.com:acme/beta#42'),
      undefined
    )
  })

  test('preserves previous issue links as stale when CLI becomes temporarily unavailable', () => {
    const initial = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME,
      hostWorkspaces: SYNTHETIC_HOST_WORKSPACES,
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: false,
      hostStatus: 'ok',
      cliWorktrees: SYNTHETIC_CLI_WORKTREES,
      cliTruncated: false,
      cliStatus: 'ok',
      omittedHosts: [],
      degradedReason: null,
      lastHostSyncAt: SYNTHETIC_BASE_TIME,
      lastCliSyncAt: SYNTHETIC_BASE_TIME,
      agentsByWorkspace: buildAgentsMap(),
      detachedAgents: [],
      previousSnapshot: null,
      settings: DEFAULT_SETTINGS
    })

    const cliDown = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME + 20_000,
      hostWorkspaces: SYNTHETIC_HOST_WORKSPACES,
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: false,
      hostStatus: 'ok',
      cliWorktrees: null,
      cliTruncated: false,
      cliStatus: 'unavailable',
      omittedHosts: [],
      degradedReason: 'cli-not-found',
      lastHostSyncAt: SYNTHETIC_BASE_TIME + 20_000,
      lastCliSyncAt: SYNTHETIC_BASE_TIME,
      agentsByWorkspace: buildAgentsMap(),
      detachedAgents: [],
      previousSnapshot: initial,
      settings: DEFAULT_SETTINGS
    })

    assert.equal(cliDown.uniqueIssueCount, 3)
    assert.equal(cliDown.sourceHealth.cli, 'unavailable')
    assert.equal(cliDown.issues.every((i) => i.stale), true)
  })

  test('extracts multiple links from one worktree and flags malformed GitHub issue links as ambiguous', () => {
    const malformed = extractWorktreeIssueLinks({
      projectId: 'local:no-github',
      linkedIssue: null,
      linkedWorkItem: null,
      linkedItems: [{ provider: 'github', type: 'issue', number: 77, url: 'not-a-url' }]
    })
    assert.equal(malformed.issues.length, 0)
    assert.equal(malformed.ambiguousReason, 'missing-repository-identity')
  })

  test('filters by project and searches by repository, number, or title', () => {
    const snap = reconcileSnapshot({
      now: SYNTHETIC_BASE_TIME,
      hostWorkspaces: SYNTHETIC_HOST_WORKSPACES,
      hostProjects: SYNTHETIC_PROJECTS,
      hostTruncated: false,
      hostStatus: 'ok',
      cliWorktrees: SYNTHETIC_CLI_WORKTREES,
      cliTruncated: false,
      cliStatus: 'ok',
      omittedHosts: [],
      degradedReason: null,
      lastHostSyncAt: SYNTHETIC_BASE_TIME,
      lastCliSyncAt: SYNTHETIC_BASE_TIME,
      agentsByWorkspace: buildAgentsMap(),
      detachedAgents: [],
      previousSnapshot: null,
      settings: DEFAULT_SETTINGS
    })

    const byProject = selectVisibleIssues(snap.issues, { project: 'acme/beta', search: '' })
    assert.equal(byProject.active.length, 1)
    assert.equal(byProject.active[0].repoFullName, 'acme/beta')

    const byNumber = selectVisibleIssues(snap.issues, { project: 'all', search: '#43' })
    assert.equal(byNumber.active.length, 1)
    assert.equal(byNumber.active[0].number, 43)

    const byTitle = selectVisibleIssues(snap.issues, { project: 'all', search: 'cursor drift' })
    assert.equal(byTitle.active.length, 1)
    assert.equal(byTitle.active[0].canonicalKey, 'github:github.com:acme/beta#42')
  })
})

test('Bots collection roots and nested state directories stay out of the folder list', () => {
  for (const path of ['~/.orca/bots', '/Users/example/.orca/bots/', '/home/user/.orca/bots/dev/subdir',
    '/root/.orca/bots/a/state/logs/', 'C:\\Users\\example\\.orca\\bots\\assistant\\state']) {
    assert.equal(isBotHome({ kind: 'folder', path }), true, path)
    assert.equal(isBotHome({ kind: 'worktree', path }), false, path)
  }
  for (const path of ['/Users/example/Bots', '/Users/example/.orca/bots-archive/task',
    '/home/user/project/.orca/bots/helper', '/root/.orca/bots/../projects']) {
    assert.equal(isBotHome({ kind: 'folder', path }), false, path)
  }
})

test('only unlinked local probes under the matching Orca isolation directory are excluded', () => {
  const root = '/Users/example/Library/Application Support/orca/chat-scratch/' + 'a'.repeat(32)
  const name = 'orca-probe-Example1'
  const probe = { kind: 'worktree' as const, name: 'main', project: name, projectId: 'repo:example',
    path: root + '/cli-isolation-Example1/' + name, hostId: 'local', id: 'probe', branch: 'main' }
  const hostWorkspaces = [probe, { ...probe, id: 'same-name', path: '/Users/example/projects/' + name },
    { ...probe, id: 'wrong-parent', path: root + '/cli-isolation-Example2/' + name },
    { ...probe, id: 'remote', hostId: 'runtime:test' }]
  const snap = buildSnapshot({}, { hostWorkspaces, cliWorktrees: [] })
  assert.deepEqual(snap.unassignedWorkspaces.map(w => w.workspaceId).sort(), ['remote', 'same-name', 'wrong-parent'])
  assert.equal(snap.sourceHealth.hosts?.find(h => h.id === 'local')?.worktrees, 2)
  const linked = buildSnapshot({}, { hostWorkspaces: [probe], cliWorktrees: [
    { ...probe, projectId: 'github:acme/tools', linkedIssue: 33 }
  ] })
  assert.equal(linked.issues[0].worktrees[0].workspaceId, probe.id)
  const cached = buildSnapshot()
  const base = cached.unassignedWorkspaces.find(w => w.reason === 'unlinked')!
  const old = { ...base, ...probe, workspaceId: probe.id, stale: true }
  cached.unassignedWorkspaces = [old]
  assert.equal(filterCachedWorkspaces(cached).unassignedWorkspaces.length, 0)
  const partial = buildSnapshot({}, { hostWorkspaces: [], hostTruncated: true, previousSnapshot: cached })
  assert.equal(partial.unassignedWorkspaces.length, 0)
  for (const change of [{ reason: 'ambiguous' as const }, { pullRequestNumbers: [1] }, { projectId: 'github:acme/tools' }]) {
    cached.unassignedWorkspaces = [{ ...old, ...change }]
    assert.equal(filterCachedWorkspaces(cached).unassignedWorkspaces.length, 1)
  }
})

test('only native Bot homes are excluded, including unknown hosts and degraded history', () => {
  const folder = { kind: 'folder' as const, name: 'Same name', branch: null,
    path: '/Users/example/.orca/bots/renamed', hostId: 'local', id: 'folder:example' }
  const baseline = buildSnapshot()
  const previous = buildSnapshot()
  const base = previous.unassignedWorkspaces[0]
  previous.unassignedWorkspaces = [
    { ...base, ...folder, workspaceId: 'folder:legacy', stale: true },
    { ...base, ...folder, workspaceId: 'paired:' + 'a'.repeat(64), path: 'Same name', hostId: 'remote' }
  ]
  const snap = buildSnapshot({}, {
    hostTruncated: true, previousSnapshot: previous,
    hostWorkspaces: [...SYNTHETIC_HOST_WORKSPACES, folder,
      { ...folder, id: 'folder:unknown', hostId: null, path: '/home/example/.orca/bots/renamed/' },
      { ...folder, id: 'folder:remote', hostId: 'remote', path: 'C:\\Users\\test\\.orca\\bots\\test' },
      { ...folder, id: 'folder:regular', path: '/Users/example/repo/.orca/bots/other' },
      { ...folder, id: 'real-worktree', kind: 'worktree' }]
  })
  assert.deepEqual(snap.unassignedWorkspaces.filter(w => w.name === folder.name).map(w => w.workspaceId).sort(),
    ['folder:regular', 'real-worktree'])
  assert.equal(snap.uniqueIssueCount, baseline.uniqueIssueCount)
  assert.equal(snap.issues.flatMap(i => i.agents).length, baseline.issues.flatMap(i => i.agents).length)
})

test('cached counts and stale carry-over exclude Bot homes but keep verified ordinary folders', () => {
  const old = buildSnapshot()
  const base = old.unassignedWorkspaces[0]
  const folder = { ...base, kind: 'folder' as const, workspaceId: 'paired:old', hostId: 'remote',
    name: 'Ordinary', path: 'Ordinary', agents: old.issues.flatMap(i => i.agents).slice(0, 1) }
  // Earlier versions checked only direct children and retained no path to recheck.
  const legacy = { ...folder, folderVerified: true as const, workspaceId: 'paired:legacy' }
  const safe = { ...folder, folderOutsideBots: true as const, workspaceId: 'paired:verified' }
  old.unassignedWorkspaces = [folder, legacy, safe, { ...folder, hostId: 'local', workspaceId: 'folder:old',
    path: '/Users/test/.orca/bots/old' }]
  old.sourceHealth.hosts = [
    { id: 'local', state: 'local', name: null, observedAt: 10, agents: 3, worktrees: 2 },
    { id: 'remote', state: 'paired', name: null, observedAt: 10, agents: 5, folderAgents: 3, worktrees: 1 }
  ]
  const cleaned = filterCachedWorkspaces(old)
  assert.deepEqual(cleaned.unassignedWorkspaces, [safe])
  assert.deepEqual(cleaned.sourceHealth.hosts!.map(h => [h.agents, h.worktrees, h.folderAgents ?? 0]), [[2,1,0], [3,1,1]])
  const partial = { previousSnapshot: cleaned, hostTruncated: true }
  assert.ok(buildSnapshot({}, partial).unassignedWorkspaces.some(w => w.workspaceId === safe.workspaceId))
  const excludedFolderKeys = new Set([hostKey(safe.hostId, safe.workspaceId)])
  assert.ok(!buildSnapshot({}, { ...partial, excludedFolderKeys }).unassignedWorkspaces.some(w => w.workspaceId === safe.workspaceId))
})
