import { execFile } from 'node:child_process'
import type { CliWorktreeRecord } from '../domain/identity'
import type { SourceStatus } from '../protocol'

export interface CliDiscoveryResult {
  status: SourceStatus
  worktrees: CliWorktreeRecord[] | null
  truncated: boolean
  omittedHosts: string[]
  reason: string | null
  observedAt: number
}

export type CliDiscoverer = (options: {
  cliPath: string
  limit: number
  timeoutMs: number
}) => Promise<CliDiscoveryResult>

interface RawCliEnvelope {
  ok?: boolean
  result?: {
    worktrees?: CliWorktreeRecord[]
    truncated?: boolean
    hostScope?: {
      omittedHostIds?: string[]
    }
  }
  error?: {
    code?: string
    message?: string
  }
}

export function parseCliWorktreeListOutput(
  stdout: string,
  observedAt: number
): CliDiscoveryResult {
  let parsed: RawCliEnvelope
  try {
    parsed = JSON.parse(stdout) as RawCliEnvelope
  } catch {
    return {
      status: 'unavailable',
      worktrees: null,
      truncated: false,
      omittedHosts: [],
      reason: 'cli-invalid-json',
      observedAt
    }
  }

  if (!parsed || parsed.ok !== true || !parsed.result || !Array.isArray(parsed.result.worktrees)) {
    return {
      status: 'unavailable',
      worktrees: null,
      truncated: false,
      omittedHosts: [],
      reason: parsed?.error?.code ? `cli-error:${parsed.error.code}` : 'cli-unexpected-payload',
      observedAt
    }
  }

  const truncated = Boolean(parsed.result.truncated)
  const omittedHosts = Array.isArray(parsed.result.hostScope?.omittedHostIds)
    ? parsed.result.hostScope.omittedHostIds.filter((h): h is string => typeof h === 'string')
    : []

  return {
    status: truncated || omittedHosts.length > 0 ? 'partial' : 'ok',
    worktrees: parsed.result.worktrees,
    truncated,
    omittedHosts,
    reason: truncated
      ? 'cli-truncated'
      : omittedHosts.length > 0
        ? 'cli-omitted-hosts'
        : null,
    observedAt
  }
}

/**
 * Read-only invocation of `orca worktree list --limit <n> --json` via execFile
 * (no shell interpolation, strict timeout & buffer cap, never mutates Orca state).
 */
export const defaultCliDiscoverer: CliDiscoverer = async ({ cliPath, limit, timeoutMs }) => {
  const executable = cliPath.trim().length > 0 ? cliPath.trim() : 'orca'
  const args = ['worktree', 'list', '--limit', String(limit), '--json']

  return new Promise<CliDiscoveryResult>((resolve) => {
    execFile(
      executable,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true
      },
      (error, stdout) => {
        const observedAt = Date.now()
        if (error) {
          const code = error.code === 'ENOENT' ? 'cli-not-found' : error.killed ? 'cli-timeout' : 'cli-exec-failed'
          resolve({
            status: 'unavailable',
            worktrees: null,
            truncated: false,
            omittedHosts: [],
            reason: code,
            observedAt
          })
          return
        }
        resolve(parseCliWorktreeListOutput(stdout, observedAt))
      }
    )
  })
}
