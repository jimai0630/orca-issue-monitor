import {
  atom, Box, Button, Collapsible, env, IconButton, Image, Input, List, ListItem, plugin,
  read, RelativeTime, Row, set, Stack, Text, Toolbar, type IconName
} from 'orca'
import { hostLabel } from './host-view'
import { localTarget, sharedTerminal, REMOTE_FRESH_MS } from './domain/hosts'
import { pageOf } from './pagination'
import { artworkDirectory, productArtwork } from './domain/agent-artwork'
import {
  agentStatus, agentTarget, canCleanRecords, compactAgentName, hasCompleteHost, hasLiveIdentity,
  isEndedTurn, isRemovable, isStale, isTerminal, providerName
} from './domain/agent-display'
import type { Messages } from './i18n'
import type {
  AgentActionReply, AgentActionRequest, AgentActionResult, AgentRecord, IssueGroup, MonitorSnapshot,
  NavigateRequest, SessionComparison, UndoRemovalResult
} from './protocol'

type Selection = Omit<AgentActionRequest, 'action' | 'confirmed'> & {
  step: 'detail' | 'clean-stale'
  comparison?: { at: number; result: SessionComparison; attempt: number }
}
const selection = atom<Selection | null>(null)
const busy = atom(false)
const feedback = atom<{ issueKey: string; result: AgentActionResult } | null>(null)

const removal = atom<{
  undoId: string
  issueKey: string
  name: string
  error?: Exclude<UndoRemovalResult, 'restored'>
} | null>(null)

export function dismissAgentSelection() {
  set(selection, null)
  set(feedback, null)
}

// A confirmation interrupted by partial data must not reappear when discovery recovers.
export function reconcileAgentSelection(snapshot: MonitorSnapshot) {
  const current = read(selection)
  if (!current || read(busy)) return
  const issue = snapshot.issues.find((item) => item.canonicalKey === current.issueKey)
  if (!issue || !current.targets.every((ref) =>
    issue.agents.some((a) => a.sessionKey === ref.sessionKey && agentTarget(a).revision === ref.revision)
  )) {
    set(selection, null)
  } else if (current.step !== 'detail' && !canCleanRecords(snapshot, issue, issue.agents.filter(a =>
    current.targets.some(ref => ref.sessionKey === a.sessionKey)))) {
    set(selection, null)
  }
}

function choose(issue: IssueGroup, agents: AgentRecord[], step: Selection['step']) {
  if (read(busy)) return
  set(feedback, null)
  set(selection, { issueKey: issue.canonicalKey, targets: agents.map(agentTarget), step })
}

async function performAction(request: Omit<AgentActionRequest, 'confirmed'>, name = '') {
  if (read(busy)) return
  set(busy, true)
  const current = read(selection)
  let result: AgentActionReply
  try {
    result = await plugin.request('issues.agentAction', { ...request, confirmed: true })
  } catch {
    result = 'unavailable'
  } finally {
    set(busy, false)
  }
  if (read(selection) === current) set(selection, null)
  if (typeof result === 'object') {
    set(removal, { issueKey: request.issueKey, undoId: result.undoId, name })
  } else if (result !== 'located') {
    set(feedback, { issueKey: request.issueKey, result })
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
    const retry = saved.error !== 'expired' && saved.error !== 'changed'
    return (
      <Box paddingX="xs" radius="sm" background="muted" gap="xs">
        <Row gap="xs" align="center">
          <Box grow minWidth={0}>
            <Text size="xs" truncate>{m.agent.removedOne + ' · ' + saved.name}</Text>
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
      {state === 'stale' ? <Text size="xs" muted><RelativeTime at={agent.lastObservedAt} format="short" /></Text> : null}
    </Box>
  )
}

function renderBatchConfirmation(choice: Selection, m: Messages) {
  if (choice.step !== 'clean-stale') return null
  return (
    <Box gap="xs" padding="xs" border radius="sm">
      <Text size="xs" weight="medium">{m.agent.confirmCount(choice.targets.length)}</Text>
      <Text size="xs">{m.agent.localOnly}</Text>
      <Row wrap gap="xs">
        <Button size="xs" variant="outline" disabled={read(busy)} onPress={() => set(selection, null)}>
          {m.cancel}
        </Button>
        <Button size="xs" disabled={read(busy)} onPress={() => {
          if (read(selection) !== choice) return
          return performAction({ action: 'clean-stale', issueKey: choice.issueKey, targets: choice.targets })
        }}>
          {m.agent.confirmRemove}
        </Button>
      </Row>
    </Box>
  )
}

function staleReason(agent: AgentRecord, m: Messages) {
  if (agent.paneReused) return m.agent.reused
  return agent.live || agent.terminalId ? m.agent.pending : m.agent.missing
}

function remoteDetails(issue: IssueGroup, agent: AgentRecord, snap: MonitorSnapshot, m: Messages, choice: Selection) {
  const hostId = agent.remoteHostId!
  const hosts = snap.sourceHealth.hosts ?? []
  const host = hosts.find(h => h.id === hostId)
  const tree = issue.worktrees.find(w => w.workspaceId === agent.workspaceId && w.hostId === hostId)
  const at = host?.observedAt
  const current = host?.state === 'paired' && at && at <= snap.generatedAt &&
    snap.generatedAt - at < REMOTE_FRESH_MS && tree && !tree.stale && agent.pairedSessionKnown && !isStale(agent)
  const result = choice.comparison?.at === at ? choice.comparison : undefined
  return (
    <Stack gap="xs">
      <Text size="xs">{m.agent.remoteGuide}</Text>
      <Text size="xs" weight="medium">{[hostLabel(hostId, hosts, m), issue.host, issue.repoFullName,
        '#' + issue.number, tree?.name, providerName(agent)].filter(Boolean).join(' › ')}</Text>
      {current ? (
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
      ) : <Text size="xs" tone="warning">{m.agent.remoteExpired}</Text>}
    </Stack>
  )
}

function renderDetails(issue: IssueGroup, agent: AgentRecord, m: Messages) {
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

export function renderAgentRows(
  issue: IssueGroup, snap: MonitorSnapshot, m: Messages,
  navigate: (request: NavigateRequest) => Promise<void>, recheck: () => Promise<void>,
  view: {
    matches?: ReadonlySet<string>
    onlyMatches: boolean
    remote?: string
    staleView: { open: boolean; onChange: (open: boolean) => void }
    refreshing: boolean
  }
) {
  const visible = view.onlyMatches ? issue.agents.filter(a => view.matches?.has(a.sessionKey)) : issue.agents
  const active = visible.filter(a => !isStale(a))
  const old = visible.filter(isStale)
  const pageKey = view.remote ? JSON.stringify([view.remote, issue.canonicalKey]) : issue.canonicalKey
  // Group visible rows within the existing page budget, including worktrees without sessions.
  function byWorktree(agents: AgentRecord[], includeEmpty: boolean) {
    const rows = new Map<string, AgentRecord[]>()
    for (const a of agents) {
      const id = a.workspaceId ?? ''
      const list = rows.get(id) ?? []
      list.push(a)
      rows.set(id, list)
    }
    if (includeEmpty && !view.onlyMatches) {
      for (const tree of issue.worktrees) {
        if (!issue.agents.some(a => a.workspaceId === tree.workspaceId)) rows.set(tree.workspaceId, [])
      }
    }
    return Array.from(rows, ([id, items]) => {
      const tree = issue.worktrees.find(w => w.workspaceId === id)
      return (
        <Stack key={id} gap="xs">
          {tree && issue.worktrees.length > 1 ? (
            <Text muted size="xs" truncate>{tree.name}</Text>
          ) : null}
          {items.map(row)}
        </Stack>
      )
    })
  }
  const livePage = pageOf('live:' + pageKey, active, 12, m, dismissAgentSelection)
  const stalePage = pageOf('stale:' + pageKey, old, 12, m, dismissAgentSelection)
  const hostReady = !view.remote && hasCompleteHost(snap) && !issue.stale
  const completeGroup = canCleanRecords(snap, issue, old)
  const health = snap.sourceHealth
  const reason = health.cliTruncated || health.hostTruncated ? m.agent.truncated :
    health.omittedHosts.length ? m.agent.omitted(health.omittedHosts.length) : ''
  const canBatch = !view.remote && completeGroup && old.length > 1 && !stalePage.controls &&
    old.length === issue.agents.filter(isStale).length &&
    old.every((agent) => isRemovable(agent) && (!view.matches || view.matches.has(agent.sessionKey)))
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
    const { prefix, title } = identity(a, m, issue)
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
    const { icon, label, name } = renderAgentIdentity(agent, m, snap, issue, suffix(agent))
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
    const removable = !view.remote && isRemovable(agent)
    const canRemove = removable && canCleanRecords(snap, issue, [agent])
    const details = choice?.step === 'detail' && choice.targets[0]?.sessionKey === agent.sessionKey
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
    const rowName = stale ? (finished ? m.agent.finished : m.agent.stale) + ' · ' + name : name
    const primary = view.remote ? m.agent.findRemote : canLocate ? (waiting ? m.agent.conversation : m.agent.locate) : m.agent.detail
    // Reserve three 24px slots. Focus and recheck are exclusive. Details stay
    // in the middle and removal stays on the right as the session changes.
    const alignActions = canLocate || canRecheck ? 'start' : canRemove ? 'end' : 'center'
    const shortcut = (key: string, symbol: IconName, action: string, press: () => unknown) => (
      <IconButton key={key + ':' + agent.sessionKey} size="xs" icon={symbol} variant="ghost"
        label={action + ' · ' + rowName} disabled={pending} onPress={press} />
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
          <Box width={view.remote ? 24 : 72} shrink={false} direction="row" justify={alignActions}>
            <Toolbar label={m.agent.actions + ' · ' + rowName} gap="none">
              {canLocate ? (
                <Box width={24} height={24} justify="center" align="center" shrink={false}>
                  <List label={primary + ' · ' + rowName}>
                    <ListItem key={'locate:' + agent.sessionKey} onPress={locate} disabled={pending}>
                      <Box width={8} height={12} align="center" justify="center">
                        <Box width={15} height={15} shrink={false}>
                          <Image src={`assets/locate-${env.theme.colorScheme}.png`}
                            alt={primary + ' · ' + rowName} size="full" fit="contain" />
                        </Box>
                      </Box>
                    </ListItem>
                  </List>
                </Box>
              ) : null}
              {canRecheck ? shortcut('recheck', 'refresh', m.agent.verify, refresh) : null}
              {shortcut('detail', 'info', details ? m.agent.hideDetail : view.remote ? m.agent.findRemote : m.agent.detail, toggleDetails)}
              {canRemove ? shortcut('remove', 'delete', agent.paneReused ? m.agent.removeOld : m.agent.remove, () => {
                if (read(busy) || view.refreshing) return
                dismissAgentSelection()
                return performAction({
                  action: 'remove', issueKey: issue.canonicalKey, targets: [agentTarget(agent)]
                }, name)
              }) : null}
            </Toolbar>
          </Box>
        </Box>
        {details ? (
          <Box padding="xs" gap="xs" background="muted" radius="sm">
            {finished ? <Text size="xs" muted>{m.agent.ended}</Text> :
              stale && !view.remote ? <Text size="xs" tone="warning">{staleReason(agent, m)}</Text> : null}
            {!view.remote && ((!stale && !canLocate) || (stale && !agent.live && !removable)) ? (
              <Text size="xs" muted>{m.agent.noIdentity}</Text>
            ) : null}
            {view.remote && agent.remoteHostId === view.remote && choice ? remoteDetails(issue, agent, snap, m, choice) : null}
            {renderDetails(issue, agent, m)}
            {removable && !canRemove ? (
              <Text size="xs" muted>{reason}{agent.paneReused ? m.agent.refreshFromTop : m.agent.cleanupPaused}</Text>
            ) : null}
            {!view.remote && !stale && !canLocate && agent.workspaceId && !agent.detached ? (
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
      {byWorktree(livePage.items, true)}
      {livePage.controls}
      {old.length > 0 ? (
        <Collapsible title={`${m.agent.stale} (${old.length})`}
          open={view.staleView.open} onChange={view.staleView.onChange}>
          {view.staleView.open ? (
            <Stack gap="xs">
              {byWorktree(stalePage.items, false)}
              {stalePage.controls}
              {canBatch && choice?.step === 'clean-stale' ? renderBatchConfirmation(choice, m) :
                canBatch && !choice ? (
                  <Button size="xs" variant="outline" disabled={pending}
                    onPress={() => choose(issue, old, 'clean-stale')}>{m.agent.clear}</Button>
                ) : null}
              {!completeGroup && !choice ? <Text size="xs" muted>{reason}{m.agent.cleanupPaused}</Text> : null}
            </Stack>
          ) : null}
        </Collapsible>
      ) : null}
      {!view.remote && notice?.issueKey === issue.canonicalKey ? (
        <Row align="center" gap="xs">
          <Box grow minWidth={0}><Text size="xs">{m.agent[notice.result]}</Text></Box>
          {notice.result !== 'removed' ? (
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
