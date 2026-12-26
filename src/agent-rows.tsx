import {
  atom, Box, Button, env, IconButton, Image, Input, List, ListItem, plugin,
  read, RelativeTime, Row, set, Stack, Text, Toolbar, type IconName
} from 'orca'
import { findAgentScope, type AgentScope } from './domain/agent-scope'
import { hostLabel } from './host-view'
import { localTarget, sharedTerminal } from './domain/hosts'
import { remoteSessionAvailability } from './domain/remote-session'
import { pageOf } from './pagination'
import { artworkDirectory, productArtwork } from './domain/agent-artwork'
import {
  agentStatus, agentTarget, canCloseIdle, canDismissRecord, compactAgentName, hasCompleteHost, hasLiveIdentity,
  isEndedTurn, isStale, isTerminal, providerName
} from './domain/agent-display'
import type { Messages } from './i18n'
import type {
  IsolationRequest, IsolationReply, AgentActionReply, AgentActionRequest, AgentActionResult, AgentRecord, IssueGroup, MonitorSnapshot,
  NavigateRequest, SessionComparison, UndoRemovalResult, WorktreeSummary, UnassignedWorkspace
} from './protocol'

type Selection = Omit<AgentActionRequest, 'action' | 'confirmed'> & {
  step: 'detail' | 'delete'
  comparison?: { at: number; result: SessionComparison; attempt: number }
}
const selection = atom<Selection | null>(null)
const prepared = atom<IsolationRequest | null>(null)
const trialResult = atom<Exclude<IsolationReply['status'], 'prepared'> | null>(null)

export function isolationNotice(snapshot: MonitorSnapshot | null, m: Messages) {
  if (!snapshot?.isolation) return null
  const result = read(trialResult)
  const ok = result === 'closed' || result === 'deleted'
  return <Text size="xs" tone={ok ? 'success' : 'warning'}>
    {[m.agent.trial.title, result && m.agent.trial[result]].filter(Boolean).join(' · ')}
  </Text>
}

async function trialAction(request: IsolationRequest) {
  if (read(busy)) return
  if (request.stage === 'confirm' && request !== read(prepared)) return
  set(prepared, null)
  set(trialResult, null)
  set(busy, true)
  try {
    const reply = await plugin.request('issues.isolation', request)
    if (request.stage === 'prepare' && reply.status === 'prepared') {
      if (request.sessionKey ? read(selection)?.targets[0]?.sessionKey !== request.sessionKey : !read(treePrompt)) return
      set(prepared, { ...request, stage: 'confirm', nonce: reply.nonce })
    } else {
      dismissAgentSelection()
      set(trialResult, reply.status === 'prepared' ? 'unknown' : reply.status)
    }
  } catch {
    dismissAgentSelection()
    set(trialResult, 'unknown')
  } finally { set(busy, false) }
}

function confirmTrial(scope: string, workspaceId: string, key: string | null, m: Messages) {
  const req = read(prepared)
  if (!req || req.scope !== scope || req.workspaceId !== workspaceId || req.sessionKey !== key) return null
  return <Button key="trial-confirm" size="xs" tone="danger" disabled={read(busy)}
    onPress={() => trialAction(req)}>{key ? m.agent.trial.agent : m.agent.trial.tree}</Button>
}

const treePrompt = atom<string | null>(null)
const busy = atom(false)
const feedback = atom<{ issueKey: string; result: AgentActionResult } | null>(null)

const removal = atom<{
  undoId: string
  issueKey: string
  name: string
  cacheWarning?: boolean
  error?: Exclude<UndoRemovalResult, 'restored'>
} | null>(null)

function cancelTrial() {
  const req = read(prepared)
  set(prepared, null)
  if (req) void plugin.request('issues.isolation', { ...req, stage: 'cancel' }).catch(() => {})
}

export function dismissAgentSelection() {
  cancelTrial()
  set(treePrompt, null)
  set(selection, null)
  set(feedback, null)
}

export function hasRemoteDetails(issue: IssueGroup) {
  const choice = read(selection)
  return choice?.step === 'detail' && choice.issueKey === issue.canonicalKey &&
    issue.agents.some(a => a.remoteHostId && a.sessionKey === choice.targets[0]?.sessionKey)
}

// A confirmation interrupted by partial data must not reappear when discovery recovers.
export function reconcileAgentSelection(snapshot: MonitorSnapshot) {
  if (read(prepared)) dismissAgentSelection()
  const current = read(selection)
  if (!current) return
  if (current.step !== 'detail') {
    set(selection, null)
    return
  }
  const issue = findAgentScope(snapshot, current.issueKey)
  // A changed observation can explain why a read-only check stopped being
  // available. Keep only this exact row open, never follow a reused pane.
  if (issue && 'number' in issue && current.targets.length === 1) {
    const [ref] = current.targets
    const matches = issue.agents.filter(a => a.remoteHostId && a.sessionKey === ref.sessionKey)
    if (matches.length === 1) {
      const target = agentTarget(matches[0])
      const check = remoteSessionAvailability(issue, matches[0], snapshot.sourceHealth.hosts ?? [], snapshot.generatedAt)
      if (ref.revision !== target.revision || (current.comparison && current.comparison.at !== check.observedAt)) {
        set(selection, { issueKey: current.issueKey, targets: [target], step: 'detail' })
      }
      return
    }
  }
  if (!issue || !current.targets.every((ref) =>
    issue.agents.some((a) => a.sessionKey === ref.sessionKey && agentTarget(a).revision === ref.revision)
  )) {
    set(selection, null)
  }
}

function choose(issue: AgentScope, agents: AgentRecord[], step: Selection['step']) {
  if (read(busy)) return
  set(feedback, null)
  set(treePrompt, null)
  cancelTrial()
  set(selection, { issueKey: issue.canonicalKey, targets: agents.map(agentTarget), step })
}

async function performAction(request: Omit<AgentActionRequest, 'confirmed'>, name = '') {
  if (read(busy)) return
  set(busy, true)
  const current = read(selection)
  let result: AgentActionReply
  try {
    result = await plugin.request('issues.agentAction', { ...request, confirmed: request.action === 'locate-to-close' })
  } catch {
    result = request.action === 'close-idle' ? 'closeUnknown' : 'unavailable'
  } finally {
    set(busy, false)
  }
  if (read(selection) === current) set(selection, null)
  if (request.action === 'dismiss-stale' && typeof result === 'object' && result?.status === 'removed' && result.undoId) {
    set(removal, { issueKey: request.issueKey, undoId: result.undoId, name, cacheWarning: result.cacheWarning })
  } else if (request.action !== 'locate-to-close' || result !== 'located') {
    set(feedback, { issueKey: request.issueKey,
      result: typeof result === 'string' ? result : 'unavailable' })
  }
}

// Render a single compact notice near the row. When search, pagination or
// grouping hides the card after removal, the panel claims it above the results.
export function createRemovalNotice(m: Messages, refreshing: boolean) {
  const saved = read(removal)
  let placed = false
  return (issueKey?: string) => {
    if (!saved || placed || (issueKey && saved.issueKey !== issueKey)) return null
    placed = true
    const pending = refreshing || read(busy)
    const restored = saved.error === 'restoredUncached'
    const retry = !restored && saved.error !== 'expired' && saved.error !== 'changed'
    return (
      <Box paddingX="xs" radius="sm" background="muted" gap="xs">
        <Row gap="xs" align="center">
          <Box grow minWidth={0}>
            <Text size="xs" truncate>{saved.name}</Text>
            {!restored ? <Text size="xs" muted>{m.agent.removedOne}</Text> : null}
          </Box>
          {retry ? (
            <Button key="undo-removal" size="xs" variant="ghost" tone="accent" disabled={pending}
              tooltip={m.agent.undo + ' · ' + saved.name}
              onPress={async () => {
                if (read(busy) || read(removal) !== saved) return
                dismissAgentSelection()
                set(busy, true)
                try {
                  const result = await plugin.request('issues.undoRemoval', { undoId: saved.undoId })
                  set(removal, result === 'restored' ? null : { ...saved, error: result })
                } catch {
                  set(removal, { ...saved, error: 'unavailable' })
                } finally {
                  set(busy, false)
                }
              }}>{m.agent.undo}</Button>
          ) : null}
          <IconButton icon="close" label={m.agent.hideUndo} size="xs" variant="ghost"
            disabled={pending} onPress={() => set(removal, null)} />
        </Row>
        {saved.cacheWarning && !restored ? <Text size="xs" tone="warning">{m.agent.cacheWarning}</Text> : null}
        {saved.error ? <Text size="xs" tone="warning">{m.agent[saved.error]}</Text> : null}
      </Box>
    )
  }
}

function identity(agent: AgentRecord, m: Messages, issue?: IssueGroup) {
  const terminal = isTerminal(agent)
  const type = agent.sessionKey.startsWith('ws-status:') ? m.agent.workspace :
    terminal ? m.agent.terminal : providerName(agent) || m.agent.unknown
  const title = compactAgentName(agent, issue) || type
  const prefix = !terminal && !title.toLowerCase().startsWith(type.toLowerCase()) ? type + ' · ' : ''
  return { type, title, prefix }
}

function categoryIcon(agent: AgentRecord): IconName {
  if (agent.sessionKey.startsWith('ws-status:')) return 'activity'
  if (isTerminal(agent)) return 'terminal'
  return providerName(agent) ? 'agent' : 'info'
}

export function renderAgentIdentity(agent: AgentRecord, m: Messages, snap: MonitorSnapshot, issue?: IssueGroup, suffix = '') {
  const { prefix, title: baseTitle } = identity(agent, m, issue)
  const title = baseTitle + suffix
  const native = categoryIcon(agent)
  const art = native === 'agent' ? productArtwork(agent.agentKind, env.theme.colorScheme, snap.agentArtwork) : undefined
  return {
    name: Array.from(prefix + title).slice(0, 220).join(''),
    icon: art ? undefined : native,
    label: (
      <Box direction="row" grow minWidth={0} align="center" gap="xs">
        {art ? (
          <Box width={14} height={14} shrink={false}>
            <Image src={`${artworkDirectory}/${art}.png`} alt="" size="full" fit="contain" />
          </Box>
        ) : null}
        <Text size="xs" truncate>
          {prefix ? <Text size="xs" weight="medium">{prefix}</Text> : null}
          {title}
        </Text>
      </Box>
    )
  }
}

export function renderAgentStatus(agent: AgentRecord, m: Messages) {
  const state = agentStatus(agent)
  const muted = state === 'idle' || state === 'stale'
  // Orca's accent follows the host theme and can be monochrome. Pair a fixed
  // colour marker with a native, theme-aware label for each active result.
  return (
    <Box direction="row" align="center" gap="xs" shrink={false}>
      {muted ? null : (
        <Box width={8} height={8} shrink={false}>
          <Image src={`assets/status-${state}.png`} alt="" size="full" fit="contain" />
        </Box>
      )}
      <Text size="xs" muted={muted} weight={muted ? 'regular' : 'medium'}>
        {m.agent.states[state]}
      </Text>
    </Box>
  )
}

// The Host API has no guarded worktree removal operation. Show the exact
// target and consequences, never substitute a shell command or force removal.
export function treeDeletion(tree: WorktreeSummary | UnassignedWorkspace, scope: string, m: Messages, snap: MonitorSnapshot) {
  if (tree.hostId !== 'local' || tree.kind !== 'worktree' || tree.workspaceId.startsWith('paired:')) return null
  const key = JSON.stringify([scope, tree.workspaceId, tree.path, tree.branch])
  const open = read(treePrompt) === key
  const live = tree.agents.filter(a => !isStale(a))
  const blocked = live.some(a => ['running', 'waiting'].includes(agentStatus(a)))
  const trial = !tree.stale && snap.isolation?.workspaceId === tree.workspaceId ? snap.isolation : null
  const occupied = blocked || tree.agents.some(a => !a.sessionKey.startsWith('ws-status:'))
  const dismiss = dismissAgentSelection
  return {
    button: <IconButton key={'delete-tree:' + tree.workspaceId} label={m.agent.deleteTree + ' · ' + tree.name.slice(0, 200)}
      icon="delete" tooltip={m.agent.deleteTree} variant="outline" size="xs" disabled={read(busy)}
      onPress={() => {
        dismissAgentSelection()
        if (open) return
        set(treePrompt, key)
        if (trial && !occupied) return trialAction({ stage: 'prepare', scope, workspaceId: tree.workspaceId,
          instance: trial.instance, sessionKey: null, nonce: '' })
      }} />,
    prompt: open ? (
      <Box padding="sm" gap="xs" border radius="sm">
        <Text size="sm" weight="semibold">{m.agent.deleteTree + ' · ' + tree.name}</Text>
        <Text size="xs">{[m.host.local, tree.projectName, trial ? tree.name : tree.path, tree.branch, trial?.instance.slice(-8)].filter(Boolean).join(' · ')}</Text>
        <Text size="xs">{m.host.agents(live.filter(a => !a.sessionKey.startsWith('ws-status:')).length) + ' · ' + m.agent.treeImpact}</Text>
        {blocked ? <Text size="xs" tone="warning">{m.agent.treeBusy}</Text> : null}
        <Text size="xs" muted>{trial ? occupied ? m.agent.trial.sessions : m.agent.trial.warning : m.agent.treeBlocked}</Text>
        <Row wrap gap="xs">
          <Button size="xs" variant="outline" onPress={dismiss}>{m.cancel}</Button>
          {trial && !occupied ? confirmTrial(scope, tree.workspaceId, null, m) :
            <Button size="xs" disabled>{m.agent.deleteTree}</Button>}
        </Row>
      </Box>
    ) : null
  }
}

function staleReason(agent: AgentRecord, m: Messages) {
  if (agent.paneReused) return m.agent.reused
  return agent.live || agent.terminalId ? m.agent.pending : m.agent.missing
}

function remoteDetails(issue: IssueGroup, agent: AgentRecord, snap: MonitorSnapshot, m: Messages, choice: Selection) {
  const hostId = agent.remoteHostId!
  const hosts = snap.sourceHealth.hosts ?? []
  const tree = issue.worktrees.find(w => w.workspaceId === agent.workspaceId && w.hostId === hostId)
  const { observedAt: at, reason } = remoteSessionAvailability(issue, agent, hosts, snap.generatedAt)
  const tab = reason === 'remoteNoId' ? agent.pairedTab : undefined
  const result = choice.comparison?.at === at ? choice.comparison : undefined
  return (
    <Stack gap="xs">
      <Text size="xs">{m.agent.remoteGuide}</Text>
      <Text size="xs" weight="medium">{[hostLabel(hostId, hosts, m), issue.host, issue.repoFullName,
        '#' + issue.number, tree?.name, providerName(agent)].filter(Boolean).join(' › ')}</Text>
      {tab ? <Text size="xs">{m.agent.remoteTab(tab.index, tab.total)}</Text> : null}
      {at !== undefined ? (
        <Stack gap="xs">
          <Text size="xs" muted>{m.agent.compareHint}</Text>
          <Input key={agent.sessionKey + ':' + at + ':' + (result?.attempt ?? 0)}
            label={m.agent.compareLabel} type="password" maxLength={64}
            onSubmit={async candidate => {
              if (read(selection) !== choice) return
              const answer = await plugin.request('issues.compareSession', {
                issueKey: issue.canonicalKey, hostId, observedAt: at, sessionKey: agent.sessionKey, candidate
              }).catch(() => 'unverified' as const)
              if (read(selection) === choice) set(selection, { ...choice,
                comparison: { at, result: answer, attempt: (result?.attempt ?? 0) + 1 } })
            }} />
          {result ? <Text size="xs" tone={result.result === 'match' ? 'success' : 'warning'}>
            {m.agent[result.result]}
          </Text> : null}
        </Stack>
      ) : reason === 'remoteNoId' ? <Text size="xs" muted>{m.agent.remoteNoId}</Text>
        : <Text size="xs" tone="warning">{m.agent[reason]}</Text>}
    </Stack>
  )
}

function renderDetails(issue: AgentScope, agent: AgentRecord, m: Messages) {
  const wt = issue.worktrees.find((w) => w.workspaceId === agent.workspaceId)
  const { type } = identity(agent, m)
  return (
    <Stack gap="xs">
      <Text size="xs">{m.agent.type + ' · ' + type}</Text>
      {agent.title ? <Text size="xs">{m.agent.fullTitle + ' · ' + agent.title}</Text> : null}
      {agent.taskTitle && agent.taskTitle !== agent.title ? <Text size="xs">{agent.taskTitle}</Text> : null}
      {wt ? <Text size="xs">{wt.name}</Text> : null}
      {wt?.branch ? <Text size="xs" muted>{m.agent.branch + ' · ' + wt.branch}</Text> : null}
      {isEndedTurn(agent) ? <Text size="xs" muted>{m.agent.ended}</Text> : null}
      <Text size="xs" muted>
        {m.agent.observed + ' · '}<RelativeTime at={agent.lastObservedAt} format="short" />
      </Text>
    </Stack>
  )
}

// Use the same three fixed slots for local, expired and read-only rows.
// A disabled crosshair must never dispatch the row's primary action.
function locateButton(key: string, label: string, disabled: boolean, locate: () => void) {
  return (
    <Box width={24} height={24} justify="center" align="center" shrink={false}>
      <List label={label}>
        <ListItem key={'locate:' + key} onPress={locate} disabled={disabled}>
          <Box width={8} height={12} align="center" justify="center">
            <Box width={15} height={15} shrink={false}>
              <Image src={`assets/locate-${env.theme.colorScheme}.png`} alt={label} size="full" fit="contain" />
            </Box>
          </Box>
        </ListItem>
      </List>
    </Box>
  )
}

export function detachedAgentRow(agent: AgentRecord, m: Messages, snap: MonitorSnapshot) {
  const { icon, label, name } = renderAgentIdentity(agent, m, snap)
  return (
    <Box key={'detached:' + agent.sessionKey} direction="row" align="center" gap="none">
      <Box grow minWidth={0}>
        <List label={m.detachedSectionDesc}>
          <ListItem key={agent.sessionKey} icon={icon}>
            <Row align="center" gap="xs">{label}{renderAgentStatus(agent, m)}</Row>
          </ListItem>
        </List>
      </Box>
      {locateButton(agent.sessionKey, m.agent.locate + ' · ' + name, true, () => {})}
      <IconButton key={'remove:' + agent.sessionKey} size="xs" icon="delete" variant="ghost"
        label={m.agent.deleteAgent + ' · ' + name} tooltip={m.detachedSectionDesc} disabled onPress={() => {}} />
    </Box>
  )
}

export function renderAgentRows(
  issue: AgentScope, snap: MonitorSnapshot, m: Messages,
  navigate: (request: NavigateRequest) => Promise<void>, recheck: () => Promise<void>,
  view: {
    matches?: ReadonlySet<string>
    onlyMatches: boolean
    remote?: string
    refreshing: boolean
  }
) {
  const linked = 'number' in issue ? issue : undefined
  const visible = view.onlyMatches ? issue.agents.filter(a => view.matches?.has(a.sessionKey)) : issue.agents
  const pageKey = view.remote ? JSON.stringify([view.remote, issue.canonicalKey]) : issue.canonicalKey
  // Group visible rows within the existing page budget, including worktrees without sessions.
  function byWorktree(agents: AgentRecord[]) {
    const rows = new Map<string, AgentRecord[]>()
    for (const a of agents) {
      const id = a.workspaceId ?? ''
      const list = rows.get(id) ?? []
      list.push(a)
      rows.set(id, list)
    }
    if (!view.onlyMatches) {
      for (const tree of issue.worktrees) {
        if (!issue.agents.some(a => a.workspaceId === tree.workspaceId)) rows.set(tree.workspaceId, [])
      }
    }
    return Array.from(rows, ([id, items]) => {
      const tree = issue.worktrees.find(w => w.workspaceId === id)
      const deletion = linked && tree ? treeDeletion(tree, issue.canonicalKey, m, snap) : null
      return (
        <Stack key={id} gap="xs">
          {linked && tree ? (
            <Row align="center" gap="xs">
              <Text size="xs" weight="semibold">{hostLabel(view.remote ?? 'local', snap.sourceHealth.hosts ?? [], m)}</Text>
              <Box grow minWidth={0}><Text muted size="xs" truncate>{tree.name}</Text></Box>
              {view.remote ? <Text size="xs" muted>{m.host.readOnly}</Text> : deletion?.button ?? null}
            </Row>
          ) : null}
          {deletion?.prompt ?? null}
          {!items.length ? <Text size="xs" muted>{m.agent.noSessions}</Text> : null}
          {items.map(row)}
        </Stack>
      )
    })
  }
  const page = pageOf('agents:' + pageKey, visible, 12, m, dismissAgentSelection)
  const hostReady = !view.remote && hasCompleteHost(snap) && !issue.stale
  const selected = read(selection)
  const choice = selected?.issueKey === issue.canonicalKey ? selected : null
  const notice = read(feedback)
  const pending = read(busy) || view.refreshing

  function refresh() {
    if (read(busy) || view.refreshing) return
    dismissAgentSelection()
    return recheck()
  }

  const similar = new Map<string, AgentRecord[]>()
  const nameKey = (a: AgentRecord) => {
    const { prefix, title } = identity(a, m, linked)
    return JSON.stringify([isStale(a), prefix + title])
  }
  for (const a of issue.agents) {
    const key = nameKey(a)
    if (!similar.has(key)) similar.set(key, [])
    similar.get(key)!.push(a)
  }
  function suffix(a: AgentRecord) {
    const group = similar.get(nameKey(a))!
    if (group.length < 2) return ''
    const tree = (item: AgentRecord) => issue.worktrees.find(w => w.workspaceId === item.workspaceId)?.name
    for (const field of [(item: AgentRecord) => item.taskTitle, tree]) {
      const value = field(a)
      if (value && group.filter(item => field(item) === value).length === 1) return ' · ' + value
    }
    return ' · ' + (group.indexOf(a) + 1)
  }

  function row(agent: AgentRecord) {
    const { icon, label, name } = renderAgentIdentity(agent, m, snap, linked, suffix(agent))
    const stale = isStale(agent)
    const waiting = agent.activityState === 'waiting' || agent.activityState === 'blocked'
    // A done turn can still have a live terminal. Only offline history with a
    // confirmed final turn and no terminal is treated as finished here.
    const finished = !agent.live && !agent.paneReused && !agent.terminalId && !!agent.sessionId?.trim() &&
      agent.rawState === 'done' && agent.turnEnded && agent.lastOutcome !== 'unconfirmed'
    // Never let a partially identified idle turn fall through to ordinary navigation.
    const idleTurn = isEndedTurn(agent)
    const canLocate = hostReady && localTarget(issue, agent) && hasLiveIdentity(agent) &&
      !sharedTerminal(snap, agent.terminalId) && (idleTurn || (agent.rawState !== 'done' && agent.activityState !== 'idle'))
    const canRecheck = !view.remote && !agent.paneReused && !finished && !canLocate
    const dismissible = stale && !view.remote && canDismissRecord(issue, agent)
    const protectedTurn = !stale && (waiting || agent.activityState === 'working')
    const identityReason = !stale && agent.sessionId?.trim() && !agent.terminalId?.trim()
      ? m.agent.noTerminal : m.agent.noIdentity
    const removalReason = protectedTurn ? m.agent.protectedTurn : stale ? m.agent.cleanupPaused :
      canLocate ? m.agent.blockedClose : identityReason
    const closable = canLocate && canCloseIdle(agent, snap) &&
      issue.worktrees.some(t => t.workspaceId === agent.workspaceId && t.kind === 'worktree')
    const trial = idleTurn && canLocate && snap.isolation?.workspaceId === agent.workspaceId &&
      snap.isolation?.sessions.includes(agent.sessionKey) ? snap.isolation : null
    const step = choice?.targets[0]?.sessionKey === agent.sessionKey ? choice.step : undefined
    const details = step === 'detail'
    const toggleDetails = () => details ? dismissAgentSelection() : choose(issue, [agent], 'detail')
    const locate = async () => {
      if (!canLocate || read(busy) || view.refreshing) return
      dismissAgentSelection()
      if (idleTurn) {
        // This existing worker action rechecks the exact idle turn and only focuses.
        return performAction({
          action: 'locate-to-close', issueKey: issue.canonicalKey, targets: [agentTarget(agent)]
        })
      }
      set(busy, true)
      try {
        await navigate({ workspaceId: agent.workspaceId, sessionId: agent.sessionId, terminalId: agent.terminalId })
      } finally {
        set(busy, false)
      }
    }
    const remove = async () => {
      if (read(busy) || view.refreshing) return
      if (dismissible) {
        dismissAgentSelection()
        return performAction({ action: 'dismiss-stale', issueKey: issue.canonicalKey, targets: [agentTarget(agent)] }, name)
      }
      if (closable) {
        dismissAgentSelection()
        return performAction({ action: 'close-idle', issueKey: issue.canonicalKey, targets: [agentTarget(agent)] })
      }
      if (!trial) return
      if (step && step !== 'detail') return dismissAgentSelection()
      choose(issue, [agent], 'delete')
      return trialAction({ stage: 'prepare', scope: issue.canonicalKey,
        workspaceId: trial.workspaceId, instance: trial.instance, sessionKey: agent.sessionKey, nonce: '' })
    }
    const rowName = stale ? (finished ? m.agent.finished : m.agent.states.stale) + ' · ' + name : name
    const primary = view.remote ? m.agent.findRemote : canLocate ? (waiting ? m.agent.conversation : m.agent.locate) : m.agent.detail
    const locateLabel = canLocate ? primary : m.agent.locate + ' · ' + (view.remote ? m.host.readOnly : stale
      ? m.agent.states.stale : identityReason)
    const shortcut = (key: string, symbol: IconName, action: string, press: () => unknown, disabled = false) => (
      <IconButton key={key + ':' + agent.sessionKey} size="xs" icon={symbol} variant="ghost"
        tone={key === 'remove' && closable ? 'danger' : undefined}
        label={Array.from(action + ' · ' + rowName).slice(0, 245).join('')} tooltip={action} disabled={pending || disabled} onPress={press} />
    )
    return (
      <Stack key={agent.sessionKey} gap="xs">
        <Box direction="row" align="center" gap="none" radius="sm"
          border={view.matches?.has(agent.sessionKey) ? 'accent' : undefined}>
          <Box grow minWidth={0}>
            <List label={primary + ' · ' + rowName}>
              <ListItem key={agent.sessionKey} icon={icon} disabled={pending}
                onPress={canLocate ? locate : toggleDetails}>
                <Box direction="row" align="center" gap="xs">
                  {label}
                  {renderAgentStatus(agent, m)}
                </Box>
              </ListItem>
            </List>
          </Box>
          {/* ListItem owns the full press target. Sibling buttons never dispatch the row press. */}
          <Box width={canRecheck ? 96 : 72} shrink={false} direction="row">
            <Toolbar label={m.agent.actions + ' · ' + rowName} gap="none">
              {canRecheck ? shortcut('recheck', 'refresh', m.agent.verify, refresh) : null}
              {locateButton(agent.sessionKey, locateLabel + ' · ' + rowName, pending || !canLocate, locate)}
              {shortcut('detail', 'info', details ? m.agent.hideDetail : view.remote ? m.agent.findRemote : m.agent.detail, toggleDetails)}
              {shortcut('remove', 'delete',
                view.remote ? m.agent.deleteAgent + ' · ' + m.host.readOnly :
                  dismissible ? m.agent.clearRecord : trial ? m.agent.deleteAgent + ' ' + agent.sessionId!.slice(-6) :
                    closable ? m.agent.closeIdle : removalReason,
                remove, !trial && !closable && !dismissible)}
            </Toolbar>
          </Box>
        </Box>
        {step === 'delete' && trial && choice ? (
          <Box padding="sm" border radius="sm" gap="xs">
            <Text size="xs" weight="semibold">{[m.host.local, issue.worktrees.find(w => w.workspaceId === agent.workspaceId)?.name, name, trial && agent.sessionId!.slice(-6)].filter(Boolean).join(' · ')}</Text>
            <Text size="xs">{m.agent.closeImpact}</Text>
            <Text size="xs" tone="warning">{m.agent.trial.warning}</Text>
            <Row gap="xs" wrap>
              <Button size="xs" variant="outline" onPress={dismissAgentSelection}>{m.cancel}</Button>
              {confirmTrial(issue.canonicalKey, trial.workspaceId, agent.sessionKey, m)}
            </Row>
          </Box>
        ) : null}
        {details ? (
          <Box padding="xs" gap="xs" background="muted" radius="sm">
            {finished ? <Text size="xs" muted>{m.agent.ended}</Text> :
              stale && !view.remote ? <Text size="xs" tone="warning">{staleReason(agent, m)}</Text> : null}
            {!view.remote && !stale && !canLocate && protectedTurn ? (
              <Text size="xs" muted>{identityReason}</Text>
            ) : null}
            {view.remote && linked && agent.remoteHostId === view.remote && choice
              ? remoteDetails(linked, agent, snap, m, choice)
              : view.remote ? <Text size="xs" muted>{m.agent.remoteGuide}</Text> : null}
            {dismissible ? <Text size="xs" muted>{m.agent.clearRecord}</Text> : null}
            {renderDetails(issue, agent, m)}
            {closable ? <Text size="xs" tone="warning">{m.agent.closeIdle}</Text> : null}
            {!view.remote && !trial && !closable && !dismissible && !agent.paneReused ? (
              <Text size="xs" muted>{removalReason}</Text>
            ) : null}
            {linked && !view.remote && !stale && !canLocate && agent.workspaceId && !agent.detached ? (
              <Button size="xs" variant="outline" onPress={() => {
                dismissAgentSelection()
                return navigate({ workspaceId: agent.workspaceId, preferWorkspaceOnly: true })
              }}>{m.openWorkspaceAction}</Button>
            ) : null}
          </Box>
        ) : null}
      </Stack>
    )
  }

  return (
    <Stack gap="xs">
      {view.matches?.size ? (
        <Text size="xs" tone="accent" weight="medium">{m.agent.matches(view.matches.size)}</Text>
      ) : null}
      {byWorktree(page.items)}
      {page.controls}
      {!view.remote && notice?.issueKey === issue.canonicalKey ? (
        <Row align="center" gap="xs">
          <Box grow minWidth={0}><Text size="xs">{m.agent[notice.result]}</Text></Box>
          {notice.result !== 'removed' && notice.result !== 'closed' ? (
            <Button size="xs" variant="outline" disabled={pending} onPress={refresh}>
              {view.refreshing ? m.refreshing : m.agent.verify}
            </Button>
          ) : null}
          <IconButton icon="close" label={m.cancel} size="xs" variant="ghost" onPress={() => set(feedback, null)} />
        </Row>
      ) : null}
    </Stack>
  )
}
