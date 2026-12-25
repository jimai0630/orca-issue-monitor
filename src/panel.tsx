// Orca Issue Monitor sidebar panel (buildless TSX components).
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Collapsible,
  EmptyState,
  env,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Skeleton,
  Stack,
  Switch,
  Text,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import { byHost, hostKey, unknownHost } from './domain/hosts'
import { hostLabel, hostPicker } from './host-view'
import { classifyIssue, GITHUB_FRESH_MS, type IssueStatus } from './domain/issue-status'
import { agentMatchesSearch, agentStatus, isStale, providerName } from './domain/agent-display'
import {
  createRemovalNotice, dismissAgentSelection, reconcileAgentSelection, renderAgentIdentity, renderAgentRows, renderAgentStatus
} from './agent-rows'
import { pageOf, resetPages } from './pagination'
import { projectKey, selectVisibleIssues } from './domain/grouping'
import { getMessages, resolveLocale, type Messages } from './i18n'
import type {
  GitHubDeliveryPhase,
  IssueGroup,
  LanguageSetting,
  MonitorSnapshot,
  NavigateRequest,
  NavigateResult,
  NavigationDestination,
  SourceStatus,
  WorkflowPauseKind,
  WorkflowStage
} from './protocol'

const statusTabs = ['all', 'attention', 'progress', 'merge', 'completed'] as const
type StatusTab = typeof statusTabs[number] | 'start'
const englishTabWidths = { all: '16%', attention: '19%', progress: '23%', merge: '23%', completed: '19%' } as const

const snapshotAtom = atom<MonitorSnapshot | null>(null)
const refreshingAtom = atom<boolean>(false)
const loadErrorAtom = atom<string | null>(null)
const searchAtom = atom<string>('')
const onlyMatchesAtom = atom(false)
const projectFilterAtom = atom('issueMonitor.projectFilter', 'all', { persist: 'plugin' })
const hostFilterAtom = atom<string>('all')
const statusFilterAtom = atom<StatusTab>('all')
const sourceNoticeOpenAtom = atom<boolean>(false)
// Search can reveal a deeply nested session without changing the person's
// normal repository, card, completed or stale-group expansion choices.
const disclosureAtom = atom<Record<string, boolean>>({})
const searchDisclosureAtom = atom<Record<string, boolean>>({})
const languageOverrideAtom = atom<LanguageSetting | null>('issueMonitor.languageOverride', null, {
  persist: 'plugin'
})
const navChoiceAtom = atom<NavigationDestination[] | null>(null)
const navStaleAtom = atom<Extract<NavigateResult, { status: 'stale' }> | null>(null)

function sourceTone(status: SourceStatus): Tone {
  switch (status) {
    case 'ok':
      return 'success'
    case 'partial':
    case 'stale':
      return 'warning'
    case 'unavailable':
      return 'danger'
    case 'disabled':
      return 'neutral'
  }
}

// Disclose concurrent problems together, e.g. omitted hosts and stale CI.
function sourceNotices(snap: MonitorSnapshot, m: Messages) {
  const health = snap.sourceHealth
  const { host, cli, workflowFeed, github } = health
  const notices: Array<{ status: SourceStatus; title: string; body: string }> = []
  if (host === 'unavailable' || host === 'stale') {
    notices.push({ status: host, title: m.degradedHostTitle, body: m.degradedHostBody })
  }
  if (cli === 'unavailable' || cli === 'stale') {
    notices.push({ status: cli, title: m.degradedCliTitle, body: m.degradedCliBody })
  }
  if (
    host === 'partial' || cli === 'partial' ||
    health.hostTruncated || health.cliTruncated || health.omittedHosts.length > 0
  ) {
    const body = [
      health.omittedHosts.length ? m.agent.omitted(health.omittedHosts.length) : '',
      health.hostTruncated || health.cliTruncated ? m.agent.truncated : '',
      m.degradedPartialBody
    ].filter(Boolean).join(' ')
    notices.push({ status: 'partial', title: m.degradedPartialTitle, body })
  }
  for (const h of health.hosts ?? []) {
    if (h.state === 'partial' || h.state === 'unavailable' || (h.state === 'truncated' && h.id !== 'local') ||
        (h.state === 'unknown' && h.observedAt)) {
      const body = [m.host.readOnly, h.agentCoverageMissing ? m.host.missingAgents : '',
        h.unmatchedAgents ? m.host.unmatched(h.unmatchedAgents) : ''].filter(Boolean).join(' · ')
      notices.push({ status: 'partial', title: hostLabel(h.id, health.hosts ?? [], m) + ' · ' + m.host.state[h.state], body })
    }
  }
  if (workflowFeed !== 'disabled' && workflowFeed !== 'ok') {
    notices.push({
      status: workflowFeed,
      title: m.degradedWorkflowTitle,
      body: m.degradedWorkflowBody(health.workflowDegradedReason, health.workflowUnsupportedVersions)
    })
  }
  if (github !== 'disabled' && github !== 'ok') {
    notices.push({
      status: github,
      title: m.degradedGitHubTitle,
      body: health.githubHosts?.length ? m.githubScope : m.degradedGitHubBody(health.githubErrorKind)
    })
  }
  if (cli === 'disabled') {
    notices.push({ status: cli, title: m.degradedCliDisabledTitle, body: m.degradedCliDisabledBody })
  }
  if (!notices.length) {
    notices.push({
      status: 'ok',
      title: m.sourceHealthyTitle,
      body: health.hosts?.some(h => h.state === 'paired') ? m.host.snapshotHint :
        m.sourceHealthyBody(workflowFeed === 'ok', github === 'ok')
    })
  }
  return notices
}

function issueAccent(status: IssueStatus): Tone | undefined {
  switch (status.kind) {
    case 'attention': return 'warning'
    case 'progress': return 'accent'
    case 'merge': return 'success'
    case 'start': case 'completed': case 'unknown': return undefined
  }
}

function setSearch(value: string): void {
  if (value.trim().toLowerCase() !== read(searchAtom).trim().toLowerCase()) {
    resetPages()
    set(searchDisclosureAtom, {})
    dismissAgentSelection()
  }
  if (!value.trim()) set(onlyMatchesAtom, false)
  set(searchAtom, value)
}

function onlyMatchingSessions() {
  return read(onlyMatchesAtom) || /^is:(waiting|stale)$/i.test(read(searchAtom).trim())
}

function disclosure(key: string, initial: boolean) {
  const target = read(searchAtom).trim() ? searchDisclosureAtom : disclosureAtom
  const open = read(target)[key] ?? initial
  const onChange = (next: boolean) => {
    dismissAgentSelection()
    update(target, (values) => ({ ...values, [key]: next }))
  }
  return { open, onChange, toggle: () => onChange(!open) }
}

function workflowStepIndex(stage: WorkflowStage): number {
  switch (stage) {
    case 'analysis':
      return 1
    case 'plan-decision':
      return 2
    case 'development':
      return 3
    case 'review-decision':
    case 'review':
    case 'rework':
      return 4
    case 'finalization':
      return 5
  }
}

function stepperSegmentTone(
  idx: number,
  currentStep: number,
  warn: boolean,
  ready: boolean
): Tone | null {
  if (ready && idx <= currentStep) return 'success'
  if (idx < currentStep) return 'accent'
  if (idx === currentStep) return warn ? 'warning' : 'accent'
  return null
}

function pauseTone(kind: Exclude<WorkflowPauseKind, 'none'>): Tone {
  switch (kind) {
    case 'workflow-blockage':
      return 'danger'
    case 'decision':
    case 'uncertain-handoff':
    case 'agent-prompt':
      return 'warning'
  }
}

function deliveryTone(phase: GitHubDeliveryPhase): Tone {
  switch (phase) {
    case 'released':
    case 'awaiting-merge':
      return 'success'
    case 'checks-failing':
    case 'merged-with-blocker':
      return 'danger'
    case 'waiting-checks':
    case 'ambiguous-pr':
    case 'closed-without-merge':
    case 'unavailable':
      return 'warning'
    case 'draft-pr':
    case 'merged-open-issue':
      return 'accent'
    default:
      return 'neutral'
  }
}

function buildProjectOptions(
  projects: readonly string[],
  m: Messages
): Array<{ value: string; label: string }> {
  const shortCounts = new Map<string, number>()
  for (const full of projects) {
    const short = full.includes('/') ? full.slice(full.lastIndexOf('/') + 1) : full
    shortCounts.set(short, (shortCounts.get(short) ?? 0) + 1)
  }

  return [
    {
      value: 'all',
      label: projects.length > 0 ? m.allProjectsWithCount(projects.length) : m.allProjects
    },
    ...projects.map((full) => {
      const short = full.includes('/') ? full.slice(full.lastIndexOf('/') + 1) : full
      return {
        value: full,
        label: (shortCounts.get(short) ?? 0) === 1 ? short : full
      }
    })
  ]
}

function renderRepositoryGroups(
  issues: readonly IssueGroup[],
  statuses: ReadonlyMap<string, IssueStatus>,
  m: Messages,
  matches: Map<string, Set<string>>,
  removalNotice: ReturnType<typeof createRemovalNotice>
) {
  const section = issues[0]?.completed ? 'completed' : 'active'
  const batch = pageOf(section, issues, 86, m, dismissAgentSelection, issue =>
    4 + Math.min(72, issue.agents.length) + Math.min(16, issue.worktrees.length) + (issue.workflow ? 14 : 0))
  const groups = new Map<string, IssueGroup[]>()
  const totals = new Map<string, number>()
  for (const issue of issues) totals.set(projectKey(issue), (totals.get(projectKey(issue)) ?? 0) + 1)
  for (const issue of batch.items) {
    const group = groups.get(projectKey(issue))
    if (group) group.push(issue)
    else groups.set(projectKey(issue), [issue])
  }

  const cards = Array.from(groups, ([repo, items]) => {
    // The completed section can contain the same repository as the active list.
    const key = items[0].completed ? `completed:${repo}` : repo
    const repoView = disclosure('repo:' + key, true)
    return (
      <Stack key={key} gap="xs">
        <List label={repo}>
          <ListItem key={`repo:${key}`} icon={repoView.open ? 'collapse' : 'expand'} onPress={repoView.toggle}>
            <Row justify="between" align="center" gap="xs">
              <Text size="xs" weight="medium" truncate>{repo}</Text>
              <Text size="xs" muted>{totals.get(repo)}</Text>
            </Row>
          </ListItem>
        </List>
        {repoView.open ? (
          <Stack gap="xs">
            {items.map((issue) => renderIssueCard(issue, statuses.get(issue.canonicalKey)!, matches.get(issue.canonicalKey), m, removalNotice))}
          </Stack>
        ) : null}
      </Stack>
    )
  })
  return <Stack gap="sm">{cards}{batch.controls}</Stack>
}

async function fetchSnapshot(force = false, localeOverride?: string): Promise<void> {
  if (force) dismissAgentSelection()
  set(refreshingAtom, true)
  set(loadErrorAtom, null)
  const effectiveLocale = localeOverride ?? read(languageOverrideAtom) ?? env.locale
  try {
    const next = force
      ? await plugin.request('issues.refresh', {
          reason: 'panel-button',
          locale: effectiveLocale === 'auto' ? env.locale : effectiveLocale
        })
      : await plugin.request('issues.snapshot', {
          force: false,
          locale: effectiveLocale === 'auto' ? env.locale : effectiveLocale
        })
    reconcileAgentSelection(next)
    set(snapshotAtom, next)
  } catch (err) {
    set(loadErrorAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(refreshingAtom, false)
  }
}

async function runNavigate(req: NavigateRequest): Promise<void> {
  set(navStaleAtom, null)
  try {
    const result = await plugin.request('issues.navigate', req)
    if (result.status === 'focused') {
      set(navChoiceAtom, null)
      set(navStaleAtom, null)
      return
    }
    if (result.status === 'choose') {
      set(navChoiceAtom, result.targets)
      return
    }
    set(navChoiceAtom, null)
    set(navStaleAtom, result)
  } catch (err) {
    set(navChoiceAtom, null)
    set(navStaleAtom, {
      status: 'stale',
      reason: 'focus-unavailable',
      message: err instanceof Error ? err.message : String(err),
      fallbackWorkspaceId: req.workspaceId ?? null,
      fallbackWorkspaceName: null
    })
  }
}

function toggleLocale(current: 'en' | 'zh-CN'): void {
  const nextLocale: 'en' | 'zh-CN' = current === 'zh-CN' ? 'en' : 'zh-CN'
  set(languageOverrideAtom, nextLocale)
  void plugin.request('issues.snapshot', { force: false, locale: nextLocale }).catch(() => {
    // Status bar locale sync is best-effort
  })
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('issues.updated', (next) => {
      reconcileAgentSelection(next)
      set(snapshotAtom, next)
      set(loadErrorAtom, null)
    })
  )
  void fetchSnapshot(false)
}

function renderProgress(issue: IssueGroup, status: IssueStatus, m: Messages) {
  const { localReadiness } = issue
  const wf = status.workflowCurrent ? issue.workflow : null
  const github = status.githubCurrent ? issue.github : null
  if (!wf && !github?.primaryPr) return null

  const pr = github?.primaryPr
  const ready = !!wf && localReadiness.state === 'ready'
  const invalid = !!wf && localReadiness.state === 'invalidated'
  const step = wf ? workflowStepIndex(wf.stage) : 0
  const warn = status.kind === 'attention' || invalid
  const stage = wf && [
    m.stageNames[wf.stage],
    m.revisionBadge(wf.revision),
    wf.reviewRounds > 0 ? m.reviewRoundsBadge(wf.reviewRounds) : null
  ].filter(Boolean).join(' · ')
  const prSummary = pr && [
    pr.registeredOnWorktree && !pr.linkedByGitHub && m.prSource.registered,
    `PR #${pr.number}`,
    pr.state !== 'open' && m.prStateNames[pr.state],
    m.ciStateNames[pr.ciState]
  ].filter(Boolean).join(' · ')

  return (
    <Row align="center" gap="xs" wrap>
      {wf ? (
        <Box direction="row" align="center" gap="xs" grow minWidth={0}>
          <Box columns={5} gap="xs" width={64} shrink={false}>
            {[1, 2, 3, 4, 5].map((idx) => {
              const segment = stepperSegmentTone(idx, step, warn, status.kind === 'merge')
              return (
                <Box
                  key={idx}
                  height={4}
                  radius="full"
                  background={segment ?? 'muted'}
                  border={segment ?? true}
                />
              )
            })}
          </Box>
          <Text size="xs" muted>{stage}</Text>
        </Box>
      ) : null}
      {ready || invalid ? (
        <Badge tone={ready ? 'neutral' : 'danger'}>{m.readinessStates[localReadiness.state]}</Badge>
      ) : null}
      {github && pr ? (
        <Badge tone={github.deliveryPhase === 'awaiting-merge' && status.kind !== 'merge'
          ? 'neutral' : deliveryTone(github.deliveryPhase)}>
          {prSummary ?? m.deliveryPhases[github.deliveryPhase]}
        </Badge>
      ) : null}
      {github && github.matchedPrs.length > 1 ? (
        <Text size="xs" muted>{m.multiplePrsSummary(github.matchedPrs.length)}</Text>
      ) : null}
    </Row>
  )
}

function renderHostGroups(issue: IssueGroup, ids: string[], matches: Set<string> | undefined,
  snap: MonitorSnapshot, m: Messages) {
  const hosts = snap.sourceHealth.hosts ?? []
  const groups = ids.flatMap(id => {
    const group = byHost(issue, id)
    if (!group) return []
    const hits = matches && new Set(group.agents.filter(a => matches.has(a.sessionKey)).map(a => a.sessionKey))
    if (onlyMatchingSessions() && !hits?.size) return []
    return [{ id, group, hits }]
  }).sort((a, b) => Number(!!b.hits?.size) - Number(!!a.hits?.size) ||
    Number(b.group.agents.some(x => agentStatus(x) === 'waiting')) -
    Number(a.group.agents.some(x => agentStatus(x) === 'waiting')))
  const page = pageOf('hosts:' + issue.canonicalKey, groups, 3, m, dismissAgentSelection)
  return (
    <Stack gap="xs">
      {page.items.map(({ id, group, hits }) => {
        const host = hosts.find(h => h.id === id)
        const remote = id !== 'local'
        const gh = group.github
        const current = gh && classifyIssue(group, snap.sourceHealth, snap.generatedAt).githubCurrent
        const key = remote ? hostKey(id, issue.canonicalKey) : issue.canonicalKey
        const staleView = disclosure('stale:' + key,
          group.agents.some(a => isStale(a) && hits?.has(a.sessionKey)))
        return (
          <Stack key={key} gap="xs">
            <Separator />
            <Row gap="xs" wrap align="center">
              <Text size="xs" weight="semibold">{hostLabel(id, hosts, m)}</Text>
              <Box grow minWidth={0}>
                <Text size="xs" muted truncate>
                  {group.worktrees.length === 1 ? group.worktrees[0].name :
                    m.compactWorktreeAgentSummary(group.worktrees.length, group.agents.length)}
                </Text>
              </Box>
              {ids.length > 1 && group.worktrees.length === 1 ? (
                <Text size="xs" muted>{m.host.agents(group.agents.length)}</Text>
              ) : null}
              {remote ? <Badge>{m.host.readOnly}</Badge> : null}
            </Row>
            {ids.length > 1 && gh ? (
              <Text size="xs" muted>{current ? m.githubIssue(gh.issueState === 'closed')
                : gh.syncedAt ? m.issueReasons.staleGitHub : m.issueReasons.githubUnavailable}</Text>
            ) : null}
            {current && gh ? gh.matchedPrs.map(pr => (
              <Text key={'pr:' + pr.number} size="xs" muted>
                {[pr.linkedByGitHub && m.prSource.linked, pr.registeredOnWorktree && m.prSource.registered,
                  'PR #' + pr.number, m.prStateNames[pr.state], m.ciStateNames[pr.ciState],
                  pr.mergeGate === 'conflict' && m.issueReasons.conflict,
                  pr.reviewDecision === 'APPROVED' ? m.prSource.approved :
                    pr.reviewDecision === 'CHANGES_REQUESTED' ? m.issueReasons.changes :
                    pr.reviewDecision === 'REVIEW_REQUIRED' ? m.prSource.review :
                    pr.state === 'open' && m.prSource.none].filter(Boolean).join(' · ')}
              </Text>
            )) : null}
            {current && gh ? gh.candidateErrors?.map(failure => (
              <Text key={'error:' + failure.number} size="xs" tone="warning">
                {m.prSource.registered + ' PR #' + failure.number + ' · ' + m.degradedGitHubBody(failure.kind)}
              </Text>
            )) : null}
            {remote || group.stale ? (
              <Row gap="xs" wrap>
                <Text size="xs" muted>{m.host.state[host?.state ?? 'unknown']}</Text>
                {host?.observedAt ? <Text size="xs" muted>{m.host.lastSeen} · <RelativeTime at={host.observedAt} format="short" /></Text> : null}
              </Row>
            ) : null}
            {renderAgentRows(group, snap, m, runNavigate, () => fetchSnapshot(true), {
              matches: hits, onlyMatches: onlyMatchingSessions(), staleView, refreshing: read(refreshingAtom),
              remote: remote ? id : undefined
            })}
          </Stack>
        )
      })}
      {page.controls}
    </Stack>
  )
}

function renderIssueCard(
  issue: IssueGroup, status: IssueStatus, matches: Set<string> | undefined, m: Messages,
  removalNotice: ReturnType<typeof createRemovalNotice>
) {
  const cat = status.kind
  const card = disclosure('card:' + issue.canonicalKey, !!matches?.size || cat === 'attention' ||
    (cat === 'progress' && status.reason !== 'checks'))
  const expanded = card.open
  const staleCount = issue.agents.filter(isStale).length
  const summary = staleCount
    ? m.agent.counts(issue.worktrees.length, issue.agents.length - staleCount, staleCount)
    : m.compactWorktreeAgentSummary(issue.worktrees.length, issue.agents.length)
  const snap = read(snapshotAtom)!
  const hosts = snap.sourceHealth.hosts ?? []
  const hostIds = [...new Set(issue.worktrees.map(w => w.hostId ?? unknownHost))]
  const canJump = issue.worktrees.some(w => w.hostId === 'local' && !w.stale)
  const displayTitle = issue.title?.trim() ?? ''
  const issueLabel = `${projectKey(issue)}#${issue.number}`
  // Orca limits label props to 1 KiB. The title itself remains searchable in full.
  const titleHint = Array.from(`${issueLabel} ${displayTitle}`).slice(0, 245).join('')
  const wf = issue.workflow
  const history = disclosure('history:' + issue.canonicalKey, false)
  const historyPage = expanded && history.open && wf
    ? pageOf('events:' + issue.canonicalKey, [
        ...wf.activeEvents.map(event => ({ kind: 'active' as const, event })),
        ...wf.supersededRuns.map(run => ({ kind: 'run' as const, run })),
        ...wf.supersededEvents.map(event => ({ kind: 'past' as const, event }))
      ], 10, m, dismissAgentSelection)
    : null
  const pause = status.workflowCurrent ? wf?.pause : null
  const github = status.githubCurrent ? issue.github : null
  const linkedNumbers = issue.localReadiness.existingPrNumbers.filter(n =>
    !github?.matchedPrs.some(p => p.number === n) && !github?.candidateErrors?.some(e => e.number === n))
  const delivery = github?.deliveryPhase === 'awaiting-merge' && cat !== 'merge'
    ? 'open-unverified' : github?.deliveryPhase
  const accentBarTone = issueAccent(status)
  const compact = !accentBarTone && !expanded

  const canJumpToPause = canJump && (!pause?.conversationTarget?.workspaceId ||
    issue.worktrees.some(w => w.hostId === 'local' && !w.stale && w.workspaceId === pause.conversationTarget?.workspaceId))
  const jumpToPauseConversation = () => {
    const target = pause?.conversationTarget
    if (target && (target.workspaceId || target.sessionId || target.terminalId)) {
      void runNavigate({
        issueKey: issue.canonicalKey,
        workspaceId: target.workspaceId,
        terminalId: target.terminalId,
        sessionId: target.sessionId
      })
      return
    }
    void runNavigate({ issueKey: issue.canonicalKey })
  }

  const waiting = issue.agents.find(a => agentStatus(a) === 'waiting')
  const reason = cat !== 'completed' && pause?.label || m.issueReasons[status.reason]
  const actor = !pause && waiting && (status.reason === 'prompt' || status.reason === 'blocked')
    ? [waiting.remoteHostId && hostLabel(waiting.remoteHostId, hosts, m), providerName(waiting)].filter(Boolean).join(' · ') : ''
  const dataNotice = cat === 'unknown' && ['disabled', 'staleGitHub', 'staleWorkflow', 'staleLink', 'local'].includes(status.reason)
  const stateBadge = dataNotice ? null : <Badge tone={cat === 'unknown' ? 'warning' : accentBarTone ?? 'neutral'}>{m.issueStates[cat]}</Badge>

  return (
    <Box
      key={issue.canonicalKey}
      direction="row"
      border={cat === 'progress' ? true : accentBarTone ?? true}
      background={cat === 'attention' ? 'warning' : accentBarTone ? 'card' : 'none'}
      radius="md"
      align="stretch"
    >
      {accentBarTone ? (
        <Box
          width={3}
          background={accentBarTone}
          border={accentBarTone}
          shrink={false}
        />
      ) : null}

      <Box grow paddingX="sm" paddingY={compact ? 'xs' : 'sm'} gap="xs" minWidth={0}>
        <Row justify="between" align={compact ? 'center' : 'start'} gap="xs">
          <Box grow minWidth={0}>
            <List label={issueLabel}>
              <ListItem key={`title:${issue.canonicalKey}`} onPress={card.toggle}>
                {/* Text only supports single-line truncation. Keep two lines visible and allow scrolling. */}
                <Box maxHeight={40} scroll="y" minWidth={0}>
                  <Text
                    size="sm"
                    weight="medium"
                  >
                    <Text size="xs" weight="semibold" tone={accentBarTone} muted={!accentBarTone}>
                      {`#${issue.number} `}
                    </Text>
                    {displayTitle}
                  </Text>
                </Box>
              </ListItem>
            </List>
          </Box>
          {canJump ? <Box shrink={false}>
            <IconButton
              icon="open-external"
              size="xs"
              variant="outline"
              tone={accentBarTone ?? 'neutral'}
              label={`${m.jumpAction} ${issueLabel}`}
              tooltip={`${m.jumpAction} · ${titleHint}`}
              onPress={() => runNavigate({ issueKey: issue.canonicalKey })}
            />
          </Box> : null}
        </Row>

          <Row align="center" gap="xs">
            {stateBadge}
            <Box grow minWidth={0}>
              <Text size="xs" muted={cat !== 'attention'} truncate={!expanded}>
                {actor ? actor + ' · ' : ''}{reason}
              </Text>
            </Box>
          </Row>
        {cat !== 'unknown' || expanded ? renderProgress(issue, status, m) : null}

        {expanded && cat !== 'unknown' && issue.github && !status.githubCurrent ? (
          <Text size="xs" muted>{issue.github.syncedAt ? m.issueReasons.staleGitHub :
            issue.github.errorKind === 'not-found' ? m.issueReasons.githubNotFound : m.issueReasons.githubUnavailable}</Text>
        ) : null}
        {expanded && github?.primaryPr && delivery ? (
          <Text size="xs" muted>{`${m.deliveryLabel}: ${m.deliveryPhases[delivery]}`}</Text>
        ) : null}
        {expanded && (github?.syncedAt || (status.workflowCurrent && wf)) ? (
          <Row gap="xs" wrap>
            {github?.syncedAt ? <Text size="xs" muted>{m.githubIssue(github.issueState === 'closed')} · <RelativeTime at={github.syncedAt} format="short" /></Text> : null}
            {status.workflowCurrent && wf ? (
              <Text size="xs" muted>{m.workflowSource} · <RelativeTime at={wf.lastObservedAt} format="short" /></Text>
            ) : null}
          </Row>
        ) : null}
        {github?.deliveryPhase === 'merged-with-blocker' ? (
          <Text size="xs" tone="danger">
            {m.mergedBlockerWarning}
          </Text>
        ) : null}

        {expanded && github && github.ambiguousPrs.length > 0 ? (
          <Text size="xs" tone="warning">
            {m.ambiguousPrHint(github.ambiguousPrs.map((p) => p.number))}
          </Text>
        ) : null}

        {(expanded || cat !== 'unknown') && status.workflowCurrent && issue.localReadiness.state !== 'not-applicable' &&
        issue.localReadiness.unverifiedChecks.length > 0 ? (
          <Text size="xs" tone="warning">
            {m.unverifiedChecksLabel(issue.localReadiness.unverifiedChecks)}
          </Text>
        ) : null}

        {expanded && status.workflowCurrent &&
        issue.localReadiness.state !== 'not-applicable' &&
        issue.localReadiness.reasons.length > 0 ? (
          <Collapsible
            title={`${m.readinessLabel} · ${m.readinessStates[issue.localReadiness.state]}`}
            defaultOpen={false}
          >
            <Stack gap="xs">
              {issue.localReadiness.reasons.map((reason) => (
                <Text key={reason} size="xs" muted>{m.readinessReasons[reason]}</Text>
              ))}
            </Stack>
          </Collapsible>
        ) : null}

        {expanded && linkedNumbers.length > 0 ? (
          <Text size="xs" muted>
            {m.existingPrDistinctNote(linkedNumbers)}
          </Text>
        ) : null}

        {expanded && status.workflowCurrent && wf?.lastMeaningfulUpdate && !pause ? (
          <Text size="xs" muted>
            {wf.lastMeaningfulUpdate}
          </Text>
        ) : null}

        {expanded && pause ? (
          <Callout
            tone={pauseTone(pause.kind)}
            icon={pause.kind === 'workflow-blockage' ? 'error' : 'warning'}
            title={`${m.pauseKindNames[pause.kind]}${pause.label ? ` · ${pause.label}` : ''}`}
          >
            <Stack gap="xs">
              {pause.detail ? <Text size="xs">{pause.detail}</Text> : null}
              {pause.blockers.map((blocker, idx) => (
                <Text key={`${issue.canonicalKey}:blocker:${idx}`} size="xs">
                  {`• ${blocker}`}
                </Text>
              ))}
              <Text size="xs" muted>
                {m.noPanelApprovalHint}
              </Text>
              {canJumpToPause ? <Row gap="xs" wrap>
                <Button
                  size="xs"
                  variant="outline"
                  tone={pauseTone(pause.kind)}
                  icon="open-external"
                  onPress={jumpToPauseConversation}
                >
                  {m.jumpConversationAction}
                </Button>
              </Row> : null}
            </Stack>
          </Callout>
        ) : null}

        <Row justify="between" align="center" gap="xs" wrap>
          <Row align="center" gap="xs" wrap>
            <Button
              size="xs"
              variant="ghost"
              tooltip={wf ? m.stepperTooltip : titleHint}
              icon={expanded ? 'collapse' : 'expand'}
              onPress={card.toggle}
            >
              {summary}
            </Button>
            {hostIds.length > 1 ? <Badge>{m.host.counts(hostIds.length)}</Badge> : null}
            {cat === 'progress' && status.running > 0 ? (
              <Badge tone="accent">{m.runningCount(status.running)}</Badge>
            ) : null}
            {cat === 'attention' && status.running > 0 ? (
              <Badge tone="accent">{m.concurrentWorkHint(status.running)}</Badge>
            ) : null}
            {issue.stale || (!!issue.github?.syncedAt && !status.githubCurrent) || (wf && !status.workflowCurrent) ? (
              <Badge tone="warning">{m.staleBadge}</Badge>
            ) : null}
          </Row>
          <Text size="xs" muted>
            <RelativeTime at={issue.lastObservedAt} format="short" />
          </Text>
        </Row>

        {!expanded && read(hostFilterAtom) === 'all' && (hostIds.length > 1 || (hostIds.length && !hostIds.includes('local'))) ? (
          <Text size="xs" muted truncate>{hostIds.map(id => hostLabel(id, hosts, m)).join(' · ')}</Text>
        ) : null}
        {removalNotice(issue.canonicalKey)}
        {expanded ? renderHostGroups(issue, hostIds, matches, snap, m) : null}

        {expanded && wf && (wf.activeEvents.length > 0 || wf.supersededEvents.length > 0) ? (
          <Collapsible
            title={m.stageHistoryTitle(wf.activeEvents.length, wf.supersededEvents.length)}
            open={history.open} onChange={history.onChange}
          >
            {historyPage ? (
              <Stack gap="xs">
                <Text size="xs" weight="medium">{m.activeRunHeading(wf.activeRunLabel ?? wf.activeRunId)}</Text>
                {historyPage.items.map(item => {
                  if (item.kind === 'run') {
                    const { run } = item
                    return (
                      <Row key={'run:' + run.runId} justify="between" align="center" gap="xs" wrap>
                        <Text size="xs" muted>{m.supersededRunHeading(run.label ?? run.runId, run.supersededByRunId)}</Text>
                        <Badge tone="neutral">{m.supersededBadge}</Badge>
                      </Row>
                    )
                  }
                  const ev = item.event
                  const prefix = item.kind === 'past' ? `[${m.supersededBadge}] ` : ''
                  return (
                    <Row key={ev.eventId} justify="between" align="center" gap="xs" wrap>
                      <Text size="xs" muted={item.kind === 'past'}>
                        {`${prefix}${m.stageNames[ev.stage]} · ${m.revisionBadge(ev.revision)}${ev.summary ? ' — ' + ev.summary : ''}`}
                      </Text>
                      <Text size="xs" muted><RelativeTime at={ev.observedAt} format="short" /></Text>
                    </Row>
                  )
                })}
                {historyPage.controls}
              </Stack>
            ) : null}
          </Collapsible>
        ) : null}
      </Box>
    </Box>
  )
}

export default function IssueMonitorPanel() {
  // Read theme so the panel re-renders cleanly on light/dark theme switches
  void env.theme

  const snap = read(snapshotAtom)
  const refreshing = read(refreshingAtom)
  const loadError = read(loadErrorAtom)
  const search = read(searchAtom)
  const projectFilter = read(projectFilterAtom)
  const statusFilter = read(statusFilterAtom)
  const hostId = read(hostFilterAtom)
  const sourceNoticeOpen = read(sourceNoticeOpenAtom)
  const langOverride = read(languageOverrideAtom)
  const navChoices = read(navChoiceAtom)
  const navStale = read(navStaleAtom)

  const effectiveLanguageSetting: LanguageSetting =
    langOverride ?? snap?.settings.language ?? 'auto'
  const locale = resolveLocale(effectiveLanguageSetting, env.locale)
  const m = getMessages(locale)

  const hosts = [...(snap?.sourceHealth.hosts ?? [])]
  if (hostId !== 'all' && !hosts.some(h => h.id === hostId)) {
    hosts.push({ id: hostId, name: null, state: 'unknown', observedAt: null, worktrees: 0, agents: 0 })
  }
  const selected = hosts.find(h => h.id === hostId)
  const originals = new Map(snap?.issues.map(i => [i.canonicalKey, i]))
  const hostIssues = (snap?.issues ?? []).flatMap(issue => {
    const group = byHost(issue, hostId)
    return group ? [group] : []
  })
  const projects = [...new Set(hostIssues.map(projectKey))].sort()
  const projectOptions = buildProjectOptions(projects, m)
  const safeProjectValue = projectOptions.some((o) => o.value === projectFilter)
    ? projectFilter
    : 'all'

  // A worktree or an Agent can span several issues. Filter by canonical issue,
  // never by the number of rows in a card. Search does not change tab counts.
  const statuses = new Map<string, IssueStatus>()
  const tabCounts = { all: 0, start: 0, attention: 0, progress: 0, merge: 0, completed: 0, unknown: 0 }
  const coverage = { fresh: 0, expired: 0, unavailable: 0 }
  const scoped: IssueGroup[] = []
  if (snap) for (const issue of hostIssues) {
    if (safeProjectValue !== 'all' && projectKey(issue) !== safeProjectValue) continue
    if (statuses.has(issue.canonicalKey)) continue
    // Delivery belongs to the canonical issue. Narrowing the host may hide
    // a blocker or active work, but must not promote the same GitHub issue.
    const original = originals.get(issue.canonicalKey)!
    const evidence = snap.settings.enableGitHubSync ? { ...original, github: issue.github } : issue
    const status = classifyIssue(evidence, snap.sourceHealth, snap.generatedAt)
    if (status.githubCurrent) coverage.fresh++
    else if (issue.github?.syncedAt) coverage.expired++
    else coverage.unavailable++
    statuses.set(issue.canonicalKey, status)
    tabCounts.all++
    tabCounts[status.kind]++
    const completed = status.kind === 'completed'
    scoped.push(issue.completed === completed ? issue : { ...issue, completed })
  }
  const filtered = snap
    ? selectVisibleIssues(scoped, { project: safeProjectValue, search })
    : { active: [], completed: [], matchingSessions: new Map<string, Set<string>>(), totalMatching: 0 }

  const query = search.trim().toLowerCase()
  const onlyMatches = onlyMatchingSessions()
  if (onlyMatches) {
    const hasHits = (i: IssueGroup) => filtered.matchingSessions.has(i.canonicalKey)
    filtered.active = filtered.active.filter(hasHits)
    filtered.completed = filtered.completed.filter(hasHits)
  }
  const outsideProject = safeProjectValue === 'all' && statusFilter === 'all'
  const unassigned = (snap?.unassignedWorkspaces ?? []).flatMap(ws => {
    if (!outsideProject || (hostId !== 'all' && hostId !== (ws.hostId ?? unknownHost))) return []
    if (!query) return [ws]
    const agents = ws.agents.filter(a => agentMatchesSearch(a, undefined, query))
    return agents.length ? [{ ...ws, agents }] : []
  })
  const detached = (snap?.detachedAgents ?? []).filter(a =>
    outsideProject && hostId === 'all' && (!query || agentMatchesSearch(a, undefined, query)))
  const hasOtherHits = query && (unassigned.length || detached.length)
  const unassignedView = disclosure('unassigned', !!query || !!snap?.settings.showUnassignedByDefault)
  const detachedView = disclosure('detached', !!query)
  const unassignedPage = pageOf('unassigned', unassigned, 8, m, dismissAgentSelection)
  const detachedPage = pageOf('detached', detached, 12, m, dismissAgentSelection)
  const destinations = pageOf('destinations', navChoices ?? [], 12, m, dismissAgentSelection)
  const completedView = disclosure('completed',
    (filtered.active.length === 0 && filtered.completed.length > 0) ||
    filtered.completed.some((issue) => filtered.matchingSessions.has(issue.canonicalKey)))

  const priority = { attention: 0, merge: 1, progress: 2, start: 3, unknown: 4, completed: 5 }
  const kind = (issue: IssueGroup) => statuses.get(issue.canonicalKey)!.kind
  const visibleActive = statusFilter === 'all'
    ? filtered.active.sort((a, b) => priority[kind(a)] - priority[kind(b)])
    : filtered.active.filter(i => kind(i) === statusFilter)

  const removalNotice = hostId === 'all' || hostId === 'local'
    ? createRemovalNotice(m, read(refreshingAtom)) : () => null
  const groups = (issues: IssueGroup[]) => snap && !snap.loading && issues.length
    ? renderRepositoryGroups(issues, statuses, m, filtered.matchingSessions, removalNotice) : null
  const completedOnly = statusFilter === 'completed'
  const showCompletedSection = statusFilter === 'all' && filtered.completed.length > 0
  const completedGroups = completedOnly || (showCompletedSection && completedView.open)
    ? groups(filtered.completed) : null
  const activeGroups = groups(visibleActive)
  const notices = snap ? sourceNotices(snap, m) : []
  const overallStatus = notices[0]?.status ?? 'ok'
  const isSourceDegraded = overallStatus !== 'ok'
  const sourcePillLabel = snap
    ? isSourceDegraded
      ? m.sourceStatusNames[overallStatus]
      : hosts.some(h => h.state === 'paired') ? m.host.snapshot : m.sourceModePill(
          snap.sourceHealth.workflowFeed === 'ok',
          snap.sourceHealth.github === 'ok'
        )
    : ''

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Row align="center" gap="xs" wrap>
          <Heading level={2}>{m.panelTitle}</Heading>
          {snap ? (
            <Box background={sourceTone(overallStatus)} radius="full" border={sourceTone(overallStatus)}>
              <Button
                size="xs"
                variant="ghost"
                tone={sourceTone(overallStatus)}
                icon={sourceNoticeOpen ? 'collapse' : isSourceDegraded ? 'warning' : 'check'}
                tooltip={m.sourceStatusTooltip}
                onPress={() => set(sourceNoticeOpenAtom, !sourceNoticeOpen)}
              >
                {sourcePillLabel}
              </Button>
            </Box>
          ) : null}
        </Row>
        <Row gap="xs" align="center">
          <Button size="xs" variant="ghost" onPress={() => toggleLocale(locale)}>
            {m.languageToggleLabel}
          </Button>
          <IconButton
            icon="refresh"
            size="xs"
            variant="ghost"
            label={refreshing ? m.refreshing : m.refresh}
            tooltip={m.refresh}
            disabled={refreshing}
            onPress={() => void fetchSnapshot(true)}
          />
        </Row>
      </Row>

      {loadError ? (
        <Callout tone="danger" icon="error" title={m.degradedHostTitle}>
          <Text size="xs">{loadError}</Text>
        </Callout>
      ) : null}

      {sourceNoticeOpen && notices.map(({ status, title, body }) => (
        <Callout
          key={title}
          tone={sourceTone(status)}
          icon={status === 'unavailable' ? 'error' : status === 'ok' ? 'info' : 'warning'}
          title={title}
        >
          <Text size="xs">{body}</Text>
        </Callout>
      ))}

      {sourceNoticeOpen && snap ? (
        <Stack gap="xs">
          {snap.sourceHealth.github === 'ok' || snap.sourceHealth.github === 'disabled' || !snap.sourceHealth.githubHosts?.length
            ? <Text size="xs" muted>{m.githubScope}</Text> : null}
          {snap.sourceHealth.githubHosts?.map(source => {
            const records = snap.issues.flatMap(i => i.githubSources?.filter(s => s.hostId === source.hostId) ?? [])
            const expired = records.filter(s => s.status.syncedAt && (s.status.stale ||
              snap.generatedAt - s.status.syncedAt >= GITHUB_FRESH_MS)).length
            const unavailable = records.filter(s => !s.status.syncedAt).length
            return (
              <Stack key={source.hostId} gap="xs">
                <Text size="xs">{hostLabel(source.hostId, hosts, m)} · {m.githubCoverage(
                  records.length - expired - unavailable, records.length, unavailable, expired)}</Text>
                {source.errorKind ? <Text size="xs" muted>{m.degradedGitHubBody(source.errorKind)}</Text> : null}
              </Stack>
            )
          })}
          <Button size="xs" variant="outline" disabled={refreshing}
            onPress={async () => {
              set(refreshingAtom, true)
              set(loadErrorAtom, null)
              try {
                const saved = await plugin.request('issues.githubSync', {
                  enabled: !snap.settings.enableGitHubSync, scope: 'all-monitored-issues'
                })
                if (!saved) set(loadErrorAtom, m.githubSettingError)
              } catch {
                set(loadErrorAtom, m.githubSettingError)
              } finally {
                set(refreshingAtom, false)
              }
            }}>
            {m.githubToggle(snap.settings.enableGitHubSync)}
          </Button>
        </Stack>
      ) : null}

      {navChoices && navChoices.length > 0 ? (
        <Card title={m.chooseDestinationTitle} description={m.chooseDestinationBody}>
          <Stack gap="xs">
            <List label={m.chooseDestinationTitle}>
              {destinations.items.map((dest) => (
                <ListItem
                  key={`${dest.workspaceId}:${dest.terminalId ?? 'ws'}:${dest.sessionId ?? 'none'}`}
                  title={dest.label}
                  description={
                    dest.activityState
                      ? `${m.activityNames[dest.activityState]}${dest.branch ? ` · ${dest.branch}` : ''}`
                      : dest.branch ?? undefined
                  }
                  icon={dest.kind === 'terminal' ? 'terminal' : 'branch'}
                  onPress={() =>
                    void runNavigate({
                      workspaceId: dest.workspaceId,
                      terminalId: dest.terminalId,
                      sessionId: dest.sessionId,
                      preferWorkspaceOnly: dest.kind === 'workspace'
                    })
                  }
                />
              ))}
            </List>
            {destinations.controls}
            <Button size="xs" variant="ghost" onPress={() => set(navChoiceAtom, null)}>
              {m.cancel}
            </Button>
          </Stack>
        </Card>
      ) : null}

      {navStale ? (
        <Callout tone="warning" icon="warning" title={m.navigationStaleTitle}>
          <Stack gap="xs">
            <Text size="xs">{m.navigationReasons[navStale.reason]}</Text>
            <Row gap="xs" wrap>
              {navStale.fallbackWorkspaceId ? (
                <Button
                  size="xs"
                  variant="outline"
                  onPress={() =>
                    void runNavigate({
                      workspaceId: navStale.fallbackWorkspaceId,
                      preferWorkspaceOnly: true
                    })
                  }
                >
                  {m.openWorkspaceAction}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                onPress={() => {
                  set(navStaleAtom, null)
                  void fetchSnapshot(true)
                }}
              >
                {m.refresh}
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      <Box direction="row" gap="xs" align="center">
        <Box grow minWidth={0}>
          <Input
            type="search"
            label={m.searchLabel}
            labelHidden
            placeholder={m.searchPlaceholder}
            value={search}
            onChange={setSearch}
          />
        </Box>
        <Box width="46%" maxWidth={166} shrink={false}>
          <Select
            label={m.projectFilterLabel}
            labelHidden
            value={safeProjectValue}
            options={projectOptions}
            onChange={(value) => {
              dismissAgentSelection()
              resetPages()
              set(projectFilterAtom, value)
            }}
          />
        </Box>
      </Box>

      {snap && hosts.length ? hostPicker(hosts, selected, id => {
        dismissAgentSelection()
        resetPages()
        set(navChoiceAtom, null)
        set(navStaleAtom, null)
        set(hostFilterAtom, id)
      }, m) : null}

      {snap ? (
        <Box direction="row" gap="none" border background="muted" radius="md">
          {statusTabs.map((tab) => {
            const selected = statusFilter === tab
            const count = tabCounts[tab]
            const tone = tab === 'attention' ? 'warning' : tab === 'progress' ? 'accent' :
              tab === 'merge' ? 'success' : 'neutral'
            return (
              <Box key={tab} width={locale === 'zh-CN' ? '20%' : englishTabWidths[tab]} minWidth={0}>
                <List label={m.statusFilterTooltips[tab]}>
                  <ListItem
                    key={`filter:${tab}`}
                    current={selected}
                    onPress={() => {
                      dismissAgentSelection()
                      resetPages()
                      set(statusFilterAtom, tab)
                    }}
                  >
                    <Stack align="center" gap="none">
                      <Text size="xs" weight={selected ? 'semibold' : 'regular'} muted={!selected} truncate>
                        {m.statusFilterLabels[tab]}
                      </Text>
                      <Box
                        radius="sm"
                        background={count > 0 && tone !== 'neutral' ? tone : 'muted'}
                        paddingX="xs"
                        shrink={false}
                      >
                        <Text size="xs" tone={count > 0 ? tone : 'neutral'}>{count}</Text>
                      </Box>
                    </Stack>
                  </ListItem>
                </List>
              </Box>
            )
          })}
        </Box>
      ) : null}

      {snap && !snap.loading && (tabCounts.start > 0 || statusFilter === 'start') ? (
        <List label={m.statusFilterTooltips.start}>
          <ListItem
            key="filter:start"
            current={statusFilter === 'start'}
            onPress={() => {
              dismissAgentSelection()
              resetPages()
              set(statusFilterAtom, statusFilter === 'start' ? 'all' : 'start')
            }}
          >
            <Text size="xs" weight={statusFilter === 'start' ? 'semibold' : 'regular'}>
              {m.statusFilterLabels.start + ' ' + tabCounts.start}
            </Text>
          </ListItem>
        </List>
      ) : null}
      {snap?.settings.enableGitHubSync && !snap.loading && tabCounts.all > 0 ? (
        <Text size="xs" muted>{m.githubCoverage(coverage.fresh, tabCounts.all, coverage.unavailable, coverage.expired)}</Text>
      ) : null}
      {snap && !snap.loading && tabCounts.unknown > 0 ? (
        <Text size="xs" muted>{m.unknownCount(tabCounts.unknown)}</Text>
      ) : null}

      {query && !/^is:(waiting|stale)$/.test(query) &&
        (filtered.matchingSessions.size > 0 || read(onlyMatchesAtom)) ? (
        <Switch label={m.agent.onlyMatches} checked={read(onlyMatchesAtom)}
          onChange={(value) => {
            dismissAgentSelection()
            resetPages()
            set(onlyMatchesAtom, value)
          }} />
      ) : null}

      {removalNotice()}
      {snap && !snap.loading && showCompletedSection ? (
        <Collapsible
          title={m.completedSectionTitle(filtered.completed.length)}
          open={completedView.open}
          onChange={completedView.onChange}
        >
          {completedView.open ? (
            <Stack gap="xs">
              {completedGroups}
              <Separator />
            </Stack>
          ) : null}
        </Collapsible>
      ) : null}

      {!snap || snap.loading ? (
        <Stack gap="xs">
          <Text size="sm" muted>
            {m.loadingTitle}
          </Text>
          <Text size="xs" muted>
            {m.loadingBody}
          </Text>
          <Skeleton shape="block" lines={3} label={m.loadingTitle} />
        </Stack>
      ) : selected && !hostIssues.length && selected.state !== 'local' && selected.state !== 'visible' ? (
        <Text size="xs" muted>{selected.state === 'omitted' ? m.host.missing : m.host.noCoverage}</Text>
      ) : completedOnly ? (
        completedGroups ?? (
          <Text size="xs" muted>
            {snap.issues.some((issue) => issue.completed)
              ? m.completedNoMatches
              : snap.settings.enableGitHubSync ? m.completedEmpty : m.completedSyncOff}
          </Text>
        )
      ) : hasOtherHits && !visibleActive.length ? null : snap.issues.length === 0 ? (
        <EmptyState icon="bug" title={m.emptyTitle} description={m.emptyBody} />
      ) : visibleActive.length === 0 &&
        (statusFilter !== 'all' || filtered.completed.length === 0) ? (
        <EmptyState
          icon="search"
          title={m.noMatchesTitle}
          description={statusFilter !== 'all' ? m.noMatchingTabBody : m.noMatchesBody}
        >
          <Button
            size="xs"
            variant="outline"
            onPress={() => {
              setSearch('')
              set(projectFilterAtom, 'all')
              set(hostFilterAtom, 'all')
              set(statusFilterAtom, 'all')
            }}
          >
            {m.clearFilters}
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="sm">
          {activeGroups}
        </Stack>
      )}

      {snap && unassigned.length > 0 ? (
        <Collapsible
          title={m.unassignedSectionTitle(unassigned.length)}
          description={m.unassignedSectionDesc}
          open={unassignedView.open} onChange={unassignedView.onChange}
        >
          <Stack gap="xs">
            {unassignedView.open ? unassignedPage.items.map((ws) => {
              const key = hostKey(ws.hostId, ws.workspaceId)
              const hits = pageOf('unassigned:' + key, ws.agents, 6, m, dismissAgentSelection)
              const topAgent = ws.agents[0]
              const showAgents = query || (ws.hostId && ws.hostId !== 'local' && ws.agents.length > 0)
              return (
                <Card key={key}>
                  <Stack gap="xs">
                    <Row justify="between" align="center" gap="xs" wrap>
                      <Text size="sm" weight="medium" truncate>
                        {hostLabel(ws.hostId ?? unknownHost, hosts, m)} · {ws.name}
                      </Text>
                      <Badge tone={ws.reason === 'ambiguous' ? 'warning' : 'neutral'}>
                        {ws.reason === 'ambiguous'
                          ? m.unassignedReasonAmbiguous
                          : m.unassignedReasonUnlinked}
                      </Badge>
                    </Row>
                    <Row gap="xs" align="center" justify="between" wrap>
                      <Text size="xs" muted truncate>
                        {ws.branch ?? (ws.hostId && ws.hostId !== 'local' ? m.host.agents(ws.agents.length) : ws.path)}
                        {topAgent ? ` · ${m.agent.states[agentStatus(topAgent)]}` : ''}
                      </Text>
                      {ws.hostId === 'local' && !ws.stale ? <Button
                        size="xs"
                        variant="ghost"
                        onPress={() =>
                          void runNavigate({
                            workspaceId: ws.workspaceId,
                            preferWorkspaceOnly: true
                          })
                        }
                      >
                        {m.openWorkspaceAction}
                      </Button> : <Text muted size="xs">{m.host.readOnly}</Text>}
                    </Row>
                    {showAgents ? (
                      <List label={query ? m.agent.matches(ws.agents.length) : m.host.agents(ws.agents.length)}>
                        {hits.items.map(a => {
                          const { icon, label } = renderAgentIdentity(a, m, snap)
                          return (
                            <ListItem key={a.sessionKey} icon={icon}>
                              <Row justify="between" align="center" gap="xs">
                                {label}
                                {renderAgentStatus(a, m)}
                              </Row>
                            </ListItem>
                          )
                        })}
                      </List>
                    ) : null}
                    {showAgents ? hits.controls : null}
                  </Stack>
                </Card>
              )
            }) : null}
            {unassignedView.open ? unassignedPage.controls : null}
          </Stack>
        </Collapsible>
      ) : null}

      {snap && detached.length > 0 ? (
        <Collapsible
          title={m.detachedSectionTitle(detached.length)}
          description={m.detachedSectionDesc}
          open={detachedView.open} onChange={detachedView.onChange}
        >
          <List label={m.detachedSectionTitle(detached.length)}>
            {detachedView.open ? detachedPage.items.map((agent) => {
              const { icon, label } = renderAgentIdentity(agent, m, snap)
              return (
                <ListItem key={agent.sessionKey} icon={icon}>
                  <Row justify="between" align="center" gap="xs" wrap>
                    {label}
                    {renderAgentStatus(agent, m)}
                  </Row>
                </ListItem>
              )
            }) : null}
          </List>
          {detachedView.open ? detachedPage.controls : null}
        </Collapsible>
      ) : null}
    </Stack>
  )
}
