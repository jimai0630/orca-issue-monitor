import { execFile, spawn } from 'node:child_process'
import type { AgentRecord } from '../protocol'
import type { CliWorktreeRecord } from '../domain/identity'

export type CloseCli = (args: string[]) => Promise<unknown>
type Row = Record<string, unknown>
type Reply = { ok: boolean; _meta: { runtimeId: string }; result: {
  hostScope: { hostIds: string[]; omittedHostIds: string[] }; truncated: boolean
  worktree: CliWorktreeRecord; terminals: Row[]; agents: Row[]; places: Row[]
  orcaSessionId: string; close: Row
} }

// Drop previews, titles and previous replies before decoding CLI output in the worker.
// No value from the panel becomes a command, option, executable or jq expression.
const agentFields = '{kind,hostId,worktreeId,orcaSessionId,paneKey,agent,state,mainAgentState,updatedAt}'
const fields: Record<string, string> = {
  'worktree show': '{worktree:(.worktree | {id,identity,hostId,path,branch})}',
  'agent list': '{truncated, hostScope:{hostIds:.hostScope.hostIds,omittedHostIds:.hostScope.omittedHostIds}, agents:(.agents | map(' + agentFields + '))}',
  'agent show': '{orcaSessionId, places:(.places | map(' + agentFields + '))}',
  'terminal list': '{truncated,hostScope:{hostIds:.hostScope.hostIds,omittedHostIds:.hostScope.omittedHostIds},' +
    'terminals:(.terminals | map({handle,worktreeId,worktreePath,executionHostId,tabId,leafId,ptyId,incarnationId,agentIdentity,connected,writable,orphaned}))}'
}

export function localCloseCli(path: string): CloseCli {
  const cli = path.trim() || 'orca'
  const timeout = 2500
  return args => new Promise((resolve, reject) => {
    const command = args.slice(0, 2).join(' ')
    const options = { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }
    if (command === 'terminal close') {
      execFile(cli, args, options, (error, stdout) => {
        if (error) return reject()
        try { resolve(JSON.parse(stdout)) } catch { reject() }
      })
      return
    }
    if (!fields[command]) return reject()
    const filter = '{ok,_meta:{runtimeId:._meta.runtimeId},result:(.result | ' + fields[command] + ')}'
    const child = spawn(cli, args, { timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const fail = () => { child.kill(); reject() }
    const exit = new Promise<void>((done, failed) => {
      child.on('error', failed)
      child.on('close', code => code === 0 ? done() : failed())
    })
    const data = new Promise<unknown>((done, failed) => {
      const jq = execFile('/usr/bin/jq', ['-ce', filter], options, (error, stdout) => {
        if (error) return failed()
        try { done(JSON.parse(stdout)) } catch { failed() }
      })
      jq.stdin.on('error', fail)
      child.stdout.on('error', fail)
      child.stdout.pipe(jq.stdin)
    })
    Promise.all([exit, data]).then(([, value]) => resolve(value), fail)
  })
}

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function localPage(result: Reply['result']) {
  const scope = result.hostScope
  return result.truncated === false && Array.isArray(scope?.hostIds) && scope.hostIds.includes('local') &&
    Array.isArray(scope.omittedHostIds) && !scope.omittedHostIds.includes('local')
}

function dedicatedTerminal(result: Reply['result'], tree: CliWorktreeRecord, target: AgentRecord) {
  if (!localPage(result)) return
  const matches = result.terminals.filter(t => t.handle === target.terminalId)
  const t = matches[0]
  if (matches.length !== 1 || t.worktreeId !== tree.id || t.worktreePath !== tree.path ||
      t.executionHostId !== 'local' || t.connected !== true || t.writable !== true || t.orphaned !== false ||
      !present(t.tabId) || !present(t.leafId) || !present(t.ptyId) || !present(t.incarnationId) ||
      t.agentIdentity !== target.agentKind || result.terminals.some(other => other !== t &&
        (other.tabId === t.tabId || other.ptyId === t.ptyId || other.incarnationId === t.incarnationId))) return
  const pane = t.tabId + ':' + t.leafId
  if (target.paneKey && target.paneKey !== pane) return
  return { pane, pty: t.ptyId, instance: t.incarnationId }
}

// The CLI's Orca session ID and agents.list's provider ID are different namespaces.
// Match each independently, joined by the exact terminal handle and pane.
export async function closeIdleTerminal(
  run: CloseCli, runtimeId: string, tree: CliWorktreeRecord, target: AgentRecord,
  verifyCurrent: () => Promise<boolean>, claim: () => boolean
): Promise<'closed' | 'changed' | 'unavailable' | 'closeUnknown'> {
  const handle = target.terminalId
  const key = tree.identity?.key
  if (!runtimeId || !key?.startsWith('wt2:local:') || tree.hostId !== 'local' ||
      tree.identity?.executionHostId !== 'local' || !handle || !/^term_[a-zA-Z0-9_-]+$/.test(handle) ||
      (target.workspaceId !== 'identity:' + key && target.workspaceId !== tree.id)) return 'changed'
  const scoped = ['--worktree', 'identity:' + key]
  const call = async (...args: string[]) => {
    const reply = await run([...args, '--environment', 'local', '--json']) as Reply
    if (reply.ok !== true || reply._meta.runtimeId !== runtimeId || !reply.result) throw Error('runtime')
    return reply.result
  }
  let issued = false
  try {
    const [{ worktree }, terminals, agents] = await Promise.all([
      call('worktree', 'show', ...scoped), call('terminal', 'list', ...scoped), call('agent', 'list', ...scoped)
    ])
    if (worktree.hostId !== 'local' || worktree.identity?.executionHostId !== 'local' ||
        worktree.identity?.key !== key || worktree.id !== tree.id || worktree.path !== tree.path ||
        worktree.branch !== tree.branch || !localPage(agents)) return 'changed'
    const first = dedicatedTerminal(terminals, tree, target)
    if (!first) return 'changed'
    const matches = agents.agents.filter(a => a.paneKey === first.pane)
    const id = matches[0]?.orcaSessionId
    const idle = (a: Row) => a.orcaSessionId === id && a.kind === 'terminal' && a.hostId === 'local' &&
      a.worktreeId === tree.id && a.paneKey === first.pane && a.agent === target.agentKind &&
      a.state === 'done' && a.mainAgentState === 'done' && a.updatedAt === target.stateStartedAt
    if (matches.length !== 1 || !present(id) || !/^[a-zA-Z0-9][\w:-]*$/.test(id) ||
        !idle(matches[0]) || agents.agents.filter(a => a.orcaSessionId === id).length !== 1) return 'changed'
    const [check, session] = await Promise.all([
      call('terminal', 'list', ...scoped), call('agent', 'show', id)
    ])
    const second = dedicatedTerminal(check, tree, target)
    if (!second || second.pane !== first.pane || second.pty !== first.pty || second.instance !== first.instance ||
        session.orcaSessionId !== id || !Array.isArray(session.places) ||
        session.places.length !== 1 || !idle(session.places[0])) return 'changed'

    // Final SDK read, then synchronously consume this turn before spawning. The CLI
    // has no compare-and-close, so never re-resolve a handle or replay a write.
    if (!await verifyCurrent() || !claim()) return 'changed'
    issued = true
    const { close } = await call('terminal', 'close', '--terminal', handle)
    if (close.handle !== handle || close.ptyKilled !== true) return 'closeUnknown'
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 120))
      const [after, agent]: Reply['result'][] = await Promise.all([
        call('terminal', 'list', ...scoped), call('agent', 'show', id)
      ])
      if (localPage(after) && agent.orcaSessionId === id && Array.isArray(agent.places) && agent.places.length === 0 &&
          after.terminals.every(t => t.handle !== handle && t.incarnationId !== first.instance && t.ptyId !== first.pty ||
            t.handle === handle && t.incarnationId === first.instance && t.connected === false &&
            t.writable === false && t.orphaned === true)) return 'closed'
    }
  } catch { /* Never surface raw CLI output. A dispatch timeout may have closed the terminal. */ }
  return issued ? 'closeUnknown' : 'unavailable'
}
