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
import { agentMatchesSearch, isStale } from './domain/agent-display'
import { dismissAgentMenu, reconcileAgentMenu, renderAgentIdentity, renderAgentRows } from './agent-rows'
import { pageOf, resetPages } from './pagination'
import { selectVisibleIssues } from './domain/grouping'
import { getMessages, resolveLocale, type Messages } from './i18n'
import type {
  ActivityState,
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

type StatusTab = 'all' | 'attention' | 'working' | 'idle'
const statusTabs: StatusTab[] = ['all', 'attention', 'working', 'idle']

const snapshotAtom = atom<MonitorSnapshot | null>(null)
const refreshingAtom = atom<boolean>(false)
const loadErrorAtom = atom<string | null>(null)
const searchAtom = atom<string>('')
const onlyMatchesAtom = atom(false)
const projectFilterAtom = atom('issueMonitor.projectFilter', 'all', { persist: 'plugin' })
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

function activityTone(state: ActivityState): Tone {
  switch (state) {
    case 'blocked':
      return 'danger'
    case 'waiting':
      return 'warning'
    case 'working':
      return 'accent'
    case 'unknown':
      return 'warning'
    case 'idle':
      return 'neutral'
  }
}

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
      body: m.degradedGitHubBody(health.githubErrorKind)
    })
  }
  if (cli === 'disabled') {
    notices.push({ status: cli, title: m.degradedCliDisabledTitle, body: m.degradedCliDisabledBody })
  }
  if (!notices.length) {
    notices.push({
      status: 'ok',
      title: m.sourceHealthyTitle,
      body: m.sourceHealthyBody(workflowFeed === 'ok', github === 'ok')
    })
  }
  return notices
}

function issueCategory(issue: IssueGroup): Exclude<StatusTab, 'all'> {
  if (issue.needsAttention) return 'attention'
  if (issue.primaryActivity === 'working' || issue.counts.working > 0) return 'working'
  return 'idle'
}

// Only local evidence makes a candidate ready. Remote delivery has its own badge.
function issueAccent(issue: IssueGroup): Tone | undefined {
  switch (issueCategory(issue)) {
    case 'attention': return 'warning'
    case 'working': return 'accent'
    case 'idle': return issue.localReadiness.state === 'ready' ? 'success' : undefined
  }
}

function setSearch(value: string): void {
  if (value.trim().toLowerCase() !== read(searchAtom).trim().toLowerCase()) {
    resetPages()
    set(searchDisclosureAtom, {})
    dismissAgentMenu()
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
    dismissAgentMenu()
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
  m: Messages,
  matches: Map<string, Set<string>>
) {
  const section = issues[0]?.completed ? 'completed' : 'active'
  const batch = pageOf(section, issues, 86, m, dismissAgentMenu, issue =>
    3 + Math.min(24, issue.agents.length) + (issue.workflow ? 14 : 0))
  const groups = new Map<string, IssueGroup[]>()
  const totals = new Map<string, number>()
  for (const issue of issues) totals.set(issue.repoFullName, (totals.get(issue.repoFullName) ?? 0) + 1)
  for (const issue of batch.items) {
    const group = groups.get(issue.repoFullName)
    if (group) group.push(issue)
    else groups.set(issue.repoFullName, [issue])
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
            {items.map((issue) => renderIssueCard(issue, matches.get(issue.canonicalKey), m))}
          </Stack>
        ) : null}
      </Stack>
    )
  })
  return <Stack gap="sm">{cards}{batch.controls}</Stack>
}

async function fetchSnapshot(force = false, localeOverride?: string): Promise<void> {
  if (force) dismissAgentMenu()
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
    reconcileAgentMenu(next)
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
      reconcileAgentMenu(next)
      set(snapshotAtom, next)
      set(loadErrorAtom, null)
    })
  )
  void fetchSnapshot(false)
}

function renderProgress(issue: IssueGroup, m: Messages) {
  const { workflow: wf, github, localReadiness } = issue
  if (!wf && !github) return null

  const pr = github?.primaryPr
  const ready = localReadiness.state === 'ready'
  const invalid = localReadiness.state === 'invalidated'
  const step = wf ? workflowStepIndex(wf.stage) : 0
  const warn = issue.needsAttention || invalid
  const stage = wf && [
    m.stageNames[wf.stage],
    m.revisionBadge(wf.revision),
    wf.reviewRounds > 0 ? m.reviewRoundsBadge(wf.reviewRounds) : null
  ].filter(Boolean).join(' · ')
  const prSummary = pr && [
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
              const segment = stepperSegmentTone(idx, step, warn, ready)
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
      {wf?.pause ? (
        <Badge tone={pauseTone(wf.pause.kind)}>{m.pauseKindNames[wf.pause.kind]}</Badge>
      ) : null}
      {ready || invalid ? (
        <Badge tone={ready ? 'success' : 'danger'}>{m.readinessStates[localReadiness.state]}</Badge>
      ) : null}
      {github ? (
        <Badge tone={github.stale ? 'warning' : deliveryTone(github.deliveryPhase)}>
          {prSummary ?? m.deliveryPhases[github.deliveryPhase]}
        </Badge>
      ) : null}
      {github && github.matchedPrs.length > 1 ? (
        <Text size="xs" muted>{m.multiplePrsSummary(github.matchedPrs.length)}</Text>
      ) : null}
    </Row>
  )
}

function renderIssueCard(issue: IssueGroup, matches: Set<string> | undefined, m: Messages) {
  const card = disclosure('card:' + issue.canonicalKey, !!matches?.size || issueCategory(issue) !== 'idle')
  const expanded = card.open
  const staleView = disclosure('stale:' + issue.canonicalKey,
    issue.agents.some((agent) => isStale(agent) && matches?.has(agent.sessionKey)))
  const staleCount = issue.agents.filter(isStale).length
  const summary = staleCount
    ? m.agent.counts(issue.worktrees.length, issue.agents.length - staleCount, staleCount)
    : m.compactWorktreeAgentSummary(issue.worktrees.length, issue.agents.length)
  const snap = read(snapshotAtom)!
  const displayTitle = issue.title?.trim() ?? ''
  const issueLabel = `${issue.repoFullName}#${issue.number}`
  // Orca limits label props to 1 KiB. The title itself remains searchable in full.
  const titleHint = Array.from(`${issueLabel} ${displayTitle}`).slice(0, 245).join('')
  const wf = issue.workflow
  const history = disclosure('history:' + issue.canonicalKey, false)
  const historyPage = expanded && history.open && wf
    ? pageOf('events:' + issue.canonicalKey, [
        ...wf.activeEvents.map(event => ({ kind: 'active' as const, event })),
        ...wf.supersededRuns.map(run => ({ kind: 'run' as const, run })),
        ...wf.supersededEvents.map(event => ({ kind: 'past' as const, event }))
      ], 10, m, dismissAgentMenu)
    : null
  const pause = wf?.pause ?? null
  const cat = issueCategory(issue)
  const accentBarTone = issueAccent(issue)
  const compact = !accentBarTone && !expanded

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

  const showExplicitAttentionAction =
    !pause &&
    (issue.nextAction === 'jump-blocked' ||
      issue.nextAction === 'jump-waiting' ||
      (issue.nextAction === 'inspect-unknown' && issue.agents.some(
        (agent) => !isStale(agent) && agent.activityState === 'unknown'
      )))

  return (
    <Box
      key={issue.canonicalKey}
      direction="row"
      border={cat === 'working' ? true : accentBarTone ?? true}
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
                    weight={compact ? 'regular' : 'medium'}
                    muted={compact}
                    truncate={compact}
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
          <Box shrink={false}>
            <IconButton
              icon="open-external"
              size="xs"
              variant="outline"
              tone={accentBarTone ?? 'neutral'}
              label={`${m.jumpAction} ${issueLabel}`}
              tooltip={`${m.jumpAction} · ${titleHint}`}
              onPress={() => runNavigate({ issueKey: issue.canonicalKey })}
            />
          </Box>
        </Row>

        {renderProgress(issue, m)}

        {expanded && issue.github?.primaryPr ? (
          <Text size="xs" muted>{`${m.deliveryLabel}: ${m.deliveryPhases[issue.github.deliveryPhase]}`}</Text>
        ) : null}

        {issue.github?.deliveryPhase === 'merged-with-blocker' ? (
          <Text size="xs" tone="danger">
            {m.mergedBlockerWarning}
          </Text>
        ) : null}

        {issue.github && issue.github.ambiguousPrs.length > 0 ? (
          <Text size="xs" tone="warning">
            {m.ambiguousPrHint(issue.github.ambiguousPrs.map((p) => p.number))}
          </Text>
        ) : null}

        {issue.localReadiness.state !== 'not-applicable' &&
        issue.localReadiness.unverifiedChecks.length > 0 ? (
          <Text size="xs" tone="warning">
            {m.unverifiedChecksLabel(issue.localReadiness.unverifiedChecks)}
          </Text>
        ) : null}

        {expanded &&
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

        {expanded && !issue.github?.primaryPr && issue.localReadiness.existingPrNumbers.length > 0 ? (
          <Text size="xs" muted>
            {m.existingPrDistinctNote(issue.localReadiness.existingPrNumbers)}
          </Text>
        ) : null}

        {expanded && wf?.lastMeaningfulUpdate && !pause ? (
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
              <Row gap="xs" wrap>
                <Button
                  size="xs"
                  variant="outline"
                  tone={pauseTone(pause.kind)}
                  icon="open-external"
                  onPress={jumpToPauseConversation}
                >
                  {m.jumpConversationAction}
                </Button>
              </Row>
            </Stack>
          </Callout>
        ) : null}

        {expanded && showExplicitAttentionAction ? (
          <Row gap="xs" align="center" wrap>
            <Badge tone={activityTone(issue.primaryActivity)}>
              {m.activityNames[issue.primaryActivity]}
            </Badge>
            <Text size="xs" muted>
              {m.nextActions[issue.nextAction]}
            </Text>
          </Row>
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
            {cat === 'working' ? (
              <Badge tone="accent">{m.runningCount(issue.counts.working)}</Badge>
            ) : null}
            {!wf && !issue.github && cat === 'attention' && !expanded ? (
              <Badge tone={activityTone(issue.primaryActivity)}>
                {m.activityNames[issue.primaryActivity]}
              </Badge>
            ) : null}
            {issue.hasConcurrentWork ? (
              <Badge tone="accent">{m.concurrentWorkHint(issue.counts.working)}</Badge>
            ) : null}
            {issue.stale || issue.github?.stale || wf?.stale ? (
              <Badge tone="warning">{m.staleBadge}</Badge>
            ) : null}
          </Row>
          <Text size="xs" muted>
            <RelativeTime at={issue.lastObservedAt} format="short" />
          </Text>
        </Row>

        {expanded ? (
          <Stack gap="xs">
            {issue.agents.length > 0 ? <Separator /> : null}
            {renderAgentRows(issue, snap, m, runNavigate, () => fetchSnapshot(true), {
              matches, onlyMatches: onlyMatchingSessions(), staleView, refreshing: read(refreshingAtom)
            })}
          </Stack>
        ) : null}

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
  const sourceNoticeOpen = read(sourceNoticeOpenAtom)
  const langOverride = read(languageOverrideAtom)
  const navChoices = read(navChoiceAtom)
  const navStale = read(navStaleAtom)

  const effectiveLanguageSetting: LanguageSetting =
    langOverride ?? snap?.settings.language ?? 'auto'
  const locale = resolveLocale(effectiveLanguageSetting, env.locale)
  const m = getMessages(locale)

  const projectOptions = buildProjectOptions(snap?.projects ?? [], m)
  const safeProjectValue = projectOptions.some((o) => o.value === projectFilter)
    ? projectFilter
    : 'all'

  const filtered = snap
    ? selectVisibleIssues(snap.issues, { project: safeProjectValue, search })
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
    if (!query) return [ws]
    if (!outsideProject) return []
    const agents = ws.agents.filter(a => agentMatchesSearch(a, undefined, query))
    return agents.length ? [{ ...ws, agents }] : []
  })
  const detached = (snap?.detachedAgents ?? []).filter(a =>
    !query || (outsideProject && agentMatchesSearch(a, undefined, query)))
  const hasOtherHits = query && (unassigned.length || detached.length)
  const unassignedView = disclosure('unassigned', !!query || !!snap?.settings.showUnassignedByDefault)
  const detachedView = disclosure('detached', !!query)
  const unassignedPage = pageOf('unassigned', unassigned, 8, m, dismissAgentMenu)
  const detachedPage = pageOf('detached', detached, 12, m, dismissAgentMenu)
  const destinations = pageOf('destinations', navChoices ?? [], 12, m, dismissAgentMenu)
  const completedView = disclosure('completed',
    (filtered.active.length === 0 && filtered.completed.length > 0) ||
    filtered.completed.some((issue) => filtered.matchingSessions.has(issue.canonicalKey)))

  // Counts describe the selected project and stay stable while the user types.
  const tabCounts = { all: 0, attention: 0, working: 0, idle: 0 }
  for (const issue of snap?.issues ?? []) {
    if (issue.completed || (safeProjectValue !== 'all' && issue.repoFullName !== safeProjectValue)) {
      continue
    }
    tabCounts.all++
    tabCounts[issueCategory(issue)]++
  }

  const visibleActive =
    statusFilter === 'all'
      ? filtered.active
      : filtered.active.filter((i) => issueCategory(i) === statusFilter)

  const notices = snap ? sourceNotices(snap, m) : []
  const overallStatus = notices[0]?.status ?? 'ok'
  const isSourceDegraded = overallStatus !== 'ok'
  const sourcePillLabel = snap
    ? isSourceDegraded
      ? m.sourceStatusNames[overallStatus]
      : m.sourceModePill(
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
              dismissAgentMenu()
              resetPages()
              set(projectFilterAtom, value)
            }}
          />
        </Box>
      </Box>

      {snap ? (
        <Box direction="row" gap="none" border background="muted" radius="md">
          {statusTabs.map((tab) => {
            const selected = statusFilter === tab
            const count = tabCounts[tab]
            const tone = tab === 'attention' ? 'warning' : tab === 'working' ? 'accent' : 'neutral'
            return (
              <Box key={tab} width={tab === 'all' || tab === 'idle' ? '23%' : '27%'} minWidth={0}>
                <List label={m.statusFilterTooltips[tab]}>
                  <ListItem
                    key={`filter:${tab}`}
                    current={selected}
                    onPress={() => {
                      dismissAgentMenu()
                      resetPages()
                      set(statusFilterAtom, tab)
                    }}
                  >
                    <Row justify="center" align="center" gap="xs">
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
                    </Row>
                  </ListItem>
                </List>
              </Box>
            )
          })}
        </Box>
      ) : null}

      {query && !/^is:(waiting|stale)$/.test(query) &&
        (filtered.matchingSessions.size > 0 || read(onlyMatchesAtom)) ? (
        <Switch label={m.agent.onlyMatches} checked={read(onlyMatchesAtom)}
          onChange={(value) => {
            dismissAgentMenu()
            resetPages()
            set(onlyMatchesAtom, value)
          }} />
      ) : null}

      {snap && !snap.loading ? (
        <Collapsible
          title={m.completedSectionTitle(filtered.completed.length)}
          open={completedView.open}
          onChange={completedView.onChange}
        >
          {completedView.open ? (
            <Stack gap="xs">
              {filtered.completed.length > 0 ? (
                renderRepositoryGroups(filtered.completed, m, filtered.matchingSessions)
              ) : (
                <Text size="xs" muted>
                  {snap.issues.some((issue) => issue.completed)
                    ? m.completedNoMatches
                    : snap.settings.enableGitHubSync ? m.completedEmpty : m.completedSyncOff}
                </Text>
              )}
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
              set(statusFilterAtom, 'all')
            }}
          >
            {m.clearFilters}
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="sm">
          {renderRepositoryGroups(visibleActive, m, filtered.matchingSessions)}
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
              const hits = pageOf('unassigned:' + ws.workspaceId, ws.agents, 6, m, dismissAgentMenu)
              const topAgent = ws.agents[0]
              return (
                <Card key={ws.workspaceId}>
                  <Stack gap="xs">
                    <Row justify="between" align="center" gap="xs" wrap>
                      <Text size="sm" weight="medium" truncate>
                        {ws.name}
                      </Text>
                      <Badge tone={ws.reason === 'ambiguous' ? 'warning' : 'neutral'}>
                        {ws.reason === 'ambiguous'
                          ? m.unassignedReasonAmbiguous
                          : m.unassignedReasonUnlinked}
                      </Badge>
                    </Row>
                    <Row gap="xs" align="center" justify="between" wrap>
                      <Text size="xs" muted truncate>
                        {ws.branch ?? ws.path}
                        {topAgent ? ` · ${m.activityNames[topAgent.activityState]}` : ''}
                      </Text>
                      <Button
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
                      </Button>
                    </Row>
                    {query ? (
                      <List label={m.agent.matches(ws.agents.length)}>
                        {hits.items.map(a => {
                          const { icon, label } = renderAgentIdentity(a, m, snap)
                          return <ListItem key={a.sessionKey} icon={icon}>{label}</ListItem>
                        })}
                      </List>
                    ) : null}
                    {query ? hits.controls : null}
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
                    <Badge tone={activityTone(agent.activityState)}>
                      {m.activityNames[agent.activityState]}
                    </Badge>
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
