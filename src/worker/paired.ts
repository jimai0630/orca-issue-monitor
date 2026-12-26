// One explicitly pinned, already paired environment. The CLI owns authentication.
// Keep paired workspaces out of all local host calls, especially agents.list.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { botHomePath } from '../domain/bot-homes'
import { hostKey } from '../domain/hosts'
import { remoteSessionAvailability } from '../domain/remote-session'
import type { MonitorSnapshot, SessionCandidate, SessionComparison } from '../protocol'
import { mapRawAgentState } from '../domain/activity'
import type { HostWorkspaceRecord } from '../domain/grouping'
import { extractWorktreeIssueLinks, type CliWorktreeRecord } from '../domain/identity'
import { redactDisplayText } from '../domain/workflow-events'
import type { AgentRecord, HostObservation } from '../protocol'
import type { CliDiscoveryResult } from './cli-discovery'

export interface PairedSnapshot {
  excludedFolderKeys?: Set<string>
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
type Metadata = (cli: string, id: string, kind: 'worktree' | 'agent' | 'folder' | 'layout', key?: string) => Promise<Page | null>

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
  'covered: (.result.hostScope.hostIds | type == "array" and index("local") != null), rows: '
const projection = {
  // Compare the native folder path inside jq. Only return the decision and
  // identity required to bind it to this request, never the remote path.
  folder: 'select(.ok == true) | {runtimeId: ._meta.runtimeId, truncated: false, ' +
    'covered: (.result.worktree.hostId == "local"), rows: [.result.worktree | {id, ' +
    'botHome: (.path | if type == "string" then ' +
    'split("\\\\") | join("/") | select(test("^(/|[a-zA-Z]:/|~/)")) | ' +
    'test(' + JSON.stringify(botHomePath.source) + ') else null end)}]}',
  worktree: 'def link: if type == "object" then {provider,type,number,title,url} else null end; ' +
    header + '[.result.worktrees[] | select(.hostId == "local") | {id,hostId,projectId,displayName,branch,lastActivityAt,linkedIssue,' +
    'isMainWorktree:(.isMainWorktree == true),' +
    'identityKey:.identity.key,executionHostId:.identity.executionHostId,linkedWorkItem:(.linkedWorkItem|link),' +
    'linkedItems:[.linkedItems[]?|link|select(. != null)]}]}',
  agent: header + '[.result.agents[] | select(.hostId == "local") | {hostId,worktreeId,kind,paneKey,orcaSessionId,agent,state,updatedAt,' +
    'folderName:(if (.worktreeId | type == "string" and startswith("folder:")) then .workspace else null end)}]}',
  // Only a single group with an unsplit, connected terminal has an
  // unambiguous tab position. Omit titles, previews and terminal handles.
  layout: header + `[.result as $r | select(($r.visualLayouts | length) == 1) |
    $r.visualLayouts[0] | select(.root.type == "group" and (.root.tabs | type) == "array") |
    .worktreeId as $id | .root.tabs as $tabs | $tabs | to_entries[] |
    .key as $index | .value as $tab | $tab.panes |
    select(.type == "terminal" and .connected == true and .tabId == $tab.tabId) |
    .leafId as $leaf |
    [$r.terminals[] | select(.worktreeId == $id and .tabId == $tab.tabId and .leafId == $leaf)] |
    select(length == 1) | .[0] |
    select(.executionHostId == "local" and .connected == true and .orphaned == false) |
    {worktreeId:$id, paneKey:(.tabId + ":" + .leafId), agent:.agentIdentity,
     index:($index + 1), total:($tabs | length)}]}`
}

const listMetadata: Metadata = async (cli, environmentId, kind, key) => {
  if (!(await lstat('/usr/bin/jq').catch(() => null))?.isFile()) return null
  const args = kind === 'folder'
    ? ['worktree', 'show', '--worktree', key!, '--environment', environmentId, '--json']
    : kind === 'layout'
      ? ['terminal', 'list', '--worktree', 'identity:' + key, '--include-visual-layouts', '--environment', environmentId, '--json']
      : [kind, 'list', '--environment', environmentId, '--json']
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
  const hosts = snapshot.sourceHealth.hosts ?? []
  const issue = snapshot.issues.find(i => i.canonicalKey === issueKey)
  if (!uuid || !pinPattern.test(hostId) || !observedAt || !issue) return 'unverified'
  const row = issue.agents.find(a => a.sessionKey === sessionKey && a.remoteHostId === hostId)
  if (!row?.workspaceId?.startsWith('paired:') ||
      remoteSessionAvailability(issue, row, hosts, now).observedAt !== observedAt) {
    return 'unverified'
  }
  return ['orca_session_id:' + uuid, uuid].some(id =>
    sessionKey === 'remote:' + hostKey(hostId, opaque([hostId, row.workspaceId!, id]))) ? 'match' : 'mismatch'
}

function label(value: unknown) {
  return typeof value === 'string' ? redactDisplayText(value, 150) : null
}

// The key and pane exist only for this read. A tab is a visual hint, never
// evidence for compareSession. Failure of this optional read leaves it absent.
type TabRequest = { worktreeId: string; panes: Map<string, AgentRecord> }

function applyTabHints(request: TabRequest, page: Page | null, runtimeId: string) {
  if (!page?.covered || page.truncated || page.runtimeId !== runtimeId) return
  for (const [pane, agent] of request.panes) {
    const matches = page.rows.filter(row => row?.worktreeId === request.worktreeId && row.paneKey === pane)
    if (matches.length !== 1 || !agent.agentKind || matches[0].agent !== agent.agentKind) continue
    const { index, total } = matches[0]
    if (typeof index === 'number' && typeof total === 'number' &&
        Number.isSafeInteger(index) && Number.isSafeInteger(total) && index > 0 && index <= total) {
      agent.pairedTab = { index, total }
    }
  }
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
  if (!trees?.covered || !trees.runtimeId || trees.runtimeId === local.runtimeId) return result
  result.runtimeId = trees.runtimeId
  const at = now()
  const aliases = new Map<string, string>()
  const duplicate = new Set<string>()
  const identityCounts = new Map<string, number>()
  const linkedIdentities = new Map<string, string>()
  for (const row of trees.rows) {
    if (row?.hostId !== 'local' || typeof row.id !== 'string' || !row.id) continue
    if (aliases.has(row.id)) duplicate.add(row.id)
    aliases.set(row.id, 'paired:' + opaque([pin, row.id]))
    if (typeof row.identityKey === 'string') {
      identityCounts.set(row.identityKey, (identityCounts.get(row.identityKey) ?? 0) + 1)
    }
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
    const tree: CliWorktreeRecord = {
      id, hostId: pin, projectId, branch, path, displayName: name,
      isMainWorktree: row.isMainWorktree === true,
      lastActivityAt: typeof row.lastActivityAt === 'number' ? row.lastActivityAt : null,
      linkedIssue: typeof row.linkedIssue === 'number' ? row.linkedIssue : null,
      linkedWorkItem: row.linkedWorkItem as CliWorktreeRecord['linkedWorkItem'],
      linkedItems: Array.isArray(row.linkedItems) ? row.linkedItems : []
    }
    result.worktrees.push(tree)
    const identity = row.identityKey
    if (row.executionHostId === 'local' && typeof identity === 'string' && /^[\w.:-]{1,160}$/.test(identity) &&
        identityCounts.get(identity) === 1 && extractWorktreeIssueLinks(tree).issues.length) {
      linkedIdentities.set(row.id, identity)
    }
    result.agents.set(id, [])
  }
  const valid = sessions?.covered && sessions.runtimeId === trees.runtimeId
  const rows = valid ? sessions!.rows : []
  // Only inspect native folder IDs already reported by the pinned runtime.
  // Bound both fan-out and elapsed time. Unconfirmed entries are partial
  // coverage, not evidence that the folder is a Bot or an ordinary project.
  const folderIds = new Set<string>()
  const paneCounts = new Map<string, number>()
  for (const row of rows) {
    const key = row?.worktreeId
    if (row?.hostId !== 'local' || typeof key !== 'string') continue
    if (typeof row.paneKey === 'string' && /^[\w.-]{1,128}:[\w.-]{1,128}$/.test(row.paneKey)) {
      const location = hostKey(key, row.paneKey)
      paneCounts.set(location, (paneCounts.get(location) ?? 0) + 1)
    }
    if (!key.startsWith('folder:') || aliases.has(key)) continue
    if (/^folder:[a-zA-Z0-9_-]{1,128}$/.test(key)) folderIds.add(key)
  }
  const verified = new Set<string>()
  const homes = new Set<string>()
  const pending = folderIds.values()
  const deadline = now() + 3500
  const inspect = async () => {
    while (now() < deadline) {
      const key = pending.next().value
      if (!key) return
      const page = await list(cli, environment, 'folder', key).catch(() => null)
      if (!page?.covered || page.truncated || page.runtimeId !== trees.runtimeId || page.rows.length !== 1) continue
      const folder = page.rows[0]
      if (folder?.id !== key || typeof folder.botHome !== 'boolean') continue
      if (folder.botHome) {
        homes.add(key)
        result.excludedFolderKeys ??= new Set()
        result.excludedFolderKeys.add(hostKey(pin, 'paired:' + opaque([pin, key])))
      } else verified.add(key)
    }
  }
  await Promise.all(Array.from({ length: Math.min(folderIds.size, 4) }, inspect))
  const seen = new Set<string>()
  const tabRequests = new Map<string, TabRequest>()
  let unmatched = 0
  let folderAgents = 0
  for (const row of rows) {
    if (row?.hostId !== 'local') continue
    if (typeof row.worktreeId === 'string' && row.worktreeId.startsWith('folder:') && !aliases.has(row.worktreeId)) {
      if (homes.has(row.worktreeId)) continue
      if (!verified.has(row.worktreeId)) { partial = true; continue }
      // agent list also reports folder workspaces, which worktree list does not
      // enumerate. Keep their sessions inspectable without guessing an issue.
      const id = 'paired:' + opaque([pin, row.worktreeId])
      aliases.set(row.worktreeId, id)
      const name = label(row.folderName) || 'Folder'
      result.workspaces.push({ id, name, path: name, branch: null, hostId: pin, kind: 'folder', folderOutsideBots: true })
      result.agents.set(id, [])
    }
    const workspaceId = typeof row.worktreeId === 'string' && aliases.get(row.worktreeId)
    const records = workspaceId && result.agents.get(workspaceId)
    const state = row.state
    if (typeof row.worktreeId !== 'string' || !workspaceId || !records ||
        (state !== 'working' && state !== 'waiting' && state !== 'blocked' && state !== 'done')) {
      unmatched++
      continue
    }
    const session = typeof row.orcaSessionId === 'string' ? row.orcaSessionId.toLowerCase() : ''
    const known = sessionPattern.test(session)
    const agentKind = label(row.agent)
    const pane = !known && row.kind === 'terminal' && typeof row.paneKey === 'string' &&
      paneCounts.get(hostKey(row.worktreeId, row.paneKey)) === 1
      ? row.paneKey : undefined
    // Separate anonymous display keys from verifiable session digests.
    const key = known ? opaque([pin, workspaceId, session]) : pane
      ? opaque([pin, workspaceId, 'anonymous-pane', pane, agentKind ?? ''])
      : opaque([pin, workspaceId, 'anonymous-row', agentKind ?? '', String(records.length)])
    if (seen.has(key)) { partial = true; continue }
    seen.add(key)
    if (verified.has(row.worktreeId)) folderAgents++
    const lastObservedAt = typeof row.updatedAt === 'number' && row.updatedAt > 0 && row.updatedAt <= at
      ? row.updatedAt : at
    const record: AgentRecord = {
      pairedSessionKnown: known,
      workspaceId, sessionKey: key, remoteHostId: pin, sessionId: null, terminalId: null, paneKey: null,
      agentKind, title: null, taskTitle: null, rawState: state, ...mapRawAgentState(state),
      stateStartedAt: null, lastObservedAt, lastOutcome: null,
      live: true, stale: false, paneReused: false, detached: false
    }
    records.push(record)
    const identity = linkedIdentities.get(row.worktreeId)
    if (!pane || !agentKind || !identity) continue
    const request = tabRequests.get(identity) ?? { worktreeId: row.worktreeId, panes: new Map() }
    request.panes.set(pane, record)
    tabRequests.set(identity, request)
  }
  host.observedAt = at
  host.agents = seen.size
  host.worktrees = result.worktrees.length
  host.folderAgents = folderAgents
  host.unmatchedAgents = unmatched
  host.agentCoverageMissing = !valid
  host.state = trees.truncated || sessions?.truncated ? 'truncated'
    : !valid || unmatched || partial ? 'partial' : 'paired'
  if (host.state === 'paired') {
    // At most one bounded batch per refresh, deduplicated by worktree.
    await Promise.all([...tabRequests].slice(0, 4).map(async ([key, request]) => {
      const page = await list(cli, environment, 'layout', key).catch(() => null)
      applyTabHints(request, page, trees.runtimeId)
    }))
  }
  return result
}
