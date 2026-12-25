import { assert, describe, test } from 'orca/testing'
import {
  WORKFLOW_FIXTURE_ALL_STAGES,
  WORKFLOW_FIXTURE_ANALYSIS,
  WORKFLOW_FIXTURE_DEVELOPMENT,
  WORKFLOW_FIXTURE_FINALIZATION,
  WORKFLOW_FIXTURE_REDACTION_AND_COMMANDS,
  WORKFLOW_FIXTURE_REVIEW,
  WORKFLOW_FIXTURE_REWORK,
  WORKFLOW_FIXTURE_SUPERSEDED_RUN,
  WORKFLOW_FIXTURE_UNSUPPORTED_VERSION
} from '../fixtures/workflow-fixtures'
import {
  normalizeAndOrderWorkflowEvents,
  parseWorkflowEvent,
  redactDisplayText,
  WORKFLOW_LIMITS,
  type WorkflowEventV1
} from './workflow-events'

describe('Versioned workflow event schema (Issue #6)', () => {
  test('parses all required synthetic stage fixtures and superseded run cleanly', () => {
    const fixtures = [
      WORKFLOW_FIXTURE_ANALYSIS,
      WORKFLOW_FIXTURE_DEVELOPMENT,
      WORKFLOW_FIXTURE_REVIEW,
      WORKFLOW_FIXTURE_REWORK,
      WORKFLOW_FIXTURE_FINALIZATION,
      WORKFLOW_FIXTURE_SUPERSEDED_RUN
    ]

    for (const fixture of fixtures) {
      const parsed = parseWorkflowEvent(fixture)
      assert.equal(parsed.ok, true)
      if (!parsed.ok) continue
      assert.equal(parsed.event.schemaVersion, 1)
      assert.equal(parsed.event.issue.canonicalKey, 'github:github.com:acme/alpha#42')
      assert.equal(parsed.strippedCommandFields, false)
    }

    const rev2 = parseWorkflowEvent(WORKFLOW_FIXTURE_REWORK)
    assert.equal(rev2.ok, true)
    if (rev2.ok) {
      assert.equal(rev2.event.stage, 'rework')
      assert.equal(rev2.event.revision, 2)
      assert.equal(rev2.event.action.kind, 'decision')
      assert.equal(rev2.event.action.decisionScope, 'review')
    }
  })

  test('reports unsupported schema versions explicitly without crashing', () => {
    const v2 = parseWorkflowEvent(WORKFLOW_FIXTURE_UNSUPPORTED_VERSION)
    assert.equal(v2.ok, false)
    if (!v2.ok) {
      assert.equal(v2.reason, 'unsupported-version')
      if (v2.reason === 'unsupported-version') {
        assert.equal(v2.detectedVersion, 2)
      }
    }

    const missingVer = parseWorkflowEvent({
      ...WORKFLOW_FIXTURE_ANALYSIS,
      schemaVersion: undefined
    })
    assert.equal(missingVer.ok, false)
    if (!missingVer.ok) {
      assert.equal(missingVer.reason, 'invalid')
    }
  })

  test('redacts secrets, strips ANSI escapes, truncates long text, and drops supplied command fields', () => {
    const parsed = parseWorkflowEvent(WORKFLOW_FIXTURE_REDACTION_AND_COMMANDS)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return

    assert.equal(parsed.strippedCommandFields, true)
    assert.equal(parsed.event.summary.includes('\u001b'), false)
    assert.equal(parsed.event.summary.includes('ghp_'), false)
    assert.equal(parsed.event.summary.includes('secretpass'), false)
    assert.equal(parsed.event.summary.includes('eyJhbGci'), false)
    assert.ok(parsed.event.summary.includes('[REDACTED]'))

    assert.equal(parsed.event.action.label?.includes('sk-proj-'), false)
    assert.ok(parsed.event.action.label?.includes('[REDACTED]'))
    assert.equal(parsed.event.outcome.blockers[0]?.includes('github_pat_'), false)

    // Ensure no command/shell keys leaked onto the normalized event or action
    assert.equal('command' in parsed.event, false)
    assert.equal('shell' in parsed.event.action, false)

    // Length cap test
    const longText = 'A'.repeat(400)
    const capped = redactDisplayText(longText, WORKFLOW_LIMITS.MAX_SUMMARY_LENGTH)
    assert.equal(capped.length, WORKFLOW_LIMITS.MAX_SUMMARY_LENGTH)
    assert.ok(capped.endsWith('…'))
  })

  test('enforces size limits and handles missing optional vs required fields safely', () => {
    // Oversized event rejected
    const oversized = parseWorkflowEvent(
      {
        ...WORKFLOW_FIXTURE_ANALYSIS,
        summary: 'X'.repeat(WORKFLOW_LIMITS.MAX_EVENT_BYTES + 100)
      },
      WORKFLOW_LIMITS.MAX_EVENT_BYTES + 200
    )
    assert.equal(oversized.ok, false)
    if (!oversized.ok) {
      assert.equal(oversized.reason, 'oversized')
    }

    // Minimal valid event with missing optional fields gets conservative defaults
    const minimal = parseWorkflowEvent({
      schemaVersion: 1,
      issue: { url: 'https://ghe.example.com/team/core/issues/17' },
      run: { id: 'run-minimal' },
      sequence: 0,
      stage: 'analysis',
      revision: 1,
      observedAt: '2026-10-10T12:00:00Z'
    })
    assert.equal(minimal.ok, true)
    if (minimal.ok) {
      assert.equal(minimal.event.issue.canonicalKey, 'github:ghe.example.com:team/core#17')
      assert.equal(minimal.event.candidate, null)
      assert.equal(minimal.event.actor.kind, 'unknown')
      assert.equal(minimal.event.action.kind, 'none')
      assert.equal(minimal.event.outcome.status, 'in-progress')
      assert.equal(minimal.event.outcome.independentReview, null)
      assert.equal(minimal.event.outcome.finalizationPassed, null)
      assert.equal(minimal.event.summary, '')
    }

    // Bare issue number without repository identity is rejected
    const bareIssue = parseWorkflowEvent({
      schemaVersion: 1,
      issue: { number: 42 },
      run: { id: 'run-bare' },
      sequence: 0,
      stage: 'analysis',
      revision: 1,
      observedAt: 1_760_000_000_000
    })
    assert.equal(bareIssue.ok, false)
  })

  test('orders events deterministically by sequence within each run and deduplicates repeats', () => {
    const parsedEvents: WorkflowEventV1[] = []
    for (const raw of [...WORKFLOW_FIXTURE_ALL_STAGES].reverse()) {
      const res = parseWorkflowEvent(raw)
      assert.equal(res.ok, true)
      if (res.ok) parsedEvents.push(res.event)
    }

    // Add duplicate of sequence 2 with newer observedAt
    const dup = parseWorkflowEvent({
      ...WORKFLOW_FIXTURE_DEVELOPMENT,
      observedAt: WORKFLOW_FIXTURE_DEVELOPMENT.observedAt + 1_000,
      summary: 'Updated duplicate summary'
    })
    assert.equal(dup.ok, true)
    if (dup.ok) parsedEvents.push(dup.event)

    const ordered = normalizeAndOrderWorkflowEvents(parsedEvents)
    const run2 = ordered.filter((e) => e.run.id === 'run-alpha42-2')
    assert.deepEqual(
      run2.map((e) => e.sequence),
      [0, 1, 2, 3, 4, 5, 7]
    )
    const seq2 = run2.find((e) => e.sequence === 2)
    assert.equal(seq2?.summary, 'Updated duplicate summary')
  })
})
