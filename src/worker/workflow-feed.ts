// Bounded, opt-in local workflow feed reader (Issue #7).
// Enforces path traversal rejection, symlink escape rejection, hard byte/event caps,
// partial-record tolerance, incremental NDJSON reading, and stale cache preservation.

import { watch, type FSWatcher } from 'node:fs'
import { lstat, open, readdir, readFile, realpath } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  normalizeAndOrderWorkflowEvents,
  parseWorkflowEvent,
  WORKFLOW_LIMITS,
  WORKFLOW_SCHEMA_VERSION,
  type WorkflowEventV1
} from '../domain/workflow-events'
import type { SourceStatus } from '../protocol'

const ALLOWED_EXTENSIONS = new Set(['.json', '.jsonl', '.ndjson'])
const MAX_DIRECTORY_FILES = 32

export interface WorkflowFeedReadResult {
  status: SourceStatus
  events: WorkflowEventV1[]
  stale: boolean
  reason: string | null
  lastSyncAt: number | null
  rejectedCount: number
  unsupportedVersions: Array<string | number>
  strippedCommandCount: number
  incrementalBytesRead: number
}

interface NdjsonFileCursor {
  fileKey: string
  ino: number
  dev: number
  byteOffset: number
  events: WorkflowEventV1[]
  rejectedCount: number
  unsupportedVersions: Set<string | number>
  strippedCommandCount: number
}

interface SnapshotFileCache {
  mtimeMs: number
  size: number
  ino: number
  events: WorkflowEventV1[]
  rejectedCount: number
  unsupportedVersions: Set<string | number>
  strippedCommandCount: number
}

function hasPathTraversalSegment(rawPath: string): boolean {
  if (rawPath.includes('\0')) return true
  const segments = rawPath.split(/[\\/]+/)
  return segments.some((seg) => seg === '..')
}

function isWithinRoot(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal)
  if (rel === '') return true
  if (rel.startsWith('..') || isAbsolute(rel)) return false
  return true
}

function isNdjsonPath(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase()
  return ext === '.jsonl' || ext === '.ndjson'
}

function isAllowedFeedFile(filePath: string): boolean {
  return ALLOWED_EXTENSIONS.has(extname(filePath).toLowerCase())
}

async function readByteRangeUtf8(
  filePath: string,
  startOffset: number,
  length: number
): Promise<{ text: string; bytesRead: number }> {
  if (length <= 0) return { text: '', bytesRead: 0 }
  const handle = await open(filePath, 'r')
  try {
    const buffer = new Uint8Array(length)
    let totalRead = 0
    while (totalRead < length) {
      const res = await handle.read(buffer, totalRead, length - totalRead, startOffset + totalRead)
      if (res.bytesRead === 0) break
      totalRead += res.bytesRead
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer.subarray(0, totalRead))
    return { text, bytesRead: totalRead }
  } finally {
    await handle.close()
  }
}

function parseNdjsonChunk(
  chunkText: string,
  existingEvents: readonly WorkflowEventV1[]
): {
  consumedBytes: number
  events: WorkflowEventV1[]
  rejectedCount: number
  unsupportedVersions: Set<string | number>
  strippedCommandCount: number
  hadPartialTrailingLine: boolean
} {
  const encoder = new TextEncoder()
  const lastNewlineIdx = chunkText.lastIndexOf('\n')
  if (lastNewlineIdx === -1) {
    // Entire chunk is a partially written line without newline terminator — wait until flushed
    return {
      consumedBytes: 0,
      events: [...existingEvents],
      rejectedCount: 0,
      unsupportedVersions: new Set(),
      strippedCommandCount: 0,
      hadPartialTrailingLine: chunkText.trim().length > 0
    }
  }

  const completePortion = chunkText.slice(0, lastNewlineIdx + 1)
  const trailingPortion = chunkText.slice(lastNewlineIdx + 1)
  const consumedBytes = encoder.encode(completePortion).byteLength
  const lines = completePortion.split('\n')

  const accepted: WorkflowEventV1[] = [...existingEvents]
  let rejectedCount = 0
  let strippedCommandCount = 0
  const unsupportedVersions = new Set<string | number>()

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue

    const lineBytes = encoder.encode(rawLine).byteLength
    if (lineBytes > WORKFLOW_LIMITS.MAX_EVENT_BYTES) {
      rejectedCount += 1
      continue
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(trimmed)
    } catch {
      rejectedCount += 1
      continue
    }

    const res = parseWorkflowEvent(parsedJson, lineBytes)
    if (res.ok) {
      if (accepted.length < WORKFLOW_LIMITS.MAX_EVENTS_PER_FEED) {
        accepted.push(res.event)
      }
      if (res.strippedCommandFields) strippedCommandCount += 1
    } else if (res.reason === 'unsupported-version') {
      unsupportedVersions.add(res.detectedVersion)
      rejectedCount += 1
    } else {
      rejectedCount += 1
    }
  }

  return {
    consumedBytes,
    events: normalizeAndOrderWorkflowEvents(accepted),
    rejectedCount,
    unsupportedVersions,
    strippedCommandCount,
    hadPartialTrailingLine: trailingPortion.trim().length > 0
  }
}

function parseSnapshotDocument(rawText: string):
  | {
      ok: true
      events: WorkflowEventV1[]
      rejectedCount: number
      unsupportedVersions: Set<string | number>
      strippedCommandCount: number
    }
  | {
      ok: false
      reason: 'malformed-snapshot' | 'unsupported-envelope-version'
      detectedVersion?: string | number
    } {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, reason: 'malformed-snapshot' }
  }

  let rawEvents: unknown[]
  if (Array.isArray(parsed)) {
    rawEvents = parsed
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    if ('schemaVersion' in obj && obj.schemaVersion !== WORKFLOW_SCHEMA_VERSION) {
      if (typeof obj.schemaVersion === 'number' || typeof obj.schemaVersion === 'string') {
        return {
          ok: false,
          reason: 'unsupported-envelope-version',
          detectedVersion: obj.schemaVersion
        }
      }
      return { ok: false, reason: 'malformed-snapshot' }
    }
    if (Array.isArray(obj.events)) {
      rawEvents = obj.events
    } else if ('issue' in obj && 'stage' in obj) {
      rawEvents = [obj]
    } else {
      return { ok: false, reason: 'malformed-snapshot' }
    }
  } else {
    return { ok: false, reason: 'malformed-snapshot' }
  }

  const accepted: WorkflowEventV1[] = []
  let rejectedCount = 0
  let strippedCommandCount = 0
  const unsupportedVersions = new Set<string | number>()

  for (const item of rawEvents) {
    if (accepted.length >= WORKFLOW_LIMITS.MAX_EVENTS_PER_FEED) {
      rejectedCount += 1
      continue
    }
    const res = parseWorkflowEvent(item)
    if (res.ok) {
      accepted.push(res.event)
      if (res.strippedCommandFields) strippedCommandCount += 1
    } else if (res.reason === 'unsupported-version') {
      unsupportedVersions.add(res.detectedVersion)
      rejectedCount += 1
    } else {
      rejectedCount += 1
    }
  }

  return {
    ok: true,
    events: normalizeAndOrderWorkflowEvents(accepted),
    rejectedCount,
    unsupportedVersions,
    strippedCommandCount
  }
}

/**
 * Stateful bounded local workflow feed reader.
 * Supports single .jsonl/.ndjson/.json file or a flat bounded directory (no recursion, no symlinks).
 */
export class WorkflowFeedReader {
  private readonly now: () => number
  private ndjsonCursors = new Map<string, NdjsonFileCursor>()
  private snapshotCaches = new Map<string, SnapshotFileCache>()
  private lastValidEvents: WorkflowEventV1[] = []
  private lastValidSyncAt: number | null = null
  private activePath = ''
  private watcher: FSWatcher | null = null
  private watchedPath: string | null = null

  constructor(options?: { now?: () => number }) {
    this.now = options?.now ?? (() => Date.now())
  }

  restoreFromCache(events: readonly WorkflowEventV1[], savedAt: number | null): void {
    this.lastValidEvents = normalizeAndOrderWorkflowEvents(events)
    this.lastValidSyncAt = savedAt
  }

  getLastValidEvents(): WorkflowEventV1[] {
    return this.lastValidEvents
  }

  private resetCursorsIfPathChanged(feedPath: string): void {
    if (this.activePath !== feedPath) {
      this.activePath = feedPath
      this.ndjsonCursors.clear()
      this.snapshotCaches.clear()
    }
  }

  private preserveStale(
    reason: string,
    extra?: { unsupportedVersions?: Array<string | number>; rejectedCount?: number }
  ): WorkflowFeedReadResult {
    const hasPrior = this.lastValidEvents.length > 0
    return {
      status: hasPrior ? 'stale' : 'unavailable',
      events: this.lastValidEvents,
      stale: hasPrior,
      reason,
      lastSyncAt: this.lastValidSyncAt,
      rejectedCount: extra?.rejectedCount ?? 0,
      unsupportedVersions: extra?.unsupportedVersions ?? [],
      strippedCommandCount: 0,
      incrementalBytesRead: 0
    }
  }

  async read(options: { enabled: boolean; path: string }): Promise<WorkflowFeedReadResult> {
    if (!options.enabled) {
      this.stopWatch()
      return {
        status: 'disabled',
        events: [],
        stale: false,
        reason: null,
        lastSyncAt: null,
        rejectedCount: 0,
        unsupportedVersions: [],
        strippedCommandCount: 0,
        incrementalBytesRead: 0
      }
    }

    const rawPath = options.path.trim()
    if (rawPath.length === 0) {
      return this.preserveStale('feed-path-not-configured')
    }
    if (hasPathTraversalSegment(rawPath)) {
      return this.preserveStale('path-traversal-rejected')
    }
    if (!isAbsolute(rawPath)) {
      return this.preserveStale('relative-path-rejected')
    }

    this.resetCursorsIfPathChanged(rawPath)
    const normalizedPath = resolve(rawPath)

    let rootLstat
    try {
      rootLstat = await lstat(normalizedPath)
    } catch {
      return this.preserveStale('source-unavailable')
    }

    if (rootLstat.isSymbolicLink()) {
      return this.preserveStale('symlink-rejected')
    }

    let rootReal: string
    try {
      rootReal = await realpath(normalizedPath)
    } catch {
      return this.preserveStale('source-unavailable')
    }

    // Collect bounded target files
    const targetFiles: Array<{ path: string; size: number; mtimeMs: number; ino: number; dev: number }> = []
    let totalBytes = 0

    if (rootLstat.isFile()) {
      if (!isAllowedFeedFile(normalizedPath)) {
        return this.preserveStale('unsupported-file-type')
      }
      if (rootLstat.size > WORKFLOW_LIMITS.MAX_FEED_BYTES) {
        return this.preserveStale('oversized-feed')
      }
      targetFiles.push({
        path: rootReal,
        size: rootLstat.size,
        mtimeMs: rootLstat.mtimeMs,
        ino: rootLstat.ino,
        dev: rootLstat.dev
      })
      totalBytes = rootLstat.size
    } else if (rootLstat.isDirectory()) {
      let entries
      try {
        entries = await readdir(rootReal, { withFileTypes: true })
      } catch {
        return this.preserveStale('source-unreadable')
      }

      const sortedEntries = [...entries].sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of sortedEntries) {
        if (hasPathTraversalSegment(entry.name)) {
          return this.preserveStale('path-traversal-rejected')
        }
        const candidatePath = join(rootReal, entry.name)
        let entryLstat
        try {
          entryLstat = await lstat(candidatePath)
        } catch {
          continue
        }
        if (entryLstat.isSymbolicLink()) {
          return this.preserveStale('symlink-rejected')
        }
        if (!entryLstat.isFile()) continue
        if (!isAllowedFeedFile(candidatePath)) continue

        let entryReal: string
        try {
          entryReal = await realpath(candidatePath)
        } catch {
          return this.preserveStale('symlink-rejected')
        }
        if (!isWithinRoot(rootReal, entryReal)) {
          return this.preserveStale('symlink-escape-rejected')
        }

        if (targetFiles.length >= MAX_DIRECTORY_FILES) {
          return this.preserveStale('too-many-feed-files')
        }
        totalBytes += entryLstat.size
        if (totalBytes > WORKFLOW_LIMITS.MAX_FEED_BYTES) {
          return this.preserveStale('oversized-feed')
        }

        targetFiles.push({
          path: entryReal,
          size: entryLstat.size,
          mtimeMs: entryLstat.mtimeMs,
          ino: entryLstat.ino,
          dev: entryLstat.dev
        })
      }
    } else {
      return this.preserveStale('unsupported-source-kind')
    }

    // Remove cursors for deleted files in bounded dir
    const activeFilePaths = new Set(targetFiles.map((f) => f.path))
    for (const key of Array.from(this.ndjsonCursors.keys())) {
      if (!activeFilePaths.has(key)) this.ndjsonCursors.delete(key)
    }
    for (const key of Array.from(this.snapshotCaches.keys())) {
      if (!activeFilePaths.has(key)) this.snapshotCaches.delete(key)
    }

    const allEvents: WorkflowEventV1[] = []
    let totalRejected = 0
    let totalStrippedCommands = 0
    let incrementalBytesRead = 0
    let hadPartialTrailingLine = false
    let snapshotFailureReason: string | null = null
    const allUnsupported = new Set<string | number>()

    for (const file of targetFiles) {
      if (isNdjsonPath(file.path)) {
        const existing = this.ndjsonCursors.get(file.path)
        const sameFile =
          existing &&
          existing.ino === file.ino &&
          existing.dev === file.dev &&
          file.size >= existing.byteOffset

        const startOffset = sameFile ? existing.byteOffset : 0
        const baseEvents = sameFile ? existing.events : []
        let rejected = sameFile ? existing.rejectedCount : 0
        let stripped = sameFile ? existing.strippedCommandCount : 0
        const unsupported = sameFile
          ? new Set(existing.unsupportedVersions)
          : new Set<string | number>()

        const bytesToRead = file.size - startOffset
        let nextEvents = [...baseEvents]
        let nextOffset = startOffset

        if (bytesToRead > 0) {
          try {
            const { text, bytesRead } = await readByteRangeUtf8(file.path, startOffset, bytesToRead)
            incrementalBytesRead += bytesRead
            const parsed = parseNdjsonChunk(text, baseEvents)
            nextOffset = startOffset + parsed.consumedBytes
            nextEvents = parsed.events
            rejected += parsed.rejectedCount
            stripped += parsed.strippedCommandCount
            if (parsed.hadPartialTrailingLine) hadPartialTrailingLine = true
            for (const v of parsed.unsupportedVersions) unsupported.add(v)
          } catch {
            return this.preserveStale('source-read-failed')
          }
        }

        this.ndjsonCursors.set(file.path, {
          fileKey: file.path,
          ino: file.ino,
          dev: file.dev,
          byteOffset: nextOffset,
          events: nextEvents,
          rejectedCount: rejected,
          unsupportedVersions: unsupported,
          strippedCommandCount: stripped
        })

        allEvents.push(...nextEvents)
        totalRejected += rejected
        totalStrippedCommands += stripped
        for (const v of unsupported) allUnsupported.add(v)
      } else {
        // Snapshot JSON file
        const cached = this.snapshotCaches.get(file.path)
        if (
          cached &&
          cached.mtimeMs === file.mtimeMs &&
          cached.size === file.size &&
          cached.ino === file.ino
        ) {
          allEvents.push(...cached.events)
          totalRejected += cached.rejectedCount
          totalStrippedCommands += cached.strippedCommandCount
          for (const v of cached.unsupportedVersions) allUnsupported.add(v)
          continue
        }

        let rawText: string
        try {
          rawText = await readFile(file.path, 'utf8')
          incrementalBytesRead += file.size
        } catch {
          return this.preserveStale('source-read-failed')
        }

        const parsed = parseSnapshotDocument(rawText)
        if (!parsed.ok) {
          snapshotFailureReason = parsed.reason
          if (parsed.detectedVersion !== undefined) {
            allUnsupported.add(parsed.detectedVersion)
          }
          continue
        }

        this.snapshotCaches.set(file.path, {
          mtimeMs: file.mtimeMs,
          size: file.size,
          ino: file.ino,
          events: parsed.events,
          rejectedCount: parsed.rejectedCount,
          unsupportedVersions: parsed.unsupportedVersions,
          strippedCommandCount: parsed.strippedCommandCount
        })

        allEvents.push(...parsed.events)
        totalRejected += parsed.rejectedCount
        totalStrippedCommands += parsed.strippedCommandCount
        for (const v of parsed.unsupportedVersions) allUnsupported.add(v)
      }
    }

    if (snapshotFailureReason && allEvents.length === 0) {
      return this.preserveStale(snapshotFailureReason, {
        unsupportedVersions: Array.from(allUnsupported),
        rejectedCount: totalRejected + 1
      })
    }

    const normalized = normalizeAndOrderWorkflowEvents(allEvents).slice(
      0,
      WORKFLOW_LIMITS.MAX_EVENTS_PER_FEED
    )
    const syncTime = this.now()
    this.lastValidEvents = normalized
    this.lastValidSyncAt = syncTime

    const degraded =
      Boolean(snapshotFailureReason) ||
      hadPartialTrailingLine ||
      allUnsupported.size > 0 ||
      totalRejected > 0

    const reason = snapshotFailureReason
      ? snapshotFailureReason
      : allUnsupported.size > 0
        ? 'unsupported-schema-version'
        : hadPartialTrailingLine
          ? 'partial-trailing-record'
          : totalRejected > 0
            ? 'rejected-malformed-records'
            : null

    return {
      status: degraded ? 'partial' : 'ok',
      events: normalized,
      stale: false,
      reason,
      lastSyncAt: syncTime,
      rejectedCount: totalRejected,
      unsupportedVersions: Array.from(allUnsupported),
      strippedCommandCount: totalStrippedCommands,
      incrementalBytesRead
    }
  }

  /**
   * Starts a best-effort non-recursive filesystem watch on the validated path.
   */
  ensureWatch(enabled: boolean, feedPath: string, onChange: () => void): void {
    const trimmed = feedPath.trim()
    if (!enabled || !trimmed || !isAbsolute(trimmed) || hasPathTraversalSegment(trimmed)) {
      this.stopWatch()
      return
    }
    const resolved = resolve(trimmed)
    if (this.watchedPath === resolved && this.watcher) return

    this.stopWatch()
    try {
      this.watcher = watch(resolved, { persistent: false }, () => {
        onChange()
      })
      this.watcher.on('error', () => {
        this.stopWatch()
      })
      this.watchedPath = resolved
    } catch {
      this.stopWatch()
    }
  }

  stopWatch(): void {
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {
        // ignore watcher close errors
      }
      this.watcher = null
    }
    this.watchedPath = null
  }
}
