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
  Text,
  update,
  type IconName,
  type PanelContext,
  type Tone
} from 'orca'
import { selectVisibleIssues } from './domain/grouping'
import { getMessages, resolveLocale, type Messages } from './i18n'
import type {
  ActivityState,
  AgentRecord,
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
const projectFilterAtom = atom('issueMonitor.projectFilter', 'all', { persist: 'plugin' })
const statusFilterAtom = atom<StatusTab>('all')
const completedOpenAtom = atom<boolean | null>(null)
const sourceNoticeOpenAtom = atom<boolean>(false)
const cardExpandOverridesAtom = atom<Record<string, boolean>>({})
const collapsedReposAtom = atom<Record<string, boolean>>({})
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
    notices.push({ status: 'partial', title: m.degradedPartialTitle, body: m.degradedPartialBody })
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

function isCardExpanded(issue: IssueGroup, overrides: Record<string, boolean>): boolean {
  if (issue.canonicalKey in overrides) {
    return Boolean(overrides[issue.canonicalKey])
  }
  const cat = issueCategory(issue)
  return cat === 'attention' || cat === 'working'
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
  collapsed: Record<string, boolean>,
  overrides: Record<string, boolean>
) {
  const groups = new Map<string, IssueGroup[]>()
  for (const issue of issues) {
    const group = groups.get(issue.repoFullName)
    if (group) group.push(issue)
    else groups.set(issue.repoFullName, [issue])
  }

  return Array.from(groups, ([repo, items]) => {
    // The completed section can contain the same repository as the active list.
    const key = items[0].completed ? `completed:${repo}` : repo
    return (
      <Stack key={key} gap="xs">
        <List label={repo}>
          <ListItem key={`repo:${key}`} onPress={() => toggleRepoCollapsed(key)}>
            <Row justify="between" align="center" gap="xs">
              <Text size="xs" weight="medium" truncate>{`${collapsed[key] ? '▸' : '▾'} ${repo}`}</Text>
              <Text size="xs" muted>{items.length}</Text>
            </Row>
          </ListItem>
        </List>
        {!collapsed[key] ? (
          <Stack gap="xs">
            {items.map((issue) => renderIssueCard(issue, isCardExpanded(issue, overrides), m))}
          </Stack>
        ) : null}
      </Stack>
    )
  })
}

async function fetchSnapshot(force = false, localeOverride?: string): Promise<void> {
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

function toggleCardExpanded(issue: IssueGroup): void {
  update(cardExpandOverridesAtom, (prev) => {
    const currentlyExpanded = isCardExpanded(issue, prev)
    return { ...prev, [issue.canonicalKey]: !currentlyExpanded }
  })
}

function toggleRepoCollapsed(repo: string): void {
  update(collapsedReposAtom, (prev) => ({
    ...prev,
    [repo]: !prev[repo]
  }))
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('issues.updated', (next) => {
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

// The component catalog has no provider logos. Pair native icons with the host's
// agent kind, so renamed sessions stay identifiable without parsing their titles.
const agentTypes = new Map<string, [IconName, string]>([
  ['codex', ['code', 'Codex']],
  ['antigravity', ['rocket', 'Antigravity']],
  ['agy', ['rocket', 'Antigravity']],
  ['claude', ['zap', 'Claude']],
  ['gemini', ['star', 'Gemini']],
  ['opencode', ['terminal', 'OpenCode']],
  ['opencode2', ['terminal', 'OpenCode']],
  ['copilot', ['bot', 'Copilot']],
  ['cursor', ['layers', 'Cursor']],
  ['qwen-code', ['blocks', 'Qwen Code']],
  ['kiro', ['lightbulb', 'Kiro']],
  ['codebuddy', ['puzzle', 'CodeBuddy']],
  ['qoder', ['wrench', 'Qoder']],
  ['qoder-cn', ['wrench', 'Qoder']],
  ['pi', ['gauge', 'Pi']],
  ['mimo-code', ['cloud', 'MiMo Code']],
  ['droid', ['plug', 'Droid']],
  ['grok', ['globe', 'Grok']],
  ['devin', ['hammer', 'Devin']],
  ['omp', ['activity', 'OMP']],
  ['prime-agent', ['flag', 'Prime Agent']],
  ['kimi', ['book', 'Kimi']],
  ['muse', ['edit', 'Muse']],
  ['zcode', ['file-text', 'ZCode']],
  ['dsh', ['package', 'DSH']],
  ['jcode', ['branch', 'JCode']],
  ['hermes', ['link', 'Hermes']]
])

function agentIdentity(agent: AgentRecord) {
  const kind = agent.agentKind?.trim()
  const provider = kind ? agentTypes.get(kind.toLowerCase()) : undefined
  const icon: IconName = provider?.[0] ?? 'agent'
  const name = provider?.[1] ?? kind
  const title = agent.title?.trim() || name || agent.sessionKey
  // Reserve the start of the line for the session name on narrow sidebars.
  const suffix = name && !title.toLowerCase().includes(name.toLowerCase()) ? ` · ${name}` : ''
  return { icon, title, suffix }
}

function renderAgentRow(agent: AgentRecord, m: Messages) {
  const { icon, title, suffix } = agentIdentity(agent)
  const statusSuffix = [
    m.activityNames[agent.activityState],
    agent.paneReused ? m.paneReusedBadge : null,
    agent.stale ? m.staleBadge : null
  ]
    .filter(Boolean)
    .join(' · ')

  const isRunning = agent.activityState === 'working'
  const stateTone = agent.paneReused || agent.stale ? 'warning' : activityTone(agent.activityState)
  const muted = stateTone === 'neutral'

  return (
    <ListItem
      key={agent.sessionKey}
      icon={icon}
      disabled={!agent.workspaceId}
      onPress={() => {
        // Without a session ID, a stale terminal handle cannot identify its original occupant.
        if (!agent.sessionId && (agent.stale || agent.paneReused)) {
          set(navChoiceAtom, null)
          set(navStaleAtom, {
            status: 'stale',
            reason: agent.paneReused ? 'pane-reused' : 'session-missing',
            message: '',
            fallbackWorkspaceId: agent.workspaceId,
            fallbackWorkspaceName: null
          })
          return
        }
        return runNavigate({
          workspaceId: agent.workspaceId,
          terminalId: agent.terminalId,
          sessionId: agent.sessionId
        })
      }}
    >
      <Row justify="between" align="center" gap="xs">
        <Box direction="row" align="center" gap="xs" grow minWidth={0}>
          {stateTone === 'accent' ? (
            <Text size="xs">🔵</Text>
          ) : (
            <Box
              width={6}
              height={6}
              radius="full"
              background={muted ? 'muted' : stateTone}
              border={muted ? true : stateTone}
              shrink={false}
            />
          )}
          <Text size="xs" truncate>
            {title}
            {suffix ? <Text size="xs" muted>{suffix}</Text> : null}
          </Text>
        </Box>
        <Box shrink={false} maxWidth="65%">
          <Text
            truncate
            size="xs"
            tone={stateTone}
            muted={muted}
            weight={isRunning ? 'medium' : 'regular'}
          >
            {statusSuffix}
          </Text>
        </Box>
      </Row>
    </ListItem>
  )
}

function renderIssueCard(issue: IssueGroup, expanded: boolean, m: Messages) {
  const displayTitle = issue.title?.trim() ?? ''
  const issueLabel = `${issue.repoFullName}#${issue.number}`
  // Orca limits label props to 1 KiB. The title itself remains searchable in full.
  const titleHint = Array.from(`${issueLabel} ${displayTitle}`).slice(0, 245).join('')
  const wf = issue.workflow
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
      issue.nextAction === 'inspect-unknown')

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
              <ListItem key={`title:${issue.canonicalKey}`} onPress={() => toggleCardExpanded(issue)}>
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
              onPress={() => toggleCardExpanded(issue)}
            >
              {`${expanded ? '▾' : '▸'} ${m.compactWorktreeAgentSummary(
                issue.worktrees.length,
                issue.agents.length
              )}`}
            </Button>
            {/* The host accent can be monochrome. Keep the running mark blue in that theme. */}
            {cat === 'working' ? (
              <Box background="accent" radius="sm" paddingX="xs">
                <Text size="xs" weight="medium">{`🔵 ${m.runningCount(issue.counts.working)}`}</Text>
              </Box>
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

        {expanded && issue.agents.length > 0 ? (
          <Stack gap="xs">
            <Separator />
            <List label={issueLabel}>
              {issue.agents.map((agent) => renderAgentRow(agent, m))}
            </List>
          </Stack>
        ) : null}

        {expanded && wf && (wf.activeEvents.length > 0 || wf.supersededEvents.length > 0) ? (
          <Collapsible
            title={m.stageHistoryTitle(wf.activeEvents.length, wf.supersededEvents.length)}
            defaultOpen={false}
          >
            <Stack gap="xs">
              <Text size="xs" weight="medium">
                {m.activeRunHeading(wf.activeRunLabel ?? wf.activeRunId)}
              </Text>
              {wf.activeEvents.map((ev) => (
                <Row key={ev.eventId} justify="between" align="center" gap="xs" wrap>
                  <Text size="xs">
                    {`${m.stageNames[ev.stage]} · ${m.revisionBadge(ev.revision)}${ev.summary ? ` — ${ev.summary}` : ''}`}
                  </Text>
                  <Text size="xs" muted>
                    <RelativeTime at={ev.observedAt} format="short" />
                  </Text>
                </Row>
              ))}

              {wf.supersededRuns.length > 0 ? (
                <Stack gap="xs">
                  <Separator />
                  {wf.supersededRuns.map((run) => (
                    <Row key={run.runId} justify="between" align="center" gap="xs" wrap>
                      <Text size="xs" muted>
                        {m.supersededRunHeading(run.label ?? run.runId, run.supersededByRunId)}
                      </Text>
                      <Badge tone="neutral">{m.supersededBadge}</Badge>
                    </Row>
                  ))}
                  {wf.supersededEvents.map((ev) => (
                    <Row key={ev.eventId} justify="between" align="center" gap="xs" wrap>
                      <Text size="xs" muted>
                        {`[${m.supersededBadge}] ${m.stageNames[ev.stage]} · ${m.revisionBadge(ev.revision)}${ev.summary ? ` — ${ev.summary}` : ''}`}
                      </Text>
                      <Text size="xs" muted>
                        <RelativeTime at={ev.observedAt} format="short" />
                      </Text>
                    </Row>
                  ))}
                </Stack>
              ) : null}
            </Stack>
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
  const expandOverrides = read(cardExpandOverridesAtom)
  const collapsedRepos = read(collapsedReposAtom)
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
    : { active: [], completed: [], totalMatching: 0 }

  // Only auto-open when the project/search would otherwise hide every result.
  const completedOpen =
    read(completedOpenAtom) ??
    (filtered.active.length === 0 && filtered.completed.length > 0)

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
                icon={isSourceDegraded ? 'warning' : 'check'}
                tooltip={m.sourceStatusTooltip}
                onPress={() => set(sourceNoticeOpenAtom, !sourceNoticeOpen)}
              >
                {`${sourcePillLabel} ${sourceNoticeOpen ? '▴' : '▾'}`}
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
              {navChoices.map((dest) => (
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
            onChange={(value) => set(searchAtom, value)}
          />
        </Box>
        <Box width="46%" maxWidth={166} shrink={false}>
          <Select
            label={m.projectFilterLabel}
            labelHidden
            value={safeProjectValue}
            options={projectOptions}
            onChange={(value) => set(projectFilterAtom, value)}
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
                    onPress={() => set(statusFilterAtom, tab)}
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

      {snap && !snap.loading ? (
        <Collapsible
          title={m.completedSectionTitle(filtered.completed.length)}
          open={completedOpen}
          onChange={(open) => set(completedOpenAtom, open)}
        >
          {completedOpen ? (
            <Stack gap="xs">
              {filtered.completed.length > 0 ? (
                renderRepositoryGroups(filtered.completed, m, collapsedRepos, expandOverrides)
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
      ) : snap.issues.length === 0 ? (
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
              set(searchAtom, '')
              set(projectFilterAtom, 'all')
              set(statusFilterAtom, 'all')
            }}
          >
            {m.clearFilters}
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="sm">
          {renderRepositoryGroups(visibleActive, m, collapsedRepos, expandOverrides)}
        </Stack>
      )}

      {snap && snap.unassignedWorkspaces.length > 0 ? (
        <Collapsible
          title={m.unassignedSectionTitle(snap.unassignedWorkspaces.length)}
          description={m.unassignedSectionDesc}
          defaultOpen={snap.settings.showUnassignedByDefault}
        >
          <Stack gap="xs">
            {snap.unassignedWorkspaces.map((ws) => {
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
                  </Stack>
                </Card>
              )
            })}
          </Stack>
        </Collapsible>
      ) : null}

      {snap && snap.detachedAgents.length > 0 ? (
        <Collapsible
          title={m.detachedSectionTitle(snap.detachedAgents.length)}
          description={m.detachedSectionDesc}
          defaultOpen={false}
        >
          <List label={m.detachedSectionTitle(snap.detachedAgents.length)}>
            {snap.detachedAgents.map((agent) => {
              const { icon, title, suffix } = agentIdentity(agent)
              return (
                <ListItem key={agent.sessionKey} icon={icon}>
                  <Row justify="between" align="center" gap="xs" wrap>
                    <Text size="xs" truncate>{title}{suffix}</Text>
                    <Badge tone={activityTone(agent.activityState)}>
                      {m.activityNames[agent.activityState]}
                    </Badge>
                  </Row>
                </ListItem>
              )
            })}
          </List>
        </Collapsible>
      ) : null}
    </Stack>
  )
}
