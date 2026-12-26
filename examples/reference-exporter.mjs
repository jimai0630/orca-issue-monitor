#!/usr/bin/env node
/**
 * Synthetic reference exporter for Orca Issue Monitor workflow events (schemaVersion: 1).
 *
 * Demonstrates both recommended export modes using 100% synthetic data:
 *   1. NDJSON append-only log (`--mode ndjson --out /path/to/workflow.jsonl`)
 *   2. Atomic JSON snapshot (`--mode snapshot --out /path/to/workflow-snapshot.json`)
 *
 * Usage:
 *   node examples/reference-exporter.mjs --mode ndjson --out /tmp/orca-issue-monitor-demo/feed.jsonl
 *   node examples/reference-exporter.mjs --mode snapshot --out /tmp/orca-issue-monitor-demo/snapshot.json
 */

import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const now = Date.now()

export function buildSyntheticExportEvents(baseTime = now) {
  const issue = {
    provider: 'github',
    host: 'github.com',
    owner: 'acme',
    repo: 'alpha',
    number: 42,
    title: 'Stabilize reconnect queue across concurrent sessions',
    url: 'https://github.com/acme/alpha/issues/42'
  }

  return [
    {
      schemaVersion: 1,
      eventId: 'ref-evt-r1-0',
      issue,
      run: { id: 'run-ref-1', supersedesRunId: null, retired: true, label: 'Run 1 (superseded)' },
      sequence: 0,
      stage: 'finalization',
      revision: 1,
      candidate: {
        id: 'cand-old-0001111',
        commitSha: '0001111',
        branch: 'feat/issue-42-old',
        worktreeDirty: false
      },
      actor: { kind: 'workflow', name: 'Reference Pipeline', role: 'finalizer' },
      observedAt: baseTime - 900_000,
      summary: 'Earlier run superseded after base branch rebased.',
      action: { kind: 'none' },
      outcome: { status: 'superseded', independentReview: 'passed', finalizationPassed: true }
    },
    {
      schemaVersion: 1,
      eventId: 'ref-evt-r2-0',
      issue,
      run: { id: 'run-ref-2', supersedesRunId: 'run-ref-1', retired: false, label: 'Run 2' },
      sequence: 0,
      stage: 'analysis',
      revision: 1,
      candidate: null,
      actor: { kind: 'agent', name: 'Planner Agent', role: 'analyst' },
      observedAt: baseTime - 600_000,
      summary: 'Analyzed reconnect ordering and drafted implementation plan.',
      action: { kind: 'none' },
      outcome: { status: 'in-progress' }
    },
    {
      schemaVersion: 1,
      eventId: 'ref-evt-r2-1',
      issue,
      run: { id: 'run-ref-2', supersedesRunId: 'run-ref-1', retired: false, label: 'Run 2' },
      sequence: 1,
      stage: 'development',
      revision: 1,
      candidate: {
        id: 'cand-rev1-abc1234',
        commitSha: 'abc1234',
        branch: 'feat/issue-42-api',
        worktreeDirty: false
      },
      actor: { kind: 'agent', name: 'Dev Agent', role: 'developer' },
      observedAt: baseTime - 420_000,
      summary: 'Implemented queue guard and unit tests for revision 1.',
      action: { kind: 'none' },
      outcome: {
        status: 'in-progress',
        checks: [
          { name: 'unit-tests', status: 'passed' },
          { name: 'typecheck', status: 'passed' }
        ]
      }
    },
    {
      schemaVersion: 1,
      eventId: 'ref-evt-r2-2',
      issue,
      run: { id: 'run-ref-2', supersedesRunId: 'run-ref-1', retired: false, label: 'Run 2' },
      sequence: 2,
      stage: 'review',
      revision: 1,
      candidate: {
        id: 'cand-rev1-abc1234',
        commitSha: 'abc1234',
        branch: 'feat/issue-42-api',
        worktreeDirty: false
      },
      actor: { kind: 'reviewer', name: 'Independent Reviewer', role: 'reviewer' },
      observedAt: baseTime - 300_000,
      summary: 'Revision 1 returned for fixes: guard closed terminal path.',
      action: {
        kind: 'blockage',
        label: 'Fix review finding from revision 1',
        detail: 'Add closed-terminal fallback before re-submitting.'
      },
      outcome: {
        status: 'changes-requested',
        independentReview: 'failed',
        blockers: ['Missing closed-terminal fallback']
      }
    },
    {
      schemaVersion: 1,
      eventId: 'ref-evt-r2-3',
      issue,
      run: { id: 'run-ref-2', supersedesRunId: 'run-ref-1', retired: false, label: 'Run 2' },
      sequence: 3,
      stage: 'rework',
      revision: 2,
      candidate: {
        id: 'cand-rev2-def5678',
        commitSha: 'def5678',
        branch: 'feat/issue-42-api',
        worktreeDirty: false
      },
      actor: { kind: 'agent', name: 'Dev Agent', role: 'developer' },
      observedAt: baseTime - 120_000,
      summary: 'Revision 2 addresses finding and awaits review approval.',
      action: {
        kind: 'decision',
        label: 'Approve revision 2 review',
        detail: 'Confirm revision 2 diff in the original conversation.',
        decisionScope: 'review'
      },
      outcome: {
        status: 'waiting-decision',
        independentReview: 'pending',
        checks: [
          { name: 'unit-tests', status: 'passed' },
          { name: 'typecheck', status: 'passed' }
        ]
      }
    }
  ]
}

export async function writeReferenceExport(outPath, mode = 'ndjson', baseTime = Date.now()) {
  const target = resolve(outPath)
  await mkdir(dirname(target), { recursive: true })
  const events = buildSyntheticExportEvents(baseTime)

  if (mode === 'snapshot') {
    const envelope = {
      schemaVersion: 1,
      exportedAt: baseTime,
      events
    }
    const tmpPath = `${target}.tmp-${process.pid}`
    await writeFile(tmpPath, `${JSON.stringify(envelope, null, 2)}\n`, 'utf8')
    await rename(tmpPath, target)
    return { target, mode, count: events.length }
  }

  // NDJSON: each complete event ends with '\n' so readers never see partial lines
  const lines = events.map((ev) => JSON.stringify(ev)).join('\n') + '\n'
  const tmpPath = `${target}.tmp-${process.pid}`
  await writeFile(tmpPath, lines, 'utf8')
  await rename(tmpPath, target)
  return { target, mode: 'ndjson', count: events.length }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  let mode = 'ndjson'
  let outPath = ''
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--mode' && args[i + 1]) {
      mode = args[i + 1]
      i += 1
    } else if (args[i] === '--out' && args[i + 1]) {
      outPath = args[i + 1]
      i += 1
    }
  }
  if (!outPath) {
    console.error('Usage: node examples/reference-exporter.mjs --mode ndjson|snapshot --out <absolute-path>')
    process.exit(1)
  }
  const result = await writeReferenceExport(outPath, mode)
  console.log(JSON.stringify({ ok: true, ...result }))
}
