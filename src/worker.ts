import type { Disposable, JsonValue } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { lstat } from 'node:fs/promises'
import { artworkDirectory, artworkKeys, type AgentArtwork } from './domain/agent-artwork'
import { runAgentAction } from './worker/agent-actions'
import { ActivityTracker, type HostAgentListItem } from './domain/activity'
import {
  reconcileSnapshot,
  type HostProjectRecord,
  type HostWorkspaceRecord
} from './domain/grouping'
import { resolveAndNavigate } from './domain/navigation'
import { getMessages, resolveLocale } from './i18n'
import type {
  AgentRecord,
  LanguageSetting,
  MonitorSettingsSnapshot,
  MonitorSnapshot,
  SourceStatus
} from './protocol'
import { defaultCliDiscoverer, type CliDiscoverer } from './worker/cli-discovery'
import { GitHubStatusClient, type GitHubIssueQueryTarget } from './worker/github-client'
import { WorkflowFeedReader } from './worker/workflow-feed'
import type { RawGitHubRepoSnapshot } from './domain/github-reconcile'
import { redactDisplayText, type WorkflowEventV1 } from './domain/workflow-events'
import type { GitHubErrorKind } from './protocol'

const STORAGE_KEY_SNAPSHOT = 'issueMonitor.snapshot.v1'
const STORAGE_KEY_AGENTS = 'issueMonitor.agents.v1'
const STORAGE_KEY_WORKFLOW = 'issueMonitor.workflow.v1'
const STATUS_BAR_ITEM_ID = 'issue-summary'
const CLI_WORKTREE_LIMIT = 200
const CLI_TIMEOUT_MS = 6_000

export interface WorkerOptions {
  cliDiscoverer?: CliDiscoverer
  workflowFeedReader?: WorkflowFeedReader
  githubClient?: GitHubStatusClient
  now?: () => number
  localeHint?: string
}

interface StoredAgentCache {
  version: 1
  savedAt: number
  agents: AgentRecord[]
  dismissed?: [string, string][]
}

interface StoredWorkflowCache {
  version: 1
  savedAt: number
  events: WorkflowEventV1[]
}

function normalizeLanguage(value: unknown): LanguageSetting {
  if (value === 'en' || value === 'zh-CN' || value === 'auto') return value
  return 'auto'
}

function toJsonValue<T>(value: T): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function isMonitorSnapshot(value: unknown): value is MonitorSnapshot {
  if (!value || typeof value !== 'object') return false
  const obj = value as Partial<MonitorSnapshot>
  return obj.version === 1 && Array.isArray(obj.issues) && Array.isArray(obj.unassignedWorkspaces)
}

function markSnapshotStale(snapshot: MonitorSnapshot): MonitorSnapshot {
  return {
    ...snapshot,
    loading: false,
    issues: snapshot.issues.map((issue) => ({
      ...issue,
      stale: true,
      worktrees: issue.worktrees.map((wt) => ({
        ...wt,
        stale: true,
        agents: wt.agents.map((a) => ({ ...a, live: false, stale: true }))
      })),
      agents: issue.agents.map((a) => ({ ...a, live: false, stale: true }))
    })),
    unassignedWorkspaces: snapshot.unassignedWorkspaces.map((ws) => ({
      ...ws,
      stale: true,
      agents: ws.agents.map((a) => ({ ...a, live: false, stale: true }))
    })),
    detachedAgents: snapshot.detachedAgents.map((a) => ({ ...a, live: false, stale: true })),
    sourceHealth: {
      ...snapshot.sourceHealth,
      host: 'stale',
      cli: snapshot.sourceHealth.cli === 'disabled' ? 'disabled' : 'stale',
      workflowFeed:
        snapshot.sourceHealth.workflowFeed === 'disabled' ? 'disabled' : 'stale',
      github:
        snapshot.sourceHealth.github === 'disabled' ? 'disabled' : 'stale'
    }
  }
}

export class IssueMonitorWorkerController {
  private readonly orca: OrcaWorkerApi
  private readonly cliDiscoverer: CliDiscoverer
  private readonly workflowReader: WorkflowFeedReader
  private readonly githubClient: GitHubStatusClient
  private readonly now: () => number
  private localeHint: string
  private readonly tracker = new ActivityTracker()
  private readonly disposables: Disposable[] = []

  private snapshot: MonitorSnapshot | null = null
  private readonly agentArtwork: AgentArtwork[] = []
  private actionPending = false
  private hostWorkspaces: HostWorkspaceRecord[] = []
  private hostProjects: HostProjectRecord[] = []
  private hostTruncated = false
  private hostStatus: SourceStatus = 'stale'
  private cliWorktrees: Awaited<ReturnType<CliDiscoverer>>['worktrees'] = null
  private cliTruncated = false
  private cliStatus: SourceStatus = 'stale'
  private omittedHosts: string[] = []
  private degradedReason: string | null = null
  private lastHostSyncAt: number | null = null
  private lastCliSyncAt: number | null = null
  private workflowEvents: WorkflowEventV1[] = []
  private workflowFeedStatus: SourceStatus = 'disabled'
  private lastWorkflowSyncAt: number | null = null
  private workflowRejectedCount = 0
  private workflowUnsupportedVersions: Array<string | number> = []
  private workflowDegradedReason: string | null = null
  private githubStatus: SourceStatus = 'disabled'
  private lastGitHubSyncAt: number | null = null
  private githubErrorKind: GitHubErrorKind | null = null
  private githubRepos: Map<string, RawGitHubRepoSnapshot> = new Map()
  private settings: MonitorSettingsSnapshot = {
    language: 'auto',
    enableCliDiscovery: true,
    showUnassignedByDefault: false,
    enableWorkflowFeed: false,
    enableGitHubSync: false
  }
  private cliPath = ''
  private workflowFeedPath = ''
  private ghPath = ''
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null
  // Tickets distinguish overlapping requests even when the host clock hasn't advanced.
  private readonly metadataTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly agentQueries = new Map<string, symbol>()

  private beginAgentQuery(workspaceId: string) {
    const ticket = Symbol()
    this.agentQueries.set(workspaceId, ticket)
    return () => !this.disposed && this.agentQueries.get(workspaceId) === ticket
  }

  private eventTimer?: ReturnType<typeof setTimeout>
  private lastPosted: MonitorSnapshot | null = null
  private statusSignature = ''
  private writes = Promise.resolve()
  private inFlightRefresh: Promise<MonitorSnapshot> | null = null
  private disposed = false

  constructor(orca: OrcaWorkerApi, options?: WorkerOptions) {
    this.orca = orca
    this.cliDiscoverer = options?.cliDiscoverer ?? defaultCliDiscoverer
    this.now = options?.now ?? (() => Date.now())
    this.workflowReader = options?.workflowFeedReader ?? new WorkflowFeedReader({ now: this.now })
    this.githubClient = options?.githubClient ?? new GitHubStatusClient({ now: this.now })
    this.localeHint = options?.localeHint ?? 'en'
  }

  async start(): Promise<void> {
    // Check the bounded catalog once per load. Missing icons use the native fallback.
    const localEntry = (path: string) => lstat(new URL('../' + path, import.meta.url)).catch(() => null)
    if ((await localEntry('assets'))?.isDirectory() && (await localEntry(artworkDirectory))?.isDirectory()) {
      const files = await Promise.all(artworkKeys.map((key) => localEntry(`${artworkDirectory}/${key}.png`)))
      files.forEach((file, i) => {
        if (file?.isFile() && file.size > 0 && file.size <= 512 * 1024) this.agentArtwork.push(artworkKeys[i])
      })
    }
    await this.loadSettings()
    await this.restoreCache()

    this.disposables.push(
      this.orca.panels.handle('issues.snapshot', async (input) => {
        const localeChanged =
          typeof input?.locale === 'string' &&
          input.locale.trim().length > 0 &&
          input.locale !== this.localeHint
        if (localeChanged && input?.locale) {
          this.localeHint = input.locale
        }
        if (input?.force || !this.snapshot || this.lastHostSyncAt === null) {
          return this.refresh('panel-request')
        }
        if (localeChanged) {
          await this.updateStatusBar(this.snapshot)
        }
        return this.snapshot
      }),
      this.orca.panels.handle('issues.refresh', async (input) => {
        if (typeof input?.locale === 'string' && input.locale.trim().length > 0) {
          this.localeHint = input.locale
        }
        return this.refresh(input?.reason ?? 'manual-refresh')
      }),
      this.orca.panels.handle('issues.navigate', async (input) => {
        return resolveAndNavigate(
          { api: this.orca.api, host: this.orca.host },
          this.snapshot,
          input
        )
      }),
      this.orca.panels.handle('issues.agentAction', async (request, context) => {
        const snapshot = this.snapshot
        if (!snapshot || this.actionPending || this.inFlightRefresh) return 'changed'
        this.actionPending = true
        try {
          return await runAgentAction(this.orca, snapshot, request,
            () => !context.signal.aborted && !this.disposed && !this.inFlightRefresh &&
              this.snapshot === snapshot,
            async (records) => {
              this.tracker.forgetRecords(records)
              await this.publishSnapshot(this.rebuildSnapshotFromState(), true)
            })
        } finally {
          this.actionPending = false
        }
      }),
      this.orca.commands.register('issue-monitor.refresh', async () => {
        const next = await this.refresh('command')
        const locale = resolveLocale(this.settings.language, this.localeHint)
        const m = getMessages(locale)
        return m.statusBarTooltip(
          next.uniqueIssueCount,
          next.attentionIssueCount,
          next.workingIssueCount,
          this.isDegraded(next)
        )
      }),
      this.orca.events.on('agent.status.changed', async (payload) => {
        const result = this.tracker.applyEvent(payload)
        if (!result.applied) return
        const id = payload.workspaceListId ?? payload.workspaceId
        if (id) {
          this.agentQueries.delete(id)
          if (this.tracker.needsMetadata(result.sessionKey)) this.queueMetadata(id)
        }
        const state = payload.mainAgent?.state ?? payload.state
        await this.publishEvent(state === 'blocked' || state === 'waiting')
      }),
      this.orca.events.on('workspace.created', async () => {
        await this.refresh('workspace.created')
      }),
      this.orca.events.on('workspace.removed', async (payload) => {
        const removedId = payload.workspaceListId ?? payload.workspaceId
        if (removedId) {
          this.agentQueries.delete(removedId)
          clearTimeout(this.metadataTimers.get(removedId))
          this.metadataTimers.delete(removedId)
          this.tracker.markWorkspaceRemoved(removedId)
        }
        await this.refresh('workspace.removed')
      }),
      this.orca.events.on('workspace.changed', async () => {
        await this.refreshFocusedWorkspaceAgents()
      }),
      this.orca.settings.onDidChange(async () => {
        await this.loadSettings()
        await this.refresh('settings-changed')
      })
    )

    // Rebuild live state on activation immediately; never leave cached stale data unrefreshed.
    await this.refresh('activation')
  }

  private queueMetadata(workspaceId: string) {
    if (this.orca.api.minor < 10 || !this.orca.host.has('agents.list') ||
        this.metadataTimers.has(workspaceId)) return
    const timer = setTimeout(async () => {
      try {
        const { agents } = await this.orca.host.call('agents.list', { workspaceId })
        if (this.disposed || this.metadataTimers.get(workspaceId) !== timer) return
        if (this.tracker.enrichAgents(workspaceId, agents)) {
          await this.publishSnapshot(this.rebuildSnapshotFromState(), true)
        }
      } catch {
        // An unavailable enrichment must not delay status or change discovery health.
      } finally {
        if (this.metadataTimers.get(workspaceId) === timer) this.metadataTimers.delete(workspaceId)
      }
    }, 60)
    this.metadataTimers.set(workspaceId, timer)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.eventTimer) {
      clearTimeout(this.eventTimer)
      this.eventTimer = undefined
      if (this.snapshot) this.persistSnapshot(this.snapshot)
    }
    for (const timer of this.metadataTimers.values()) clearTimeout(timer)
    this.metadataTimers.clear()
    if (this.watchDebounceTimer !== null) {
      clearTimeout(this.watchDebounceTimer)
      this.watchDebounceTimer = null
    }
    this.workflowReader.stopWatch()
    for (const d of this.disposables) {
      try {
        d.dispose()
      } catch {
        // ignore disposal errors
      }
    }
    this.disposables.length = 0
    await this.writes
  }

  private async loadSettings(): Promise<void> {
    try {
      const all = await this.orca.settings.get()
      this.settings = {
        language: normalizeLanguage(all.language),
        enableCliDiscovery:
          typeof all.enableCliDiscovery === 'boolean' ? all.enableCliDiscovery : true,
        showUnassignedByDefault:
          typeof all.showUnassignedByDefault === 'boolean'
            ? all.showUnassignedByDefault
            : false,
        enableWorkflowFeed:
          typeof all.enableWorkflowFeed === 'boolean' ? all.enableWorkflowFeed : false,
        enableGitHubSync:
          typeof all.enableGitHubSync === 'boolean' ? all.enableGitHubSync : false
      }
      this.cliPath = typeof all.cliPath === 'string' ? all.cliPath : ''
      this.workflowFeedPath = typeof all.workflowFeedPath === 'string' ? all.workflowFeedPath : ''
      this.ghPath = typeof all.ghPath === 'string' ? all.ghPath : ''
    } catch {
      // Keep safe defaults if settings:own is not yet available
    }
  }

  private async restoreCache(): Promise<void> {
    try {
      const [cachedSnap, cachedAgents, cachedWorkflow] = await Promise.all([
        this.orca.storage.get(STORAGE_KEY_SNAPSHOT),
        this.orca.storage.get(STORAGE_KEY_AGENTS),
        this.orca.storage.get(STORAGE_KEY_WORKFLOW)
      ])
      if (
        cachedAgents &&
        typeof cachedAgents === 'object' &&
        'agents' in cachedAgents &&
        Array.isArray((cachedAgents as unknown as StoredAgentCache).agents)
      ) {
        const cache = cachedAgents as unknown as StoredAgentCache
        this.tracker.restoreFromCache(cache.agents, cache.dismissed)
      }
      if (
        cachedWorkflow &&
        typeof cachedWorkflow === 'object' &&
        'events' in cachedWorkflow &&
        Array.isArray((cachedWorkflow as unknown as StoredWorkflowCache).events)
      ) {
        const wf = cachedWorkflow as unknown as StoredWorkflowCache
        this.workflowReader.restoreFromCache(wf.events, wf.savedAt ?? null)
        this.workflowEvents = this.workflowReader.getLastValidEvents()
        this.lastWorkflowSyncAt = wf.savedAt ?? null
      }
      if (isMonitorSnapshot(cachedSnap)) {
        this.snapshot = markSnapshotStale(cachedSnap)
        this.snapshot.agentArtwork = this.agentArtwork
      }
    } catch {
      // Storage cache is purely best-effort
    }
  }

  async refresh(reason: string): Promise<MonitorSnapshot> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh
    }
    this.inFlightRefresh = this.performRefresh(reason).finally(() => {
      this.inFlightRefresh = null
    })
    return this.inFlightRefresh
  }

  private async performRefresh(reason: string): Promise<MonitorSnapshot> {
    const syncTime = this.now()
    await this.loadSettings()

    // 1. Read Host workspaces and projects
    try {
      const includeStatus = this.orca.api.minor >= 7
      const wsRes = includeStatus
        ? await this.orca.host.call('workspace.list', { includeStatus: true })
        : await this.orca.host.call('workspace.list')
      this.hostWorkspaces = wsRes.workspaces
      this.hostTruncated = Boolean(wsRes.truncated)
      this.hostStatus = this.hostTruncated ? 'partial' : 'ok'
      this.lastHostSyncAt = syncTime
    } catch (err) {
      this.hostStatus = 'unavailable'
      this.degradedReason = `host-workspace-list-failed:${reason}`
      this.tracker.markAllStale()
      this.orca.log(`workspace.list failed: ${redactDisplayText(String(err), 200)}`)
    }

    if (this.orca.host.has('project.list')) {
      try {
        const projRes = await this.orca.host.call('project.list')
        this.hostProjects = projRes.projects
      } catch {
        // Project names are optional enrichment
      }
    }

    // 2. Read linked GitHub issues via local Orca CLI (opt-in setting, strictly read-only)
    if (!this.settings.enableCliDiscovery) {
      this.cliWorktrees = null
      this.cliTruncated = false
      this.omittedHosts = []
      this.cliStatus = 'disabled'
      this.degradedReason = 'cli-disabled'
    } else {
      const cliRes = await this.cliDiscoverer({
        cliPath: this.cliPath,
        limit: CLI_WORKTREE_LIMIT,
        timeoutMs: CLI_TIMEOUT_MS
      })
      this.cliStatus = cliRes.status
      this.cliTruncated = cliRes.truncated
      this.omittedHosts = cliRes.omittedHosts
      // Preserve prior associations through previousSnapshot, explicitly marked stale.
      this.cliWorktrees = cliRes.worktrees
      if (cliRes.worktrees !== null) {
        this.lastCliSyncAt = cliRes.observedAt
      }
      if (cliRes.reason) {
        this.degradedReason = cliRes.reason
      } else if (this.hostStatus === 'ok') {
        this.degradedReason = null
      }
    }

    // 3. Read opt-in bounded local workflow progress feed (never runs when disabled)
    const wfRes = await this.workflowReader.read({
      enabled: this.settings.enableWorkflowFeed,
      path: this.workflowFeedPath
    })
    this.workflowFeedStatus = wfRes.status
    this.workflowEvents = wfRes.events
    this.lastWorkflowSyncAt = wfRes.lastSyncAt
    this.workflowRejectedCount = wfRes.rejectedCount
    this.workflowUnsupportedVersions = wfRes.unsupportedVersions
    this.workflowDegradedReason = wfRes.reason

    this.workflowReader.ensureWatch(
      this.settings.enableWorkflowFeed,
      this.workflowFeedPath,
      () => {
        if (this.disposed) return
        if (this.watchDebounceTimer !== null) clearTimeout(this.watchDebounceTimer)
        this.watchDebounceTimer = setTimeout(() => {
          this.watchDebounceTimer = null
          if (!this.disposed) void this.refresh('workflow-feed-changed')
        }, 150)
      }
    )

    // 4. Reconcile live agents per workspace
    await this.reconcileAllWorkspaceAgents(syncTime)

    // 5. Reconcile opt-in read-only GitHub issue, PR & CI status (batched & cached per repo)
    const provisional = this.rebuildSnapshotFromState()
    const ghTargets: GitHubIssueQueryTarget[] = provisional.issues.map((issue) => ({
      host: issue.host,
      owner: issue.owner,
      repo: issue.repo,
      repoFullName: issue.repoFullName,
      number: issue.number
    }))
    const ghRes = await this.githubClient.sync({
      enabled: this.settings.enableGitHubSync,
      ghPath: this.ghPath,
      targets: ghTargets,
      force: reason === 'panel-button' || reason === 'manual-refresh' || reason === 'command'
    })
    this.githubStatus = ghRes.status
    this.githubRepos = ghRes.repos
    this.lastGitHubSyncAt = ghRes.lastSyncAt
    this.githubErrorKind = ghRes.errorKind

    const next = this.rebuildSnapshotFromState()
    await this.publishSnapshot(next, true)
    return next
  }

  private async reconcileAllWorkspaceAgents(observedAt: number): Promise<void> {
    if (this.hostStatus === 'unavailable') return

    const canQueryByWorkspace =
      this.orca.host.has('agents.list') && this.orca.api.minor >= 10

    if (canQueryByWorkspace) {
      const query = async (ws: HostWorkspaceRecord) => {
        const current = this.beginAgentQuery(ws.id)
        try {
          const res = await this.orca.host.call('agents.list', { workspaceId: ws.id })
          return { current, ws, agents: res.agents as HostAgentListItem[], ok: true }
        } catch {
          return { current, ws, agents: null, ok: false }
        }
      }
      const results = []
      // Bound host pressure without changing the order in which results are reconciled.
      for (let index = 0; index < this.hostWorkspaces.length; index += 8) {
        if (this.disposed) return
        results.push(...await Promise.all(this.hostWorkspaces.slice(index, index + 8).map(query)))
      }

      // A failed agent enumeration must not look like an authoritative empty list.
      if (results.some((item) => item.current() && !item.ok)) this.hostStatus = 'partial'
      for (const item of results) {
        if (!item.current()) continue
        if (item.ok && item.agents) {
          this.tracker.reconcileWorkspaceAgents(
            item.ws.id,
            item.agents,
            observedAt,
            !this.hostTruncated
          )
          if (item.agents.length === 0 && item.ws.status) {
            this.tracker.applyWorkspaceStatusFallback(item.ws.id, item.ws.status, observedAt)
          }
        } else {
          this.tracker.reconcileWorkspaceAgents(item.ws.id, [], observedAt, false)
          if (item.ws.status) {
            this.tracker.applyWorkspaceStatusFallback(item.ws.id, item.ws.status, observedAt)
          }
        }
      }
      return
    }

    // Fallback for Orca hosts older than API 1.10: focused workspace agents + workspace.list status
    await this.refreshFocusedWorkspaceAgents(false)
    for (const ws of this.hostWorkspaces) {
      if (ws.status) {
        this.tracker.applyWorkspaceStatusFallback(ws.id, ws.status, observedAt)
      }
    }
  }

  private async refreshFocusedWorkspaceAgents(broadcast = true): Promise<void> {
    if (!this.orca.host.has('agents.list') || !this.orca.host.has('workspace.readContext')) {
      return
    }
    try {
      const ctx = await this.orca.host.call('workspace.readContext')
      if (!ctx?.workspaceId) return
      const current = this.beginAgentQuery(ctx.workspaceId)
      const observedAt = this.now()
      const scoped = this.orca.api.minor >= 10
      const res = scoped
        ? await this.orca.host.call('agents.list', { workspaceId: ctx.workspaceId })
        : await this.orca.host.call('agents.list')
      if (!scoped && (await this.orca.host.call('workspace.readContext'))?.workspaceId !== ctx.workspaceId) return
      if (!current()) return
      this.tracker.reconcileWorkspaceAgents(
        ctx.workspaceId,
        res.agents,
        observedAt,
        !this.hostTruncated
      )
      if (broadcast && this.snapshot) {
        const next = this.rebuildSnapshotFromState()
        await this.publishSnapshot(next, false)
      }
    } catch {
      // Focused context refresh is opportunistic
    }
  }

  private rebuildSnapshotFromState(): MonitorSnapshot {
    const agentsByWorkspace = new Map<string, AgentRecord[]>()
    for (const agent of this.tracker.getAll()) {
      if (!agent.workspaceId || agent.detached) continue
      const list = agentsByWorkspace.get(agent.workspaceId) ?? []
      list.push(agent)
      agentsByWorkspace.set(agent.workspaceId, list)
    }

    const next = reconcileSnapshot({
      now: this.now(),
      hostWorkspaces: this.hostWorkspaces,
      hostProjects: this.hostProjects,
      hostTruncated: this.hostTruncated,
      hostStatus: this.hostStatus,
      cliWorktrees: this.cliWorktrees,
      cliTruncated: this.cliTruncated,
      cliStatus: this.cliStatus,
      omittedHosts: this.omittedHosts,
      degradedReason: this.degradedReason,
      lastHostSyncAt: this.lastHostSyncAt,
      lastCliSyncAt: this.lastCliSyncAt,
      workflowFeedStatus: this.workflowFeedStatus,
      lastWorkflowSyncAt: this.lastWorkflowSyncAt,
      workflowEvents: this.workflowEvents,
      workflowFeedStale: this.workflowFeedStatus === 'stale',
      workflowEventCount: this.workflowEvents.length,
      workflowRejectedCount: this.workflowRejectedCount,
      workflowUnsupportedVersions: this.workflowUnsupportedVersions,
      workflowDegradedReason: this.workflowDegradedReason,
      githubStatus: this.githubStatus,
      lastGitHubSyncAt: this.lastGitHubSyncAt,
      githubErrorKind: this.githubErrorKind,
      githubRepos: this.githubRepos,
      agentsByWorkspace,
      detachedAgents: this.tracker.getDetached(),
      previousSnapshot: this.snapshot,
      settings: this.settings
    })
    if (this.agentArtwork.length) next.agentArtwork = this.agentArtwork
    return next
  }

  private isUnavailable(snapshot: MonitorSnapshot): boolean {
    return (
      snapshot.sourceHealth.host === 'unavailable' ||
      snapshot.sourceHealth.cli === 'unavailable'
    )
  }

  private isDegraded(snapshot: MonitorSnapshot): boolean {
    const wf = snapshot.sourceHealth.workflowFeed
    const gh = snapshot.sourceHealth.github
    return (
      this.isUnavailable(snapshot) ||
      snapshot.sourceHealth.host === 'stale' ||
      snapshot.sourceHealth.host === 'partial' ||
      snapshot.sourceHealth.cli === 'stale' ||
      snapshot.sourceHealth.cli === 'partial' ||
      wf === 'stale' ||
      wf === 'partial' ||
      wf === 'unavailable' ||
      gh === 'stale' ||
      gh === 'partial' ||
      gh === 'unavailable' ||
      snapshot.sourceHealth.hostTruncated ||
      snapshot.sourceHealth.cliTruncated
    )
  }

  // Always invalidate stale confirmation tokens immediately. Only presentation and
  // disk I/O are batched. A fixed window keeps continuous work from starving updates.
  private async publishEvent(urgent: boolean) {
    if (this.disposed) return
    const next = this.rebuildSnapshotFromState()
    this.snapshot = next
    if (!this.eventTimer) {
      this.eventTimer = setTimeout(() => {
        this.eventTimer = undefined
        if (this.disposed || !this.snapshot) return
        void this.publishSnapshot(this.snapshot, true)
      }, 60)
    }
    if (urgent) await this.broadcast(next)
  }

  private async broadcast(snapshot: MonitorSnapshot) {
    if (this.lastPosted === snapshot) return
    this.lastPosted = snapshot
    this.orca.panels.post('issues.updated', snapshot)
    await this.updateStatusBar(snapshot)
  }

  private async publishSnapshot(snapshot: MonitorSnapshot, persist: boolean): Promise<void> {
    if (this.disposed) return
    this.snapshot = snapshot
    if (persist && this.eventTimer) {
      clearTimeout(this.eventTimer)
      this.eventTimer = undefined
    }
    if (persist) this.persistSnapshot(snapshot)
    await this.broadcast(snapshot)
    if (persist) await this.writes
  }

  private persistSnapshot(snapshot: MonitorSnapshot) {
    const records = this.tracker.getAll().slice(0, 200)
    const dismissed = this.tracker.getDismissed()
    const events = this.workflowReader.getLastValidEvents().slice(0, 500)
    // A slow write must never restore records after a later removal.
    this.writes = this.writes.then(async () => {
      try {
        const agentCache: StoredAgentCache = {
          version: 1,
          savedAt: snapshot.generatedAt,
          agents: records,
          dismissed
        }
        const workflowCache: StoredWorkflowCache = {
          version: 1,
          savedAt: snapshot.sourceHealth.lastWorkflowSyncAt ?? snapshot.generatedAt,
          events
        }
        await Promise.all([
          this.orca.storage.set(STORAGE_KEY_SNAPSHOT, toJsonValue(snapshot)),
          this.orca.storage.set(STORAGE_KEY_AGENTS, toJsonValue(agentCache)),
          this.orca.storage.set(STORAGE_KEY_WORKFLOW, toJsonValue(workflowCache))
        ])
      } catch {
        // Persistence errors must not break live updates
      }
    })
  }

  private async updateStatusBar(snapshot: MonitorSnapshot): Promise<void> {
    if (!this.orca.host.has('statusBar.update')) return
    const locale = resolveLocale(this.settings.language, this.localeHint)
    const m = getMessages(locale)
    const unavailable = this.isUnavailable(snapshot)
    const degraded = this.isDegraded(snapshot)

    const tone =
      snapshot.attentionIssueCount > 0
        ? 'warning'
        : unavailable
          ? 'danger'
          : snapshot.workingIssueCount > 0
            ? 'accent'
            : 'neutral'

    const text = m
      .statusBarText(
        snapshot.uniqueIssueCount,
        snapshot.attentionIssueCount,
        snapshot.workingIssueCount,
        unavailable
      )
      .slice(0, 64)
    const tooltip = m
      .statusBarTooltip(
        snapshot.uniqueIssueCount,
        snapshot.attentionIssueCount,
        snapshot.workingIssueCount,
        degraded
      )
      .slice(0, 256)

    const signature = JSON.stringify([text, tone, tooltip])
    if (signature === this.statusSignature) return
    this.statusSignature = signature
    try {
      await this.orca.host.call('statusBar.update', {
        id: STATUS_BAR_ITEM_ID,
        text,
        icon: 'bug',
        tone,
        tooltip
      })
    } catch {
      if (this.statusSignature === signature) this.statusSignature = ''
      // Status bar may be unavailable in headless or test environments
    }
  }
}

let activeController: IssueMonitorWorkerController | null = null

export async function activateWithOptions(
  orca: OrcaWorkerApi,
  options?: WorkerOptions
): Promise<void> {
  await activeController?.dispose()
  activeController = new IssueMonitorWorkerController(orca, options)
  return activeController.start()
}

export default function activate(orca: OrcaWorkerApi): Promise<void> {
  return activateWithOptions(orca)
}

export async function deactivate(): Promise<void> {
  const controller = activeController
  activeController = null
  await controller?.dispose()
}
