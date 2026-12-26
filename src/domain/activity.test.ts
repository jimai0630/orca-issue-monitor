import { assert, describe, test } from 'orca/testing'
import { agentStatus, isRemovable } from './agent-display'
import {
  ActivityTracker,
  mapRawAgentState,
  summarizeIssueActivity
} from './activity'
import {
  SYNTHETIC_BASE_TIME,
  SYNTHETIC_DETACHED_EVENT,
  SYNTHETIC_REUSED_PANE_EVENTS
} from '../fixtures/discovery-fixtures'

describe('Live activity and attention state machine (Issue #3)', () => {
  const session = {
    workspaceId: 'ws', terminalId: 'term', paneKey: 'pane', sessionId: 's',
    state: 'done' as const, receivedAt: 110
  }
  const done = { ...session, mainAgent: { state: 'done' as const, stateStartedAt: 100, outcome: 'success' as const } }
  const listed = {
    sessionId: 's', terminalId: 'term', agent: 'codex', title: 'Review', state: 'done' as const, stateStartedAt: 100
  }

  test('keeps an explicit result only for the same identity and done state across list refreshes', () => {
    for (const outcome of ['success', 'failure'] as const) {
      const tracker = new ActivityTracker()
      const event = { ...done, mainAgent: { ...done.mainAgent, outcome } }
      tracker.applyEvent({ ...event, mainAgent: { ...event.mainAgent, outcome: undefined } })
      assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
      assert.equal(tracker.applyEvent(event).applied, true)
      assert.equal(tracker.applyEvent(event).reason, 'duplicate')
      tracker.reconcileWorkspaceAgents('ws', [listed], 120, true)
      const agent = tracker.getAll()[0]
      assert.equal(agentStatus(agent), outcome === 'success' ? 'completed' : 'failed')
      assert.equal(agent.activityState, 'idle')
      assert.equal(agentStatus({ ...agent, stale: true }), 'stale')
      assert.equal(agentStatus({ ...agent, paneReused: true }), 'stale')
      assert.equal(agentStatus({ ...agent, stateStartedAt: 101 }), 'idle')
      tracker.reconcileWorkspaceAgents('ws', [{ ...listed, stateStartedAt: 130 }], 140, true)
      assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
      assert.equal(tracker.getAll()[0].lastOutcome, null)
    }
  })

  test('does not leak previous outcomes through newer activity, late delivery or a bare done event', () => {
    const tracker = new ActivityTracker()
    tracker.applyEvent(done)
    for (const state of ['working', 'blocked', 'waiting'] as const) {
      tracker.applyEvent({ ...session, state, receivedAt: 210, mainAgent: { state, stateStartedAt: 200 } })
      assert.equal(agentStatus(tracker.getAll()[0]), state === 'working' ? 'running' : 'waiting')
      assert.equal(tracker.getAll()[0].lastOutcome, null)
      assert.equal(tracker.applyEvent({ ...done, receivedAt: 220 }).reason, 'late-event')
    }
    tracker.applyEvent({ ...session, receivedAt: 230 })
    assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
    tracker.applyEvent({ ...done, receivedAt: 250, mainAgent: { ...done.mainAgent, stateStartedAt: 240 } })
    assert.equal(agentStatus(tracker.getAll()[0]), 'completed')
    tracker.applyEvent({ ...session, receivedAt: 260 })
    assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
  })

  test('never interprets missing evidence, cancellation or interruption as a successful turn', () => {
    for (const outcome of ['unconfirmed', 'superseded', 'cancellation', 'interruption', undefined] as const) {
      const tracker = new ActivityTracker()
      tracker.applyEvent(done)
      tracker.applyEvent({ ...done, receivedAt: 130, mainAgent: { ...done.mainAgent, stateStartedAt: 120, outcome } })
      tracker.reconcileWorkspaceAgents('ws', [{ ...listed, stateStartedAt: 120 }], 140, true)
      assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
      if (outcome === 'unconfirmed') assert.equal(tracker.getAll()[0].activityState, 'unknown')
    }
    for (const event of [
      { ...done, sessionId: undefined }, { ...done, terminalId: undefined },
      { ...done, mainAgent: { ...done.mainAgent, stateStartedAt: 0 } },
      { ...done, state: 'working' as const }
    ]) {
      const tracker = new ActivityTracker()
      tracker.applyEvent(event)
      assert.ok(agentStatus(tracker.getAll()[0]) !== 'completed')
    }
  })

  test('drops results on identity changes and ignores a prior occupant reporting late', () => {
    const tracker = new ActivityTracker()
    tracker.applyEvent(done)
    tracker.reconcileWorkspaceAgents('ws', [{ ...listed, terminalId: 'new' }], 140, true)
    assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
    tracker.applyEvent({ ...session, receivedAt: 160, state: 'working', sessionId: 'new' })
    assert.equal(tracker.applyEvent({ ...done, receivedAt: 170 }).reason, 'late-event')
    assert.equal(agentStatus(tracker.getAll()[0]), 'running')
    const restored = new ActivityTracker()
    restored.restoreFromCache([{ ...tracker.getAll()[0], sessionId: 's', sessionKey: 'session:s',
      rawState: 'done', activityState: 'idle', stateStartedAt: 100, lastOutcome: 'success', turnEnded: true }])
    restored.reconcileWorkspaceAgents('ws', [listed], 190, true)
    assert.equal(agentStatus(restored.getAll()[0]), 'idle')
  })

  test('a list or event with no usable state time cannot confirm an old success', () => {
    const tracker = new ActivityTracker()
    tracker.applyEvent(done)
    tracker.reconcileWorkspaceAgents('ws', [{ ...listed, stateStartedAt: 0 }], 120, true)
    assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
    tracker.reconcileWorkspaceAgents('ws', [{ ...listed, stateStartedAt: 130 }], 150, true)
    assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
    tracker.applyEvent({ ...done, receivedAt: 160, mainAgent: { ...done.mainAgent, stateStartedAt: 155 } })
    assert.equal(agentStatus(tracker.getAll()[0]), 'completed')
    tracker.applyEvent({ ...done, receivedAt: 170, mainAgent: { ...done.mainAgent, stateStartedAt: 0 } })
    assert.equal(agentStatus(tracker.getAll()[0]), 'idle')
    tracker.applyEvent({ ...session, receivedAt: 180, state: 'working' })
    for (const stateStartedAt of [0, 180]) {
      tracker.reconcileWorkspaceAgents('ws', [{ ...listed, stateStartedAt }], 190, true)
      assert.equal(agentStatus(tracker.getAll()[0]), 'running')
    }
  })

  test('restart cannot promote cached results or make an unconfirmed turn removable', () => {
    for (const outcome of ['success', 'failure', 'unconfirmed'] as const) {
      const prior = new ActivityTracker()
      prior.applyEvent({ ...done, mainAgent: { ...done.mainAgent, outcome } })
      const tracker = new ActivityTracker()
      tracker.restoreFromCache(prior.getAll())
      assert.equal(agentStatus(tracker.getAll()[0]), 'stale')
      tracker.reconcileWorkspaceAgents('ws', [listed], 150, true)
      const current = tracker.getAll()[0]
      assert.equal(agentStatus(current), 'idle')
      if (outcome === 'unconfirmed') assert.equal(isRemovable(current), false)
    }
  })

  test('distinguishes blocked, waiting, working, idle, and unknown; finished turn is never complete', () => {
    assert.deepEqual(mapRawAgentState('blocked'), { activityState: 'blocked', turnEnded: false })
    assert.deepEqual(mapRawAgentState('waiting'), { activityState: 'waiting', turnEnded: false })
    assert.deepEqual(mapRawAgentState('working'), { activityState: 'working', turnEnded: false })
    assert.deepEqual(mapRawAgentState('done', 'success'), {
      activityState: 'idle',
      turnEnded: true
    })
    assert.deepEqual(mapRawAgentState('done', 'unconfirmed'), {
      activityState: 'unknown',
      turnEnded: true
    })
    assert.deepEqual(mapRawAgentState(undefined), { activityState: 'unknown', turnEnded: false })
  })

  test('deduplicates identical events and ignores late out-of-order events per session', () => {
    const tracker = new ActivityTracker()
    const first = tracker.applyEvent({
      workspaceId: 'ws-1',
      workspaceListId: 'ws-1',
      paneKey: 'tab-1:pane-1',
      terminalId: 'term-1',
      title: 'Claude',
      state: 'waiting',
      receivedAt: SYNTHETIC_BASE_TIME,
      sessionId: 'sess-1',
      mainAgent: { state: 'waiting', stateStartedAt: SYNTHETIC_BASE_TIME - 1000 }
    })
    assert.equal(first.applied, true)

    // Exact duplicate
    const dup = tracker.applyEvent({
      workspaceId: 'ws-1',
      workspaceListId: 'ws-1',
      paneKey: 'tab-1:pane-1',
      terminalId: 'term-1',
      title: 'Claude',
      state: 'waiting',
      receivedAt: SYNTHETIC_BASE_TIME,
      sessionId: 'sess-1',
      mainAgent: { state: 'waiting', stateStartedAt: SYNTHETIC_BASE_TIME - 1000 }
    })
    assert.equal(dup.applied, false)
    assert.equal(dup.reason, 'duplicate')

    // Late event arriving with older receivedAt must NOT overwrite current waiting state
    const late = tracker.applyEvent({
      workspaceId: 'ws-1',
      workspaceListId: 'ws-1',
      paneKey: 'tab-1:pane-1',
      terminalId: 'term-1',
      title: 'Claude',
      state: 'working',
      receivedAt: SYNTHETIC_BASE_TIME - 5_000,
      sessionId: 'sess-1',
      mainAgent: { state: 'working', stateStartedAt: SYNTHETIC_BASE_TIME - 6_000 }
    })
    assert.equal(late.applied, false)
    assert.equal(late.reason, 'late-event')

    const agents = tracker.getForWorkspace('ws-1')
    assert.equal(agents.length, 1)
    assert.equal(agents[0].activityState, 'waiting')
    assert.equal(agents[0].lastObservedAt, SYNTHETIC_BASE_TIME)
  })

  test('detects a reused pane and detaches the superseded session instead of conflating them', () => {
    const tracker = new ActivityTracker()
    const [origEvent, replacementEvent] = SYNTHETIC_REUSED_PANE_EVENTS

    const r1 = tracker.applyEvent(origEvent)
    assert.equal(r1.applied, true)
    assert.equal(r1.paneReusedSessionKey, null)

    const r2 = tracker.applyEvent(replacementEvent)
    assert.equal(r2.applied, true)
    assert.equal(r2.paneReusedSessionKey, 'session:sess-original')

    const agents = tracker.getForWorkspace(origEvent.workspaceListId!)
    const original = agents.find((a) => a.sessionId === 'sess-original')
    const replacement = agents.find((a) => a.sessionId === 'sess-replacement')

    assert.ok(original)
    assert.equal(original.paneReused, true)
    assert.equal(original.live, false)
    assert.equal(original.terminalId, null)
    assert.equal(original.activityState, 'unknown')

    assert.ok(replacement)
    assert.equal(replacement.paneReused, false)
    assert.equal(replacement.live, true)
    assert.equal(replacement.terminalId, 'term-reused-1')
    assert.equal(replacement.activityState, 'working')
  })

  test('isolates events with missing workspaceId into detached agents', () => {
    const tracker = new ActivityTracker()
    tracker.applyEvent(SYNTHETIC_DETACHED_EVENT)

    const detached = tracker.getDetached()
    assert.equal(detached.length, 1)
    assert.equal(detached[0].workspaceId, null)
    assert.equal(detached[0].detached, true)
    assert.equal(detached[0].activityState, 'blocked')
  })

  test('marks vanished sessions unknown on complete snapshot and marks cached sessions stale on restart', () => {
    const tracker = new ActivityTracker()
    tracker.reconcileWorkspaceAgents(
      'ws-1',
      [
        {
          terminalId: 'term-1',
          title: 'Claude',
          agent: 'claude',
          state: 'working',
          stateStartedAt: SYNTHETIC_BASE_TIME - 5_000,
          sessionId: 'sess-1'
        }
      ],
      SYNTHETIC_BASE_TIME,
      true
    )

    // Session disappears in next complete snapshot
    tracker.reconcileWorkspaceAgents('ws-1', [], SYNTHETIC_BASE_TIME + 5_000, true)
    const afterMissing = tracker.getForWorkspace('ws-1')
    assert.equal(afterMissing.length, 1)
    assert.equal(afterMissing[0].live, false)
    assert.equal(afterMissing[0].stale, true)
    assert.equal(afterMissing[0].activityState, 'unknown')

    // Simulated worker restart restores cache as stale until live refresh
    const restarted = new ActivityTracker()
    restarted.restoreFromCache(afterMissing)
    assert.equal(restarted.getAll()[0].stale, true)
    assert.equal(restarted.getAll()[0].live, false)
  })

  test('highlights attention even when another agent on the same issue is still working', () => {
    const tracker = new ActivityTracker()
    tracker.reconcileWorkspaceAgents(
      'ws-1',
      [
        {
          terminalId: 't-1',
          title: 'Agent A',
          agent: 'claude',
          state: 'blocked',
          stateStartedAt: SYNTHETIC_BASE_TIME - 4_000,
          sessionId: 's-a'
        },
        {
          terminalId: 't-2',
          title: 'Agent B',
          agent: 'codex',
          state: 'working',
          stateStartedAt: SYNTHETIC_BASE_TIME - 1_000,
          sessionId: 's-b'
        }
      ],
      SYNTHETIC_BASE_TIME,
      true
    )

    const summary = summarizeIssueActivity(tracker.getForWorkspace('ws-1'), SYNTHETIC_BASE_TIME)
    assert.equal(summary.primaryActivity, 'blocked')
    assert.equal(summary.needsAttention, true)
    assert.equal(summary.hasConcurrentWork, true)
    assert.equal(summary.counts.blocked, 1)
    assert.equal(summary.counts.working, 1)
    assert.equal(summary.nextAction, 'jump-blocked')
  })
})

describe('Concurrent session discovery', () => {
  const row = (sessionId: string, terminalId: string, stateStartedAt = 100) => ({
    sessionId, terminalId, title: 'Codex', agent: 'codex', state: 'working' as const, stateStartedAt
  })
  const event = { workspaceId: 'w', paneKey: 'p', state: 'blocked' as const,
    terminalId: 'new', sessionId: 'A', receivedAt: 120 }

  test('older lists cannot move, replace or expire newer events', () => {
    for (const list of [[], [row('A', 'old')], [row('B', 'new')]]) {
      const tracker = new ActivityTracker()
      tracker.applyEvent(event)
      tracker.reconcileWorkspaceAgents('w', list, 110, true)
      const current = tracker.getAll().filter(a => a.live)
      assert.deepEqual(current.map(a => [a.sessionId, a.terminalId, a.rawState]), [['A', 'new', 'blocked']])
    }
  })

  test('moving to a free terminal and reusing the old one is order independent', () => {
    for (const reverse of [false, true]) {
      const tracker = new ActivityTracker()
      tracker.reconcileWorkspaceAgents('w', [row('A', 'old')], 100, true)
      const rows = [row('A', 'new', 130), row('B', 'old', 130)]
      tracker.reconcileWorkspaceAgents('w', reverse ? rows.reverse() : rows, 140, true)
      assert.deepEqual(tracker.getAll().filter(a => a.live).map(a => a.terminalId).sort(), ['new', 'old'])
    }
  })

  test('late events and lists cannot restore a dismissed turn, new turns can', () => {
    const tracker = new ActivityTracker()
    tracker.reconcileWorkspaceAgents('w', [{ ...row('A', 'new', 200), state: 'done' }], 210, true)
    tracker.forgetRecords(tracker.getAll())
    tracker.applyEvent(event)
    tracker.reconcileWorkspaceAgents('w', [row('A', 'new')], 230, true)
    assert.equal(tracker.getAll().length, 0)
    tracker.applyEvent({ ...event, receivedAt: 240 })
    assert.equal(tracker.getAll()[0].rawState, 'blocked')
  })
})

test('Codex reporting its session ID 521 ms later in the same pane leaves no stale startup row (#31)', () => {
  const tracker = new ActivityTracker()
  const pane = { workspaceId: 'w', terminalId: 't', paneKey: 'p', state: 'working' as const }
  tracker.applyEvent({ ...pane, receivedAt: 1010, mainAgent: { state: 'working', stateStartedAt: 1000 } })
  tracker.reconcileWorkspaceAgents('w', [
    { terminalId: 't', title: 'Codex', agent: 'codex', state: 'working', stateStartedAt: 1000 }
  ], 1100, true)
  tracker.applyEvent({ ...pane, sessionId: 'A', receivedAt: 1531,
    mainAgent: { state: 'working', stateStartedAt: 1521 } })

  assert.deepEqual(tracker.getAll().map(a => [a.sessionId, a.stateStartedAt, agentStatus(a)]),
    [['A', 1521, 'running']])
  assert.equal(tracker.applyEvent({ ...pane, receivedAt: 1600,
    mainAgent: { state: 'working', stateStartedAt: 1000 } }).reason, 'late-event')
  tracker.reconcileWorkspaceAgents('w', [{ sessionId: 'A', terminalId: 't', title: 'Codex',
    agent: 'codex', state: 'waiting', stateStartedAt: 2000 }], 2100, true)
  assert.deepEqual(tracker.getForWorkspace('w').map(a => [a.sessionId, agentStatus(a)]), [['A', 'waiting']])
})

test('a unique list entry can supply a delayed ID without changing pane ownership', () => {
  const tracker = new ActivityTracker()
  const pane = { workspaceId: 'w', terminalId: 't', paneKey: 'p', state: 'working' as const }
  const row = { terminalId: 't', agent: 'codex', title: 'Codex', state: 'working' as const, stateStartedAt: 1000 }
  tracker.applyEvent({ ...pane, receivedAt: 1000 })
  tracker.reconcileWorkspaceAgents('w', [row], 1020, true)
  const identified = { ...row, sessionId: 'A', stateStartedAt: 1521 }
  tracker.reconcileWorkspaceAgents('w', [identified], 1600, true)
  assert.deepEqual(tracker.getAll().map(a => [a.sessionId, a.paneKey, a.lastOutcome]), [['A', 'p', null]])
  tracker.applyEvent({ ...pane, terminalId: 'another', sessionId: 'B', receivedAt: 1700 })
  assert.deepEqual(tracker.getAll().map(a => [a.sessionId, a.paneReused]), [['B', false], ['A', true]])
})

test('a startup timestamp alone cannot bridge a pane change, provider conflict or unrelated turn', () => {
  const pane = { workspaceId: 'w', terminalId: 't', paneKey: 'p', state: 'working' as const }
  const row = { terminalId: 't', agent: 'codex', title: 'Codex', state: 'working' as const, stateStartedAt: 1000 }
  for (const change of [{ paneKey: 'other' }, { workspaceId: 'other' }, { receivedAt: 60_000 },
    { state: 'done' as const }, { terminalId: 'other' }]) {
    const tracker = new ActivityTracker()
    tracker.applyEvent({ ...pane, receivedAt: 1000 })
    tracker.applyEvent({ ...pane, receivedAt: 1521, sessionId: 'A', ...change })
    assert.equal(tracker.getAll().length, 2)
  }
  for (const conflict of ['provider', 'ambiguous', 'older-list', 'partial']) {
    const tracker = new ActivityTracker()
    tracker.applyEvent({ ...pane, receivedAt: 1000 })
    tracker.reconcileWorkspaceAgents('w', [row], 1010, true)
    const next = { ...row, sessionId: 'A', agent: conflict === 'provider' ? 'claude' : 'codex', stateStartedAt: 1521 }
    tracker.reconcileWorkspaceAgents('w', conflict === 'ambiguous' ? [next, { ...next, sessionId: 'B' }] : [next],
      conflict === 'older-list' ? 990 : 1600, conflict !== 'partial')
    assert.ok(tracker.getAll().some(a => !a.sessionId && a.agentKind === 'codex'))
  }
})

test('an identified event with the same timestamp still publishes the change of identity', () => {
  const tracker = new ActivityTracker()
  const pane = { workspaceId: 'w', terminalId: 't', paneKey: 'p', state: 'working' as const, receivedAt: 1000,
    mainAgent: { state: 'working' as const, stateStartedAt: 1000 } }
  tracker.applyEvent(pane)
  const identified = { ...pane, sessionId: 'A' }
  assert.equal(tracker.applyEvent(identified).applied, true)
  assert.equal(tracker.applyEvent(identified).reason, 'duplicate')
  assert.deepEqual(tracker.getAll().map(a => a.sessionId), ['A'])
})

test('only a proven continuation of the same anonymous turn can acquire a session ID', () => {
  const anonymous = { terminalId: 't', title: 'Example', agent: 'codex',
    state: 'working' as const, stateStartedAt: 100 }
  for (const start of [100, 120]) {
    const tracker = new ActivityTracker()
    tracker.reconcileWorkspaceAgents('w', [anonymous], 110, true)
    tracker.applyEvent({ workspaceId: 'w', terminalId: 't', sessionId: 'A', receivedAt: 130,
      paneKey: 'p', state: 'working', mainAgent: { state: 'working', stateStartedAt: start } })
    assert.equal(tracker.getAll().length, start === 100 ? 1 : 2)
    assert.equal(tracker.getAll()[0].sessionId, 'A')
    assert.equal(tracker.getAll()[0].agentKind, start === 100 ? 'codex' : null)
  }
})

test('late prior occupants cannot displace a new occupant or resurrect removed stale records', () => {
  const old = { workspaceId: 'w', terminalId: 't', paneKey: 'p', sessionId: 'old',
    receivedAt: 100, state: 'working' as const }
  const tracker = new ActivityTracker()
  tracker.applyEvent(old)
  tracker.applyEvent({ ...old, sessionId: 'new', receivedAt: 200 })
  tracker.applyEvent({ ...old, receivedAt: 150 })
  assert.deepEqual(tracker.getAll().filter(a => a.live).map(a => a.sessionId), ['new'])
  tracker.forgetRecords(tracker.getAll().filter(a => !a.live))
  const restart = new ActivityTracker()
  restart.restoreFromCache([], tracker.getDismissed())
  assert.equal(restart.applyEvent(old).applied, false)
  assert.ok(restart.applyEvent({ ...old, receivedAt: 250 }).applied)
})

test('anonymous stale markers suppress the old event across restart without hiding new activity on its handle', () => {
  const old = { workspaceId: 'w', terminalId: 't', paneKey: 'p', receivedAt: 100, state: 'done' as const }
  const tracker = new ActivityTracker()
  tracker.applyEvent(old)
  tracker.applyEvent({ ...old, sessionId: 'new', receivedAt: 200, state: 'working' })
  const historical = tracker.getAll().find(a => a.paneReused)!
  tracker.forgetRecords([historical])
  assert.deepEqual(tracker.getAll().map(a => a.sessionId), ['new'])
  for (const update of [{ receivedAt: 300 }, { state: 'working' as const }, { workspaceId: 'other' }]) {
    const restart = new ActivityTracker()
    restart.restoreFromCache([], tracker.getDismissed())
    assert.equal(restart.applyEvent({ ...old, receivedAt: 90 }).applied, false)
    assert.equal(restart.applyEvent(old).applied, false)
    assert.ok(restart.applyEvent({ ...old, ...update }).applied)
    assert.equal(restart.restoreRemovedRecord(historical), 'workspaceId' in update)
  }
})
