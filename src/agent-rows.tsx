import {
  atom, Badge, Box, Button, Collapsible, env, IconButton, Image, List, ListItem, plugin,
  read, RelativeTime, Row, set, Stack, Text, type IconName, type Tone
} from 'orca'
import { pageOf } from './pagination'
import { artworkDirectory, productArtwork } from './domain/agent-artwork'
import {
  agentTarget, canCleanRecords, compactAgentName, hasCompleteHost, hasLiveIdentity,
  isEndedTurn, isRemovable, isStale, isTerminal, providerName
} from './domain/agent-display'
import type { Messages } from './i18n'
import type {
  AgentActionRequest, AgentActionResult, AgentRecord, IssueGroup, MonitorSnapshot, NavigateRequest
} from './protocol'

type Selection = Omit<AgentActionRequest, 'action' | 'confirmed'> & {
  step: 'menu' | 'detail' | 'remove' | 'clean-stale'
}
const selection = atom<Selection | null>(null)
const busy = atom(false)
const feedback = atom<{ issueKey: string; result: AgentActionResult } | null>(null)

export function dismissAgentMenu() {
  set(selection, null)
  set(feedback, null)
}

// A confirmation interrupted by partial data must not reappear when discovery recovers.
export function reconcileAgentMenu(snapshot: MonitorSnapshot) {
  const current = read(selection)
  if (!current || read(busy)) return
  const issue = snapshot.issues.find((item) => item.canonicalKey === current.issueKey)
  if (!issue || !current.targets.every((ref) =>
    issue.agents.some((a) => a.sessionKey === ref.sessionKey && agentTarget(a).revision === ref.revision)
  )) {
    set(selection, null)
  } else if (!canCleanRecords(snapshot, issue, issue.agents.filter(a =>
    current.targets.some(ref => ref.sessionKey === a.sessionKey)))) {
    if (current.step === 'clean-stale') set(selection, null)
    if (current.step === 'remove') set(selection, { ...current, step: 'menu' })
  }
}

function choose(issue: IssueGroup, agents: AgentRecord[], step: Selection['step']) {
  if (read(busy)) return
  set(feedback, null)
  set(selection, { issueKey: issue.canonicalKey, targets: agents.map(agentTarget), step })
}

async function confirm(choice: Selection, action: AgentActionRequest['action']) {
  if (read(busy) || read(selection) !== choice) return
  if (action === 'locate-to-close'
    ? choice.step !== 'menu' && choice.step !== 'detail'
    : choice.step !== action) return
  set(busy, true)
  let result: AgentActionResult
  try {
    result = await plugin.request('issues.agentAction', {
      action, issueKey: choice.issueKey, targets: choice.targets, confirmed: true
    })
  } catch {
    result = 'unavailable'
  } finally {
    set(busy, false)
  }
  if (read(selection) === choice) {
    set(selection, null)
    set(feedback, { issueKey: choice.issueKey, result })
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

function renderRemoval(choice: Selection, m: Messages, issue: IssueGroup) {
  const action = choice.step
  if (action !== 'remove' && action !== 'clean-stale') return null
  const single = choice.targets.length === 1
    ? issue.agents.find((a) => a.sessionKey === choice.targets[0].sessionKey)
    : undefined
  const workspace = issue.worktrees.find((wt) => wt.workspaceId === single?.workspaceId)
  return (
    <Box gap="xs" padding="xs" border radius="sm">
      {single ? (
        <Text size="xs" weight="medium">
          {[workspace?.name, single.title || identity(single, m).type].filter(Boolean).join(' · ')}
        </Text>
      ) : null}
      <Text size="xs" weight="medium">{m.agent.confirmCount(choice.targets.length)}</Text>
      <Text size="xs">{m.agent.localOnly}</Text>
      <Row wrap gap="xs">
        <Button size="xs" variant="outline" disabled={read(busy)} onPress={() => set(selection, null)}>
          {m.cancel}
        </Button>
        <Button size="xs" disabled={read(busy)} onPress={() => confirm(choice, action)}>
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
    staleView: { open: boolean; onChange: (open: boolean) => void }
    refreshing: boolean
  }
) {
  const visible = view.onlyMatches ? issue.agents.filter(a => view.matches?.has(a.sessionKey)) : issue.agents
  const active = visible.filter(a => !isStale(a))
  const old = visible.filter(isStale)
  const livePage = pageOf('live:' + issue.canonicalKey, active, 12, m, dismissAgentMenu)
  const stalePage = pageOf('stale:' + issue.canonicalKey, old, 12, m, dismissAgentMenu)
  const hostReady = hasCompleteHost(snap) && !issue.stale
  const completeGroup = canCleanRecords(snap, issue, old)
  const health = snap.sourceHealth
  const reason = health.cliTruncated || health.hostTruncated ? m.agent.truncated :
    health.omittedHosts.length ? m.agent.omitted(health.omittedHosts.length) : ''
  const canBatch = completeGroup && old.length > 1 && !stalePage.controls &&
    old.length === issue.agents.filter(isStale).length &&
    old.every((agent) => isRemovable(agent) && (!view.matches || view.matches.has(agent.sessionKey)))
  const selected = read(selection)
  const choice = selected?.issueKey === issue.canonicalKey ? selected : null
  const notice = read(feedback)
  const pending = read(busy) || view.refreshing

  function recheckButton() {
    return (
      <Button size="xs" variant="outline" disabled={pending} onPress={async () => {
        dismissAgentMenu()
        await recheck()
      }}>{view.refreshing ? m.refreshing : m.agent.verify}</Button>
    )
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
    const complete = canCleanRecords(snap, issue, [agent])
    const { icon, label, name } = renderAgentIdentity(agent, m, snap, issue, suffix(agent))
    const stale = isStale(agent)
    const waiting = agent.activityState === 'waiting' || agent.activityState === 'blocked'
    const ended = isEndedTurn(agent)
    const canJump = hostReady && hasLiveIdentity(agent)
    const canLocate = ended && canJump
    const canRemove = isRemovable(agent) && complete
    const cannotVerify = !stale && (!canJump || (agent.activityState === 'idle' && !ended))
    const open = choice?.step !== 'clean-stale' && choice?.targets[0]?.sessionKey === agent.sessionKey
    const toggle = () => open ? set(selection, null) : choose(issue, [agent], 'menu')
    const jump = () => {
      set(selection, null)
      return navigate({ workspaceId: agent.workspaceId, sessionId: agent.sessionId, terminalId: agent.terminalId })
    }
    const tone: Tone = stale ? 'warning' : agent.activityState === 'blocked' ? 'danger' :
      waiting || agent.activityState === 'unknown' ? 'warning' :
      agent.activityState === 'working' ? 'accent' : 'neutral'
    const status = stale ? m.agent.stale : m.activityNames[agent.activityState]
    const menuLabel = m.agent.more + ' · ' + (stale ? m.agent.stale + ' · ' : '') + name
    const hint = Array.from([name, agent.title && !name.includes(agent.title) ? agent.title : null]
      .filter(Boolean).join(' · ')).slice(0, 245).join('')
    return (
      <Stack key={agent.sessionKey} gap="xs">
        <Box direction="row" align="center" gap="none" radius="sm"
          border={view.matches?.has(agent.sessionKey) ? 'accent' : undefined}>
          <Box grow minWidth={0}>
            <List label={stale ? m.agent.stale + ' · ' + name : name}>
              <ListItem key={agent.sessionKey} icon={icon} onPress={canJump ? jump : toggle}>
                <Box direction="row" align="center" gap="xs">
                  {label}
                  <Box shrink={false}>
                    {stale ? <Text size="xs" muted><RelativeTime at={agent.lastObservedAt} format="short" /></Text> :
                      tone === 'neutral' ? <Text size="xs" muted>{status}</Text> : <Badge tone={tone}>{status}</Badge>}
                  </Box>
                </Box>
              </ListItem>
            </List>
          </Box>
          <IconButton key={'menu:' + agent.sessionKey} size="xs" icon="more" variant="ghost"
            label={menuLabel} tooltip={hint} disabled={pending} onPress={toggle} />
        </Box>
        {open && choice ? (
          choice.step === 'remove' && canRemove ? renderRemoval(choice, m, issue) : (
            <Box padding="xs" gap="xs" background="muted" radius="sm">
              {stale ? <Text size="xs" tone="warning">{staleReason(agent, m)}</Text> : null}
              {cannotVerify || (stale && !agent.live && !isRemovable(agent)) ? (
                <Text size="xs" muted>{m.agent.noIdentity}</Text>
              ) : null}
              {choice.step === 'detail' ? renderDetails(issue, agent, m) : null}
              {canLocate ? <Text size="xs">{m.agent.manualOnly}</Text> : null}
              {isRemovable(agent) && !complete ? (
                <Text size="xs" muted>{reason}{agent.paneReused ? m.agent.refreshFromTop : m.agent.cleanupPaused}</Text>
              ) : null}
              <Row gap="xs" wrap>
                {canLocate ? (
                  <Button size="xs" variant="outline" disabled={pending}
                    onPress={() => confirm(choice, 'locate-to-close')}>{m.agent.confirmLocate}</Button>
                ) : canJump ? (
                  <Button size="xs" variant="outline" onPress={jump}>
                    {waiting ? m.agent.conversation : m.jumpAction}
                  </Button>
                ) : !stale && agent.workspaceId && !agent.detached ? (
                  <Button size="xs" variant="outline" onPress={() => {
                    set(selection, null)
                    return navigate({ workspaceId: agent.workspaceId, preferWorkspaceOnly: true })
                  }}>{m.openWorkspaceAction}</Button>
                ) : null}
                {choice.step !== 'detail' && !agent.paneReused ? (
                  <Button size="xs" variant="outline" onPress={() => choose(issue, [agent], 'detail')}>
                    {m.agent.detail}
                  </Button>
                ) : null}
                {!agent.paneReused && (stale || cannotVerify || (ended && !complete)) ? recheckButton() : null}
                {canRemove ? (
                  <Button size="xs" variant="ghost" disabled={pending}
                    onPress={() => choose(issue, [agent], 'remove')}>{m.agent.remove}</Button>
                ) : null}
              </Row>
            </Box>
          )
        ) : null}
      </Stack>
    )
  }

  return (
    <Stack gap="xs">
      {view.matches?.size ? (
        <Text size="xs" tone="accent" weight="medium">{m.agent.matches(view.matches.size)}</Text>
      ) : null}
      {livePage.items.map(row)}
      {livePage.controls}
      {old.length > 0 ? (
        <Collapsible title={`${m.agent.stale} (${old.length})`}
          open={view.staleView.open} onChange={view.staleView.onChange}>
          {view.staleView.open ? (
            <Stack gap="xs">
              {stalePage.items.map(row)}
              {stalePage.controls}
              {canBatch && choice?.step === 'clean-stale' ? renderRemoval(choice, m, issue) :
                canBatch && !choice ? (
                  <Button size="xs" variant="outline" disabled={pending}
                    onPress={() => choose(issue, old, 'clean-stale')}>{m.agent.clear}</Button>
                ) : null}
              {!completeGroup && !choice ? <Text size="xs" muted>{reason}{m.agent.cleanupPaused}</Text> : null}
            </Stack>
          ) : null}
        </Collapsible>
      ) : null}
      {notice?.issueKey === issue.canonicalKey ? (
        <Row align="center" gap="xs">
          <Box grow minWidth={0}><Text size="xs">{m.agent[notice.result]}</Text></Box>
          {notice.result !== 'located' && notice.result !== 'removed' ? recheckButton() : null}
          <IconButton icon="close" label={m.cancel} size="xs" variant="ghost" onPress={() => set(feedback, null)} />
        </Row>
      ) : null}
    </Stack>
  )
}
