// Orca Issue Monitor sidebar panel (v0.1.0, buildless TSX components).
import {
  atom,
  Badge,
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
  type PanelContext
} from 'orca'
import { selectVisibleIssues } from './domain/grouping'
import { getMessages, resolveLocale, type Messages } from './i18n'
import type {
  ActivityState,
  GitHubDeliveryPhase,
  IssueGroup,
  LanguageSetting,
  LocalPrReadinessState,
  MonitorSnapshot,
  NavigateRequest,
  NavigateResult,
  NavigationDestination,
  SourceStatus,
  WorkflowPauseKind
} from './protocol'

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

const snapshotAtom = atom<MonitorSnapshot | null>(null)
const refreshingAtom = atom<boolean>(false)
const loadErrorAtom = atom<string | null>(null)
const searchAtom = atom<string>('')
const projectFilterAtom = atom('issueMonitor.projectFilter', 'all', { persist: 'plugin' })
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

function overallSourceStatus(snap: MonitorSnapshot): SourceStatus {
  const { host, cli, workflowFeed, github } = snap.sourceHealth
  if (host === 'unavailable') return 'unavailable'
  if (host === 'partial' || cli === 'partial' || workflowFeed === 'partial' || github === 'partial') {
    return 'partial'
  }
  if (cli === 'unavailable' || workflowFeed === 'unavailable' || github === 'unavailable') {
    return 'unavailable'
  }
  if (host === 'stale' || cli === 'stale' || workflowFeed === 'stale' || github === 'stale') {
    return 'stale'
  }
  if (cli === 'disabled') return 'disabled'
  return 'ok'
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

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('issues.updated', (next) => {
      set(snapshotAtom, next)
      set(loadErrorAtom, null)
    })
  )
  void fetchSnapshot(false)
}

function renderDegradedCallout(snap: MonitorSnapshot, m: Messages) {
  const { host, cli, hostTruncated, cliTruncated, omittedHosts } = snap.sourceHealth
  if (host === 'unavailable') {
    return (
      <Callout tone="danger" icon="error" title={m.degradedHostTitle}>
        <Text size="xs">{m.degradedHostBody}</Text>
      </Callout>
    )
  }
  if (cli === 'unavailable') {
    return (
      <Callout tone="warning" icon="warning" title={m.degradedCliTitle}>
        <Text size="xs">{m.degradedCliBody}</Text>
      </Callout>
    )
  }
  if (cli === 'disabled') {
    return (
      <Callout tone="neutral" icon="info" title={m.degradedCliDisabledTitle}>
        <Text size="xs">{m.degradedCliDisabledBody}</Text>
      </Callout>
    )
  }
  if (hostTruncated || cliTruncated || omittedHosts.length > 0 || host === 'partial' || cli === 'partial') {
    return (
      <Callout tone="warning" icon="warning" title={m.degradedPartialTitle}>
        <Text size="xs">{m.degradedPartialBody}</Text>
      </Callout>
    )
  }
  const { workflowFeed, workflowDegradedReason, workflowUnsupportedVersions, github, githubErrorKind } =
    snap.sourceHealth
  if (workflowFeed === 'stale' || workflowFeed === 'unavailable' || workflowFeed === 'partial') {
    return (
      <Callout tone="warning" icon="warning" title={m.degradedWorkflowTitle}>
        <Text size="xs">
          {m.degradedWorkflowBody(workflowDegradedReason, workflowUnsupportedVersions)}
        </Text>
      </Callout>
    )
  }
  if (github === 'stale' || github === 'unavailable' || github === 'partial') {
    return (
      <Callout tone="warning" icon="warning" title={m.degradedGitHubTitle}>
        <Text size="xs">{m.degradedGitHubBody(githubErrorKind)}</Text>
      </Callout>
    )
  }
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

function readinessTone(state: LocalPrReadinessState): Tone {
  switch (state) {
    case 'ready':
      return 'success'
    case 'invalidated':
      return 'danger'
    case 'not-ready':
      return 'warning'
    case 'not-applicable':
      return 'neutral'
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

function renderIssueCard(issue: IssueGroup, m: Messages) {
  const displayTitle = issue.title ?? `${issue.repoFullName}#${issue.number}`
  const wf = issue.workflow
  const pause = wf?.pause ?? null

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

  return (
    <Card key={issue.canonicalKey}>
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs" wrap>
          <Text weight="semibold" size="sm" truncate>
            {`${issue.repoFullName}#${issue.number}`}
          </Text>
          <Row gap="xs" align="center" wrap>
            <Badge tone={activityTone(issue.primaryActivity)}>
              {`${m.activityLabel}: ${m.activityNames[issue.primaryActivity]}`}
            </Badge>
            {issue.stale ? <Badge tone="warning">{m.staleBadge}</Badge> : null}
          </Row>
        </Row>

        <Text size="sm" truncate>
          {displayTitle}
        </Text>

        <Row gap="xs" align="center" wrap>
          <Badge tone={wf ? 'accent' : 'neutral'}>
            {`${m.stageLabel}: ${m.stageNames[issue.workflowStage]}`}
          </Badge>
          {wf ? <Badge tone="neutral">{m.revisionBadge(wf.revision)}</Badge> : null}
          {wf && wf.reviewRounds > 0 ? (
            <Badge tone="neutral">{m.reviewRoundsBadge(wf.reviewRounds)}</Badge>
          ) : null}
          {issue.localReadiness.state !== 'not-applicable' ? (
            <Badge tone={readinessTone(issue.localReadiness.state)}>
              {`${m.readinessLabel}: ${m.readinessStates[issue.localReadiness.state]}`}
            </Badge>
          ) : null}
          {issue.github ? (
            <Badge tone={deliveryTone(issue.github.deliveryPhase)}>
              {`${m.deliveryLabel}: ${m.deliveryPhases[issue.github.deliveryPhase]}`}
            </Badge>
          ) : null}
          <Text size="xs" muted>
            {`${m.worktreeCount(issue.worktrees.length)} · ${m.agentCount(issue.agents.length)}`}
          </Text>
          {issue.hasConcurrentWork ? (
            <Badge tone="accent">{m.concurrentWorkHint(issue.counts.working)}</Badge>
          ) : null}
        </Row>

        {issue.github ? (
          <Stack gap="none">
            {issue.github.primaryPr ? (
              <Text size="xs" muted>
                {`PR #${issue.github.primaryPr.number} (${m.prStateNames[issue.github.primaryPr.state]} · ${m.ciStateNames[issue.github.primaryPr.ciState]})${issue.github.matchedPrs.length > 1 ? ` · ${m.multiplePrsSummary(issue.github.matchedPrs.length)}` : ''}`}
              </Text>
            ) : null}
            {issue.github.deliveryPhase === 'merged-with-blocker' ? (
              <Text size="xs" tone="danger">
                {m.mergedBlockerWarning}
              </Text>
            ) : null}
            {issue.github.ambiguousPrs.length > 0 ? (
              <Text size="xs" tone="warning">
                {m.ambiguousPrHint(issue.github.ambiguousPrs.map((p) => p.number))}
              </Text>
            ) : null}
          </Stack>
        ) : null}

        {issue.localReadiness.state !== 'not-applicable' &&
        (issue.localReadiness.reasons.length > 0 ||
          issue.localReadiness.unverifiedChecks.length > 0 ||
          issue.localReadiness.existingPrNumbers.length > 0) ? (
          <Stack gap="none">
            {issue.localReadiness.reasons.length > 0 ? (
              <Text size="xs" muted>
                {issue.localReadiness.reasons
                  .map((r) => m.readinessReasons[r])
                  .join(' · ')}
              </Text>
            ) : null}
            {issue.localReadiness.unverifiedChecks.length > 0 ? (
              <Text size="xs" tone="warning">
                {m.unverifiedChecksLabel(issue.localReadiness.unverifiedChecks)}
              </Text>
            ) : null}
            {issue.localReadiness.existingPrNumbers.length > 0 ? (
              <Text size="xs" muted>
                {m.existingPrDistinctNote(issue.localReadiness.existingPrNumbers)}
              </Text>
            ) : null}
          </Stack>
        ) : null}

        {wf?.lastMeaningfulUpdate ? (
          <Text size="xs" muted>
            {wf.lastMeaningfulUpdate}
          </Text>
        ) : null}

        {pause ? (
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
                  icon="next"
                  onPress={jumpToPauseConversation}
                >
                  {m.jumpConversationAction}
                </Button>
              </Row>
            </Stack>
          </Callout>
        ) : null}

        <Text size="xs">
          {`${m.nextActionLabel}: ${m.nextActions[issue.nextAction]}`}
        </Text>

        <Row justify="between" align="center" gap="xs" wrap>
          <Text size="xs" muted>
            {m.lastObserved} <RelativeTime at={issue.lastObservedAt} />
          </Text>
          <Button
            size="xs"
            variant={issue.needsAttention ? 'solid' : 'outline'}
            tone={issue.needsAttention ? 'warning' : 'neutral'}
            icon="next"
            onPress={() => void runNavigate({ issueKey: issue.canonicalKey })}
          >
            {m.jumpAction}
          </Button>
        </Row>

        {wf && (wf.activeEvents.length > 0 || wf.supersededEvents.length > 0) ? (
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

        {issue.agents.length > 0 ? (
          <List label={`${issue.repoFullName}#${issue.number}`}>
            {issue.agents.map((agent) => {
              const title = agent.title || agent.agentKind || agent.sessionKey
              const statusSuffix = [
                m.activityNames[agent.activityState],
                agent.paneReused ? m.paneReusedBadge : null,
                agent.stale ? m.staleBadge : null
              ]
                .filter(Boolean)
                .join(' · ')
              return (
                <ListItem
                  key={agent.sessionKey}
                  title={title}
                  description={statusSuffix}
                  icon="agent"
                  disabled={!agent.workspaceId}
                  onPress={() =>
                    void runNavigate({
                      workspaceId: agent.workspaceId,
                      terminalId: agent.terminalId,
                      sessionId: agent.sessionId
                    })
                  }
                />
              )
            })}
          </List>
        ) : null}
      </Stack>
    </Card>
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
  const langOverride = read(languageOverrideAtom)
  const navChoices = read(navChoiceAtom)
  const navStale = read(navStaleAtom)

  const effectiveLanguageSetting: LanguageSetting =
    langOverride ?? snap?.settings.language ?? 'auto'
  const locale = resolveLocale(effectiveLanguageSetting, env.locale)
  const m = getMessages(locale)

  const projectOptions = [
    { value: 'all', label: m.allProjects },
    ...(snap?.projects ?? []).map((repo) => ({ value: repo, label: repo }))
  ]
  const safeProjectValue = projectOptions.some((o) => o.value === projectFilter)
    ? projectFilter
    : 'all'

  const filtered = snap
    ? selectVisibleIssues(snap.issues, { project: safeProjectValue, search })
    : { active: [], completed: [], totalMatching: 0 }

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs" wrap>
        <Heading level={2}>{m.panelTitle}</Heading>
        <Row gap="xs" align="center">
          <Button
            size="xs"
            variant="ghost"
            onPress={() => toggleLocale(locale)}
          >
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

      {snap ? (
        <Row gap="xs" align="center" wrap>
          <Badge tone="neutral">{m.summaryUniqueIssues(snap.uniqueIssueCount)}</Badge>
          {snap.attentionIssueCount > 0 ? (
            <Badge tone="warning">{m.summaryAttention(snap.attentionIssueCount)}</Badge>
          ) : null}
          {snap.workingIssueCount > 0 ? (
            <Badge tone="accent">{m.summaryWorking(snap.workingIssueCount)}</Badge>
          ) : null}
          <Badge tone={sourceTone(overallSourceStatus(snap))}>
            {`${m.sourceFreshnessLabel}: ${m.sourceStatusNames[overallSourceStatus(snap)]}`}
          </Badge>
        </Row>
      ) : null}

      {loadError ? (
        <Callout tone="danger" icon="error" title={m.degradedHostTitle}>
          <Text size="xs">{loadError}</Text>
        </Callout>
      ) : null}

      {snap ? renderDegradedCallout(snap, m) : null}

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
            <Button
              size="xs"
              variant="ghost"
              onPress={() => set(navChoiceAtom, null)}
            >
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

      <Stack gap="xs">
        <Input
          type="search"
          label={m.searchLabel}
          labelHidden
          placeholder={m.searchPlaceholder}
          value={search}
          onChange={(value) => set(searchAtom, value)}
        />
        <Select
          label={m.projectFilterLabel}
          labelHidden
          value={safeProjectValue}
          options={projectOptions}
          onChange={(value) => set(projectFilterAtom, value)}
        />
      </Stack>

      <Separator />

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
      ) : filtered.totalMatching === 0 ? (
        <EmptyState icon="search" title={m.noMatchesTitle} description={m.noMatchesBody}>
          <Button
            size="xs"
            variant="outline"
            onPress={() => {
              set(searchAtom, '')
              set(projectFilterAtom, 'all')
            }}
          >
            {m.clearFilters}
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="sm">
          {filtered.active.map((issue) => renderIssueCard(issue, m))}

          {filtered.completed.length > 0 ? (
            <Collapsible
              title={m.completedSectionTitle(filtered.completed.length)}
              defaultOpen={false}
            >
              <Stack gap="xs">
                {filtered.completed.map((issue) => renderIssueCard(issue, m))}
              </Stack>
            </Collapsible>
          ) : null}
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
          <Stack gap="xs">
            {snap.detachedAgents.map((agent) => (
              <Row key={agent.sessionKey} justify="between" align="center" gap="xs" wrap>
                <Text size="xs" truncate>
                  {agent.title ?? agent.sessionKey}
                </Text>
                <Badge tone={activityTone(agent.activityState)}>
                  {m.activityNames[agent.activityState]}
                </Badge>
              </Row>
            ))}
          </Stack>
        </Collapsible>
      ) : null}
    </Stack>
  )
}
