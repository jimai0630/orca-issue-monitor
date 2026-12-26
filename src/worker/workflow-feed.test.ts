import { appendFile, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test } from 'orca/testing'
import {
  WORKFLOW_FIXTURE_ANALYSIS,
  WORKFLOW_FIXTURE_DEVELOPMENT,
  WORKFLOW_FIXTURE_REVIEW,
  WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE,
  WORKFLOW_FIXTURE_UNSUPPORTED_VERSION
} from '../fixtures/workflow-fixtures'
import { WORKFLOW_LIMITS } from '../domain/workflow-events'
import { WorkflowFeedReader } from './workflow-feed'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-issue-monitor-wf-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('Bounded local workflow feed reader (Issue #7)', () => {
  test('stays disabled when opt-in is off and never touches the filesystem', async () => {
    const reader = new WorkflowFeedReader()
    const res = await reader.read({ enabled: false, path: '/nonexistent/../../etc/passwd' })
    assert.equal(res.status, 'disabled')
    assert.equal(res.events.length, 0)
    assert.equal(res.stale, false)
  })

  test('rejects path traversal, relative paths, symlink files, symlink escapes, and oversized files', async () => {
    const dir = await makeTempDir()
    const outsideDir = await makeTempDir()
    const outsideFile = join(outsideDir, 'outside.jsonl')
    await writeFile(outsideFile, `${JSON.stringify(WORKFLOW_FIXTURE_ANALYSIS)}\n`, 'utf8')

    const reader = new WorkflowFeedReader()

    // Traversal segment
    const traversal = await reader.read({
      enabled: true,
      path: `${dir}/../outside.jsonl`
    })
    assert.equal(traversal.status, 'unavailable')
    assert.equal(traversal.reason, 'path-traversal-rejected')

    // Relative path
    const relativeRes = await reader.read({
      enabled: true,
      path: './relative/feed.jsonl'
    })
    assert.equal(relativeRes.status, 'unavailable')
    assert.equal(relativeRes.reason, 'relative-path-rejected')

    // Direct symlink file rejected
    const directLink = join(dir, 'direct-link.jsonl')
    await symlink(outsideFile, directLink)
    const linkRes = await reader.read({ enabled: true, path: directLink })
    assert.equal(linkRes.status, 'unavailable')
    assert.equal(linkRes.reason, 'symlink-rejected')

    // Symlink escape inside bounded directory rejected
    const dirWithEscape = await makeTempDir()
    await writeFile(
      join(dirWithEscape, 'valid.jsonl'),
      `${JSON.stringify(WORKFLOW_FIXTURE_ANALYSIS)}\n`,
      'utf8'
    )
    await symlink(outsideFile, join(dirWithEscape, 'escape.jsonl'))
    const escapeRes = await reader.read({ enabled: true, path: dirWithEscape })
    assert.equal(escapeRes.status, 'unavailable')
    assert.equal(escapeRes.reason, 'symlink-rejected')

    // Oversized file rejected before loading
    const bigFile = join(dir, 'huge.jsonl')
    await writeFile(bigFile, 'x'.repeat(WORKFLOW_LIMITS.MAX_FEED_BYTES + 1024), 'utf8')
    const bigRes = await reader.read({ enabled: true, path: bigFile })
    assert.equal(bigRes.status, 'unavailable')
    assert.equal(bigRes.reason, 'oversized-feed')
  })

  test('applies NDJSON incrementally, tolerates partial trailing writes, rejects malformed lines, and preserves stale cache when source disappears', async () => {
    const dir = await makeTempDir()
    const feedPath = join(dir, 'workflow.jsonl')
    let clock = 1_760_000_100_000
    const reader = new WorkflowFeedReader({ now: () => clock })

    // Initial write: 1 valid event + 1 malformed line + 1 unsupported version + 1 partially written line (no newline)
    const devJson = JSON.stringify(WORKFLOW_FIXTURE_DEVELOPMENT)
    const halfDev = devJson.slice(0, Math.floor(devJson.length / 2))
    const secondHalfDev = devJson.slice(Math.floor(devJson.length / 2)) + '\n'

    await writeFile(
      feedPath,
      [
        JSON.stringify(WORKFLOW_FIXTURE_ANALYSIS),
        '{not valid json',
        JSON.stringify(WORKFLOW_FIXTURE_UNSUPPORTED_VERSION)
      ].join('\n') +
        '\n' +
        halfDev,
      'utf8'
    )

    const first = await reader.read({ enabled: true, path: feedPath })
    assert.equal(first.status, 'partial')
    assert.equal(first.events.length, 1)
    assert.equal(first.events[0].stage, 'analysis')
    assert.equal(first.rejectedCount, 2)
    assert.deepEqual(first.unsupportedVersions, [2])
    assert.ok(first.incrementalBytesRead > 0)

    // Complete the partially written line + append another valid event -> incremental read only consumes new bytes
    clock += 5_000
    await appendFile(feedPath, secondHalfDev + `${JSON.stringify(WORKFLOW_FIXTURE_REVIEW)}\n`, 'utf8')

    const second = await reader.read({ enabled: true, path: feedPath })
    assert.equal(second.events.length, 3)
    assert.deepEqual(
      second.events.map((e) => e.stage),
      ['analysis', 'development', 'review']
    )
    assert.ok(second.incrementalBytesRead > 0)

    // Re-read with no changes -> 0 incremental bytes read
    const third = await reader.read({ enabled: true, path: feedPath })
    assert.equal(third.incrementalBytesRead, 0)
    assert.equal(third.events.length, 3)

    // Delete the feed -> preserves last valid data with stale indicator
    await unlink(feedPath)
    const afterDelete = await reader.read({ enabled: true, path: feedPath })
    assert.equal(afterDelete.status, 'stale')
    assert.equal(afterDelete.stale, true)
    assert.equal(afterDelete.reason, 'source-unavailable')
    assert.equal(afterDelete.events.length, 3)
  })

  test('loads JSON snapshot envelope and preserves last valid state when snapshot is partially written', async () => {
    const dir = await makeTempDir()
    const snapPath = join(dir, 'snapshot.json')
    const reader = new WorkflowFeedReader({ now: () => 1_760_000_200_000 })

    await writeFile(snapPath, JSON.stringify(WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE), 'utf8')
    const okRes = await reader.read({ enabled: true, path: snapPath })
    assert.equal(okRes.status, 'ok')
    assert.equal(okRes.events.length, WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE.events.length)

    // Simulate partially written truncated JSON snapshot -> preserves last valid events as stale
    await writeFile(snapPath, '{"schemaVersion": 1, "events": [{"stage": "anal', 'utf8')
    const brokenRes = await reader.read({ enabled: true, path: snapPath })
    assert.equal(brokenRes.status, 'stale')
    assert.equal(brokenRes.stale, true)
    assert.equal(brokenRes.reason, 'malformed-snapshot')
    assert.equal(brokenRes.events.length, WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE.events.length)
  })

  test('recovers cached events on activation when source is temporarily unavailable', async () => {
    const dir = await makeTempDir()
    const snapPath = join(dir, 'snapshot.json')
    await writeFile(snapPath, JSON.stringify(WORKFLOW_FIXTURE_SNAPSHOT_ENVELOPE), 'utf8')

    const initialReader = new WorkflowFeedReader({ now: () => 1_760_000_300_000 })
    const initial = await initialReader.read({ enabled: true, path: snapPath })
    assert.equal(initial.status, 'ok')

    // Simulate worker restart with source now missing
    await unlink(snapPath)
    const restartedReader = new WorkflowFeedReader({ now: () => 1_760_000_330_000 })
    restartedReader.restoreFromCache(initial.events, initial.lastSyncAt)
    const recovered = await restartedReader.read({ enabled: true, path: snapPath })
    assert.equal(recovered.status, 'stale')
    assert.equal(recovered.stale, true)
    assert.equal(recovered.events.length, initial.events.length)
  })
})
