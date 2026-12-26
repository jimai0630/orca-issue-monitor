import { afterEach, assert, describe, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { SYNTHETIC_BASE_TIME, SYNTHETIC_CLI_WORKTREES } from './fixtures/discovery-fixtures'
import {
  agentMenuSnapshot,
  buildSnapshot,
  completedSnapshot,
  mergeSnapshot,
  multiHostSnapshot,
  labId,
  runningPartialSnapshot,
  turnResultsSnapshot,
  workflowDeliverySnapshot,
  workflowSnapshot
} from './fixtures/panel-fixtures'
import type { AgentActionRequest, MonitorSnapshot, NavigateRequest, NavigateResult } from './protocol'
import * as panelModule from './panel'

let panel: TestPanel | undefined
afterEach(async () => {
  await panel?.unmount()
  panel = undefined
})

describe('Searchable bilingual Issue Monitor sidebar panel (Issues #4 & #5)', () => {
  test('renders attention-first issues, separates stage from activity, searches, filters by project, and switches languages', async () => {
    const snap = buildSnapshot()
    const host = mockHost({
      requests: {
        'issues.snapshot': () => snap,
        'issues.refresh': () => snap
      }
    })

    panel = await mount(panelModule, { host, locale: 'en-US', theme: 'dark' })

    // Waiting wins over concurrent work. An idle, ended turn still counts as open.
    assert.ok(panel.find({ testId: 'filter:all', text: /All\s*3/ }))
    assert.ok(panel.find({ testId: 'filter:attention', text: /Attn\s*2/ }))
    assert.ok(panel.find({ testId: 'filter:progress', text: 'Active' }))
    assert.ok(panel.find({ testId: 'filter:merge', text: 'Merge' }))
    assert.ok(panel.find({ testId: 'query:snapshot', type: 'IconButton' }))
    assert.ok(panel.find({ text: /2 active/ }))
    assert.equal(panel.find({ text: /Local preview|Inspect idle worktree/ }), null)
    assert.ok(panel.find({ type: 'ListItem', text: /Claude API.*Waiting/ }))
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Sync/ }), null)

    await panel.press({ testId: 'filter:attention' })
    assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
    await panel.press({ testId: 'filter:progress' })
    assert.ok(panel.find({ type: 'EmptyState', label: 'No matching results' }))
    await panel.press({ text: 'Clear filters' })
    assert.equal(panel.find({ testId: 'filter:all' })?.props.current, true)

    // Same issue number in two projects must keep independent disclosure state.
    await panel.press({ testId: 'repo:acme/alpha' })
    assert.equal(panel.find({ text: /Stabilize reconnect queue/ }), null)
    await panel.press({ type: 'ListItem', text: /#42.*Fix incremental sync/ })
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Idle/ }))
    await panel.press({ testId: 'repo:acme/alpha' })
    assert.ok(panel.find({ text: /Stabilize reconnect queue/ }))
    await panel.press({ text: /1 agent/ })
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Sync/ }), null)

    await panel.type({ label: 'Search issues' }, '#43')
    assert.ok(panel.find({ testId: 'filter:all', text: /All\s*3/ }))
    assert.ok(panel.find({ type: 'ListItem', text: /#43.*Audit retry/ }))
    assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
    await panel.type({ label: 'Search issues' }, '', { replace: true })
    await panel.press({ testId: 'query:filters' })
    await panel.select({ label: 'Project' }, 'acme/beta')
    assert.ok(panel.find({ testId: 'repo:acme/beta' }))
    assert.equal(panel.find({ testId: 'repo:acme/alpha' }), null)
    assert.ok(panel.find({ testId: 'filter:all', text: /All\s*1/ }))

    await panel.press({ text: '中文' })
    assert.ok(panel.find({ text: 'Issue 监控' }))
    assert.ok(panel.find({ testId: 'filter:merge', text: '待合并' }))
    assert.equal(panel.find({ type: 'Text', text: /缺少有效状态/ }), null)
    await panel.press({ testId: 'query:snapshot' })
    assert.ok(panel.find({ type: 'Text', text: /1 项缺少有效状态/ }))
    assert.equal(panel.find({ type: 'Badge', text: '待识别' }), null)
    await panel.press({ text: '1 Agent' })
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*空闲/ }))
    assert.equal(panel.find({ text: /本地预览|复核空闲工作树/ }), null)
    await panel.press({ text: 'EN' })
    assert.equal(panel.find({ testId: 'filter:all' })?.props.current, true)
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Idle/ }))

    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('keeps the completed list reachable with no confirmed closures, even on an empty status tab', async () => {
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => buildSnapshot() } }),
      locale: 'en-US',
      theme: 'light'
    })
    await panel.press({ testId: 'filter:progress' })
    await panel.press({ testId: 'filter:completed', text: 'Done' })
    assert.ok(panel.find({ type: 'Text', text: /GitHub sync is off/ }))
    await panel.press({ testId: 'filter:all' })
    assert.ok(panel.find({ testId: 'repo:acme/beta' }))
    await panel.press({ text: '中文' })
    await panel.press({ testId: 'filter:completed', text: '已完成' })
    assert.ok(panel.find({ type: 'Text', text: /空闲或本轮完成，都不会将 Issue 标为已完成/ }))
    await panel.post('issues.updated', runningPartialSnapshot())
    assert.ok(panel.find({ type: 'Text', text: /暂无已完成的 Issue。已关闭/ }))
    await panel.post('issues.updated', completedSnapshot())
    assert.ok(panel.find({ testId: 'filter:completed', text: /已完成\s*1/ }))
    assert.ok(panel.find({ testId: 'repo:acme/beta' }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
  })

  test('groups GitHub-confirmed closures independently and reveals completed-only search results', async () => {
    const snap = completedSnapshot()
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => snap } }),
      locale: 'en-US',
      theme: 'dark'
    })
    assert.ok(panel.find({ testId: 'filter:all', text: /All\s*3/ }))
    assert.ok(panel.find({ testId: 'filter:attention', text: /Attn\s*2/ }))
    assert.ok(panel.find({ testId: 'filter:progress', text: 'Active' }))
    assert.ok(panel.find({ testId: 'filter:completed', text: /Done\s*1/ }))
    assert.ok(panel.find({ testId: 'filter:merge', text: 'Merge' }))
    assert.ok(panel.find({ testId: 'repo:acme/beta' }))
    assert.ok(panel.find({ label: 'Completed (1)' }))
    assert.equal(panel.find({ testId: 'title:github:github.com:acme/beta#42' }), null)
    await panel.type({ label: 'Search issues' }, 'cursor drift')
    assert.ok(panel.find({ testId: 'title:github:github.com:acme/beta#42' }))
    assert.equal(panel.find({ type: 'EmptyState' }), null)
    await panel.press({ type: 'ListItem', text: /#42.*Fix incremental sync/ })
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Idle/ }))
    await panel.toggle({ label: 'Completed (1)' })
    assert.equal(panel.find({ testId: 'title:github:github.com:acme/beta#42' }), null)
    await panel.type({ label: 'Search issues' }, '', { replace: true })
    await panel.press({ testId: 'filter:attention' })
    assert.equal(panel.find({ label: 'Completed (1)' }), null)
    assert.ok(panel.find({ testId: 'repo:acme/alpha' }))
    await panel.press({ testId: 'filter:completed' })
    assert.equal(panel.find({ testId: 'repo:acme/alpha' }), null)
    assert.equal(panel.findAll({ testId: 'repo:acme/beta' }).length, 1)
    assert.equal(panel.find({ label: 'Completed (1)' }), null)
    await panel.press({ testId: 'query:filters' })
    await panel.select({ label: 'Project' }, 'acme/alpha')
    assert.ok(panel.find({ testId: 'filter:completed', text: 'Done' }))
    assert.ok(panel.find({ type: 'Text', text: /No completed issues match/ }))
    assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('shows verified merge candidates once, keeps unmatched issues under All and retires stale readiness', async () => {
    const snap = mergeSnapshot()
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'zh-CN', theme: 'dark'
    })
    assert.ok(panel.find({ testId: 'filter:all', text: /全部\s*3/ }))
    assert.ok(panel.find({ testId: 'filter:attention', text: /待处理\s*2/ }))
    assert.ok(panel.find({ testId: 'filter:progress', text: '进行中' }))
    await panel.press({ testId: 'filter:merge', text: /待合并\s*1/ })
    assert.ok(panel.find({ type: 'Badge', text: '待合并' }))
    assert.ok(panel.find({ type: 'Badge', text: /PR #108/ }))
    assert.equal(panel.find({ testId: 'repo:acme/alpha' }), null)
    await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 60_001 })
    assert.ok(panel.find({ testId: 'filter:merge', text: '待合并' }))
    assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
    await panel.press({ testId: 'filter:all' })
    assert.equal(panel.find({ type: 'Badge', text: '待识别' }), null)
    assert.ok(panel.find({ type: 'Text', text: /GitHub.*过期/ }))
    await panel.press({ type: 'ListItem', text: /Fix incremental sync/ })
    assert.ok(panel.find({ type: 'Text', text: /GitHub.*过期/ }))
    assert.equal(panel.find({ type: 'Badge', text: /PR #108/ }), null)
    assert.deepEqual(panel.errors, [])
  })

  test('renders six localized turn states without promoting the issue or losing independent shortcuts', async () => {
    const snap = turnResultsSnapshot()
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'zh-CN', theme: 'light'
    })
    assert.ok(panel.find({ testId: 'filter:completed', text: '已完成' }))
    assert.ok(panel.find({ testId: 'filter:attention', text: /待处理\s*1/ }))
    assert.equal(panel.find({ label: '过期 (2)' }), null)
    const rows = [
      ['success', '已完成', 'Completed'], ['failure', '执行失败', 'Failed'],
      ['sess-alpha-42-tests', '运行中', 'Running'], ['sess-alpha-42-api', '待确认', 'Waiting'],
      ['gemini-1', '空闲', 'Idle'], ['old-1', '已过期', 'Expired']
    ]
    for (const [id, zh] of rows) assert.ok(panel.find({ testId: 'session:' + id, text: new RegExp(zh) }))
    for (const [id] of rows) {
      const locate = panel.find({ testId: 'locate:session:' + id })
      assert.equal(locate?.props.disabled, id === 'old-1')
      assert.ok(panel.find({ testId: 'detail:session:' + id }))
      const trash = panel.find({ testId: 'remove:session:' + id })
      assert.equal(trash?.props.icon, 'delete')
      assert.equal(trash?.props.disabled, id !== 'gemini-1' && id !== 'old-1')
    }
    const dots = () => panel!.findAll({ type: 'Image' }).map(img => String(img.props.src))
      .filter(src => src.startsWith('assets/status-')).sort()
    const expected = ['completed', 'failed', 'running', 'running', 'waiting'].map(s => 'assets/status-' + s + '.png')
    assert.deepEqual(dots(), expected)
    await panel.emit('theme', { colorScheme: 'dark' })
    assert.deepEqual(dots(), expected)
    await panel.press({ text: 'EN' })
    for (const [id, , en] of rows) assert.ok(panel.find({ testId: 'session:' + id, text: new RegExp(en) }))
    await panel.press({ testId: 'filter:completed' })
    assert.equal(panel.find({ testId: 'session:success' }), null)
    assert.ok(panel.find({ type: 'Text', text: /No completed issues/ }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
  })

  test('finds sessions inside collapsed projects and idle issues without changing normal disclosure', async () => {
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => buildSnapshot() } }),
      locale: 'en-US', theme: 'light'
    })
    const repo = { testId: 'repo:acme/beta' }
    const session = { testId: 'session:sess-beta-42' }
    const search = { label: 'Search issues' }
    await panel.press(repo)
    await panel.type(search, 'codex sync')
    assert.ok(panel.find(session))
    assert.ok(panel.find({ text: '1 matching session' }))
    await panel.press(repo)
    assert.equal(panel.find(session), null)
    await panel.press(repo)
    assert.ok(panel.find(session))
    await panel.press({ testId: 'detail:session:sess-beta-42' })
    await panel.type(search, '', { replace: true })
    assert.equal(panel.find({ text: /Fix incremental sync/ }), null)
    await panel.press(repo)
    assert.equal(panel.find(session), null)
    await panel.press({ type: 'ListItem', text: /Fix incremental sync/ })
    assert.ok(panel.find(session))
    assert.equal(panel.find({ text: /Original name/ }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('reveals matching completed and stale sessions even when active issues match too', async () => {
    const snap = agentMenuSnapshot()
    const other = buildSnapshot().issues.find((issue) => issue.repoFullName === 'acme/beta')!
    const archived = snap.issues[0]
    snap.issues = [{ ...archived, completed: true, needsAttention: false,
      agents: archived.agents.filter(a => a.stale || a.turnEnded),
      github: completedSnapshot().issues.find(i => i.completed)!.github }, { ...other, title: 'Old review 1' }]
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => snap } }),
      locale: 'zh-CN', theme: 'dark'
    })
    const search = { label: '搜索 Issue' }
    const stale = { testId: 'session:old-1' }
    assert.equal(panel.find(stale), null)
    await panel.type(search, 'Old review 1')
    assert.ok(panel.find({ testId: 'repo:acme/beta' }))
    assert.ok(panel.find({ testId: 'title:' + archived.canonicalKey }))
    assert.ok(panel.find(stale))
    assert.ok(panel.find({ text: '匹配 1 个会话' }))
    assert.equal(panel.find({ text: '清理过期记录' }), null)
    assert.equal(panel.find({ label: '过期 (2)' }), null)
    await panel.type(search, 'Old review', { replace: true })
    assert.ok(panel.find(stale))
    assert.ok(panel.find({ text: '匹配 2 个会话' }))
    assert.equal(panel.find({ text: '清理过期记录' }), null)
    await panel.type(search, 'Gemini CLI', { replace: true })
    assert.ok(panel.find({ testId: 'session:gemini-1' }))
    assert.ok(panel.find(stale))
    await panel.type(search, '', { replace: true })
    assert.equal(panel.find({ testId: 'title:' + archived.canonicalKey }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('shows Orca marks alongside product names and keeps row actions on a theme change', async () => {
    const snap = agentMenuSnapshot()
    snap.agentArtwork = ['codex-light', 'codex-dark', 'antigravity', 'claude', 'gemini']
    const codex = snap.issues[0].agents.find((agent) => agent.agentKind === 'codex')!
    codex.title = 'Review changes'
    const host = mockHost({ requests: { 'issues.snapshot': () => snap } })
    panel = await mount(panelModule, { host, locale: 'en-US', theme: 'dark' })
    const images = () => panel!.findAll({ type: 'Image' }).map((item) => String(item.props.src))
      .filter(src => src.startsWith('assets/agents/')).sort()
    const sights = () => panel!.findAll({ type: 'Image' })
      .filter(img => String(img.props.src).startsWith('assets/locate-'))
    const expected = (theme: 'light' | 'dark') => [
      'assets/agents/antigravity.png', ...Array(3).fill('assets/agents/claude.png'),
      'assets/agents/codex-' + theme + '.png', 'assets/agents/gemini.png'
    ]
    assert.deepEqual(images(), expected('dark'))
    assert.deepEqual(sights().map(i => i.props.src), Array(6).fill('assets/locate-dark.png'))
    assert.ok(sights().some(i => /Focus original session.*Codex.*Review changes/.test(String(i.props.alt))))
    assert.ok(sights().some(i => /Open conversation.*Claude/.test(String(i.props.alt))))
    assert.equal(panel.find({ type: 'IconButton', label: /Jump acme\/alpha#42/ })?.props.icon, 'open-external')
    assert.ok(panel.find({ testId: codex.sessionKey, text: /Codex.*Review changes/ }))
    assert.equal(panel.find({ testId: codex.sessionKey })?.props.icon, undefined)
    assert.equal(panel.findAll({ type: 'Box' }).filter(({ props }) =>
      props.width === 14 && props.height === 14 && props.shrink === false).length, 6)
    assert.ok(panel.find({ testId: 'detail:' + codex.sessionKey, label: /Codex.*Review changes/ }))
    assert.ok(panel.find({ type: 'ListItem', text: /Gemini CLI.*Write tests/ }))
    assert.ok(panel.find({ type: 'ListItem', text: /Antigravity.*UI review/ }))
    assert.ok(panel.find({ type: 'ListItem', text: /Claude Code.*Claude API/ }))
    assert.equal(panel.find({ type: 'ListItem', text: /Claude Code.*Claude API/ })?.props.icon, undefined)
    await panel.press({ testId: 'detail:' + codex.sessionKey })
    assert.ok(panel.find({ type: 'Text', text: /Original name.*Review changes/ }))
    await panel.emit('theme', { colorScheme: 'light' })
    assert.deepEqual(images(), expected('light'))
    assert.deepEqual(sights().map(i => i.props.src), Array(6).fill('assets/locate-light.png'))
    // Never substitute the opposite theme or a missing image for a native fallback.
    await panel.post('issues.updated', { ...snap, agentArtwork: ['codex-dark', 'gemini'] })
    assert.deepEqual(images(), ['assets/agents/gemini.png'])
    assert.equal(panel.find({ testId: codex.sessionKey, text: /Codex.*Review changes/ })?.props.icon, 'agent')
    assert.equal(panel.find({ type: 'ListItem', text: /Antigravity.*UI review/ })?.props.icon, 'agent')
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('keeps stale and detached artwork independent of live session actions', async () => {
    const snap = agentMenuSnapshot()
    snap.agentArtwork = ['codex-dark', 'antigravity']
    const stale = snap.issues[0].agents.find((a) => a.paneReused)!
    stale.agentKind = 'agy'
    snap.detachedAgents = [{ ...snap.detachedAgents[0], agentKind: 'codex' }]
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US', theme: 'dark'
    })
    await panel.type({ label: 'Search issues' }, 'Old review 1')
    assert.ok(panel.find({ testId: stale.sessionKey, text: /Antigravity.*Old review 1/ }))
    assert.equal(panel.findAll({ type: 'Image' }).filter((img) =>
      img.props.src === 'assets/agents/antigravity.png').length, 2)
    await panel.press({ testId: 'detail:' + stale.sessionKey })
    assert.ok(panel.find({ text: /pane now belongs to another session/ }))
    assert.equal(panel.find({ testId: 'locate:' + stale.sessionKey })?.props.disabled, true)
    assert.equal(panel.find({ testId: 'recheck:' + stale.sessionKey }), null)
    await panel.type({ label: 'Search issues' }, '', { replace: true })
    assert.ok(panel.find({ testId: stale.sessionKey }))
    await panel.toggle({ label: 'Detached agents (1)' })
    assert.equal(panel.findAll({ type: 'Image' }).filter((img) =>
      img.props.src === 'assets/agents/codex-dark.png').length, 2)
    assert.equal(panel.find({ testId: snap.detachedAgents[0].sessionKey })?.props.onPress, undefined)
    for (const key of ['locate:', 'remove:']) {
      assert.equal(panel.find({ testId: key + snap.detachedAgents[0].sessionKey })?.props.disabled, true)
    }
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('uses native category icons and provider names when no local artwork is present', async () => {
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': agentMenuSnapshot } }),
      locale: 'en-US',
      theme: 'dark'
    })
    assert.ok(panel.find({ type: 'ListItem', text: /Claude Code.*Claude API.*Waiting/ }))
    for (const name of ['Claude Code', 'Antigravity', 'Gemini CLI', 'Codex']) {
      assert.equal(panel.find({ type: 'ListItem', text: new RegExp(name) })?.props.icon, 'agent')
    }
    assert.equal(panel.findAll({ type: 'Image' }).some(img => String(img.props.src).startsWith('assets/agents/')), false)
    assert.ok(panel.find({ type: 'ListItem', text: /Gemini CLI.*Write tests.*Idle/ }))
    assert.equal(panel.find({ type: 'ListItem', text: /⠋|Issue #42/ }), null)
    const snap = agentMenuSnapshot()
    const issue = snap.issues[0]
    snap.agentArtwork = ['codex-dark', 'claude', 'antigravity']
    issue.agents = [
      { ...issue.agents[0], agentKind: null, title: 'Terminal 2', sessionKey: 'terminal:2', sessionId: null },
      { ...issue.agents[0], agentKind: null, title: 'Claude Code', sessionKey: 'session:other' },
      { ...issue.agents[0], agentKind: 'codex', title: null, sessionKey: 'ws-status:2', sessionId: null },
      { ...issue.agents[0], agentKind: 'custom', title: 'Codex', sessionKey: 'session:custom' }
    ]
    await panel.post('issues.updated', snap)
    assert.equal(panel.find({ testId: 'terminal:2' })?.props.icon, 'terminal')
    assert.equal(panel.find({ testId: 'session:other' })?.props.icon, 'info')
    assert.equal(panel.find({ testId: 'ws-status:2' })?.props.icon, 'activity')
    assert.equal(panel.find({ testId: 'session:custom' })?.props.icon, 'agent')
    assert.equal(panel.findAll({ type: 'Image' }).some(img => String(img.props.src).startsWith('assets/agents/')), false)
    await panel.post('issues.updated', completedSnapshot())
    assert.equal(panel.findAll({ type: 'Image' }).some(img => String(img.props.src).startsWith('assets/agents/')), false)
    assert.ok(panel.find({ type: 'ListItem', text: /Antigravity.*UI review.*Running/ }))
    await panel.toggle({ label: 'Detached agents (1)' })
    const detached = panel.find({ type: 'ListItem', text: /Detached Agent.*Waiting/ })
    assert.equal(detached?.props.icon, 'info')
    assert.equal(detached?.props.onPress, undefined)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('one press on the row or independent shortcut verifies exactly one original session', async () => {
    const snap = agentMenuSnapshot()
    const blocked = snap.issues[0].agents.find(a => a.sessionId === 'sess-alpha-42-ui')!
    blocked.rawState = blocked.activityState = 'blocked'
    const calls: AgentActionRequest[] = []
    const jumps: NavigateRequest[] = []
    panel = await mount(panelModule, {
      locale: 'en-US', theme: 'light',
      host: mockHost({ requests: {
        'issues.snapshot': snap,
        'issues.navigate': (input: NavigateRequest) => {
          jumps.push(input)
          return { status: 'focused', kind: 'terminal', workspaceId: input.workspaceId!,
            sessionId: input.sessionId!, terminalId: input.terminalId! }
        },
        'issues.agentAction': (req: AgentActionRequest) => { calls.push(req); return 'located' }
      } })
    })
    assert.equal(panel.findAll({ type: 'IconButton' }).some(btn => btn.props.icon === 'more'), false)
    assert.equal(panel.find({ text: /Focus only|close it in Orca|Original name/ }), null)
    for (const id of ['sess-alpha-42-tests', 'sess-alpha-42-api', 'sess-alpha-42-ui']) {
      const key = 'session:' + id
      const agent = snap.issues[0].agents.find(a => a.sessionKey === key)!
      const expected = { workspaceId: agent.workspaceId, sessionId: id, terminalId: agent.terminalId }
      const label = agent.activityState === 'working' ? /Focus original session · / : /Open conversation · /
      assert.ok(panel.find({ testId: 'locate:' + key, type: 'ListItem' }))
      assert.ok(panel.find({ type: 'List', label }))
      assert.equal(panel.find({ testId: 'detail:' + key })?.props.icon, 'info')
      assert.equal(panel.find({ testId: 'remove:' + key })?.props.disabled, true)
      assert.equal(panel.find({ testId: 'recheck:' + key }), null)
      await panel.press({ testId: 'detail:' + key })
      assert.ok(panel.find({ testId: 'detail:' + key, label: /Hide details/ }))
      assert.equal(jumps.length, 0)
      await panel.press({ testId: key })
      assert.equal(panel.find({ text: /Original name/ }), null)
      await panel.press({ testId: 'locate:' + key })
      assert.deepEqual(jumps.splice(0), [expected, expected])
      assert.equal(calls.length, 0)
    }
    const key = 'session:gemini-1'
    assert.ok(panel.find({ type: 'Toolbar', label: /Session actions · Gemini CLI/ }))
    assert.deepEqual(panel.findAll({ type: 'IconButton' })
      .filter(btn => btn.key?.endsWith(':' + key)).map(btn => btn.props.icon), ['info', 'delete'])
    await panel.press({ testId: 'detail:' + key })
    assert.ok(panel.find({ type: 'Text', text: /Original name.*alpha-42-api.*Write tests/ }))
    assert.ok(panel.find({ type: 'Text', text: /Turn ended/ }))
    await panel.press({ testId: 'detail:' + key })
    assert.equal(panel.find({ text: /Original name/ }), null)
    const remove = panel.find({ testId: 'remove:' + key, label: /Close idle terminal.*Gemini CLI/ })
    assert.equal(remove?.props.variant, 'ghost')
    assert.equal(remove?.props.tone, 'danger')
    assert.equal(remove?.props.icon, 'delete')
    assert.equal(calls.length, 0)
    await panel.press({ testId: key })
    await panel.press({ testId: 'locate:' + key })
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0], calls[1])
    assert.equal(calls[0].action, 'locate-to-close')
    assert.equal(calls[0].confirmed, true)
    assert.equal(calls[0].targets[0].sessionKey, key)
    assert.equal(jumps.length, 0)
    assert.equal(panel.find({ text: /manually|Focus only|Original name/ }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('never falls back to a generic jump if the idle turn changed or cannot be verified', async () => {
    const snap = agentMenuSnapshot()
    const calls: AgentActionRequest[] = []
    const jumps: NavigateRequest[] = []
    panel = await mount(panelModule, {
      locale: 'zh-CN', theme: 'light',
      host: mockHost({ requests: {
        'issues.snapshot': snap,
        'issues.agentAction': (req: AgentActionRequest) => { calls.push(req); return 'changed' },
        'issues.navigate': (req: NavigateRequest) => { jumps.push(req); throw new Error('Unexpected jump') }
      } })
    })
    const key = 'session:gemini-1'
    assert.ok(panel.find({ type: 'List', label: /定位原会话.*Gemini CLI/ }))
    await panel.press({ testId: 'locate:' + key })
    assert.deepEqual(calls.map(r => r.action), ['locate-to-close'])
    assert.ok(panel.find({ text: /会话或状态已变化/ }))
    assert.equal(panel.find({ text: /已定位|已从面板移除/ }), null)
    const issue = snap.issues[0]
    await panel.post('issues.updated', {
      ...snap, issues: [{ ...issue, agents: issue.agents.map(a => ({ ...a, stateStartedAt: null })) }]
    })
    assert.equal(panel.find({ testId: 'locate:' + key })?.props.disabled, true)
    assert.equal(panel.find({ testId: 'remove:' + key })?.props.disabled, true)
    assert.ok(panel.find({ testId: 'recheck:' + key }))
    await panel.press({ testId: key })
    assert.ok(panel.find({ text: /无法核实会话身份/ }))
    assert.equal(calls.length, 1)
    assert.deepEqual(jumps, [])
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('expired records clear with one click and undo survives an empty search', async () => {
    const snap = agentMenuSnapshot()
    const issue = snap.issues[0]
    const key = 'session:old-0'
    const history = issue.agents.find(a => a.sessionKey === key)!
    Object.assign(history, { rawState: 'done', turnEnded: true, lastOutcome: 'success' })
    const calls: AgentActionRequest[] = []
    const undo: string[] = []
    let jumps = 0
    panel = await mount(panelModule, {
      locale: 'en-US', theme: 'dark',
      host: mockHost({ requests: {
        'issues.snapshot': snap,
        'issues.navigate': () => { jumps++; throw new Error('Unexpected jump') },
        'issues.agentAction': (req: AgentActionRequest) => {
          calls.push(req)
          return { status: 'removed', undoId: 'receipt' }
        },
        'issues.undoRemoval': ({ undoId }) => { undo.push(undoId); return 'restored' }
      } })
    })
    await panel.type({ label: 'Search issues' }, 'Old review 0')
    assert.equal(panel.find({ testId: 'locate:' + key })?.props.disabled, true)
    assert.equal(panel.find({ testId: 'recheck:' + key }), null)
    await panel.press({ testId: 'detail:' + key, label: /Details · Ended/ })
    assert.ok(panel.find({ text: /Turn ended/ }))
    const trash = { testId: 'remove:' + key, label: /Clear only this monitor record.*Old review 0/ }
    assert.equal(panel.find(trash)?.props.icon, 'delete')
    await panel.press(trash)
    assert.deepEqual(calls.map(req => [req.action, req.confirmed, req.targets[0].sessionKey]),
      [['dismiss-stale', false, key]])
    assert.equal(panel.find({ text: /Remove locally|Only the local list changes|Turn ended/ }), null)
    assert.ok(panel.find({ text: 'Undo' }))
    await panel.post('issues.updated', {
      ...snap, issues: [{ ...issue, agents: issue.agents.filter(a => a !== history) }]
    })
    assert.equal(panel.find({ testId: key }), null)
    await panel.press({ type: 'Button', text: 'Undo' })
    assert.deepEqual(undo, ['receipt'])
    assert.equal(panel.find({ text: 'Undo' }), null)
    await panel.post('issues.updated', snap)
    assert.ok(panel.find(trash))
    assert.equal(calls.length, 1)
    assert.equal(jumps, 0)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('one press closes an idle terminal without a prompt or undo, expired records still support undo', async () => {
    const snap = agentMenuSnapshot()
    const calls: AgentActionRequest[] = []
    const undo: string[] = []
    let jumps = 0
    panel = await mount(panelModule, {
      locale: 'zh-CN', theme: 'light',
      host: mockHost({ requests: {
        'issues.snapshot': snap,
        'issues.navigate': () => { jumps++; throw new Error('Unexpected jump') },
        'issues.agentAction': (req: AgentActionRequest) => {
          calls.push(req)
          if (req.action === 'close-idle') return 'closed'
          return { status: 'removed', undoId: 'idle' }
        },
        'issues.undoRemoval': ({ undoId }) => {
          undo.push(undoId)
          return undo.length === 1 ? 'incomplete' : 'restored'
        }
      } })
    })
    await panel.press({ testId: 'remove:session:gemini-1' })
    assert.deepEqual(calls.map(r => [r.action, r.confirmed, r.targets.map(t => t.sessionKey)]),
      [['close-idle', false, ['session:gemini-1']]])
    assert.equal(panel.find({ text: /关闭并移除|确认关闭|没有关闭权限|撤销/ }), null)
    assert.ok(panel.find({ text: /终端已关闭/ }))
    await panel.press({ testId: 'remove:session:old-0' })
    await panel.press({ testId: 'filter:merge' })
    await panel.press({ text: '撤销' })
    assert.ok(panel.find({ text: /数据不完整/ }))
    await panel.press({ text: '撤销' })
    assert.equal(panel.find({ text: '撤销' }), null)
    assert.deepEqual(undo, ['idle', 'idle'])
    assert.equal(jumps, 0)
    assert.deepEqual(calls.map(r => r.action), ['close-idle', 'dismiss-stale'])
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('blocks close on partial snapshots and gives a safe alternative for missing identity', async () => {
    const snap = agentMenuSnapshot()
    const calls: AgentActionRequest[] = []
    panel = await mount(panelModule, {
      locale: 'en-US', theme: 'light',
      host: mockHost({ requests: {
        'issues.snapshot': snap,
        'issues.agentAction': (req: AgentActionRequest) => { calls.push(req); return 'removed' }
      } })
    })
    const partial = { ...snap, sourceHealth: { ...snap.sourceHealth, hostTruncated: true } }
    const remove = { testId: 'remove:session:gemini-1' }
    assert.ok(panel.find(remove))
    await panel.post('issues.updated', partial)
    assert.equal(panel.find({ text: 'Remove locally' }), null)
    assert.equal(panel.find({ testId: 'locate:session:gemini-1' })?.props.disabled, true)
    assert.equal(panel.find(remove)?.props.disabled, true)
    assert.ok(panel.find({ testId: 'recheck:session:gemini-1' }))
    await panel.post('issues.updated', { ...snap, settings: { ...snap.settings, enableCliDiscovery: false } })
    assert.equal(panel.find(remove)?.props.disabled, true)
    await panel.post('issues.updated', { ...snap, issues: snap.issues.map(i =>
      ({ ...i, worktrees: i.worktrees.map(t => ({ ...t, kind: 'folder' as const })) })) })
    assert.equal(panel.find(remove)?.props.disabled, true)
    await panel.post('issues.updated', snap)
    assert.equal(panel.find({ text: 'Remove locally' }), null)
    assert.ok(panel.find(remove))
    await panel.press(remove)
    assert.deepEqual(calls.map(c => c.action), ['close-idle'])
    assert.equal(panel.find({ text: 'Close and remove' }), null)
    await panel.post('issues.updated', partial)
    await panel.post('issues.updated', snap)
    assert.equal(panel.find({ text: 'Close and remove' }), null)
    const issue = snap.issues[0]
    await panel.post('issues.updated', {
      ...snap, issues: [{ ...issue, agents: issue.agents.map((a) => ({ ...a, terminalId: null })) }]
    })
    await panel.press({ testId: 'detail:session:gemini-1' })
    assert.ok(panel.find({ text: /Cannot verify this session/ }))
    assert.ok(panel.find({ text: 'Open workspace' }))
    assert.ok(panel.find({ testId: 'recheck:session:gemini-1' }))
    assert.equal(panel.find({ testId: 'locate:session:gemini-1' })?.props.disabled, true)
    assert.equal(panel.find(remove)?.props.disabled, true)
    assert.equal(calls.length, 1)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('keeps expired rows inline and dismisses a reused pane record directly', async () => {
    const snap = agentMenuSnapshot()
    const calls: AgentActionRequest[] = []
    panel = await mount(panelModule, { locale: 'zh-CN', host: mockHost({ requests: {
      'issues.snapshot': snap,
      'issues.agentAction': (req: AgentActionRequest) => { calls.push(req); return { status: 'removed', undoId: 'old' } }
    } }) })
    assert.equal(panel.find({ type: 'Collapsible', label: /过期/ }), null)
    assert.ok(panel.find({ testId: 'session:old-0', text: /已过期/ }))
    assert.ok(panel.find({ testId: 'recheck:session:old-0' }))
    assert.equal(panel.find({ testId: 'locate:session:old-1' })?.props.disabled, true)
    assert.equal(panel.find({ testId: 'remove:session:old-1' })?.props.disabled, false)
    await panel.press({ testId: 'detail:session:old-1' })
    assert.ok(panel.find({ text: /窗格已复用/ }))
    await panel.press({ testId: 'remove:session:old-1' })
    assert.ok(panel.find({ text: '撤销' }))
    assert.deepEqual(calls.map(r => r.action), ['dismiss-stale'])
    assert.deepEqual(panel.errors, [])
  })

  test('shows all source problems on request and keeps card choices across updates', async () => {
    const snap = runningPartialSnapshot()
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => snap } }),
      theme: 'light',
      locale: 'en-US'
    })
    assert.equal(panel.find({ type: 'Callout' }), null)
    await panel.press({ testId: 'query:snapshot' })
    assert.ok(panel.find({ type: 'Callout', text: /Incomplete host coverage/ }))
    assert.ok(panel.find({ type: 'Callout', text: /GitHub is unreachable/ }))
    await panel.press({ testId: 'query:snapshot' })
    assert.equal(panel.find({ type: 'Callout' }), null)

    assert.ok(panel.find({ testId: 'filter:progress', text: /Active\s*1/ }))
    await panel.press({ testId: 'filter:progress' })
    assert.equal(panel.find({ testId: 'repo:acme/alpha' }), null)
    const beta = snap.issues.find((issue) => issue.repoFullName === 'acme/beta')!
    assert.ok(panel.findAll({ type: 'Box' }).some((box) =>
      box.props.width === 3 && box.props.background === 'accent'
    ))
    assert.ok(panel.find({ text: /1 active/ }))
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Running/ }))
    await panel.press({ testId: `title:${beta.canonicalKey}` })
    await panel.post('issues.updated', snap)
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Sync/ }), null)
    await panel.press({ text: /1 agent/ })
    assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync/ }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
  })

  test('keeps local PR readiness separate from pending remote CI on a collapsed card', async () => {
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': workflowDeliverySnapshot } }),
      theme: 'dark',
      locale: 'en-US'
    })
    assert.ok(panel.find({ testId: 'filter:merge', text: 'Merge' }))
    await panel.press({ testId: 'filter:progress' })
    assert.equal(panel.find({ type: 'ListItem', text: /Codex Sync/ }), null)
    assert.equal(panel.find({ testId: 'github:github.com:acme/beta#42' })?.props.border, true)
    assert.ok(panel.find({ type: 'Badge', text: 'Ready locally' }))
    assert.ok(panel.find({ type: 'Badge', text: 'PR #107 · CI pending' }))
    assert.ok(panel.find({ text: /Unverified checks: windows-smoke/ }))
    const segments = panel.findAll({ type: 'Box' }).filter((box) => box.props.height === 4)
    assert.equal(segments.length, 5)
    assert.ok(segments.every((box) => box.props.background === 'accent'))
    await panel.press({ type: 'ListItem', text: /Fix incremental sync/ })
    assert.equal(panel.find({ text: 'Delivery: Waiting for CI' }), null)
    assert.equal(panel.findAll({ type: 'Text', text: /PR #107.*CI pending/ }).length, 1)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
  })

  test('sends exact agent identity and never dispatches a reused anonymous terminal handle', async () => {
    const snap = buildSnapshot()
    const idle = snap.issues.find((issue) => issue.repoFullName === 'acme/beta')!
    const agent = idle.agents[0]
    Object.assign(agent, { activityState: 'working', rawState: 'working', turnEnded: false })
    const navCalls: NavigateRequest[] = []
    panel = await mount(panelModule, {
      host: mockHost({
        requests: {
          'issues.snapshot': () => snap,
          'issues.navigate': (req: NavigateRequest): NavigateResult => {
            navCalls.push(req)
            return {
              status: 'stale', reason: 'terminal-missing', message: 'No terminal',
              fallbackWorkspaceId: agent.workspaceId, fallbackWorkspaceName: null
            }
          }
        }
      }),
      locale: 'en-US'
    })
    await panel.press({ testId: agent.sessionKey })
    assert.deepEqual(navCalls, [{
      workspaceId: agent.workspaceId, sessionId: agent.sessionId, terminalId: agent.terminalId
    }])
    assert.ok(panel.find({ type: 'Callout', text: /terminal pane is no longer open/ }))

    const reused = {
      ...agent, agentKind: 'Custom', sessionId: null, live: false, paneReused: true, stale: true
    }
    await panel.post('issues.updated', { ...snap, issues: [{ ...idle, agents: [reused] }] })
    assert.equal(panel.find({ testId: agent.sessionKey }), null)
    await panel.press({ testId: `title:${idle.canonicalKey}` })
    assert.equal(panel.find({ label: 'Stale (1)' }), null)
    assert.ok(panel.find({ testId: 'detail:' + agent.sessionKey, label: /Expired.*Custom.*Codex Sync/ }))
    await panel.press({ testId: agent.sessionKey, text: /Custom.*Codex Sync/ })
    assert.equal(navCalls.length, 1)
    assert.ok(panel.find({ type: 'Text', text: /pane now belongs to another session/ }))
    assert.ok(panel.find({ testId: 'remove:' + agent.sessionKey }))
    assert.equal(panel.find({ testId: 'recheck:' + agent.sessionKey }), null)
    assert.equal(panel.find({ testId: 'locate:' + agent.sessionKey })?.props.disabled, true)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('renders empty, loading, degraded, long-title, and collapsed completed states cleanly in light and dark themes', async () => {
    // 1. Loading state
    const loadingSnap = buildSnapshot({ loading: true })
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => loadingSnap } }),
      theme: 'light',
      locale: 'en-US'
    })
    assert.ok(panel.find({ text: 'Loading linked issues…' }))
    assert.deepEqual(panel.errors, [])
    await panel.unmount()

    // 2. Empty state in zh-CN dark theme
    const emptySnap = buildSnapshot({
      issues: [],
      projects: [],
      unassignedWorkspaces: [],
      uniqueIssueCount: 0,
      attentionIssueCount: 0,
      workingIssueCount: 0
    })
    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => emptySnap } }),
      theme: 'dark',
      locale: 'zh-CN'
    })
    assert.ok(panel.find({ label: '暂无已关联的 GitHub Issue' }))
    await panel.press({ testId: 'filter:completed' })
    assert.ok(panel.find({ type: 'Text', text: /暂无已完成的 Issue/ }))
    assert.deepEqual(panel.errors, [])
    await panel.unmount()

    // 3. Degraded CLI unavailable + long title + completed row collapsed by default
    const base = completedSnapshot()
    const degradedWithCompleted: MonitorSnapshot = {
      ...base,
      issues: [
        {
          ...base.issues[0],
          title:
            'Extremely long synthetic issue title designed to test truncation and wrapping inside a 320px and 420px Orca sidebar panel without overflow'
        },
        {
          ...base.issues[2],
          completed: true,
          title: 'Archived synthetic issue kept collapsed by default'
        }
      ],
      sourceHealth: {
        ...base.sourceHealth,
        cli: 'unavailable',
        degradedReason: 'cli-not-found'
      }
    }

    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => degradedWithCompleted } }),
      theme: 'light',
      locale: 'en-US'
    })

    assert.equal(panel.find({ type: 'Callout' }), null)
    await panel.press({ testId: 'query:snapshot' })
    assert.ok(panel.find({ type: 'Callout', text: /Local Orca CLI unavailable/ }))
    await panel.press({ testId: 'query:snapshot' })
    assert.equal(panel.find({ type: 'Callout' }), null)
    assert.ok(panel.find({ text: /Extremely long synthetic issue title/ }))
    // Completed section header exists and stays collapsed by default
    const completedCollapsible = panel.find({ type: 'Collapsible', label: 'Completed (1)' })
    assert.ok(completedCollapsible)
    assert.equal(panel.find({ type: 'ListItem', text: /Archived synthetic/ }), null)
    await panel.toggle({ label: 'Completed (1)' })
    assert.ok(panel.find({ testId: 'repo:acme/beta' }))
    assert.ok(panel.find({ type: 'ListItem', text: /Archived synthetic/ }))
    assert.equal(panel.find({ label: 'Unassigned workspaces (2)' }), null)
    await panel.press({ testId: 'trees:acme/alpha' })
    assert.ok(panel.find({ text: /alpha-scratch/ }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('presents live destination chooser on multi-target jump and safe workspace fallback on reused pane', async () => {
    const snap = buildSnapshot()
    const navCalls: NavigateRequest[] = []

    const host = mockHost({
      requests: {
        'issues.snapshot': () => snap,
        'issues.refresh': () => snap,
        'issues.navigate': (input: unknown): NavigateResult => {
          const req = input as NavigateRequest
          navCalls.push(req)
          if (req.issueKey) {
            return {
              status: 'choose',
              reason: 'multiple-targets',
              targets: [
                {
                  kind: 'terminal',
                  workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
                  workspaceName: 'alpha-42-api',
                  branch: 'feat/issue-42-api',
                  terminalId: 'term-alpha-42-waiting',
                  sessionId: 'sess-alpha-42-api',
                  agentTitle: 'Claude API',
                  activityState: 'waiting',
                  label: 'alpha-42-api · Claude API'
                },
                {
                  kind: 'terminal',
                  workspaceId: 'repo-alpha::/synthetic/wt/alpha-42-ui',
                  workspaceName: 'alpha-42-ui',
                  branch: 'feat/issue-42-ui',
                  terminalId: 'term-alpha-42-ui',
                  sessionId: 'sess-alpha-42-ui',
                  agentTitle: 'Claude UI',
                  activityState: 'working',
                  label: 'alpha-42-ui · Claude UI'
                }
              ]
            }
          }
          if (req.preferWorkspaceOnly) {
            return {
              status: 'focused',
              kind: 'workspace',
              workspaceId: req.workspaceId!,
              terminalId: null,
              sessionId: null
            }
          }
          return {
            status: 'stale',
            reason: 'pane-reused',
            message: 'Pane reused',
            fallbackWorkspaceId: 'repo-alpha::/synthetic/wt/alpha-42-api',
            fallbackWorkspaceName: 'alpha-42-api'
          }
        }
      }
    })

    panel = await mount(panelModule, { host, locale: 'en-US', theme: 'dark' })

    // Press Jump on first issue -> opens destination chooser
    await panel.press({ type: 'IconButton', label: 'Jump acme/alpha#42' })
    assert.deepEqual(navCalls[0], { issueKey: snap.issues[0].canonicalKey })
    assert.ok(panel.find({ label: 'Choose a live destination' }))

    // Pick destination -> worker reports pane-reused -> offers Open workspace fallback
    await panel.press({ label: 'alpha-42-api · Claude API' })
    assert.ok(panel.find({ type: 'Callout', text: /Could not focus target directly/ }))
    assert.ok(panel.find({ text: /pane was reused/i }))

    // Click Open workspace fallback -> succeeds and clears stale notice
    await panel.press({ role: 'button', text: 'Open workspace' })
    assert.equal(panel.find({ type: 'Callout', text: /Could not focus target directly/ }), null)
    assert.equal(navCalls.length, 3)
    assert.equal(navCalls[2].preferWorkspaceOnly, true)

    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('renders workflow stages, revision 2 pending decision, interrupted handoff, superseded history, and never offers panel approvals (Issue #8)', async () => {
    const wfSnap = workflowSnapshot({
      schemaVersion: 1,
      eventId: 'evt-beta42-handoff',
      issue: {
        provider: 'github',
        host: 'github.com',
        owner: 'acme',
        repo: 'beta',
        number: 42,
        title: 'Fix incremental sync cursor drift in beta service'
      },
      run: { id: 'run-beta42-1' },
      sequence: 1,
      stage: 'review',
      revision: 1,
      actor: {
        kind: 'workflow',
        name: 'Beta Coordinator',
        workspaceId: 'repo-beta::/synthetic/wt/beta-42',
        terminalId: 'term-beta-42-old',
        sessionId: 'sess-beta-42'
      },
      observedAt: SYNTHETIC_BASE_TIME - 1_000,
      summary: 'Handoff to reviewer interrupted after reconnect.',
      action: { kind: 'handoff', label: 'Verify handoff', handoffState: 'interrupted' },
      outcome: { status: 'handoff-interrupted' }
    })

    const navRequests: NavigateRequest[] = []
    const host = mockHost({
      requests: {
        'issues.snapshot': () => wfSnap,
        'issues.refresh': () => wfSnap,
        'issues.navigate': (input: unknown): NavigateResult => {
          const req = input as NavigateRequest
          navRequests.push(req)
          return {
            status: 'focused',
            kind: 'terminal',
            workspaceId: req.workspaceId ?? 'repo-alpha::/synthetic/wt/alpha-42-api',
            terminalId: 'term-reconnected-live',
            sessionId: req.sessionId ?? null
          }
        }
      }
    })

    panel = await mount(panelModule, { host, locale: 'en-US', theme: 'dark' })

    // Stage, revision, review rounds, and distinct pauses rendered
    assert.ok(panel.find({ text: 'Rework · Rev 2 · 2 review rounds' }))
    const segments = panel.findAll({ type: 'Box' }).filter((box) => box.props.height === 4)
    assert.equal(segments.length, 10)
    assert.deepEqual(segments.slice(0, 5).map((box) => box.props.background), [
      'accent', 'accent', 'accent', 'warning', 'muted'
    ])
    assert.ok(panel.find({ type: 'Callout', text: /Requested decision · Approve revision 2/ }))
    assert.ok(panel.find({ type: 'Callout', text: /Uncertain handoff · Verify handoff/ }))
    assert.ok(panel.find({ text: /panel is read-only/i }))

    // Never renders an Approve or Reject button in the panel
    const allButtons = panel.findAll({ role: 'button' })
    for (const btn of allButtons) {
      const label = JSON.stringify(btn)
      assert.equal(/"Approve"|"Reject"|"Confirm approval"/i.test(label), false)
    }

    // Stage history collapsible includes both active and superseded events
    const historyCollapsible = panel.find({
      type: 'Collapsible',
      label: 'Stage history (6 active · 1 superseded)'
    })
    assert.ok(historyCollapsible)
    assert.equal(panel.find({ type: 'Text', text: /Earlier run completed/ }), null)
    await panel.toggle({ label: 'Stage history (6 active · 1 superseded)' })
    assert.ok(panel.find({ text: 'Current run: Run 2' }))
    assert.ok(panel.find({ type: 'Text', text: /Earlier run completed/ }))
    await panel.toggle({ label: 'Stage history (6 active · 1 superseded)' })
    assert.equal(panel.find({ type: 'Text', text: /Earlier run completed/ }), null)

    // Jump to original conversation passes session/workspace/terminal hints for live re-resolution
    const jumpConvButtons = panel.findAll({ role: 'button', text: 'Jump to original conversation' })
    assert.ok(jumpConvButtons.length >= 2)
    await panel.press(jumpConvButtons[0])
    assert.equal(navRequests.length, 1)
    assert.equal(navRequests[0].sessionId, 'sess-alpha-42-api')
    assert.equal(navRequests[0].workspaceId, 'repo-alpha::/synthetic/wt/alpha-42-api')

    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })

  test('renders GitHub delivery phases, merged-with-blocker warning, and offline degraded banner (Issue #10)', async () => {
    const base = buildSnapshot()
    const withGitHub: MonitorSnapshot = {
      ...base,
      issues: [
        {
          ...base.issues[0],
          github: {
            issueState: 'closed',
            issueClosedReason: 'COMPLETED',
            matchedPrs: [
              {
                number: 105,
                title: 'Fix reconnect queue',
                url: 'https://github.com/acme/alpha/pull/105',
                state: 'merged',
                ciState: 'passing',
                headRepoFullName: 'acme/alpha',
                headBranch: 'feat/issue-42-api',
                matchConfidence: 'explicit-link',
                failedChecks: [],
                pendingChecks: []
              }
            ],
            ambiguousPrs: [],
            primaryPr: {
              number: 105,
              title: 'Fix reconnect queue',
              url: 'https://github.com/acme/alpha/pull/105',
              state: 'merged',
              ciState: 'passing',
              headRepoFullName: 'acme/alpha',
              headBranch: 'feat/issue-42-api',
              matchConfidence: 'explicit-link',
              failedChecks: [],
              pendingChecks: []
            },
            deliveryPhase: 'merged-with-blocker',
            hasRemainingWorkflowBlocker: true,
            stale: true,
            syncedAt: SYNTHETIC_BASE_TIME - 30_000,
            errorKind: 'offline'
          }
        }
      ],
      sourceHealth: {
        ...base.sourceHealth,
        github: 'stale',
        githubErrorKind: 'offline'
      }
    }

    panel = await mount(panelModule, {
      host: mockHost({ requests: { 'issues.snapshot': () => withGitHub } }),
      theme: 'dark',
      locale: 'en-US'
    })

    assert.equal(panel.find({ type: 'Callout', text: /GitHub status sync degraded/ }), null)
    await panel.press({ testId: 'query:snapshot' })
    assert.ok(panel.find({ type: 'Callout', text: /GitHub status sync degraded/ }))
    assert.ok(panel.find({ text: /GitHub is unreachable/i }))
    assert.equal(panel.find({ text: 'Delivery: PR merged · blocker remains' }), null)
    assert.equal(panel.find({ type: 'Badge', text: 'PR #105 · Merged · CI passing' }), null)
    assert.ok(panel.find({ type: 'Text', text: /GitHub data expired|No current workflow/ }))
    assert.equal(panel.find({ text: 'Ready locally' }), null)
    assert.equal(panel.find({ text: /local workflow blocker still requires attention/i }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  })
})

test('repeated historical labels show distinct tasks and last-seen time', async () => {
  const snap = agentMenuSnapshot()
  const old = snap.issues[0].agents.filter(a => a.stale)
  old.forEach((a, i) => { a.title = 'Codex'; a.agentKind = 'codex'; a.taskTitle = 'Review ' + i })
  snap.sourceHealth.cli = 'partial'
  snap.sourceHealth.omittedHosts = ['remote']
  panel = await mount(panelModule, { locale: 'zh-CN', theme: 'dark',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  assert.equal(panel.find({ label: '过期 (2)' }), null)
  for (const [i, a] of old.entries()) {
    assert.ok(panel.find({ testId: a.sessionKey, text: new RegExp('Review ' + i) }))
    assert.ok(panel.find({ testId: 'detail:' + a.sessionKey, label: /过期/ }))
  }
  await panel.press({ testId: 'detail:' + old[0].sessionKey })
  assert.ok(panel.find({ text: /最近观测/ }))
  assert.ok(panel.find({ text: /仅清除这条监控记录，保留历史对话，可撤销/ }))
  assert.equal(panel.find({ type: 'Badge', text: '过期' }), null)
})

test('matching sessions only hides siblings, preserves cleanup boundaries and resets on clear', async () => {
  const snap = agentMenuSnapshot()
  panel = await mount(panelModule, { locale: 'zh-CN', theme: 'light',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  const search = { label: '搜索 Issue' }
  await panel.type(search, 'Old review 1')
  await panel.toggle({ label: '仅看匹配会话' })
  assert.ok(panel.find({ testId: 'session:old-1' }))
  assert.equal(panel.find({ testId: 'session:old-0' }), null)
  assert.equal(panel.find({ testId: 'session:gemini-1' }), null)
  assert.equal(panel.find({ text: '清理过期记录' }), null)
  await panel.type(search, 'is:waiting', { replace: true })
  assert.ok(panel.find({ testId: 'session:sess-alpha-42-api' }))
  assert.equal(panel.find({ testId: 'session:sess-alpha-42-tests' }), null)
  await panel.type(search, '', { replace: true })
  assert.ok(panel.find({ testId: 'session:gemini-1' }))
  assert.equal(panel.find({ label: '仅看匹配会话' }), null)
  assert.deepEqual(panel.errors, [])
})

test('search exposes the second unassigned agent without changing issue counts', async () => {
  const snap = buildSnapshot()
  const ws = snap.unassignedWorkspaces[0]
  ws.agents = [snap.issues[0].agents[0], {
    ...snap.issues[0].agents[0], sessionKey: 'session:extra', title: 'Narrow result'
  }]
  panel = await mount(panelModule, { locale: 'en-US', theme: 'dark',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  await panel.type({ label: 'Search issues' }, 'Narrow result')
  assert.ok(panel.find({ text: /Narrow result/, type: 'ListItem' }))
  assert.ok(panel.find({ testId: 'filter:all', text: /All\s*3/ }))
  assert.equal(panel.find({ type: 'EmptyState', label: 'No matching results' }), null)
  assert.deepEqual(panel.errors, [])
})

test('searching 70 issues makes all 210 sessions reachable within the panel node budget', async () => {
  const snap = agentMenuSnapshot()
  const base = snap.issues[0]
  const sample = base.agents.find(a => a.agentKind === 'codex')!
  snap.agentArtwork = ['codex-dark']
  snap.issues = Array.from({ length: 70 }, (_, i) => ({
    ...base, canonicalKey: 'issue-' + i, number: i + 1, completed: false, needsAttention: false,
    primaryActivity: 'idle', counts: { waiting: 0, working: 0, blocked: 0, idle: 3, unknown: 0 },
    agents: [0, 1, 2].map(j => ({ ...sample, title: 'Codex', activityState: 'idle' as const,
      rawState: 'done' as const, turnEnded: true, sessionKey: 'session:' + i + '-' + j,
      sessionId: i + '-' + j, terminalId: 'term-' + i + '-' + j }))
  }))
  panel = await mount(panelModule, { locale: 'en-US', theme: 'dark',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  const search = { label: 'Search issues' }
  await panel.type(search, 'Codex')
  const seen = new Set<string>()
  for (let i = 0; i < 70; i++) {
    assert.deepEqual(panel.errors, [])
    const items = panel.findAll({ type: 'ListItem' })
    const buttons = new Set([...items, ...panel.findAll({ type: 'IconButton' })].map(btn => btn.key))
    for (const row of items) {
      if (!row.key?.startsWith('session:')) continue
      for (const action of ['locate', 'detail', 'remove']) {
        assert.ok(buttons.has(action + ':' + row.key))
      }
      seen.add(row.key)
    }
    const next = panel.find({ testId: 'next:active' })
    if (!next || next.props.disabled) break
    await panel.press(next)
  }
  assert.deepEqual([...seen].sort(), snap.issues.flatMap(i => i.agents.map(a => a.sessionKey)).sort())
  await panel.type(search, '', { replace: true })
  assert.ok(panel.find({ testId: 'title:issue-0' }))
  assert.equal(panel.findAll({ type: 'Image' }).length, 0)
  assert.deepEqual(panel.errors, [])
})

test('a long history is paged and never offers removal of hidden rows', async () => {
  const snap = agentMenuSnapshot()
  const issue = snap.issues[0]
  const old = issue.agents.find(a => a.stale)!
  issue.agents = Array.from({ length: 45 }, (_, i) => ({
    ...old, title: 'History ' + i, sessionKey: 'session:history-' + i, sessionId: 'history-' + i
  }))
  panel = await mount(panelModule, { locale: 'en-US', theme: 'light',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  await panel.type({ label: 'Search issues' }, 'is:stale')
  assert.ok(panel.find({ text: '45 matching sessions' }))
  assert.equal(panel.find({ testId: 'session:history-44' }), null)
  assert.equal(panel.find({ text: 'Clear stale records' }), null)
  await panel.press({ testId: 'next:agents:' + issue.canonicalKey })
  assert.equal(panel.find({ testId: 'session:history-0' }), null)
  assert.equal(panel.find({ text: 'Clear stale records' }), null)
  assert.deepEqual(panel.errors, [])
})

test('a structured Issue lookup works after a session-only search', async () => {
  panel = await mount(panelModule, { locale: 'en-US',
    host: mockHost({ requests: { 'issues.snapshot': () => buildSnapshot() } }) })
  const field = { label: 'Search issues' }
  await panel.type(field, 'Codex')
  await panel.toggle({ label: 'Matching sessions only' })
  await panel.type(field, '#43', { replace: true })
  assert.ok(panel.find({ type: 'ListItem', text: /#43.*Audit retry/ }))
  assert.deepEqual(panel.errors, [])
})

test('host, project, status and session search use one scope and remote controls are read-only', async () => {
  const snap = multiHostSnapshot()
  const beta = snap.issues.find(i => i.repo === 'beta')!
  const remote = beta.agents.filter(a => a.remoteHostId)
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US', theme: 'light'
  })
  assert.ok(panel.find({ testId: 'filter:all', text: /All\s*3/ }))
  assert.ok(panel.find({ testId: 'filter:attention', text: /Attn\s*3/ }))
  assert.ok(panel.find({ type: 'Badge', text: '2 hosts' }))
  assert.ok(panel.find({ type: 'Button', text: /5 agents/ }))
  assert.ok(panel.find({ testId: 'remove:session:sess-beta-42' }))
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: 'Project' }, 'acme/beta')
  await panel.select({ label: 'Host' }, labId)
  assert.ok(panel.find({ testId: 'filter:all', text: /All\s*1/ }))
  assert.ok(panel.find({ testId: 'filter:attention', text: /Attn\s*1/ }))
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.find({ text: 'Lab · Connection unknown' }))
  await panel.press({ testId: 'query:filters' })
  assert.equal(panel.find({ testId: 'session:sess-beta-42' }), null)
  assert.equal(panel.find({ type: 'IconButton', label: /Jump acme\/beta/ }), null)
  assert.equal(panel.find({ label: 'Stale (2)' }), null)
  for (const a of remote) {
    assert.ok(panel.find({ testId: 'detail:' + a.sessionKey }))
    assert.equal(panel.find({ testId: 'recheck:' + a.sessionKey }), null)
    for (const key of ['locate:', 'remove:']) assert.equal(panel.find({ testId: key + a.sessionKey })?.props.disabled, true)
  }
  assert.equal(panel.find({ text: 'Clear stale records' }), null)
  await panel.type({ label: 'Search issues' }, 'Remote approval')
  assert.ok(panel.find({ type: 'ListItem', text: /Remote approval/ }))
  await panel.press({ testId: 'filter:attention' })
  await panel.select({ label: 'Host' }, 'local')
  assert.ok(panel.find({ testId: 'filter:attention', text: 'Attn' }))
  assert.equal(panel.find({ type: 'ListItem', text: /Remote approval/ }), null)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
})

test('linked numbers are searchable and shown only after opening the issue details', async () => {
  const snap = buildSnapshot()
  const beta = snap.issues.find(i => i.repo === 'beta')!
  beta.localReadiness.existingPrNumbers = [6, 9, 10, 11]
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'zh-CN', theme: 'dark'
  })
  await panel.type({ label: '搜索 Issue' }, 'PR #11')
  assert.ok(panel.find({ testId: 'title:' + beta.canonicalKey }))
  assert.equal(panel.find({ type: 'Badge', text: '待识别' }), null)
  assert.equal(panel.find({ text: /仅关联|已关联 PR|#11/ }), null)
  await panel.press({ testId: 'title:' + beta.canonicalKey })
  assert.ok(panel.find({ type: 'Text', text: '已关联 PR #6、#9、#10、#11' }))
  await panel.press({ text: 'EN' })
  assert.ok(panel.find({ type: 'Text', text: 'Linked PR #6, #9, #10, #11' }))
  await panel.press({ testId: 'title:' + beta.canonicalKey })
  assert.equal(panel.find({ text: /Linked PR|#11/ }), null)
  assert.deepEqual(panel.errors, [])
})

test('the uncovered host filter is local-only and never implies an empty or completed remote workload', async () => {
  const snap = buildSnapshot({}, {
    cliHosts: [{ id: labId, name: 'Lab' }], cliStatus: 'partial', omittedHosts: [labId]
  })
  let requests = 0
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => { requests++; return snap } } }),
    locale: 'zh-CN', theme: 'dark'
  })
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: '主机' }, labId)
  assert.ok(panel.find({ text: /本机快照未覆盖此主机，无法判断是否在线/ }))
  assert.equal(panel.find({ text: /离线/ }), null)
  assert.ok(panel.find({ testId: 'filter:completed', text: '已完成' }))
  await panel.select({ label: '主机' }, 'local')
  assert.ok(panel.find({ testId: 'filter:all', text: /全部\s*3/ }))
  assert.equal(requests, 1)
  assert.deepEqual(panel.errors, [])
})

test('same owner, project and issue number on different GitHub servers remain separate projects', async () => {
  const snap = buildSnapshot()
  const beta = snap.issues.find(i => i.repo === 'beta')!
  snap.issues.push({ ...beta, canonicalKey: 'github:example.test:acme/beta#42', host: 'example.test' })
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US'
  })
  assert.ok(panel.find({ testId: 'repo:example.test/acme/beta' }))
  assert.ok(panel.find({ testId: 'repo:acme/beta' }))
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: 'Project' }, 'example.test/acme/beta')
  assert.ok(panel.find({ testId: 'filter:all', text: /All\s*1/ }))
  assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
  assert.deepEqual(panel.errors, [])
})

test('paired host shortcuts switch scope without requesting an action or presenting a live feed', async () => {
  const snap = multiHostSnapshot()
  const remote = snap.sourceHealth.hosts!.find(h => h.id === labId)!
  remote.state = 'paired'
  remote.folderAgents = 1
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }),
    locale: 'zh-CN', theme: 'dark'
  })
  assert.equal(panel.find({ text: '快照' }), null)
  assert.ok(panel.find({ testId: 'query:snapshot', type: 'IconButton' }))
  assert.equal(panel.find({ testId: 'quick-host' }), null)
  await panel.press({ testId: 'query:snapshot' })
  await panel.press({ testId: 'quick-host' })
  assert.ok(panel.find({ testId: 'clear:host' }))
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.find({ type: 'Text', text: /1 个 Agent 在文件夹工作区/ }))
  assert.ok(panel.find({ testId: 'filter:all', text: /全部\s*1/ }))
  assert.ok(panel.findAll({ type: 'IconButton', label: /跳转|移除|定位|删除/ }).every(b => b.props.disabled))
  await panel.press({ testId: 'all-hosts' })
  assert.ok(panel.find({ testId: 'filter:all', text: /全部\s*3/ }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
})

test('shared GitHub delivery respects remote blockers in every scope and reports per-host coverage', async () => {
  const snap = multiHostSnapshot()
  const beta = snap.issues.find(i => i.repo === 'beta')!
  beta.github = mergeSnapshot().issues.find(i => i.repo === 'beta')!.github
  beta.githubSources = ['local', labId].map(hostId => ({ hostId, status: beta.github! }))
  snap.settings.enableGitHubSync = true
  snap.sourceHealth.github = 'partial'
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US'
  })
  assert.ok(String(panel.find({ testId: 'query:snapshot' })?.props.tooltip).includes('GitHub partial'))
  assert.equal(panel.find({ text: /GitHub verified 1\/3/ }), null)
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.find({ text: 'GitHub verified 1/3 · 2 unavailable' }))
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: 'Project' }, 'acme/beta')
  for (const id of ['local', labId, 'all']) {
    await panel.select({ label: 'Host' }, id)
    assert.ok(panel.find({ testId: 'filter:attention', text: /Attn\s*1/ }))
    assert.ok(panel.find({ testId: 'filter:merge', text: 'Merge' }))
    await panel.press({ testId: 'query:snapshot' })
    assert.ok(panel.find({ text: 'GitHub verified 1/1' }))
    await panel.press({ testId: 'query:filters' })
  }
  await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 60_001 })
  assert.equal(panel.find({ text: /Out of date|Updated/ }), null)
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.find({ text: 'GitHub verified 0/1 · 1 expired' }))
  assert.deepEqual(panel.errors, [])
})

test('a fresh terminal without a session ID gives a read-only tab hint until Orca reports the ID', async () => {
  const snap = multiHostSnapshot()
  const host = snap.sourceHealth.hosts!.find(h => h.id === labId)!
  host.state = 'paired'
  host.observedAt = snap.generatedAt
  const issue = snap.issues.find(i => i.repo === 'beta')!
  const agent = issue.agents.find(a => a.remoteHostId && a.rawState === 'waiting')!
  agent.pairedSessionKnown = false
  agent.pairedTab = { index: 3, total: 4 }
  agent.sessionId = agent.terminalId = agent.paneKey = null
  const checks: string[] = []
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap, 'issues.compareSession': input => {
      checks.push(input.sessionKey)
      return 'match' as const
    } } }), locale: 'zh-CN'
  })
  await panel.press({ testId: agent.sessionKey })
  assert.ok(panel.find({ text: /远端 Orca 尚未提供会话 ID/ }))
  assert.ok(panel.find({ text: /第 3 个标签页（共 4 个）/ }))
  assert.equal(panel.find({ text: /快照.*过期|刷新快照/ }), null)
  assert.equal(panel.find({ label: '核对 Orca 会话 ID' }), null)
  assert.equal(panel.find({ testId: 'locate:' + agent.sessionKey })?.props.disabled, true)
  assert.equal(panel.find({ testId: 'remove:' + agent.sessionKey })?.props.disabled, true)
  assert.deepEqual(checks, [])

  // A newly reported ID is a new scoped key. Never inherit a previous selection or comparison.
  agent.sessionKey = 'remote:reported'
  agent.pairedSessionKnown = true
  delete agent.pairedTab
  host.observedAt += 30_000
  await panel.post('issues.updated', { ...snap, generatedAt: host.observedAt })
  assert.equal(panel.find({ text: /尚未提供会话 ID|第 3 个标签页/ }), null)
  await panel.press({ testId: agent.sessionKey })
  await panel.type({ label: '核对 Orca 会话 ID' }, '00000000-0000-0000-0000-123456789012', { submit: true })
  assert.deepEqual(checks, [agent.sessionKey])
  assert.ok(panel.find({ text: /会话 ID 与这次快照完全匹配/ }))
  assert.deepEqual(panel.errors, [])
})

test('read-only details distinguish missing coverage, worktrees and inactive rows from a missing ID', async () => {
  const snap = multiHostSnapshot()
  const host = snap.sourceHealth.hosts!.find(h => h.id === labId)!
  const issue = snap.issues.find(i => i.repo === 'beta')!
  const agent = issue.agents.find(a => a.remoteHostId && a.rawState === 'waiting')!
  const tree = issue.worktrees.find(w => w.workspaceId === agent.workspaceId)!
  agent.pairedSessionKnown = false
  host.state = 'paired'
  host.observedAt = snap.generatedAt
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US'
  })
  await panel.press({ testId: agent.sessionKey })
  assert.ok(panel.find({ text: /has not provided a session ID/ }))
  assert.equal(panel.find({ text: /tab \d+ of|snapshot has expired/i }), null)
  agent.pairedTab = { index: 2, total: 3 }
  const check = async (message: RegExp) => {
    await panel!.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 1 })
    assert.ok(panel!.find({ text: message }), String(message))
    assert.equal(panel!.find({ label: 'Check Orca session ID' }), null)
    assert.equal(panel!.find({ text: /has not provided a session ID|tab 2 of 3|snapshot has expired/i }), null)
  }
  host.state = 'partial'
  await check(/Remote data is incomplete/)
  host.state = 'truncated'
  await check(/Remote data is incomplete/)
  host.state = 'unavailable'
  await check(/Remote host is unavailable/)
  host.state = 'visible'
  await check(/require a paired host snapshot/)
  host.state = 'paired'
  host.observedAt = snap.generatedAt + 60_000
  await check(/Remote data is incomplete/)
  host.observedAt = snap.generatedAt
  tree.stale = true
  await check(/worktree could not be verified/)
  tree.stale = false
  agent.detached = true
  await check(/agent is no longer confirmed/)
  agent.detached = false
  agent.pairedSessionKnown = true
  snap.sourceHealth.hosts!.push({ ...host })
  await check(/Remote data is incomplete/)
  assert.deepEqual(panel.errors, [])
})

test('read-only details compare a pasted ID locally and discard the result on expiry', async () => {
  const snap = multiHostSnapshot()
  const host = snap.sourceHealth.hosts!.find(h => h.id === labId)!
  host.state = 'paired'
  host.observedAt = snap.generatedAt
  const beta = snap.issues.find(i => i.repo === 'beta')!
  const agent = beta.agents.find(a => a.remoteHostId && a.rawState === 'waiting')!
  agent.pairedSessionKnown = true
  const checks: string[] = []
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap, 'issues.compareSession': input => {
      checks.push(input.sessionKey)
      return 'match' as const
    } } }), locale: 'en-US'
  })
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: 'Host' }, labId)
  assert.equal(panel.find({ testId: 'locate:' + agent.sessionKey })?.props.disabled, true)
  await panel.press({ testId: agent.sessionKey })
  assert.ok(panel.find({ text: /Lab › github.com › acme\/beta › #42/ }))
  await panel.type({ label: 'Check Orca session ID' }, 'orca_session_id:00000000-0000-0000-0000-123456789012', { submit: true })
  assert.deepEqual(checks, [agent.sessionKey])
  assert.ok(panel.find({ text: /Exact session ID match/ }))
  await panel.press({ testId: 'detail:' + agent.sessionKey })
  assert.equal(panel.find({ text: /Exact session ID match/ }), null)
  await panel.press({ testId: 'detail:' + agent.sessionKey })
  await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 299_999 })
  assert.ok(panel.find({ label: 'Check Orca session ID' }))
  host.state = 'unknown'
  agent.live = false
  agent.stale = true
  await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 300_000 })
  assert.ok(panel.find({ text: /snapshot has expired/ }))
  assert.equal(panel.find({ text: /has not provided a session ID|Exact session ID match/ }), null)
  assert.equal(panel.find({ label: 'Check Orca session ID' }), null)
  assert.deepEqual(panel.errors, [])
})

test('Start filters verified open issues and never includes a failed candidate refresh', async () => {
  const snap = mergeSnapshot()
  const beta = snap.issues.find(i => i.repo === 'beta')!
  const gh = beta.github!
  gh.matchedPrs = []
  gh.primaryPr = null
  gh.deliveryPhase = 'preparing-pr'
  panel = await mount(panelModule, {
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US'
  })
  await panel.press({ testId: 'query:filters' })
  assert.ok(panel.find({ testId: 'filter:start', text: 'To do 1' }))
  await panel.press({ testId: 'filter:start' })
  assert.ok(panel.find({ testId: 'repo:acme/beta' }))
  assert.equal(panel.find({ testId: 'repo:acme/alpha' }), null)
  assert.ok(panel.find({ type: 'Badge', text: 'Not started' }))
  gh.candidateErrors = [{ number: 105, kind: 'permission-denied' }]
  await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 1 })
  assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
  await panel.press({ testId: 'filter:all' })
  assert.ok(panel.find({ text: /Worktree PR unavailable/ }))
  assert.deepEqual(panel.errors, [])
})

test('compact query keeps zero-count tabs interactive and discloses healthy data only on request', async () => {
  const snap = completedSnapshot()
  snap.issues = snap.issues.filter(i => i.completed)
  let reads = 0
  panel = await mount(panelModule, { locale: 'zh-CN', theme: 'dark', host: mockHost({
    requests: { 'issues.snapshot': () => { reads++; return snap } }
  }) })
  assert.equal(panel.find({ type: 'Select' }), null)
  assert.equal(panel.find({ testId: 'filter:start' }), null)
  assert.equal(panel.find({ text: /GitHub 已核实 1\/1/ }), null)
  for (const [key, text] of Object.entries({
    all: '全部 1', attention: '待处理', progress: '进行中', merge: '待合并', completed: '已完成 1'
  })) {
    const tab = { testId: 'filter:' + key }
    assert.equal(panel.find(tab)?.text, text)
    await panel.press(tab)
    assert.equal(panel.find(tab)?.props.current, true)
  }
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.find({ text: 'GitHub 已核实 1/1' }))
  await panel.press({ testId: 'query:filters' })
  assert.equal(panel.find({ text: /GitHub 已核实 1\/1/ }), null)
  assert.equal(panel.findAll({ type: 'Select' }).length, 2)
  assert.ok(panel.find({ testId: 'query:reset' })?.props.disabled)
  await panel.press({ testId: 'query:snapshot' })
  assert.equal(panel.find({ type: 'Select' }), null)
  await panel.press({ testId: 'query:snapshot' })
  await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 60_001 })
  assert.equal(panel.find({ text: /数据过期|更新于/ }), null)
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.find({ type: 'Text', text: 'GitHub 已核实 0/1 · 1 已过期' }))
  assert.equal(panel.find({ testId: 'filter:completed' })?.text, '已完成')
  assert.equal(reads, 1)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('removing scope chips independently and resetting scope preserve search and the selected tab', async () => {
  const snap = multiHostSnapshot()
  let reads = 0
  panel = await mount(panelModule, { locale: 'en-US', theme: 'light', host: mockHost({
    requests: { 'issues.snapshot': () => { reads++; return snap } }
  }) })
  await panel.press({ testId: 'filter:attention' })
  await panel.type({ label: 'Search issues' }, 'Remote approval')
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: 'Project' }, 'acme/alpha')
  await panel.select({ label: 'Host' }, labId)
  await panel.press({ testId: 'query:collapse' })
  assert.equal(panel.find({ type: 'Select' }), null)
  assert.ok(panel.find({ testId: 'query:filters', text: 'Filter 2' }))
  assert.equal(panel.find({ testId: 'filter:all' })?.text, 'All')
  assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
  await panel.press({ label: 'Remove filter · Project · acme/alpha' })
  assert.ok(panel.find({ testId: 'repo:acme/beta' }))
  assert.ok(panel.find({ testId: 'query:filters', text: 'Filter 1' }))
  assert.equal(panel.find({ testId: 'filter:all' })?.text, 'All 1')
  await panel.press({ label: 'Remove filter · Host · Lab' })
  assert.equal(panel.find({ testId: 'filter:all' })?.text, 'All 3')
  assert.equal(panel.find({ testId: 'clear:host' }), null)
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: 'Project' }, 'acme/beta')
  await panel.select({ label: 'Host' }, labId)
  await panel.press({ testId: 'query:reset' })
  assert.equal(panel.find({ label: 'Host' })?.props.value, 'all')
  assert.equal(panel.find({ label: 'Project' })?.props.value, 'all')
  await panel.press({ testId: 'query:filters' })
  assert.equal(panel.find({ testId: 'query:filters' })?.text, 'Filter')
  assert.equal(panel.find({ testId: 'filter:attention' })?.props.current, true)
  assert.equal(panel.find({ label: 'Search issues' })?.props.value, 'Remote approval')
  assert.ok(panel.find({ type: 'ListItem', text: /Remote approval/ }))
  assert.equal(reads, 1)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('host loss and gaps remain visible with snapshot details collapsed', async () => {
  const snap = multiHostSnapshot()
  const remote = snap.sourceHealth.hosts!.find(h => h.id === labId)!
  remote.state = 'unavailable'
  panel = await mount(panelModule, { locale: 'zh-CN', theme: 'light',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  assert.ok(String(panel.find({ testId: 'query:snapshot' })?.props.tooltip).includes('主机读取失败'))
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.find({ text: 'Lab · 本次读取失败' }))
  assert.equal(panel.find({ type: 'Callout' }), null)
  remote.state = 'unknown'
  remote.observedAt = snap.generatedAt - 300_000
  await panel.post('issues.updated', snap)
  assert.equal(panel.find({ text: /数据过期|更新于/ }), null)
  assert.ok(panel.find({ text: 'Lab · 暂无当前工作区数据' }))
  assert.equal(panel.find({ text: /离线/ }), null)
  remote.state = 'paired'
  remote.observedAt = snap.generatedAt
  remote.agentCoverageMissing = true
  await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 1 })
  assert.ok(String(panel.find({ testId: 'query:snapshot' })?.props.tooltip).includes('覆盖不全'))
  assert.ok(panel.find({ text: 'Agent 列表不可用' }))
  assert.deepEqual(panel.errors, [])
})

test('opening status or managing settings never toggles sync and only the explicit action can write', async () => {
  const snap = multiHostSnapshot()
  const writes: unknown[] = []
  panel = await mount(panelModule, { locale: 'zh-CN', theme: 'dark', host: mockHost({ requests: {
    'issues.snapshot': () => snap,
    'issues.githubSync': input => { writes.push(input); return false }
  } }) })
  const status = { testId: 'query:snapshot' }
  const manage = { testId: 'query:settings' }
  const toggle = { testId: 'sync:toggle' }
  assert.equal(panel.find(toggle), null)
  await panel.press(status)
  assert.ok(panel.find({ text: 'GitHub 同步已关闭' }))
  assert.equal(panel.find(toggle), null)
  assert.ok(panel.find({ text: '本机 · 已读取' }))
  assert.ok(panel.find({ text: 'Lab · 连接未知' }))
  await panel.press(manage)
  assert.ok(panel.find({ text: '同步设置' }))
  assert.ok(panel.find({ text: '开启所有主机的 GitHub 只读同步' }))
  assert.equal(panel.find(manage), null)
  await panel.press({ testId: 'query:back' })
  assert.equal(panel.find(toggle), null)
  await panel.press(manage)
  await panel.press({ testId: 'query:filters' })
  assert.equal(panel.find(toggle), null)
  await panel.press(status)
  assert.equal(panel.find(toggle), null)
  assert.deepEqual(writes, [])
  await panel.press(manage)
  await panel.press(toggle)
  assert.deepEqual(writes, [{ enabled: true, scope: 'all-monitored-issues' }])
  assert.ok(panel.find({ text: '无法保存 GitHub 同步设置' }))
  assert.ok(panel.find({ text: 'GitHub 同步已关闭' }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
})

test('a late refresh response cannot roll a live Agent and its Issue out of the active filter', async () => {
  const old = buildSnapshot()
  const current = runningPartialSnapshot()
  let push!: Promise<void>
  panel = await mount(panelModule, { locale: 'en-US', theme: 'dark', host: mockHost({ requests: {
    'issues.snapshot': () => old,
    'issues.refresh': async () => {
      // A push can arrive while the host is still saving the refresh, even in the same millisecond.
      push = panel!.post('issues.updated', current)
      return old
    }
  } }) })
  await panel.press({ testId: 'filter:progress' })
  assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
  await panel.press({ testId: 'query:refresh' })
  await push
  assert.ok(panel.find({ testId: 'filter:progress', text: /Active\s*1/ }))
  assert.ok(panel.find({ testId: 'repo:acme/beta' }))
  assert.ok(panel.find({ type: 'ListItem', text: /Codex Sync.*Running/ }))
  await panel.post('issues.updated', old)
  assert.equal(panel.find({ testId: 'repo:acme/beta' }), null)
  assert.deepEqual(panel.errors, [])
})

test('only a failed sync badges refresh, which remains actionable and clears on recovery', async () => {
  const snap = buildSnapshot()
  let attempts = 0
  panel = await mount(panelModule, { locale: 'zh-CN', theme: 'dark', host: mockHost({ requests: {
    'issues.snapshot': () => snap, 'issues.refresh': () => {
      if (++attempts === 1) throw new Error('test update unavailable')
      return snap
    }
  } }) })
  const status = { testId: 'query:snapshot' }
  const refresh = { testId: 'query:refresh' }
  const badge = () => panel!.find({ type: 'Image', testId: 'sync-failed' })
  assert.equal(panel.find({ text: /更新于|数据过期/ }), null)
  assert.equal(panel.find(refresh)?.props.icon, 'refresh')
  assert.equal(badge(), null)
  await panel.press(refresh)
  assert.equal(badge()?.props.src, 'assets/sync-failed.png')
  assert.ok(String(badge()?.props.alt).includes('同步失败'))
  await panel.press(status)
  assert.ok(panel.find({ type: 'Callout', text: /test update unavailable/ }))
  await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 1 })
  assert.ok(badge(), 'an Agent-only update is not a successful sync')
  await panel.press(refresh)
  assert.equal(attempts, 2)
  assert.equal(badge(), null)
  assert.equal(panel.find({ type: 'Callout' }), null)
  await panel.press(status)
  await panel.press({ text: 'EN' })
  for (const host of ['unavailable', 'partial', 'stale'] as const) {
    await panel.post('issues.updated', { ...snap, sourceHealth: { ...snap.sourceHealth, host } })
    assert.ok(String(badge()?.props.alt).includes('Sync failed'))
    assert.equal(panel.find({ text: /Out of date|Updated/ }), null)
  }
  await panel.post('issues.updated', { ...snap, settings: { ...snap.settings, enableGitHubSync: true },
    sourceHealth: { ...snap.sourceHealth, github: 'partial' } })
  assert.ok(badge())
  await panel.post('issues.updated', { ...snap, settings: { ...snap.settings, enableCliDiscovery: false },
    sourceHealth: { ...snap.sourceHealth, cli: 'disabled' } })
  assert.equal(badge(), null)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('only details show the last successful read time and unknown timestamps', async () => {
  const snap = buildSnapshot()
  const at = snap.generatedAt - 180_000
  snap.sourceHealth.lastHostSyncAt = at
  panel = await mount(panelModule, { locale: 'en-US', theme: 'light',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  assert.equal(panel.find({ text: /Updated|Out of date/ }), null)
  await panel.press({ testId: 'query:snapshot' })
  const clock = { text: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/ }
  const time = panel.find(clock)?.text
  assert.ok(time)
  await panel.post('issues.updated', { ...snap, generatedAt: snap.generatedAt + 1_000 })
  assert.equal(panel.find(clock)?.text, time)
  for (const value of [null, 0, snap.generatedAt + 60_000]) {
    await panel.post('issues.updated', { ...snap, sourceHealth: { ...snap.sourceHealth, lastHostSyncAt: value } })
    assert.ok(panel.find({ text: 'Time unknown' }))
  }
})

test('filtered verification age uses that host, not the newer global sync time', async () => {
  const snap = multiHostSnapshot()
  const beta = snap.issues.find(i => i.repo === 'beta')!
  const gh = mergeSnapshot().issues.find(i => i.repo === 'beta')!.github!
  beta.github = gh
  const earlier = snap.generatedAt - 65_000
  beta.githubSources = [{ hostId: 'local', status: gh }, { hostId: labId, status: { ...gh, syncedAt: earlier } }]
  snap.settings.enableGitHubSync = true
  snap.sourceHealth.github = 'ok'
  snap.sourceHealth.lastGitHubSyncAt = snap.generatedAt
  panel = await mount(panelModule, { locale: 'en-US', theme: 'light',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: 'Host' }, labId)
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.find({ text: 'GitHub verified 0/1 · 1 expired' }))
  assert.ok(panel.findAll({ type: 'RelativeTime' }).some(t => t.props.at === earlier))
  assert.equal(panel.find({ testId: 'sync:toggle' }), null)
  assert.ok(panel.find({ text: 'GitHub sync on · Read only' }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
})

test('the selected host uses its own observation and a missing time never inherits a fresh local clock', async () => {
  const snap = multiHostSnapshot()
  const remote = snap.sourceHealth.hosts!.find(h => h.id === labId)!
  remote.state = 'paired'
  remote.observedAt = snap.generatedAt - 180_000
  panel = await mount(panelModule, { locale: 'zh-CN', theme: 'dark',
    host: mockHost({ requests: { 'issues.snapshot': () => snap } }) })
  await panel.press({ testId: 'query:snapshot' })
  await panel.press({ testId: 'quick-host' })
  await panel.press({ testId: 'query:snapshot' })
  assert.ok(panel.findAll({ type: 'RelativeTime' }).some(t => t.props.at === remote.observedAt))
  await panel.post('issues.updated', { ...snap, sourceHealth: { ...snap.sourceHealth,
    hosts: snap.sourceHealth.hosts!.map(h => h.id === labId ? { ...h, observedAt: null } : h)
  } })
  assert.ok(panel.find({ text: '时间未知' }))
  assert.deepEqual(panel.errors, [])
})

test('keeps running trees in their project and out of all delivery totals', async () => {
  const snap = completedSnapshot()
  const tree = snap.unassignedWorkspaces.find(w => w.name === 'alpha-scratch')!
  tree.agents = [{ ...snap.issues[0].agents[0], stale: false, live: true, paneReused: false,
    activityState: 'working', title: 'Tree session' }]
  const linked = snap.issues[0].worktrees[0]
  snap.unassignedWorkspaces.push({ ...tree, name: 'Hidden duplicate', workspaceId: linked.workspaceId })
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US' })
  assert.ok(panel.find({ testId: 'filter:all', text: 'All 3' }))
  assert.equal(panel.find({ text: /Hidden duplicate/ }), null)
  assert.equal(panel.find({ text: /Tree session/ }), null)
  await panel.press({ testId: 'filter:progress' })
  assert.ok(panel.find({ testId: 'filter:progress', text: 'Active' }))
  assert.ok(panel.find({ text: /1 running worktree/ }))
  await panel.press({ type: 'ListItem', text: /alpha-scratch/ })
  assert.ok(panel.find({ text: /Tree session/ }))
  assert.ok(panel.find({ type: 'Button', text: 'Open workspace' }))
  for (const id of ['attention', 'merge', 'completed']) {
    await panel.press({ testId: 'filter:' + id })
    assert.equal(panel.find({ text: /alpha-scratch/ }), null)
  }
  assert.deepEqual(panel.errors, [])
})

test('tree-only repositories, host boundaries, branch search and temporary idle expansion', async () => {
  const snap = multiHostSnapshot()
  const base = buildSnapshot().unassignedWorkspaces[0]
  snap.issues = []
  snap.unassignedWorkspaces = ['local', labId].map((hostId, i) => ({
    ...base, hostId, projectId: 'github:acme/trees', name: 'main', path: '/synthetic/dev/main',
    workspaceId: 'same', agents: [], stale: false, branch: i ? 'review-only' : 'dev-only'
  }))
  snap.unassignedWorkspaces.push({ ...base, name: 'orphan', projectId: null, projectName: 'trees', agents: [] })
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US' })
  const project = { testId: 'repo:acme/trees' }
  assert.equal(panel.find(project)?.text, 'acme/trees')
  assert.equal(panel.find(project)?.props.icon, 'expand')
  assert.equal(panel.find({ testId: 'trees:acme/trees' }), null)
  assert.equal(panel.find({ type: 'Collapsible', label: /worktrees/i }), null)
  assert.equal(panel.find({ text: /orphan/ }), null)
  await panel.press({ testId: 'repo:@other' })
  assert.ok(panel.find({ text: /orphan/ }))
  await panel.press({ testId: 'repo:@other' })
  assert.equal(panel.find({ text: /orphan/ }), null)
  assert.ok(panel.find({ text: /Other projects/ }))
  assert.equal(panel.find({ type: 'EmptyState' }), null)
  await panel.press({ testId: 'query:filters' })
  await panel.select({ label: 'Project' }, 'acme/trees')
  assert.equal(panel.find({ text: /Other projects/ }), null)
  const field = { label: 'Search issues' }
  await panel.type(field, 'review-only')
  await panel.press({ type: 'ListItem', text: /main/ })
  assert.ok(panel.find({ text: /Read.only/i }))
  assert.equal(panel.find({ text: 'Open workspace' }), null)
  await panel.type(field, '', { replace: true })
  assert.equal(panel.find({ type: 'ListItem', text: /main/ }), null)
  assert.equal(panel.find(project)?.props.icon, 'expand')
  await panel.press(project)
  assert.equal(panel.find(project)?.props.icon, 'collapse')
  assert.equal(panel.findAll({ type: 'ListItem', text: /main/ }).length, 2)
  await panel.select({ label: 'Host' }, 'local')
  assert.equal(panel.findAll({ type: 'ListItem', text: /main/ }).length, 1)
  assert.ok(panel.find({ text: /dev\/main/ }))
  assert.deepEqual(panel.errors, [])
})

test('only explicit PR numbers find PR-only trees and stale activity cannot count as running', async () => {
  const snap = buildSnapshot({}, { cliWorktrees: SYNTHETIC_CLI_WORKTREES.map(w =>
    w.displayName !== 'alpha-scratch' ? w : {
      ...w, linkedItems: [{ provider: 'github', type: 'pr', number: 901, url: 'https://github.com/acme/alpha/pull/901' }]
    }) })
  const tree = snap.unassignedWorkspaces.find(w => w.name === 'alpha-scratch')!
  assert.deepEqual(tree.pullRequestNumbers, [901])
  tree.stale = true
  tree.agents = [{ ...snap.issues[0].agents[0], stale: true, live: false, activityState: 'working' }]
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US' })
  const field = { label: 'Search issues' }
  const row = { type: 'ListItem' as const, text: /alpha-scratch/ }
  await panel.type(field, '#901')
  assert.equal(panel.find(row), null)
  await panel.type(field, 'PR #901', { replace: true })
  await panel.press(row)
  assert.ok(panel.find({ text: /PR #901/ }))
  assert.equal(panel.find({ text: 'Open workspace' }), null)
  await panel.press({ testId: 'filter:progress' })
  assert.equal(panel.find(row), null)
  assert.deepEqual(panel.errors, [])
})

test('one repository owns active issues, running trees, completed issues and idle trees in order', async () => {
  const snap = completedSnapshot()
  const closed = snap.issues.find(i => i.completed)!
  const sample = snap.issues.find(i => !i.completed)!
  snap.issues = [closed, { ...sample, repoFullName: closed.repoFullName, number: 88, title: 'Open example' }]
  const base = snap.unassignedWorkspaces[0]
  snap.unassignedWorkspaces = ['working-tree', 'idle-tree'].map((name, index) => ({
    ...base, projectId: 'github:acme/beta', name, workspaceId: name, stale: false,
    agents: index ? [] : [{ ...sample.agents[0], activityState: 'working', stale: false, live: true }]
  }))
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US' })
  assert.equal(panel.findAll({ testId: 'repo:acme/beta' }).length, 1)
  assert.equal(panel.find({ text: /idle-tree/ }), null)
  assert.ok(panel.find({ text: /Open example/ }))
  assert.ok(panel.find({ text: /working-tree/ }))
  assert.equal(panel.find({ type: 'Collapsible', label: /worktrees/i }), null)
  const branch = { testId: 'trees:acme/beta' }
  assert.ok(panel.find(branch))
  const search = { label: 'Search issues' }
  await panel.type(search, 'idle-tree')
  assert.ok(panel.find({ text: /idle-tree/, type: 'ListItem' }))
  await panel.type(search, '', { replace: true })
  assert.equal(panel.find({ text: /idle-tree/ }), null)
  await panel.press(branch)
  await panel.toggle({ label: 'Completed (1)' })
  const list = panel.findAll({ type: 'ListItem' }).map(item => item.text).join(' ')
  assert.match(list, /Open example.*working-tree.*Fix incremental sync.*idle-tree/)
  await panel.press(branch)
  assert.equal(panel.find({ text: /idle-tree/ }), null)
  assert.ok(panel.find({ text: /Open example/ }))
  assert.ok(panel.find({ text: /working-tree/ }))
  await panel.press({ testId: 'repo:acme/beta' })
  assert.equal(panel.find(branch), null)
  assert.equal(panel.find({ text: /working-tree/ }), null)
  assert.deepEqual(panel.errors, [])
})

test('workspace fallback signals do not invent an agent or a linked issue', async () => {
  const snap = buildSnapshot()
  const tree = snap.unassignedWorkspaces[0]
  tree.agents = [{ ...snap.issues[0].agents[0], sessionKey: 'ws-status:' + tree.workspaceId,
    activityState: 'working', stale: false, live: true, paneReused: false }]
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US' })
  await panel.type({ label: 'Search issues' }, tree.name)
  assert.ok(panel.find({ type: 'ListItem', text: /Running.*0 agents/i }))
  assert.ok(panel.find({ testId: 'filter:all', text: 'All 3' }))
  assert.deepEqual(panel.errors, [])
})

test('worktree labels distinguish the main checkout, missing Issue links and ambiguous links in both languages', async () => {
  const snap = buildSnapshot()
  const scratch = snap.unassignedWorkspaces.find(w => w.reason === 'unlinked')!
  const ambiguous = snap.unassignedWorkspaces.find(w => w.reason === 'ambiguous')!
  snap.settings.showUnassignedByDefault = true
  snap.unassignedWorkspaces = [
    { ...scratch, name: 'trunk', isMainWorktree: true },
    { ...scratch, name: 'main', workspaceId: 'ordinary', branch: 'main' },
    { ...ambiguous, isMainWorktree: true }
  ]
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'zh-CN' })
  assert.ok(panel.find({ type: 'ListItem', text: /trunk.*主工作树/ }))
  assert.ok(panel.find({ type: 'ListItem', text: /main.*未关联 Issue/ }))
  assert.ok(panel.find({ type: 'ListItem', text: /ambiguous-99.*关联待核实/ }))
  await panel.press({ text: 'EN' })
  assert.ok(panel.find({ type: 'ListItem', text: /trunk.*Main worktree/ }))
  assert.ok(panel.find({ type: 'ListItem', text: /main.*No linked issue/ }))
  assert.ok(panel.find({ type: 'ListItem', text: /ambiguous-99.*Ambiguous link/ }))
  assert.deepEqual(panel.errors, [])
})

test('a previously folded idle project reveals new activity and hides the other trees', async () => {
  const snap = buildSnapshot()
  const agent = snap.issues[0].agents[0]
  const base = snap.unassignedWorkspaces[0]
  snap.issues = []
  snap.unassignedWorkspaces = ['one', 'two'].map(name => ({
    ...base, name, workspaceId: name, projectId: 'github:acme/quiet', reason: 'unlinked', agents: [], stale: false
  }))
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'zh-CN' })
  const repo = { testId: 'repo:acme/quiet' }
  const tree = { type: 'ListItem' as const, text: /one.*未关联/ }
  assert.equal(panel.find(repo)?.text, 'acme/quiet')
  assert.equal(panel.find({ label: /空闲工作树|其他工作树/ }), null)
  await panel.press(repo)
  assert.ok(panel.find(tree))
  await panel.press(repo)
  assert.equal(panel.find(tree), null)
  for (const activityState of ['waiting', 'working'] as const) {
    snap.unassignedWorkspaces[0].agents = [{ ...agent, activityState, live: true, stale: false, paneReused: false }]
    snap.generatedAt++
    await panel.post('issues.updated', { ...snap })
    assert.ok(panel.find(tree))
    assert.equal(panel.find({ type: 'ListItem', text: /two.*未关联/ }), null)
    assert.equal(panel.find({ testId: 'filter:all' })?.text, '全部')
    assert.ok(panel.find({ testId: 'trees:acme/quiet', label: '展开其余工作树' }))
  }
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
})

test('isolated CLI probes cannot create Other projects, while a normal same-name repository stays visible', async () => {
  const snap = buildSnapshot()
  const base = snap.unassignedWorkspaces.find(w => w.reason === 'unlinked')!
  snap.issues = []
  const name = 'orca-probe-Example1'
  const probe = { ...base, projectName: name, projectId: 'repo:synthetic-id', hostId: 'local',
    kind: 'worktree' as const, isMainWorktree: true, agents: [], name: 'main', stale: false, workspaceId: 'probe',
    path: '/Users/test/Library/Application Support/orca/chat-scratch/' + 'a'.repeat(32) + '/cli-isolation-Example1/' + name }
  snap.unassignedWorkspaces = [probe]
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'zh-CN' })
  assert.equal(panel.find({ testId: 'repo:@other' }), null)
  await panel.press({ testId: 'query:filters' })
  const options = panel.find({ label: '项目' })?.props.options as { label: string }[]
  assert.ok(!options.some(o => o.label === '其他项目'))
  await panel.type({ label: '搜索 Issue' }, 'main')
  assert.equal(panel.find({ type: 'ListItem', text: /main/ }), null)

  const normal = { ...probe, workspaceId: 'ordinary', path: '/Users/test/work/' + name }
  await panel.post('issues.updated', { ...snap, unassignedWorkspaces: [probe, normal] })
  assert.ok(panel.find({ testId: 'repo:@other' }))
  assert.equal(panel.findAll({ type: 'ListItem', text: /main/ }).length, 1)
  assert.ok(panel.find({ type: 'ListItem', text: /main.*主工作树/ }))
  assert.deepEqual(panel.errors, [])
})

test('Bot homes cannot create projects, running counts or search results from cached rows', async () => {
  const snap = multiHostSnapshot()
  const base = buildSnapshot().unassignedWorkspaces[0]
  const active = snap.issues.flatMap(i => i.agents)[0]
  const paths = ['/Users/test/.orca/bots/changed-name', '/Users/test/.orca/bots',
    'Synthetic home', '/Users/test/.orca/bots/assistant/session']
  snap.unassignedWorkspaces = ['local', null, labId, 'local'].map((hostId, i) => ({
    ...base, kind: 'folder', name: 'Synthetic home', hostId, projectId: null,
    workspaceId: i === 2 ? 'paired:' + 'a'.repeat(64) : 'folder:' + i,
    path: paths[i],
    agents: [{ ...active, activityState: 'working', live: true, stale: false }], stale: i === 2
  }))
  panel = await mount(panelModule, { host: mockHost({ requests: { 'issues.snapshot': () => snap } }), locale: 'en-US' })
  assert.equal(panel.find({ testId: 'repo:@other' }), null)
  assert.ok(panel.find({ testId: 'filter:all', text: 'All 3' }))
  await panel.press({ testId: 'filter:progress' })
  assert.equal(panel.find({ text: /[1-9] running worktree/ }), null)
  await panel.press({ testId: 'filter:all' })
  await panel.press({ testId: 'query:filters' })
  assert.equal(panel.find({ text: /Other projects/ }), null)
  await panel.type({ label: 'Search issues' }, 'Synthetic home')
  assert.equal(panel.find({ type: 'ListItem', text: /Synthetic home/ }), null)
})

test('unlinked worktrees keep right-side actions for long names and protect active sessions', async () => {
  const snap = buildSnapshot()
  const tree = snap.unassignedWorkspaces.find(w => w.name === 'alpha-scratch')!
  const base = snap.issues.find(i => i.repo === 'beta')!.agents[0]
  const name = 'Long synthetic worktree name '.repeat(5)
  tree.agents = [true, false].map((working, n) => ({
    ...base, sessionKey: 'session:tree-' + n, sessionId: 'tree-' + n, terminalId: 'term-' + n,
    workspaceId: tree.workspaceId, title: name + n, rawState: working ? 'working' : 'done',
    activityState: working ? 'working' : 'idle', turnEnded: !working
  }))
  const actions: AgentActionRequest[] = []
  const jumps: NavigateRequest[] = []
  panel = await mount(panelModule, { locale: 'en-US', host: mockHost({ requests: {
    'issues.snapshot': snap,
    'issues.navigate': (req: NavigateRequest) => {
      jumps.push(req)
      return { status: 'focused', kind: 'terminal', workspaceId: req.workspaceId!,
        terminalId: req.terminalId!, sessionId: req.sessionId! }
    },
    'issues.agentAction': (req: AgentActionRequest) => {
      actions.push(req)
      return 'located'
    },
    'issues.undoRemoval': () => 'restored'
  } }) })
  await panel.press({ type: 'ListItem', text: /alpha-scratch/ })
  for (const agent of tree.agents) for (const action of ['locate', 'detail', 'remove']) {
    assert.ok(panel.find({ testId: action + ':' + agent.sessionKey }))
  }
  assert.equal(panel.find({ testId: 'remove:session:tree-0' })?.props.disabled, true)
  await panel.press({ testId: 'detail:session:tree-0' })
  assert.ok(panel.find({ text: /Active sessions/ }))
  await panel.press({ testId: 'locate:session:tree-0' })
  assert.deepEqual(jumps, [{ workspaceId: tree.workspaceId, terminalId: 'term-0', sessionId: 'tree-0' }])
  await panel.press({ testId: 'locate:session:tree-1' })
  await panel.press({ testId: 'remove:session:tree-1' })
  assert.deepEqual(actions.map(r => r.action), ['locate-to-close', 'close-idle'])
  assert.equal(panel.find({ text: 'Close and remove' }), null)
  assert.ok(actions.every(r => r.issueKey === 'workspace:' + JSON.stringify(['local', tree.workspaceId])))
  assert.equal(panel.find({ testId: 'undo-removal' }), null)
  tree.agents[0] = { ...tree.agents[0], terminalId: null }
  await panel.post('issues.updated', snap)
  assert.ok(panel.find({ testId: 'recheck:session:tree-0' }))
  assert.equal(panel.find({ testId: 'locate:session:tree-0' })?.props.disabled, true)
  await panel.press({ testId: 'detail:session:tree-0' })
  assert.ok(panel.find({ text: /without a terminal ID/ }))
  assert.equal(panel.findAll({ type: 'Button', text: 'Open workspace' }).length, 1)
  assert.deepEqual(panel.errors, [])
})

test('unlinked paired rows show both shortcuts disabled and allow read-only details', async () => {
  const snap = multiHostSnapshot()
  const base = snap.unassignedWorkspaces[0]
  const agent = { ...snap.issues[0].agents[0], remoteHostId: labId, sessionKey: 'remote:example',
    workspaceId: 'paired:tree', activityState: 'working' as const, live: true, stale: false }
  snap.unassignedWorkspaces = [{ ...base, workspaceId: 'paired:tree', name: 'Remote test', stale: false,
    agents: [agent], hostId: labId }]
  panel = await mount(panelModule, { locale: 'en-US', host: mockHost({ requests: { 'issues.snapshot': snap } }) })
  await panel.press({ type: 'ListItem', text: /Remote test/ })
  assert.equal(panel.find({ testId: 'recheck:' + agent.sessionKey }), null)
  for (const key of ['locate:', 'remove:']) assert.equal(panel.find({ testId: key + agent.sessionKey })?.props.disabled, true)
  await panel.press({ testId: 'detail:' + agent.sessionKey })
  assert.ok(panel.find({ text: /read.only/i }))
  assert.deepEqual(panel.errors, [])
})

test('stale unlinked sessions stay separately inspectable without bulk cleanup or reused-pane focus', async () => {
  const snap = buildSnapshot()
  const tree = snap.unassignedWorkspaces.find(w => w.name === 'alpha-scratch')!
  tree.agents = [false, true].map((paneReused, n) => ({
    ...snap.issues[0].agents[0], workspaceId: tree.workspaceId, paneReused,
    title: 'Historical scratch', sessionKey: 'session:scratch-' + n, live: false, stale: true
  }))
  panel = await mount(panelModule, { locale: 'en-US', host: mockHost({ requests: { 'issues.snapshot': snap } }) })
  await panel.type({ label: 'Search issues' }, 'Historical scratch')
  assert.ok(panel.find({ testId: 'recheck:session:scratch-0' }))
  assert.equal(panel.find({ testId: 'recheck:session:scratch-1' }), null)
  assert.equal(panel.find({ testId: 'locate:session:scratch-1' })?.props.disabled, true)
  assert.equal(panel.find({ testId: 'remove:session:scratch-1' })?.props.disabled, false)
  assert.equal(panel.find({ text: 'Clear stale records' }), null)
  await panel.press({ testId: 'detail:session:scratch-1' })
  assert.ok(panel.find({ text: /pane now belongs/ }))
  await panel.post('issues.updated', { ...snap, sourceHealth: { ...snap.sourceHealth, hostTruncated: true } })
  assert.equal(panel.find({ testId: 'remove:session:scratch-1' })?.props.disabled, false)
})

test('separate worktree impact previews never dispatch destructive actions or appear on read-only hosts', async () => {
  const snap = multiHostSnapshot()
  const local = snap.issues[0].worktrees.find(w => w.hostId === 'local')!
  const remote = snap.issues.flatMap(i => i.worktrees).find(w => w.hostId === labId)!
  const scratch = snap.unassignedWorkspaces.find(w => w.name === 'alpha-scratch')!
  snap.settings.showUnassignedByDefault = true
  const calls: AgentActionRequest[] = []
  panel = await mount(panelModule, { locale: 'en-US', host: mockHost({ requests: {
    'issues.snapshot': snap,
    'issues.agentAction': (req: AgentActionRequest) => { calls.push(req); return 'changed' }
  } }) })
  assert.equal(panel.find({ testId: 'delete-tree:' + remote.workspaceId }), null)
  for (const tree of [local, scratch]) {
    await panel.press({ testId: 'delete-tree:' + tree.workspaceId })
    assert.ok(panel.find({ text: /Removing the directory/ }))
    assert.ok(panel.find({ text: /unsaved work/ }))
    assert.equal(panel.find({ type: 'Button', text: 'Delete worktree' })?.props.disabled, true)
    assert.ok(panel.find({ type: 'Text', text: new RegExp(tree.path) }))
    await panel.press({ text: 'Cancel' })
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(panel.errors, [])
})

test('an inconclusive absence check never offers cleanup or a success message', async () => {
  const snap = agentMenuSnapshot()
  panel = await mount(panelModule, { locale: 'en-US', host: mockHost({ requests: {
    'issues.snapshot': snap, 'issues.agentAction': () => 'incomplete'
  } }) })
  await panel.press({ testId: 'remove:session:old-0' })
  assert.equal(panel.find({ testId: 'confirm-clear:session:old-0' }), null)
  assert.equal(panel.find({ testId: 'undo-removal' }), null)
  assert.ok(panel.find({ testId: 'session:old-0' }))
})

test('regular Issue trash binds a one-use confirmation to the test row and never offers undo for a close', async () => {
  const snap = agentMenuSnapshot()
  const agent = snap.issues[0].agents.find(a => a.sessionKey === 'session:gemini-1')!
  snap.isolation = { workspaceId: agent.workspaceId!, instance: 'wt2:local:fixture', sessions: [agent.sessionKey] }
  const calls: string[] = []
  panel = await mount(panelModule, { locale: 'zh-CN', host: mockHost({ requests: {
    'issues.snapshot': snap,
    'issues.isolation': req => {
      assert.equal(req.sessionKey, agent.sessionKey)
      calls.push(req.stage)
      if (req.stage === 'prepare') return { status: 'prepared', nonce: 'test-ticket' }
      assert.equal(req.nonce, 'test-ticket')
      return { status: req.stage === 'confirm' ? 'closed' : 'blocked' }
    }
  } }) })
  const trash = { testId: 'remove:' + agent.sessionKey }
  await panel.press(trash)
  await panel.press({ text: '取消' })
  assert.equal(panel.find({ testId: 'trial-confirm' }), null)
  await panel.press(trash)
  await panel.press({ testId: 'trial-confirm' })
  assert.ok(panel.find({ text: /终端已关闭/ }))
  assert.equal(panel.find({ text: '撤销' }), null)
  assert.deepEqual(calls, ['prepare', 'cancel', 'prepare', 'confirm'])
  assert.deepEqual(panel.errors, [])
})
