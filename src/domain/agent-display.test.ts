import { assert, describe, test } from 'orca/testing'
import { agentMenuSnapshot, buildSnapshot, workflowDeliverySnapshot } from '../fixtures/panel-fixtures'
import { artworkKeys, productArtwork } from './agent-artwork'
import { compactAgentName, isTerminal, providerName } from './agent-display'
import { selectVisibleIssues } from './grouping'

describe('Agent identity, compact names and expanded Issue search', () => {
  test('resolves Orca aliases, fixed colors and theme pairs from the local catalog only', () => {
    for (const [kind, key] of [
      ['  AGY ', 'antigravity'], ['claude-code', 'claude'], ['claude-agent-teams', 'claude'],
      ['gemini-cli', 'gemini'], ['qoder-cn', 'qoder'], ['dsb', 'dsh'], ['openclaude', 'openclaude']
    ]) {
      assert.equal(productArtwork(kind, 'light', artworkKeys), key)
      assert.equal(productArtwork(kind, 'dark', artworkKeys), key)
    }
    for (const kind of ['aider', 'codex', 'copilot', 'grok', 'opencode', 'pi', 'opencode2']) {
      const key = kind === 'opencode2' ? 'opencode' : kind
      assert.equal(productArtwork(kind, 'dark', artworkKeys), key + '-dark')
      assert.equal(productArtwork(kind, 'light', artworkKeys), key + '-light')
    }
    for (const kind of [null, '', 'terminal', 'claude.png', 'codex-dark', '../codex', 'constructor']) {
      assert.equal(productArtwork(kind, 'dark', artworkKeys), undefined)
    }
    assert.equal(productArtwork('codex', 'light', ['codex-dark']), undefined)
    assert.equal(productArtwork('claude', 'dark'), undefined)
  })

  test('cleans the current worktree and issue only and keeps the full searchable original', () => {
    const issue = agentMenuSnapshot().issues[0]
    const agent = issue.agents.find((a) => a.agentKind === 'gemini')!
    assert.equal(compactAgentName(agent, issue), 'Write tests')
    const title = '⠏ [alpha-42-api] Issue #42 · Audit #424 and PR #42'
    assert.equal(compactAgentName({ ...agent, title }, issue), 'Audit #424 and PR #42')
    assert.equal(compactAgentName({ ...agent, title: 'Issue-42' }, issue), '')
    assert.equal(compactAgentName({ ...agent, title: 'Fix Issue #43 PR #107' }, issue), 'Fix Issue #43 PR #107')
    assert.equal(agent.title, '⠋ alpha-42-api · Issue #42 · Write tests')
    assert.equal(providerName({ ...agent, agentKind: '  AGY ' }), 'Antigravity')
    assert.equal(providerName({ ...agent, agentKind: null, title: 'Codex' }), '')
    assert.equal(isTerminal({ ...agent, agentKind: null, title: 'Terminal 3', sessionId: null }), true)
    assert.equal(isTerminal({ ...agent, agentKind: null, title: 'Terminal 3' }), false)
  })

  test('searches agent type, raw session name, PR number and branch within the filtered project', () => {
    const all = buildSnapshot()
    const search = (search: string, project = 'all', snapshot = all) =>
      selectVisibleIssues(snapshot.issues, { search, project }).totalMatching
    assert.equal(search('claude code'), 2)
    assert.equal(search('cOdEx sYnC'), 1)
    assert.equal(search('Codex Sync', 'acme/alpha'), 0)
    assert.equal(search('fix/issue-42-sync'), 1)
    assert.equal(search('PR #101'), 2)
    assert.equal(search('pr101', 'acme/beta'), 0)
    assert.equal(search('#101'), 0) // PR numbers require an explicit PR query
    assert.equal(search('#42'), 2)
    assert.equal(search('Gemini CLI', 'all', agentMenuSnapshot()), 1)
    assert.equal(search('⠋ alpha-42-api', 'all', agentMenuSnapshot()), 1)
    const remote = workflowDeliverySnapshot()
    assert.equal(search('PR 107', 'all', remote), 1)
    const beta = remote.issues.find((i) => i.repoFullName === 'acme/beta')!
    beta.github!.matchedPrs[0].headBranch = 'remote-only/head'
    assert.equal(search('remote-only/head', 'all', remote), 1)
    beta.github!.ambiguousPrs = [{ ...beta.github!.matchedPrs[0], number: 910 }]
    assert.equal(search('PR #910', 'all', remote), 0)
  })
})

test('structured identifiers cannot match longer numbers, PRs or unrelated agent titles', () => {
  const issue = agentMenuSnapshot().issues[0]
  const issues = [1, 10, 100, 42].map(number => ({
    ...issue, number, canonicalKey: 'k' + number, title: 'see #1 and PR #1',
    localReadiness: { ...issue.localReadiness, existingPrNumbers: number === 42 ? [11] : [] }
  }))
  const find = (search: string) => selectVisibleIssues(issues, { search, project: 'all' })
  assert.deepEqual(find('#1').active.map(i => i.number), [1])
  assert.deepEqual(find('PR #11').active.map(i => i.number), [42])
  assert.equal(find('PR #1').totalMatching, 0)
  assert.equal(find('is:stale').matchingSessions.get('k1')?.size, 2)
  assert.equal(find('is:waiting').matchingSessions.get('k1')?.size, 1)
})
