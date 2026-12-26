import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import {
  SYNTHETIC_AGENTS_BY_WORKSPACE,
  SYNTHETIC_BASE_TIME,
  SYNTHETIC_CLI_WORKTREES,
  SYNTHETIC_HOST_WORKSPACES,
  SYNTHETIC_PROJECTS
} from './fixtures/discovery-fixtures'
import { WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE } from './fixtures/workflow-fixtures'
import { parseCliWorktreeListOutput } from './worker/cli-discovery'
import * as main from './worker'
import { activateWithOptions, deactivate } from './worker'

describe('Issue Monitor worker integration', () => {
  test('Bots directories do not reach agent discovery or create projects, even with working status', async () => {
    const folder = { kind: 'folder' as const, name: 'Bots', hostId: 'local', branch: null,
      status: { state: 'working' as const, lastActivityAt: SYNTHETIC_BASE_TIME, terminalCount: 1, unread: true } }
    const workspaces = [
      { ...folder, id: 'folder:collection', path: '/Users/test/.orca/bots' },
      { ...folder, id: 'folder:bot', path: '/Users/test/.orca/bots/assistant' },
      { ...folder, id: 'folder:helper', path: '/Users/test/.orca/bots/assistant/session' },
      { ...folder, id: 'folder:normal', path: '/Users/test/work/Bots' }
    ]
    const host = mockHost({ results: {
      'workspace.list': { workspaces, truncated: false }, 'project.list': { projects: [], truncated: false },
      'agents.list': { agents: [] }, 'statusBar.update': { ok: true }
    }, settings: { enableCliDiscovery: false } })
    const worker = await mountWorker(main, { host })
    try {
      const snap = await worker.request('issues.snapshot')
      assert.deepEqual(snap.unassignedWorkspaces.map(w => w.workspaceId), ['folder:normal'])
      assert.equal(snap.sourceHealth.hosts?.find(h => h.id === 'local')?.worktrees, 1)
      assert.equal(snap.uniqueIssueCount, 0)
      const calls = host.callsOf('agents.list')
      assert.ok(calls.length && calls.every(call => JSON.stringify(call).includes('folder:normal')))
    } finally { await worker.deactivate() }
  })

  test('parses valid, truncated, and malformed Orca CLI worktree JSON safely', () => {
    const ok = parseCliWorktreeListOutput(
      JSON.stringify({
        ok: true,
        result: {
          worktrees: SYNTHETIC_CLI_WORKTREES,
          truncated: false,
          hostScope: { hostIds: ['local'], omittedHostIds: [] }
        }
      }),
      SYNTHETIC_BASE_TIME
    )
    assert.equal(ok.status, 'ok')
    assert.equal(ok.worktrees?.length, SYNTHETIC_CLI_WORKTREES.length)

    const partial = parseCliWorktreeListOutput(
      JSON.stringify({
        ok: true,
        result: {
          worktrees: SYNTHETIC_CLI_WORKTREES.slice(0, 1),
          truncated: true,
          hostScope: { hostIds: ['local'], omittedHostIds: ['runtime:remote'] }
        }
      }),
      SYNTHETIC_BASE_TIME
    )
    assert.equal(partial.status, 'partial')
    assert.equal(partial.truncated, true)
    assert.deepEqual(partial.omittedHosts, ['runtime:remote'])

    const bad = parseCliWorktreeListOutput('not json', SYNTHETIC_BASE_TIME)
    assert.equal(bad.status, 'unavailable')
    assert.equal(bad.reason, 'cli-invalid-json')
  })

  test('reconciles issues, counts unique issues in status bar, reacts to live events, and recovers after restart', async () => {
    const host = mockHost({
      settings: {
        language: 'en',
        enableCliDiscovery: true,
        showUnassignedByDefault: false
      },
      results: {
        'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
        'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
        'agents.list': ({ workspaceId }: { workspaceId?: string }) => ({
          agents: workspaceId ? SYNTHETIC_AGENTS_BY_WORKSPACE[workspaceId] ?? [] : []
        }),
        'statusBar.update': { ok: true }
      }
    })

    const worker = await mountWorker(
      {
        default: (orca) =>
          activateWithOptions(orca, {
            now: () => SYNTHETIC_BASE_TIME,
            cliDiscoverer: async () => ({
              status: 'ok',
              worktrees: SYNTHETIC_CLI_WORKTREES,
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
    assert.equal(snap.uniqueIssueCount, 3)
    assert.equal(snap.attentionIssueCount, 2) // alpha#42 and alpha#43 share alpha-42-api waiting agent

    // Status bar counts unique issues (3), not worktrees (5) or agents (4)
    const statusCalls = host.callsOf('statusBar.update')
    assert.ok(statusCalls.length >= 1)
    const lastStatus = statusCalls[statusCalls.length - 1] as {
      id: string
      text: string
      tone: string
    }
    assert.equal(lastStatus.id, 'issue-summary')
    assert.equal(lastStatus.text, 'Issues: 3 (2 attn)')
    assert.equal(lastStatus.tone, 'warning')

    // Live agent.status.changed event updates beta#42 to blocked and pushes issues.updated to panels
    await worker.emit('agent.status.changed', {
      workspaceId: 'repo-beta::/synthetic/wt/beta-42',
      workspaceListId: 'repo-beta::/synthetic/wt/beta-42',
      paneKey: 'tab-beta:pane-1',
      terminalId: 'term-beta-42',
      title: 'Codex Sync',
      state: 'blocked',
      receivedAt: SYNTHETIC_BASE_TIME + 5_000,
      sessionId: 'sess-beta-42'
    })

    const updatedSnap = await worker.request('issues.snapshot')
    assert.equal(updatedSnap.attentionIssueCount, 3)
    const beta = updatedSnap.issues.find(
      (i) => i.canonicalKey === 'github:github.com:acme/beta#42'
    )
    assert.equal(beta?.primaryActivity, 'blocked')
    assert.ok(worker.posts.some((p) => p.event === 'issues.updated'))

    // Command runs cleanly
    const cmdOut = await worker.command('issue-monitor.refresh')
    assert.equal(typeof cmdOut, 'string')

    // Panel locale hint syncs status bar wording when language setting is 'auto'
    host.respond('settings.get', {
      settings: { language: 'auto', enableCliDiscovery: true, showUnassignedByDefault: false }
    })
    await worker.request('issues.refresh', { reason: 'locale-check', locale: 'zh-CN' })
    const zhStatus = host.callsOf('statusBar.update').at(-1) as { text: string }
    assert.match(zhStatus.text, /待处理/)
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()

    // Simulate worker restart when CLI is temporarily unavailable: cached links recover as stale!
    const restarted = await mountWorker(
      {
        default: (orca) =>
          activateWithOptions(orca, {
            now: () => SYNTHETIC_BASE_TIME + 30_000,
            cliDiscoverer: async () => ({
              status: 'unavailable',
              worktrees: null,
              truncated: false,
              omittedHosts: [],
              reason: 'cli-not-found',
              observedAt: SYNTHETIC_BASE_TIME + 30_000
            })
          }),
        deactivate
      },
      { host }
    )

    const recovered = await restarted.request('issues.snapshot')
    assert.equal(recovered.uniqueIssueCount, 3)
    assert.equal(recovered.sourceHealth.cli, 'unavailable')
    assert.equal(recovered.issues.every((i) => i.stale), true)
    assert.deepEqual(restarted.refusals, [])
    await restarted.deactivate()
  })

  test('default activate works cleanly in Host API fallback mode when CLI discovery is disabled', async () => {
    const host = mockHost({
      settings: { enableCliDiscovery: false },
      results: {
        'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES.slice(0, 1), truncated: false },
        'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
        'agents.list': { agents: SYNTHETIC_AGENTS_BY_WORKSPACE['repo-alpha::/synthetic/wt/alpha-42-api'] },
        'statusBar.update': { ok: true }
      }
    })

    const worker = await mountWorker(main, { host })
    const snap = await worker.request('issues.snapshot')
    assert.equal(snap.sourceHealth.cli, 'disabled')
    assert.equal(snap.sourceHealth.workflowFeed, 'disabled')
    assert.equal(snap.settings.enableWorkflowFeed, false)
    assert.equal(snap.uniqueIssueCount, 0)
    assert.equal(snap.unassignedWorkspaces.length, 1)
    assert.equal(snap.unassignedWorkspaces[0].agents.length, 2)
    assert.equal(await worker.request('issues.githubSync', { enabled: true, scope: 'all-monitored-issues' }), true)
    assert.equal(await worker.request('issues.githubSync', { enabled: false, scope: 'all-monitored-issues' }), true)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('loads opt-in bounded workflow feed and recovers cached workflow events as stale on restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-issue-monitor-worker-wf-'))
    const feedPath = join(dir, 'snapshot.json')
    try {
      await writeFile(feedPath, JSON.stringify(WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE), 'utf8')

      const host = mockHost({
        settings: {
          language: 'en',
          enableCliDiscovery: true,
          showUnassignedByDefault: false,
          enableWorkflowFeed: true,
          workflowFeedPath: feedPath
        },
        results: {
          'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
          'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
          'agents.list': ({ workspaceId }: { workspaceId?: string }) => ({
            agents: workspaceId ? SYNTHETIC_AGENTS_BY_WORKSPACE[workspaceId] ?? [] : []
          }),
          'statusBar.update': { ok: true }
        }
      })

      const worker = await mountWorker(
        {
          default: (orca) =>
            activateWithOptions(orca, {
              now: () => SYNTHETIC_BASE_TIME,
              cliDiscoverer: async () => ({
                status: 'ok',
                worktrees: SYNTHETIC_CLI_WORKTREES,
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
      assert.equal(snap.sourceHealth.workflowFeed, 'ok')
      assert.equal(
        snap.sourceHealth.workflowEventCount,
        WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE.events.length
      )
      await worker.deactivate()

      // Remove source file and restart worker -> recovers cached workflow events as stale
      await unlink(feedPath)
      const restarted = await mountWorker(
        {
          default: (orca) =>
            activateWithOptions(orca, {
              now: () => SYNTHETIC_BASE_TIME + 15_000,
              cliDiscoverer: async () => ({
                status: 'ok',
                worktrees: SYNTHETIC_CLI_WORKTREES,
                truncated: false,
                omittedHosts: [],
                reason: null,
                observedAt: SYNTHETIC_BASE_TIME + 15_000
              })
            }),
          deactivate
        },
        { host }
      )

      const recovered = await restarted.request('issues.snapshot')
      assert.equal(recovered.sourceHealth.workflowFeed, 'stale')
      assert.equal(recovered.sourceHealth.workflowDegradedReason, 'source-unavailable')
      assert.equal(
        recovered.sourceHealth.workflowEventCount,
        WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE.events.length
      )
      await restarted.deactivate()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

test('reads omitted host display names without accepting arbitrary CLI arguments', () => {
  const data = parseCliWorktreeListOutput(JSON.stringify({ ok: true, result: { worktrees: [],
    hostScope: { hostIds: ['local'], omittedHostIds: ['runtime:one', 'runtime:two'],
      omittedHostSelectors: [
        { hostId: 'runtime:one', selector: '--environment example' },
        { hostId: 'runtime:two', selector: '--environment example --other-argument' }
      ] }
  }}), SYNTHETIC_BASE_TIME)
  assert.equal(data.status, 'partial')
  assert.deepEqual(data.hosts, [{ id: 'local', name: null }, { id: 'runtime:one', name: 'example' },
    { id: 'runtime:two', name: null }])
})

test('an aborted refresh drops stale activity from both Issue flags and status bar counts', async () => {
  let fail = false
  const host = mockHost({ settings: { enableCliDiscovery: true }, results: {
    'workspace.list': { workspaces: SYNTHETIC_HOST_WORKSPACES, truncated: false },
    'project.list': { projects: SYNTHETIC_PROJECTS, truncated: false },
    'agents.list': ({ workspaceId }: { workspaceId: string }) => ({
      agents: SYNTHETIC_AGENTS_BY_WORKSPACE[workspaceId] ?? []
    }),
    'statusBar.update': { ok: true }
  } })
  const worker = await mountWorker({
    default: orca => activateWithOptions(orca, {
      now: () => SYNTHETIC_BASE_TIME,
      cliDiscoverer: async () => {
        if (fail) throw new Error('interrupted read')
        return { status: 'ok', worktrees: SYNTHETIC_CLI_WORKTREES, truncated: false,
          omittedHosts: [], reason: null, observedAt: SYNTHETIC_BASE_TIME }
      }
    }), deactivate
  }, { host })
  try {
    assert.equal((await worker.request('issues.snapshot')).attentionIssueCount, 2)
    fail = true
    const stale = await worker.request('issues.refresh', { reason: 'test' })
    assert.equal(stale.sourceHealth.host, 'stale')
    assert.equal(stale.attentionIssueCount, 0)
    assert.equal(stale.workingIssueCount, 0)
    assert.ok(stale.issues.every(i => i.stale && !i.needsAttention && !i.hasConcurrentWork &&
      !i.counts.waiting && !i.counts.working && !i.counts.blocked))
    fail = false
    assert.equal((await worker.request('issues.refresh', { reason: 'test' })).attentionIssueCount, 2)
  } finally { await worker.deactivate() }
})

test('one 30s schedule shares refresh work, recovers after failure and stops at deactivation', async () => {
  let tick!: () => Promise<void>
  let scheduled = 0
  let stopped = 0
  let reads = 0
  let release!: () => void
  let started!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  const reading = new Promise<void>(resolve => { started = resolve })
  const worker = await mountWorker({
    default: orca => activateWithOptions(orca, {
      scheduleInterval: (run, ms) => {
        assert.equal(ms, 30_000)
        scheduled++
        tick = run
        return { dispose: () => { stopped++ } }
      },
      cliDiscoverer: async () => {
        reads++
        if (reads === 2) { started(); await slow }
        if (reads === 3) throw new Error('private diagnostic')
        return { status: 'ok', worktrees: [], truncated: false, omittedHosts: [], reason: null, observedAt: Date.now() }
      }
    }),
    deactivate
  }, { host: mockHost({ settings: { enableCliDiscovery: true },
    results: { 'workspace.list': { workspaces: [], truncated: false } } }) })
  try {
    assert.equal(scheduled, 1)
    assert.equal(reads, 1)
    const pending = tick()
    await reading
    const manual = worker.request('issues.refresh', { reason: 'panel-button' })
    const next = tick()
    release()
    await Promise.all([pending, manual, next])
    assert.equal(reads, 2)
    await tick()
    assert.equal(reads, 3)
    assert.equal(worker.posts.at(-1)?.event, 'issues.updated')
    assert.equal((await worker.request('issues.snapshot')).sourceHealth.host, 'stale')
    assert.equal(JSON.stringify(worker.posts).includes('private diagnostic'), false)
    await tick()
    assert.equal(reads, 4)
    assert.equal((await worker.request('issues.snapshot')).sourceHealth.host, 'ok')
    assert.equal(scheduled, 1)
  } finally {
    release()
    await worker.deactivate()
  }
  assert.equal(stopped, 1)
  await tick()
  assert.equal(reads, 4)
})
