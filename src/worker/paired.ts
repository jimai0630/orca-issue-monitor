// One explicitly pinned, already paired environment. The CLI owns authentication.
// Keep paired workspaces out of all local host calls, especially agents.list.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { hostKey, REMOTE_FRESH_MS } from '../domain/hosts'
import { isStale } from '../domain/agent-display'
import type { MonitorSnapshot, SessionCandidate, SessionComparison } from '../protocol'
import { mapRawAgentState } from '../domain/activity'
import type { HostWorkspaceRecord } from '../domain/grouping'
import type { CliWorktreeRecord } from '../domain/identity'
import { redactDisplayText } from '../domain/workflow-events'
import type { AgentRecord, HostObservation } from '../protocol'
import type { CliDiscoveryResult } from './cli-discovery'

export interface PairedSnapshot {
  runtimeId?: string
  host: HostObservation
  workspaces: HostWorkspaceRecord[]
  worktrees: CliWorktreeRecord[]
  agents: Map<string, AgentRecord[]>
}

interface Page {
  runtimeId: string
  truncated: boolean
  covered: boolean
  rows: Record<string, unknown>[]
}
type Metadata = (cli: string, id: string, kind: 'worktree' | 'agent') => Promise<Page | null>

const pinPattern = /^runtime:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export async function readHostPin(file: URL) {
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > 100 || (stat.mode & 0o077) !== 0) return
    const pin = (await readFile(file, 'utf8')).trim()
    if (pinPattern.test(pin)) return pin
  } catch {
    // There is deliberately no default remote target.
  }
}

// The raw CLI listing may carry unrelated fields such as the last reply.
// Pipe bytes straight to a fixed metadata projection. Never decode, log, cache
// or pass unfiltered stdout/stderr to the monitor. Fail closed without jq.
const header = 'select(.ok == true) | {runtimeId: ._meta.runtimeId, truncated: .result.truncated, ' +
  'covered: (.result.hostScope.hostIds | index("local") != null), rows: '
const projection = {
  worktree: 'def link: if type == "object" then {provider,type,number,title,url} else null end; ' +
    header + '[.result.worktrees[] | select(.hostId == "local") | {id,hostId,projectId,displayName,branch,lastActivityAt,linkedIssue,' +
    'executionHostId:.identity.executionHostId,linkedWorkItem:(.linkedWorkItem|link),' +
    'linkedItems:[.linkedItems[]?|link|select(. != null)]}]}',
  agent: header + '[.result.agents[] | select(.hostId == "local") | {hostId,worktreeId,orcaSessionId,agent,state,updatedAt,' +
    'folderName:(if (.worktreeId | type == "string" and startswith("folder:")) then .workspace else null end)}]}'
}

const listMetadata: Metadata = async (cli, environmentId, kind) => {
  if (!(await lstat('/usr/bin/jq').catch(() => null))?.isFile()) return null
  const args = [kind, 'list', '--environment', environmentId, '--json']
  if (kind === 'worktree') args.push('--limit', '200')
  const timeout = 3500
  return new Promise(resolve => {
    let finished = false
    let page: Page | null = null
    const filter = execFile('/usr/bin/jq', ['-ce', projection[kind]], {
      timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024
    }, (err, stdout) => {
      if (err) return resolve(null)
      try {
        const parsed = JSON.parse(stdout) as Page
        if (parsed?.covered !== true || !Array.isArray(parsed.rows) ||
            typeof parsed.truncated !== 'boolean' || !parsed.runtimeId) return resolve(null)
        page = parsed
        if (finished) resolve(page)
      } catch { resolve(null) }
    })
    const child = spawn(cli || 'orca', args, { timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const fail = () => { child.kill(); resolve(null) }
    filter.stdin.on('error', fail)
    child.on('error', fail)
    child.stdout.on('error', fail)
    child.on('close', code => {
      if (code !== 0) return resolve(null)
      finished = true
      if (page) resolve(page)
    })
    child.stdout.pipe(filter.stdin)
  })
}

function opaque(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

const sessionPattern = /^(?:orca_session_id:)?([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i

// Compare a user-supplied ID with the exact scoped digest. No host request,
// navigation, name-based lookup or persistence of the submitted value.
export function compareSession(snapshot: MonitorSnapshot | null, input: SessionCandidate, now: number): SessionComparison {
  if (!snapshot || !input || typeof input.candidate !== 'string' || input.candidate.length > 64) return 'unverified'
  const uuid = sessionPattern.exec(input.candidate.trim())?.[1].toLowerCase()
  const { hostId, observedAt, issueKey, sessionKey } = input
  const hosts = snapshot.sourceHealth.hosts?.filter(h => h.id === hostId)
  const issue = snapshot.issues.find(i => i.canonicalKey === issueKey)
  if (!uuid || !pinPattern.test(hostId) || hosts?.length !== 1 || hosts[0].state !== 'paired' ||
      !observedAt || hosts[0].observedAt !== observedAt || observedAt > now || now - observedAt >= REMOTE_FRESH_MS ||
      !issue) return 'unverified'
  const rows = issue.agents.filter(a => a.sessionKey === sessionKey && a.remoteHostId === hostId)
  const row = rows[0]
  if (rows.length !== 1 || !row.pairedSessionKnown || isStale(row) || row.detached ||
      !row.workspaceId?.startsWith('paired:') ||
      issue.worktrees.filter(w => w.hostId === hostId && w.workspaceId === row.workspaceId && !w.stale).length !== 1) {
    return 'unverified'
  }
  return ['orca_session_id:' + uuid, uuid].some(id =>
    sessionKey === 'remote:' + hostKey(hostId, opaque([hostId, row.workspaceId!, id]))) ? 'match' : 'mismatch'
}

function label(value: unknown) {
  return typeof value === 'string' ? redactDisplayText(value, 150) : null
}

// Transport IDs and remote paths never become local navigation handles.
export async function collectPaired(
  local: CliDiscoveryResult, pin: string | undefined, cli: string, now: () => number,
  list: Metadata = listMetadata
): Promise<PairedSnapshot | undefined> {
  if (!pin || !pinPattern.test(pin) || !local.omittedHosts.includes(pin) || !local.runtimeId ||
      local.status !== 'partial' || !local.worktrees) return
  const pinned = local.hosts?.filter(h => h.id === pin)
  if (pinned?.length !== 1 || !pinned[0].name || local.hosts?.filter(h => h.name === pinned[0].name).length !== 1) return
  const host: HostObservation = { id: pin, name: label(pinned[0].name), state: 'unavailable', observedAt: null,
    agents: 0, worktrees: 0 }
  const result: PairedSnapshot = { host, workspaces: [], worktrees: [], agents: new Map() }
  const environment = pin.slice('runtime:'.length)
  const [trees, sessions] = await Promise.all([
    list(cli, environment, 'worktree').catch(() => null),
    list(cli, environment, 'agent').catch(() => null)
  ])
  if (!trees?.runtimeId || trees.runtimeId === local.runtimeId) return result
  result.runtimeId = trees.runtimeId
  const at = now()
  const aliases = new Map<string, string>()
  const duplicate = new Set<string>()
  for (const row of trees.rows) {
    if (row?.hostId !== 'local' || typeof row.id !== 'string' || !row.id) continue
    if (aliases.has(row.id)) duplicate.add(row.id)
    aliases.set(row.id, 'paired:' + opaque([pin, row.id]))
  }
  let partial = duplicate.size > 0
  for (const row of trees.rows) {
    if (row?.hostId !== 'local') continue
    if (typeof row.id !== 'string' || !row.id || duplicate.has(row.id) ||
        (row.executionHostId && row.executionHostId !== 'local')) {
      partial = true
      continue
    }
    const id = aliases.get(row.id)!
    const name = label(row.displayName) || label(row.branch) || 'Workspace'
    const branch = label(row.branch)
    const projectId = label(row.projectId)
    const path = id
    result.workspaces.push({ id, name, hostId: pin, projectId, branch, path, kind: 'worktree' })
    result.worktrees.push({
      id, hostId: pin, projectId, branch, path, displayName: name,
      lastActivityAt: typeof row.lastActivityAt === 'number' ? row.lastActivityAt : null,
      linkedIssue: typeof row.linkedIssue === 'number' ? row.linkedIssue : null,
      linkedWorkItem: row.linkedWorkItem as CliWorktreeRecord['linkedWorkItem'],
      linkedItems: Array.isArray(row.linkedItems) ? row.linkedItems : []
    })
    result.agents.set(id, [])
  }
  const valid = sessions?.runtimeId === trees.runtimeId
  const seen = new Set<string>()
  let unmatched = 0
  let folderAgents = 0
  for (const row of valid ? sessions!.rows : []) {
    if (row?.hostId !== 'local') continue
    const folder = typeof row.worktreeId === 'string' && row.worktreeId.startsWith('folder:')
    if (folder && typeof row.worktreeId === 'string' && !aliases.has(row.worktreeId)) {
      // agent list also reports folder workspaces, which worktree list does not
      // enumerate. Keep their sessions inspectable without guessing an issue.
      const id = 'paired:' + opaque([pin, row.worktreeId])
      aliases.set(row.worktreeId, id)
      const name = label(row.folderName) || 'Folder'
      result.workspaces.push({ id, name, path: name, branch: null, hostId: pin, kind: 'folder' })
      result.agents.set(id, [])
    }
    const workspaceId = typeof row.worktreeId === 'string' && aliases.get(row.worktreeId)
    const state = row.state
    if (!workspaceId || !result.agents.has(workspaceId) ||
        (state !== 'working' && state !== 'waiting' && state !== 'blocked' && state !== 'done')) {
      unmatched++
      continue
    }
    const session = typeof row.orcaSessionId === 'string' ? row.orcaSessionId.toLowerCase() : ''
    const key = opaque([pin, workspaceId, session || 'unidentified-' + seen.size])
    if (seen.has(key)) { partial = true; continue }
    seen.add(key)
    if (folder) folderAgents++
    const lastObservedAt = typeof row.updatedAt === 'number' && row.updatedAt > 0 && row.updatedAt <= at
      ? row.updatedAt : at
    result.agents.get(workspaceId)!.push({
      pairedSessionKnown: !!session && sessionPattern.test(session),
      workspaceId, sessionKey: key, remoteHostId: pin, sessionId: null, terminalId: null, paneKey: null,
      agentKind: label(row.agent), title: null, taskTitle: null, rawState: state, ...mapRawAgentState(state),
      stateStartedAt: null, lastObservedAt, lastOutcome: null,
      live: true, stale: false, paneReused: false, detached: false
    })
  }
  host.observedAt = at
  host.agents = seen.size
  host.worktrees = result.worktrees.length
  host.folderAgents = folderAgents
  host.unmatchedAgents = unmatched
  host.agentCoverageMissing = !valid
  host.state = trees.truncated || sessions?.truncated ? 'truncated'
    : !valid || unmatched || partial ? 'partial' : 'paired'
  return result
}
