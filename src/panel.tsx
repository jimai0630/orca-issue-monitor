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
import { workspaceScope } from './domain/agent-scope'
import { byHost, hostKey, unknownHost } from './domain/hosts'
import { hostLabel, hostPicker } from './host-view'
import { dataDetails, refreshButton, syncFailure, syncSettings } from './data-status'
import { classifyIssue, GITHUB_FRESH_MS, type IssueStatus } from './domain/issue-status'
import { agentMatchesSearch, agentStatus, providerName } from './domain/agent-display'
import {
  isolationNotice, createRemovalNotice, dismissAgentSelection, reconcileAgentSelection, hasRemoteDetails,
  detachedAgentRow, renderAgentRows, renderAgentStatus, treeDeletion
} from './agent-rows'
import { pageOf, resetPages } from './pagination'
import { matchTree, otherProjects, projectTrees, treeLocation, type MatchedTree } from './domain/project-trees'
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

const snapshotAtom = atom<MonitorSnapshot | null>(null)
const refreshingAtom = atom<boolean>(false)
const loadErrorAtom = atom<string | null>(null)
const searchAtom = atom<string>('')
const onlyMatchesAtom = atom(false)
const projectFilterAtom = atom('issueMonitor.projectFilter', 'all', { persist: 'plugin' })
const hostFilterAtom = atom<string>('all')
const statusFilterAtom = atom<StatusTab>('all')
const querySectionAtom = atom<'snapshot' | 'filters' | 'settings' | null>(null)
const syncErrorAtom = atom(false)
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
  if (workflowFeed !== 'disabled' && workflowFeed !== 'ok') {
    notices.push({
      status: workflowFeed,
      title: m.degradedWorkflowTitle,
      body: m.degradedWorkflowBody(health.workflowDegradedReason, health.workflowUnsupportedVersions)
    })
  }
  if (github !== 'disabled' && github !== 'ok' && !health.githubHosts?.some(s => s.errorKind)) {
    notices.push({
      status: github,
      title: m.degradedGitHubTitle,
      body: m.degradedGitHubBody(health.githubErrorKind)
    })
  }
  if (cli === 'disabled') {
    notices.push({ status: cli, title: m.degradedCliDisabledTitle, body: m.degradedCliDisabledBody })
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

function changeScope(project: string, host: string) {
  dismissAgentSelection()
  resetPages()
  set(navChoiceAtom, null)
  set(navStaleAtom, null)
  if (project !== read(projectFilterAtom)) set(projectFilterAtom, project)
  set(hostFilterAtom, host)
}

function changeStatus(status: StatusTab) {
  dismissAgentSelection()
  resetPages()
  set(statusFilterAtom, status)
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
        label: full === otherProjects ? m.otherProjects : (shortCounts.get(short) ?? 0) === 1 ? short : full
      }
    })
  ]
}

function renderTree(row: MatchedTree, m: Messages, removalNotice: ReturnType<typeof createRemovalNotice>) {
  const { ws, key, hits } = row
  const snap = read(snapshotAtom)!
  const view = disclosure('tree:' + key, hits.length > 0)
  const local = ws.hostId === 'local' && !ws.stale
  const agentGroup = workspaceScope(ws)
  const agents = hits.length ? [...hits, ...row.agents.filter(a => !hits.includes(a))] : row.agents
  const matching = hits.length ? new Set(hits.map(a => a.sessionKey)) : undefined
  const place = ws.hostId === 'local' ? treeLocation(ws) : row.suffix
  const detail = [place, ws.branch && !place.includes(ws.branch) && ws.branch,
    ...(ws.pullRequestNumbers ?? []).map(n => 'PR #' + n)]
    .filter(Boolean).join(' · ')
  const deletion = treeDeletion(ws, agentGroup.canonicalKey, m, snap)
  const treeLabel = ws.reason === 'ambiguous' ? m.unassignedReasonAmbiguous
    : ws.isMainWorktree ? m.mainWorktree : m.unassignedReasonUnlinked
  const scope = [hostLabel(row.host, snap.sourceHealth.hosts ?? [], m), !local && m.host.readOnly,
    m.host.agents(row.agents.length),
    row.suffix].filter(Boolean).join(' · ')
  const signal = (row.running || row.state === 'waiting') && ws.agents.find(a => agentStatus(a) === row.state)
  return (
    <Stack key={key} gap="none">
      <Row align="center" gap="xs">
        <Box grow minWidth={0}>
          <List label={ws.name.slice(0, 200)}>
            <ListItem key={'tree:' + key} icon="branch" onPress={view.toggle}>
              <Stack gap="none">
                <Row align="center" gap="xs">
                  <Box grow minWidth={0}><Text size="sm" weight="medium" truncate>{ws.name}</Text></Box>
                  {signal ? renderAgentStatus(signal, m) : (
                    <Box shrink={false}><Text size="xs" muted>{m.agent.states[row.state]}</Text></Box>
                  )}
                </Row>
                <Row align="center" gap="xs">
                  <Text size="xs" muted>{view.open ? '▾' : '▸'}</Text>
                  <Box shrink={false}>
                    <Text size="xs" tone={ws.reason === 'ambiguous' ? 'warning' : 'neutral'}>
                      {treeLabel}
                    </Text>
                  </Box>
                  <Box grow minWidth={0}><Text size="xs" muted truncate>{scope}</Text></Box>
                </Row>
              </Stack>
            </ListItem>
          </List>
        </Box>
        {deletion?.button ?? null}
      </Row>
      {deletion?.prompt ?? null}
      {view.open ? (
        <Box direction="column" paddingX="sm" gap="xs">
          {ws.name.length > 22 ? <Text size="xs" weight="medium">{ws.name}</Text> : null}
          {detail ? <Text size="xs" muted>{detail}</Text> : null}
          {agents.length ? renderAgentRows({ ...agentGroup, agents }, snap, m, runNavigate, () => fetchSnapshot(true), {
            matches: matching, onlyMatches: onlyMatchingSessions(), refreshing: read(refreshingAtom),
            remote: ws.hostId === 'local' ? undefined : row.host
          }) : null}
          {removalNotice(agentGroup.canonicalKey)}
          {local ? <Button size="xs" variant="outline" onPress={() => void runNavigate({
            workspaceId: ws.workspaceId, preferWorkspaceOnly: true
          })}>{m.openWorkspaceAction}</Button> : null}
        </Box>
      ) : null}
    </Stack>
  )
}

function renderRepositoryGroups(
  active: IssueGroup[], completed: IssueGroup[], trees: MatchedTree[], completedOnly: boolean,
  statuses: ReadonlyMap<string, IssueStatus>, m: Messages, matches: Map<string, Set<string>>,
  removalNotice: ReturnType<typeof createRemovalNotice>
) {
  interface Group {
    project: string
    issues: IssueGroup[]
    activeTrees: MatchedTree[]
    done: IssueGroup[]
    idle: MatchedTree[]
  }
  const groups = new Map<string, Group>()
  function group(project: string) {
    let current = groups.get(project)
    if (!current) {
      current = { project, issues: [], activeTrees: [], done: [], idle: [] }
      groups.set(project, current)
    }
    return current
  }
  for (const issue of active) group(projectKey(issue)).issues.push(issue)
  const activeTree = (t: MatchedTree) => t.running || t.state === 'waiting'
  for (const tree of trees) if (activeTree(tree)) group(tree.project).activeTrees.push(tree)
  for (const issue of completed) group(projectKey(issue)).done.push(issue)
  for (const tree of trees) if (!activeTree(tree)) group(tree.project).idle.push(tree)
  if (!groups.size) return null

  // Bound expanded rows across the whole panel, including tree-only projects.
  // Repeat the project heading and section controls if a page splits a group.
  const query = !!read(searchAtom).trim()
  const expandIdle = query || !!read(snapshotAtom)?.settings.showUnassignedByDefault
  const cost = (i: IssueGroup) => {
    const status = statuses.get(i.canonicalKey)!
    return issueView(i, status, matches.get(i.canonicalKey)).open
      ? 4 + Math.min(72, i.agents.length) + Math.min(16, i.worktrees.length) + (i.workflow ? 14 : 0) : 2
  }
  const treeCost = (t: MatchedTree) => disclosure('tree:' + t.key, !!t.hits.length).open
    ? 4 + Math.min(12, t.agents.length) : 1
  // Keep attention first, then surface active work even in projects with no issues.
  const rank = (g: Group) => g.issues.some(i => statuses.get(i.canonicalKey)?.kind === 'attention')
    ? 0 : g.activeTrees.length ? 1 : 2
  const rows = Array.from(groups.values()).sort((a, b) => rank(a) - rank(b)).flatMap(g => {
    // A resting project needs just one disclosure. Keep its choice separate
    // so a new running tree or issue is visible when the project becomes active.
    const onlyIdle = !g.issues.length && !g.activeTrees.length && !g.done.length
    const repo = onlyIdle ? disclosure('resting:' + g.project, expandIdle) : disclosure('repo:' + g.project, true)
    const done = disclosure('done:' + g.project, query)
    const idle = !onlyIdle && g.idle.length ? disclosure('idle:' + g.project, expandIdle) : null
    const entries: { weight: number; issue?: IssueGroup; tree?: MatchedTree; section?: 'done' | 'idle' }[] = []
    if (repo.open) {
      for (const issue of g.issues) entries.push({ issue, weight: cost(issue) })
      for (const tree of g.activeTrees) entries.push({ tree, weight: treeCost(tree) })
      if (completedOnly || done.open) {
        for (const issue of g.done) entries.push({ issue, weight: cost(issue), section: 'done' })
      } else if (g.done.length) entries.push({ section: 'done', weight: 1 })
      if (!idle || idle.open) {
        for (const tree of g.idle) entries.push({ tree, weight: treeCost(tree), section: 'idle' })
      }
    } else entries.push({ weight: 1 })
    return entries.map(e => ({ ...e, g, repo, done, idle }))
  })
  const page = pageOf('active', rows, 86, m, dismissAgentSelection, r => r.weight)
  const visible = new Map<Group, typeof rows>()
  for (const row of page.items) {
    const section = visible.get(row.g)
    if (section) section.push(row)
    else visible.set(row.g, [row])
  }
  const card = ({ issue, tree }: typeof rows[number]) => issue
    ? renderIssueCard(issue, statuses.get(issue.canonicalKey)!, matches.get(issue.canonicalKey), m, removalNotice)
    : tree ? renderTree(tree, m, removalNotice) : null
  const cards = Array.from(visible, ([g, entries]) => {
    const { repo, done, idle } = entries[0]
    const label = g.project === otherProjects ? m.otherProjects : g.project
    const count = g.issues.length + g.done.length
    const primary = entries.filter(e => !e.section)
    const closed = entries.filter(e => e.section === 'done')
    const resting = entries.filter(e => e.section === 'idle')
    const idleAction = idle?.open ? m.hideTrees : m.showTrees
    return (
      <Stack key={g.project} gap="xs">
        <Row align="center" gap="xs">
          <Box grow minWidth={0}>
            <List label={label}>
              <ListItem key={'repo:' + g.project} icon={repo.open ? 'collapse' : 'expand'} onPress={repo.toggle}>
                <Row justify="between" align="center" gap="xs">
                  <Text size="xs" weight="medium" truncate>{label}</Text>
                  {count ? <Text size="xs" muted>{count + ' Issue'}</Text> : null}
                </Row>
              </ListItem>
            </List>
          </Box>
          {repo.open && idle ? (
            <IconButton key={'trees:' + g.project} icon="branch" size="xs" variant="ghost"
              tone={idle.open ? 'accent' : 'neutral'} label={idleAction} tooltip={idleAction} onPress={idle.toggle} />
          ) : null}
        </Row>
        {repo.open && primary.length ? (
          <Stack gap="xs">{primary.map(card)}</Stack>
        ) : null}
        {completedOnly ? <Stack gap="xs">{closed.map(card)}</Stack> : closed.length ? (
          <Collapsible title={m.completedSectionTitle(g.done.length)} open={done.open} onChange={done.onChange}>
            {done.open ? <Stack gap="xs">{closed.map(card)}</Stack> : null}
          </Collapsible>
        ) : null}
        {resting.length ? <Stack gap="xs">{resting.map(card)}</Stack> : null}
      </Stack>
    )
  })
  return <Stack gap="sm">{cards}{page.controls}</Stack>
}

function issueView(issue: IssueGroup, status: IssueStatus, matches?: Set<string>) {
  return disclosure('card:' + issue.canonicalKey, !!matches?.size || hasRemoteDetails(issue) || status.kind === 'attention' ||
    (status.kind === 'progress' && status.reason !== 'checks'))
}

async function fetchSnapshot(force = false, localeOverride?: string): Promise<void> {
  if (force) dismissAgentSelection()
  const before = read(snapshotAtom)
  set(refreshingAtom, true)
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
    // A push that overtook this request wins ties at millisecond precision.
    const current = read(snapshotAtom)
    if (current && current !== before && current.generatedAt >= next.generatedAt) return
    reconcileAgentSelection(next)
    set(snapshotAtom, next)
    set(loadErrorAtom, null)
  } catch (err) {
    set(loadErrorAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(refreshingAtom, false)
  }
}

async function changeGitHubSync(enabled: boolean) {
  set(refreshingAtom, true)
  set(syncErrorAtom, false)
  try {
    const saved = await plugin.request('issues.githubSync', { enabled, scope: 'all-monitored-issues' })
    if (!saved) set(syncErrorAtom, true)
  } catch {
    set(syncErrorAtom, true)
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
      // Agent events and evidence expiry also post snapshots. Only a new
      // workspace read can clear the previous refresh request error.
      const lastRead = read(snapshotAtom)?.sourceHealth.lastHostSyncAt
      reconcileAgentSelection(next)
      set(snapshotAtom, next)
      if (next.sourceHealth.lastHostSyncAt !== lastRead) set(loadErrorAtom, null)
    })
  )
  void fetchSnapshot(false)
}

function renderProgress(issue: IssueGroup, status: IssueStatus, m: Messages, expanded: boolean) {
  const { localReadiness } = issue
  const wf = status.workflowCurrent ? issue.workflow : null
  const github = !expanded && status.githubCurrent ? issue.github : null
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
        return (
          <Stack key={key} gap="xs">
            <Separator />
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
              matches: hits, onlyMatches: onlyMatchingSessions(), refreshing: read(refreshingAtom),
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
  const card = issueView(issue, status, matches)
  const expanded = card.open
  const count = issue.agents.filter(a => !a.sessionKey.startsWith('ws-status:')).length
  const summary = [m.host.agents(count), status.running && m.runningCount(status.running)].filter(Boolean).join(' · ')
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

        <Row align="center" gap="xs" wrap>
          {stateBadge}
          {expanded && github?.syncedAt && hostIds.length === 1 ? (
            <Text size="xs" muted>{m.githubIssue(github.issueState === 'closed')} · <RelativeTime at={github.syncedAt} format="short" /></Text>
          ) : null}
          {cat !== 'unknown' && issue.github && !status.githubCurrent ? (
            <Text size="xs" tone="warning">{issue.github.syncedAt ? m.issueReasons.staleGitHub :
              issue.github.errorKind === 'not-found' ? m.issueReasons.githubNotFound : m.issueReasons.githubUnavailable}</Text>
          ) : null}
          <Button size="xs" variant="ghost" tooltip={wf ? m.stepperTooltip : titleHint}
            icon={expanded ? 'collapse' : 'expand'} onPress={card.toggle}>{summary}</Button>
          {hostIds.length > 1 ? <Badge>{m.host.counts(hostIds.length)}</Badge> : null}
        </Row>
        {(!expanded || cat === 'attention' || cat === 'unknown' ||
          !['agent', 'closed', 'draft', 'checks', 'openIssue', 'ready'].includes(status.reason)) ? (
          <Text size="xs" muted={cat !== 'attention'} truncate={!expanded}>
            {actor ? actor + ' · ' : ''}{reason}
          </Text>
        ) : null}
        {cat !== 'unknown' || expanded ? renderProgress(issue, status, m, expanded) : null}
        {expanded && status.workflowCurrent && wf ? (
          <Text size="xs" muted>{m.workflowSource} · <RelativeTime at={wf.lastObservedAt} format="short" /></Text>
        ) : null}
        {issue.stale && status.reason !== 'staleLink' ? <Text size="xs" tone="warning">{m.issueReasons.staleLink}</Text> : null}
        {wf && !status.workflowCurrent && status.reason !== 'staleWorkflow' ? <Text size="xs" tone="warning">{m.issueReasons.staleWorkflow}</Text> : null}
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
  const section = read(querySectionAtom)
  const sourceNoticeOpen = section === 'snapshot'
  const settingsOpen = section === 'settings'
  const filtersOpen = section === 'filters'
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
  const trees = projectTrees(snap)
  const hostTrees = trees.filter(t => hostId === 'all' || t.host === hostId)
  const projects = new Set([...hostIssues.map(projectKey), ...hostTrees.map(t => t.project)])
  // Keep a chosen project visible even if the next host has no matching work.
  if (hostId !== 'all' && projectFilter !== 'all' &&
      (snap?.issues.some(i => projectKey(i) === projectFilter) || trees.some(t => t.project === projectFilter))) {
    projects.add(projectFilter)
  }
  const projectOptions = buildProjectOptions([...projects].sort(), m)
  const activeProject = projectOptions.find(o => o.value !== 'all' && o.value === projectFilter)
  const safeProjectValue = activeProject?.value ?? 'all'

  // A worktree or an Agent can span several issues. Filter by canonical issue,
  // never by the number of rows in a card. Search does not change tab counts.
  const statuses = new Map<string, IssueStatus>()
  const tabCounts = { all: 0, start: 0, attention: 0, progress: 0, merge: 0, completed: 0, unknown: 0 }
  const coverage = { fresh: 0, expired: 0, unavailable: 0, checkedAt: 0 }
  const scoped: IssueGroup[] = []
  if (snap) for (const issue of hostIssues) {
    if (safeProjectValue !== 'all' && projectKey(issue) !== safeProjectValue) continue
    if (statuses.has(issue.canonicalKey)) continue
    // Delivery belongs to the canonical issue. Narrowing the host may hide
    // a blocker or active work, but must not promote the same GitHub issue.
    const original = originals.get(issue.canonicalKey)!
    const evidence = snap.settings.enableGitHubSync ? { ...original, github: issue.github } : issue
    const status = classifyIssue(evidence, snap.sourceHealth, snap.generatedAt)
    const checkedAt = issue.github?.syncedAt
    // A different project's recent check must not reset this scope's clock.
    if (checkedAt && checkedAt <= snap.generatedAt && issue.github?.issueState !== 'unknown') {
      coverage.checkedAt = Math.max(coverage.checkedAt, checkedAt)
    }
    if (status.githubCurrent) coverage.fresh++
    else if (checkedAt && (issue.github?.stale || snap.generatedAt - checkedAt >= GITHUB_FRESH_MS)) coverage.expired++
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
  const visibleTrees = hostTrees.flatMap(t => {
    if (safeProjectValue !== 'all' && t.project !== safeProjectValue) return []
    if (statusFilter !== 'all' && !(statusFilter === 'progress' && t.running)) return []
    const match = matchTree(t, query, onlyMatches, t.project === otherProjects ? m.otherProjects : t.project,
      hostLabel(t.host, hosts, m))
    return match ? [match] : []
  })
  const detached = (snap?.detachedAgents ?? []).filter(a =>
    outsideProject && hostId === 'all' && (!query || agentMatchesSearch(a, undefined, query)))
  const detachedView = disclosure('detached', !!query)
  const detachedPage = pageOf('detached', detached, 12, m, dismissAgentSelection)
  const destinations = pageOf('destinations', navChoices ?? [], 12, m, dismissAgentSelection)
  const priority = { attention: 0, merge: 1, progress: 2, start: 3, unknown: 4, completed: 5 }
  const kind = (issue: IssueGroup) => statuses.get(issue.canonicalKey)!.kind
  const visibleActive = statusFilter === 'all'
    ? filtered.active.sort((a, b) => priority[kind(a)] - priority[kind(b)])
    : filtered.active.filter(i => kind(i) === statusFilter)

  const removalNotice = hostId === 'all' || hostId === 'local'
    ? createRemovalNotice(m, read(refreshingAtom)) : () => null
  const completedOnly = statusFilter === 'completed'
  const groups = snap && !snap.loading ? renderRepositoryGroups(
    visibleActive, completedOnly || statusFilter === 'all' ? filtered.completed : [],
    visibleTrees, completedOnly, statuses, m, filtered.matchingSessions, removalNotice
  ) : null
  const dataScope = { snap, hosts, selected, coverage, unknown: tabCounts.unknown, restricted: !!selected || !!activeProject, m }
  const failure = syncFailure(snap, loadError !== null, m)
  const changeHost = (id: string) => changeScope(projectFilter, id)
  const startOnly = statusFilter === 'start'
  const filterChips = []
  if (activeProject) filterChips.push({
    key: 'project', label: activeProject.label,
    remove: m.removeFilter(m.projectFilterLabel, safeProjectValue === otherProjects ? m.otherProjects : safeProjectValue), clear: () => changeScope('all', hostId)
  })
  if (selected) filterChips.push({
    key: 'host', label: hostLabel(selected.id, hosts, m),
    remove: m.removeFilter(m.host.filter, hostLabel(selected.id, hosts, m)), clear: () => changeHost('all')
  })
  if (startOnly) filterChips.push({
    key: 'start', label: m.statusFilterLabels.start + (tabCounts.start ? ' ' + tabCounts.start : ''),
    remove: m.removeFilter(m.queryFilters, m.issueStates.start), clear: () => changeStatus('all')
  })

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Heading level={2}>{m.panelTitle}</Heading>
        <Row gap="xs" align="center">
          <IconButton key="query:snapshot" icon="database" size="xs"
            variant={sourceNoticeOpen || settingsOpen ? 'outline' : 'ghost'}
            label={m.sourceStatusTooltip}
            tooltip={failure ? m.sourceStatusTooltip + ' · ' + failure : m.sourceStatusTooltip}
            onPress={() => set(querySectionAtom, sourceNoticeOpen || settingsOpen ? null : 'snapshot')} />
          <Button size="xs" variant="ghost" onPress={() => toggleLocale(locale)}>
            {m.languageToggleLabel}
          </Button>
          {refreshButton(m, refreshing, !!failure, () => void fetchSnapshot(true))}
        </Row>
      </Row>

      {sourceNoticeOpen && loadError ? (
        <Callout tone="danger" icon="error" title={m.degradedHostTitle}>
          <Text size="xs">{loadError}</Text>
        </Callout>
      ) : null}

      {sourceNoticeOpen && snap && sourceNotices(snap, m).map(({ status, title, body }) => (
        <Callout
          key={title}
          tone={sourceTone(status)}
          icon={status === 'unavailable' ? 'error' : 'warning'}
          title={title}
        >
          <Text size="xs">{body}</Text>
        </Callout>
      ))}

      {sourceNoticeOpen ? dataDetails(dataScope, id => {
        changeHost(id)
        set(querySectionAtom, null)
      }, () => {
        set(syncErrorAtom, false)
        set(querySectionAtom, 'settings')
      }) : null}

      {settingsOpen && snap ? syncSettings(snap.settings.enableGitHubSync, refreshing, read(syncErrorAtom),
        () => set(querySectionAtom, 'snapshot'),
        () => void changeGitHubSync(!snap.settings.enableGitHubSync), m) : null}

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
        <Box shrink={false}>
          <Button key="query:filters" icon="filter" size="sm" variant="outline"
            tone={filtersOpen || filterChips.length ? 'accent' : 'neutral'}
            onPress={() => set(querySectionAtom, filtersOpen ? null : 'filters')}>
            {m.queryFilters + (filterChips.length ? ' ' + filterChips.length : '')}
          </Button>
        </Box>
      </Box>

      {filtersOpen ? (
        <Box gap="xs" border radius="md" padding="sm">
          <Box columns={2} gap="sm">
            <Select label={m.projectFilterLabel} value={safeProjectValue} options={projectOptions}
              onChange={value => changeScope(value, hostId)} />
            {hostPicker(hosts, selected, changeHost, m)}
          </Box>
          <Row align="center" justify="between" gap="xs">
            <List label={m.statusFilterTooltips.start}>
              <ListItem key="filter:start" current={startOnly}
                onPress={() => changeStatus(startOnly ? 'all' : 'start')}>
                <Text size="xs" tone={startOnly ? 'accent' : 'neutral'}>
                  {m.statusFilterLabels.start + (tabCounts.start ? ' ' + tabCounts.start : '')}
                </Text>
              </ListItem>
            </List>
            <Row gap="xs">
              <Button key="query:reset" size="xs" variant="ghost" disabled={!filterChips.length}
                onPress={() => {
                  changeScope('all', 'all')
                  if (startOnly) changeStatus('all')
                }}>{m.resetScope}</Button>
              <Button key="query:collapse" size="xs" variant="outline"
                onPress={() => set(querySectionAtom, null)}>{m.collapseFilters}</Button>
            </Row>
          </Row>
        </Box>
      ) : filterChips.length ? (
        <Row gap="xs" wrap>
          {filterChips.map(chip => (
            <Box key={chip.key} direction="row" align="center" gap="xs" maxWidth="100%"
              background="accent" radius="full" paddingX="xs">
              <Box minWidth={0}><Text size="xs" tone="accent" truncate>{chip.label}</Text></Box>
              <Box shrink={false}>
                <IconButton key={'clear:' + chip.key} icon="close" size="xs" variant="ghost" tone="accent"
                  label={chip.remove} tooltip={chip.remove} onPress={chip.clear} />
              </Box>
            </Box>
          ))}
        </Row>
      ) : null}

      {snap ? (
        <Box direction="row" gap="none" border background="muted" radius="md">
          {statusTabs.map(tab => {
            const current = statusFilter === tab
            const count = tabCounts[tab]
            const label = m.statusFilterLabels[tab]
            // Reserve space for digits only on populated tabs, then share the remaining width.
            const width = label.length * (locale === 'zh-CN' ? 12 : 6.5) + (count ? 4 + String(count).length * 7 : 0)
            return (
              <Box key={tab} width={width} grow minWidth={0}>
                <List label={m.statusFilterTooltips[tab] + ' · ' + count}>
                  <ListItem key={'filter:' + tab} current={current} onPress={() => changeStatus(tab)}>
                    <Box direction="row" justify="center" minWidth={0}>
                      <Box shrink={false}>
                        <Text size="xs" weight={current ? 'semibold' : 'regular'} muted={!current}>
                          {label + (count ? ' ' + count : '')}
                        </Text>
                      </Box>
                    </Box>
                  </ListItem>
                </List>
              </Box>
            )
          })}
        </Box>
      ) : null}

      {query && !/^is:(waiting|stale)$/.test(query) &&
        (filtered.matchingSessions.size > 0 || visibleTrees.some(t => t.hits.length) || read(onlyMatchesAtom)) ? (
        <Switch label={m.agent.onlyMatches} checked={read(onlyMatchesAtom)}
          onChange={(value) => {
            dismissAgentSelection()
            resetPages()
            set(onlyMatchesAtom, value)
          }} />
      ) : null}

      {isolationNotice(snap, m)}
      {removalNotice()}
      {statusFilter === 'progress' && visibleTrees.length ? (
        <Text size="xs" muted>{m.extraTrees(visibleTrees.length)}</Text>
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
      ) : groups ?? (selected && !hostIssues.length && !hostTrees.length && selected.state !== 'local' && selected.state !== 'visible' ? (
        <Text size="xs" muted>{selected.state === 'omitted' ? m.host.missing : m.host.noCoverage}</Text>
      ) : completedOnly ? (
        <Text size="xs" muted>
          {snap.issues.some((issue) => issue.completed)
            ? m.completedNoMatches
            : snap.settings.enableGitHubSync ? m.completedEmpty : m.completedSyncOff}
        </Text>
      ) : query && detached.length ? null : !snap.issues.length && !trees.length && !query && outsideProject ? (
        <EmptyState icon="bug" title={m.emptyTitle} description={m.emptyBody} />
      ) : (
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
              changeScope('all', 'all')
              set(statusFilterAtom, 'all')
            }}
          >
            {m.clearFilters}
          </Button>
        </EmptyState>
      ))}

      {snap && detached.length > 0 ? (
        <Collapsible
          title={m.detachedSectionTitle(detached.length)}
          description={m.detachedSectionDesc}
          open={detachedView.open} onChange={detachedView.onChange}
        >
          {detachedView.open ? detachedPage.items.map(agent => detachedAgentRow(agent, m, snap)) : null}
          {detachedView.open ? detachedPage.controls : null}
        </Collapsible>
      ) : null}
    </Stack>
  )
}
