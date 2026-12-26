import { resolveTrial, type IsolationBinding } from './worker/isolation'
import type { IsolationReply, IsolationRequest } from './protocol'
import { collectPaired, compareSession, readHostPin, type PairedSnapshot } from './worker/paired'
import { agentStatus, agentTarget, canDismissRecord } from './domain/agent-display'
import { findAgentScope, type AgentScope } from './domain/agent-scope'
import { closeIdleTerminal, localCloseCli, type CloseCli } from './worker/idle-terminal'
import { filterCachedWorkspaces, isBotHome } from './domain/bot-homes'
import { REMOTE_FRESH_MS } from './domain/hosts'
import type { Disposable, JsonValue } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { lstat } from 'node:fs/promises'
import { artworkDirectory, artworkKeys, type AgentArtwork } from './domain/agent-artwork'
import { runAgentAction, verifyIdleTarget } from './worker/agent-actions'
import { ActivityTracker, buildSessionKey, summarizeIssueActivity, type HostAgentListItem } from './domain/activity'
import {
  reconcileSnapshot,
  type HostProjectRecord,
  type HostWorkspaceRecord
} from './domain/grouping'
import { resolveAndNavigate } from './domain/navigation'
import { nextEvidenceExpiry } from './domain/issue-status'
import { getMessages, resolveLocale } from './i18n'
import type {
  AgentActionResult,
  AgentRecord,
  LanguageSetting,
  MonitorSettingsSnapshot,
  MonitorSnapshot,
  SourceStatus
} from './protocol'
import { defaultCliDiscoverer, type CliDiscoverer } from './worker/cli-discovery'
import { GitHubStatusClient, type GitHubSyncResult } from './worker/github-client'
import { syncGitHubHosts, type HostClient } from './worker/github-hosts'
import { pairedGitHub } from './worker/guest-github'
import { WorkflowFeedReader } from './worker/workflow-feed'
import { redactDisplayText, type WorkflowEventV1 } from './domain/workflow-events'
import type { GitHubErrorKind } from './protocol'

const STORAGE_KEY_SNAPSHOT = 'issueMonitor.snapshot.v1'
const STORAGE_KEY_AGENTS = 'issueMonitor.agents.v1'
const STORAGE_KEY_WORKFLOW = 'issueMonitor.workflow.v1'
const STATUS_BAR_ITEM_ID = 'issue-summary'
const CLI_WORKTREE_LIMIT = 200
const CLI_TIMEOUT_MS = 6_000
const AUTO_SYNC_MS = 30_000

// Only publish an intermediate view if Agent activity actually changed. Compare
// per Issue, since two Issues can exchange places without changing any totals.
function issueActivityChanged(previous: MonitorSnapshot, next: MonitorSnapshot) {
  const prior = new Map(previous.issues.map(i => [i.canonicalKey, i.agents]))
  for (const issue of next.issues) {
    const rows = prior.get(issue.canonicalKey) ?? []
    prior.delete(issue.canonicalKey)
    if (rows.length !== issue.agents.length || issue.agents.some((a, index) => {
      const old = rows[index]
      return old.sessionKey !== a.sessionKey || old.remoteHostId !== a.remoteHostId ||
        old.workspaceId !== a.workspaceId || old.activityState !== a.activityState || agentStatus(old) !== agentStatus(a)
    })) return true
  }
  return [...prior.values()].some(rows => rows.length > 0)
}

function scheduleInterval(run: () => Promise<void>, ms: number): Disposable {
  const timer = setInterval(run, ms)
  return { dispose: () => clearInterval(timer) }
}

export interface WorkerOptions {
  closeCli?: CloseCli
  scheduleInterval?: typeof scheduleInterval
  isolation?: IsolationBinding
  cliDiscoverer?: CliDiscoverer
  pairedReader?: (local: Awaited<ReturnType<CliDiscoverer>>) => Promise<PairedSnapshot | undefined>
  workflowFeedReader?: WorkflowFeedReader
  githubClient?: GitHubStatusClient
  remoteGitHub?: HostClient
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
    attentionIssueCount: 0,
    workingIssueCount: 0,
    issues: snapshot.issues.map((issue) => ({
      ...issue,
      ...summarizeIssueActivity([], issue.lastObservedAt),
      github: null,
      githubSources: [],
      githubConflict: false,
      completed: false,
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
      hosts: snapshot.sourceHealth.hosts?.map(h => ({ ...h, state: 'unknown' })),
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
  private readonly isolation?: IsolationBinding
  private challenge?: { key: string; nonce: string; at: number; snapshot: MonitorSnapshot }
  private trialLocked = false
  private readonly orca: OrcaWorkerApi
  private readonly cliDiscoverer: CliDiscoverer
  private readonly pairedReader: WorkerOptions['pairedReader']
  private readonly workflowReader: WorkflowFeedReader
  private readonly githubClient: GitHubStatusClient
  private readonly now: () => number
  private readonly every: typeof scheduleInterval
  private localeHint: string
  private readonly tracker = new ActivityTracker()
  private readonly detachedTracker = new ActivityTracker()
  // Session, terminal and pane handles are local to an execution host.
  private readonly remoteTrackers = new Map<string, ActivityTracker>()
  private readonly workspaceHosts = new Map<string, string | null>()
  private cliHosts: Awaited<ReturnType<CliDiscoverer>>['hosts'] = []
  private readonly disposables: Disposable[] = []

  private snapshot: MonitorSnapshot | null = null
  private readonly agentArtwork: AgentArtwork[] = []
  private actionPending = false
  private removalSequence = 0
  // Keep only the last single removal in memory, outside the persisted snapshots.
  private lastRemoval: { undoId: string; issueKey: string; record: AgentRecord } | null = null
  private hostWorkspaces: HostWorkspaceRecord[] = []
  private hostProjects: HostProjectRecord[] = []
  private hostTruncated = false
  private hostStatus: SourceStatus = 'stale'
  private cliWorktrees: Awaited<ReturnType<CliDiscoverer>>['worktrees'] = null
  private paired?: PairedSnapshot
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
  private githubResults = new Map<string, GitHubSyncResult>()
  private readonly remoteGitHub: HostClient
  private settings: MonitorSettingsSnapshot = {
    language: 'auto',
    enableCliDiscovery: true,
    showUnassignedByDefault: false,
    enableWorkflowFeed: false,
    enableGitHubSync: false
  }
  private cliPath = ''
  private localRuntime?: string
  private readonly closeCli?: CloseCli
  private readonly issuedCloses = new Map<string, number>()
  private workflowFeedPath = ''
  private ghPath = ''
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private readonly metadataTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly agentQueries = new Map<string, symbol>()
  private eventTimer?: ReturnType<typeof setTimeout>
  private evidenceTimer?: ReturnType<typeof setTimeout>
  private lastPosted: MonitorSnapshot | null = null
  private statusSignature = ''
  private writes = Promise.resolve(true)
  private inFlightRefresh: Promise<MonitorSnapshot> | null = null
  private disposed = false

  constructor(orca: OrcaWorkerApi, options?: WorkerOptions) {
    this.orca = orca
    this.isolation = options?.isolation
    this.closeCli = options?.closeCli
    this.cliDiscoverer = options?.cliDiscoverer ?? defaultCliDiscoverer
    this.now = options?.now ?? (() => Date.now())
    this.every = options?.scheduleInterval ?? scheduleInterval
    this.pairedReader = options?.pairedReader ?? (options?.cliDiscoverer ? undefined : async local => {
      const pin = await readHostPin(new URL('../.orca/paired-issue-host', import.meta.url))
      return collectPaired(local, pin, this.cliPath, this.now)
    })
    this.workflowReader = options?.workflowFeedReader ?? new WorkflowFeedReader({ now: this.now })
    this.githubClient = options?.githubClient ?? new GitHubStatusClient({ now: this.now })
    this.remoteGitHub = options?.remoteGitHub ?? (async id => {
      if (options?.cliDiscoverer || options?.pairedReader || !this.paired || this.paired.host.id !== id) return
      return pairedGitHub(this.paired, this.now)
    })
    this.localeHint = options?.localeHint ?? 'en'
  }

  private trackerFor(workspace: string) {
    const id = this.workspaceHosts.get(workspace)
    if (!id || this.omittedHosts.includes(id)) return undefined
    if (id === 'local') return this.tracker
    if (!this.remoteTrackers.has(id)) this.remoteTrackers.set(id, new ActivityTracker())
    return this.remoteTrackers.get(id)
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
      this.orca.panels.handle('issues.githubSync', async input => {
        if (input?.scope !== 'all-monitored-issues' || typeof input.enabled !== 'boolean') return false
        await this.orca.settings.set('enableGitHubSync', input.enabled)
        return await this.orca.settings.get('enableGitHubSync') === input.enabled
      }),
      this.orca.panels.handle('issues.refresh', async (input) => {
        if (typeof input?.locale === 'string' && input.locale.trim().length > 0) {
          this.localeHint = input.locale
        }
        return this.refresh(input?.reason ?? 'manual-refresh')
      }),
      this.orca.panels.handle('issues.compareSession', async input =>
        this.inFlightRefresh || this.disposed ? 'unverified' : compareSession(this.snapshot, input, this.now())),
      this.orca.panels.handle('issues.navigate', async (input) => {
        return resolveAndNavigate(
          { api: this.orca.api, host: this.orca.host },
          this.snapshot,
          input
        )
      }),
      ...(this.isolation ? [this.orca.panels.handle('issues.isolation', (request, context) =>
        this.trialAction(request, () => !context.signal.aborted))] : []),
      this.orca.panels.handle('issues.agentAction', async (request, context) => {
        const snapshot = this.snapshot
        if (!snapshot || this.actionPending || this.inFlightRefresh) return 'changed'
        this.actionPending = true
        try {
          let undoId: string | undefined
          let persisted = false
          // The tracker may already have accepted a newer event before the
          // panel redraws. Never dismiss a different incarnation of the key.
          if (request?.action === 'dismiss-stale' || request?.action === 'close-idle') {
            const ref = request.targets?.[0]
            const current = this.tracker.getAll().find(a => a.sessionKey === ref?.sessionKey)
            if (!current || agentTarget(current).revision !== ref.revision) return 'changed'
            if (request.action === 'close-idle' && this.issuedCloses.get(current.sessionKey) === current.stateStartedAt) {
              return 'closeUnknown'
            }
          }
          const stillCurrent = () => !context.signal.aborted && !this.disposed &&
            !this.inFlightRefresh && this.snapshot === snapshot
          const result = await runAgentAction(this.orca, snapshot, request, stillCurrent,
            async (records) => {
              this.tracker.forgetRecords(records)
              undoId = Date.now() + '-' + ++this.removalSequence
              this.lastRemoval = { undoId, issueKey: request.issueKey, record: records[0] }
              persisted = await this.publishSnapshot(this.rebuildSnapshotFromState({ record: records[0], restore: false }), true)
            }, (scope, agent) => this.closeIdle(snapshot, scope, agent, stillCurrent))
          return result === 'removed' && undoId ? { status: 'removed' as const, undoId, cacheWarning: !persisted } : result
        } finally {
          this.actionPending = false
        }
      }),
      this.orca.panels.handle('issues.undoRemoval', async (request, context) => {
        const saved = this.lastRemoval
        if (!saved || saved.undoId !== request?.undoId) return 'expired'
        const snapshot = this.snapshot
        if (!snapshot || this.actionPending || this.inFlightRefresh) return 'incomplete'
        const issue = findAgentScope(snapshot, saved.issueKey)
        if (!issue || !canDismissRecord(issue, saved.record)) return 'changed'
        this.actionPending = true
        try {
          if (context.signal.aborted || this.disposed || this.inFlightRefresh ||
              this.snapshot !== snapshot || this.lastRemoval !== saved) return 'incomplete'
          if (!this.tracker.restoreRemovedRecord(saved.record)) return 'changed'
          this.lastRemoval = null
          const persisted = await this.publishSnapshot(this.rebuildSnapshotFromState({ record: saved.record, restore: true }), true)
          return persisted ? 'restored' : 'restoredUncached'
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
        const id = payload.workspaceListId ?? payload.workspaceId
        const tracker = id ? this.trackerFor(id) : this.detachedTracker
        if (!tracker) return
        const result = tracker.applyEvent(payload)
        if (!result.applied) return
        if (id) {
          this.agentQueries.delete(id)
          if (tracker === this.tracker && tracker.needsMetadata(result.sessionKey)) this.queueMetadata(id)
        }
        await this.publishEvent(!!result.activityChanged)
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
          if (this.lastRemoval?.record.workspaceId === removedId) this.lastRemoval = null
          this.trackerFor(removedId)?.markWorkspaceRemoved(removedId)
        }
        await this.refresh('workspace.removed')
      }),
      this.orca.events.on('workspace.changed', async () => {
        await this.refreshFocusedWorkspaceAgents()
      }),
      this.orca.settings.onDidChange(async () => {
        // A refresh already in progress may have read the previous opt-in.
        if (this.inFlightRefresh) await this.inFlightRefresh
        if (!this.disposed) await this.refresh('settings-changed')
      })
    )

    // One timer per worker, regardless of how many panel instances are open.
    this.disposables.push(this.every(async () => {
      if (this.disposed || this.actionPending || this.inFlightRefresh) return
      await this.refresh('auto')
    }, AUTO_SYNC_MS))
    // Rebuild live state on activation without waiting for the first tick.
    await this.refresh('activation')
  }

  // Tickets distinguish overlapping requests even when the host clock hasn't advanced.
  private beginAgentQuery(workspaceId: string) {
    const ticket = Symbol()
    this.agentQueries.set(workspaceId, ticket)
    return () => !this.disposed && this.agentQueries.get(workspaceId) === ticket
  }

  private queueMetadata(workspaceId: string) {
    if (this.orca.api.minor < 10 || !this.orca.host.has('agents.list') ||
        this.metadataTimers.has(workspaceId)) return
    const timer = setTimeout(async () => {
      try {
        if (this.trackerFor(workspaceId) !== this.tracker) return
        const { agents } = await this.orca.host.call('agents.list', { workspaceId })
        if (this.disposed || this.metadataTimers.get(workspaceId) !== timer ||
            this.trackerFor(workspaceId) !== this.tracker) return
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
    if (this.evidenceTimer) clearTimeout(this.evidenceTimer)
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

  private async closeIdle(snapshot: MonitorSnapshot, scope: AgentScope, agent: AgentRecord,
    stillCurrent: () => boolean): Promise<AgentActionResult> {
    const tree = scope.worktrees.find(t => t.workspaceId === agent.workspaceId)
    const runtime = this.localRuntime
    if (!runtime || !tree || tree.kind !== 'worktree' || this.isolation ||
        (!this.closeCli && this.cliDiscoverer !== defaultCliDiscoverer)) return 'incomplete'
    const matches = this.cliWorktrees?.filter(w => w.path === tree.path && w.hostId === 'local')
    if (matches?.length !== 1 || matches[0].branch?.replace(/^refs\/heads\//, '') !== tree.branch) return 'changed'
    const turn = agent.stateStartedAt!
    const key = agent.sessionKey
    // Retire the matching anonymous startup alias too, so closing its named
    // occupant cannot make a previously hidden expired row reappear.
    const shadowKey = buildSessionKey({ workspaceId: agent.workspaceId, terminalId: agent.terminalId })
    const shadow = this.tracker.getAll().find(a => a.sessionKey === shadowKey &&
      a.paneKey === agent.paneKey && !this.tracker.getForSnapshot().some(row => row.sessionKey === shadowKey))
    const verdict = await closeIdleTerminal(this.closeCli ?? localCloseCli(this.cliPath), runtime, matches[0], agent,
      async () => stillCurrent() && !await verifyIdleTarget(this.orca, snapshot, scope, agent, true),
      () => {
        if (!stillCurrent() || this.localRuntime !== runtime || this.issuedCloses.get(key) === turn) return false
        this.issuedCloses.set(key, turn)
        return true
      })
    if (verdict !== 'closed') return verdict
    try {
      const { agents } = await this.orca.host.call('agents.list', { workspaceId: tree.workspaceId })
      if (agents.some(a => a.sessionId === agent.sessionId || a.terminalId === agent.terminalId)) return 'closeUnsynced'
      const rows = this.tracker.getAll()
      const current = rows.find(a => a.sessionKey === key)
      if (this.disposed || !current || current.workspaceId !== agent.workspaceId || current.paneReused ||
          current.rawState !== 'done' || current.stateStartedAt !== turn ||
          (current.terminalId && current.terminalId !== agent.terminalId)) return 'closeUnsynced'
      const alias = shadow && rows.find(a => a.sessionKey === shadowKey && !a.taskTitle &&
        agentTarget(a).revision === agentTarget(shadow).revision)
      this.tracker.forgetRecords(alias ? [agent, alias] : [agent])
      this.issuedCloses.delete(key)
      this.agentQueries.delete(tree.workspaceId)
      const next = this.rebuildSnapshotFromState({ record: agent, restore: false })
      const saved = await this.publishSnapshot(next, true)
      return saved ? 'closed' : 'closeUnsynced'
    } catch { return 'closeUnsynced' }
  }

  private async trialAction(request: IsolationRequest, active: () => boolean): Promise<IsolationReply> {
    const snapshot = this.snapshot
    const binding = this.isolation
    const blocked = { status: 'blocked' } as const
    if (!binding || !snapshot || this.trialLocked || this.actionPending || this.inFlightRefresh) return blocked
    const check = this.challenge
    if (request?.stage === 'cancel') {
      if (check?.nonce === request.nonce) this.challenge = undefined
      return blocked
    }
    this.challenge = undefined
    const target = resolveTrial(binding, snapshot, request, this.now())
    if (!target) return blocked
    const { scope, agent, tree } = target
    const key = JSON.stringify([request.scope, request.workspaceId, request.instance, request.sessionKey])
    const confirming = request.stage === 'confirm'
    if (confirming ? !check || check.snapshot !== snapshot || check.key !== key ||
        check.nonce !== request.nonce || this.now() < check.at || this.now() - check.at >= 30000
      : request.stage !== 'prepare' || request.nonce !== '') return blocked
    this.actionPending = true
    let verified = false
    try {
      if (agent && await verifyIdleTarget(this.orca, snapshot, scope, agent)) return blocked
      if (!active() || this.disposed || this.inFlightRefresh || this.snapshot !== snapshot ||
          this.now() >= binding.expiresAt || (confirming && this.now() - check!.at >= 30000)) return blocked
      // Do not retry an indeterminate command, even after the panel times out.
      this.trialLocked = confirming
      const reply = await binding.execute(request)
      if (reply.status === 'blocked' || reply.status === 'dirty') {
        this.trialLocked = false
        return { status: reply.status }
      }
      if (!confirming) {
        if (reply.status !== 'prepared' || !reply.nonce || !active() || this.snapshot !== snapshot) return blocked
        this.challenge = { key, nonce: reply.nonce, at: this.now(), snapshot }
        return { status: 'prepared', nonce: reply.nonce }
      }
      if (reply.status !== 'verified' || this.disposed) return { status: 'unknown' }
      verified = true
      if (this.inFlightRefresh) await this.inFlightRefresh
      if (agent) {
        // A newer turn can arrive while the adapter is reading back the exit.
        const current = this.tracker.getAll().find(a => a.sessionKey === agent.sessionKey)
        if (current && (current.workspaceId !== agent.workspaceId ||
            current.stateStartedAt !== agent.stateStartedAt || current.paneReused ||
            (current.terminalId && current.terminalId !== agent.terminalId))) return { status: 'unsynced' }
        this.tracker.forgetRecords([agent])
      } else {
        this.tracker.forgetRecords(tree.agents)
        this.tracker.releaseClosedTurns(tree.workspaceId, binding.agents)
      }
      if (this.lastRemoval?.record.workspaceId === tree.workspaceId) this.lastRemoval = null
      const fresh = await this.refresh('verified-isolation')
      await this.writes
      const [cached, records] = await Promise.all([
        this.orca.storage.get(STORAGE_KEY_SNAPSHOT), this.orca.storage.get(STORAGE_KEY_AGENTS)
      ])
      const clean = (s: MonitorSnapshot) => {
        const trees = [...s.issues.flatMap(i => i.worktrees), ...s.unassignedWorkspaces]
          .filter(t => t.workspaceId === tree.workspaceId && t.hostId === 'local')
        return s.sourceHealth.host === 'ok' && !s.sourceHealth.hostTruncated &&
          !s.detachedAgents.some(a => a.workspaceId === tree.workspaceId) &&
          (agent ? trees.length > 0 && trees.every(t => !t.stale &&
            !t.agents.some(a => a.sessionKey === agent.sessionKey)) : !trees.length)
      }
      const stored = records as unknown as StoredAgentCache
      if (!clean(fresh) || !isMonitorSnapshot(cached) || cached.isolation || !clean(cached) ||
          cached.uniqueIssueCount !== fresh.uniqueIssueCount ||
          cached.sourceHealth.hosts?.find(h => h.id === 'local')?.agents !==
            fresh.sourceHealth.hosts?.find(h => h.id === 'local')?.agents ||
          cached.generatedAt !== fresh.generatedAt || stored?.savedAt !== fresh.generatedAt ||
          !Array.isArray(stored.agents) || stored.agents.some(a => a.workspaceId === tree.workspaceId &&
            (!agent || a.sessionKey === agent.sessionKey))) return { status: 'unsynced' }
      this.trialLocked = false
      return { status: agent ? 'closed' : 'deleted' }
    } catch {
      return { status: verified ? 'unsynced' : 'unknown' }
    } finally {
      this.actionPending = false
    }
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
      // A previously enabled identity must not outlive an unreadable opt-in.
      this.settings.enableGitHubSync = false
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
        this.snapshot = markSnapshotStale(filterCachedWorkspaces(cachedSnap))
        delete this.snapshot.isolation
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
    this.inFlightRefresh = this.performRefresh(reason).catch(async () => {
      // Expected source failures already carry their own status. If discovery
      // aborted unexpectedly, keep the last snapshot but invalidate its evidence.
      this.hostStatus = 'stale'
      const stale = markSnapshotStale(this.snapshot ?? this.rebuildSnapshotFromState())
      await this.publishSnapshot(stale, false)
      return this.snapshot ?? stale
    }).finally(() => {
      this.inFlightRefresh = null
    })
    return this.inFlightRefresh
  }

  private async performRefresh(reason: string): Promise<MonitorSnapshot> {
    const syncTime = this.now()
    await this.loadSettings()

    // A watched development folder reloads automatically when switching back
    // from test fixtures. Allow that refresh to stay local and non-persistent.
    const localPreview = this.cliDiscoverer === defaultCliDiscoverer &&
      await lstat(new URL('../.orca/offline-preview', import.meta.url)).then(f => f.isFile(), () => false)

    // 1. Read Host workspaces and projects
    try {
      const includeStatus = this.orca.api.minor >= 7
      const wsRes = includeStatus
        ? await this.orca.host.call('workspace.list', { includeStatus: true })
        : await this.orca.host.call('workspace.list')
      this.hostWorkspaces = localPreview ? wsRes.workspaces.filter(w => w.hostId === 'local') : wsRes.workspaces
      this.workspaceHosts.clear()
      for (const ws of this.hostWorkspaces) {
        this.workspaceHosts.set(ws.id, this.workspaceHosts.has(ws.id) || isBotHome(ws) ? null : ws.hostId)
      }
      for (const id of this.remoteTrackers.keys()) {
        if (!this.hostWorkspaces.some(w => w.hostId === id)) this.remoteTrackers.delete(id)
      }
      this.hostTruncated = Boolean(wsRes.truncated || wsRes.statusTruncated)
      this.hostStatus = this.hostTruncated ? 'partial' : 'ok'
      this.lastHostSyncAt = syncTime
    } catch (err) {
      this.hostStatus = 'unavailable'
      this.degradedReason = `host-workspace-list-failed:${reason}`
      this.tracker.markAllStale()
      this.detachedTracker.markAllStale()
      for (const tracker of this.remoteTrackers.values()) tracker.markAllStale()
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
    let paired: Promise<PairedSnapshot | undefined> | undefined
    this.localRuntime = undefined
    if (!this.settings.enableCliDiscovery) {
      this.cliWorktrees = null
      this.cliTruncated = false
      this.omittedHosts = []
      this.cliHosts = []
      this.cliStatus = 'disabled'
      this.degradedReason = 'cli-disabled'
    } else {
      const cliRes = await this.cliDiscoverer({
        cliPath: this.cliPath,
        limit: CLI_WORKTREE_LIMIT,
        timeoutMs: CLI_TIMEOUT_MS
      })
      this.cliStatus = cliRes.status
      if (!localPreview && cliRes.hosts?.some(h => h.id === 'local')) this.localRuntime = cliRes.runtimeId
      this.cliTruncated = cliRes.truncated
      this.omittedHosts = cliRes.omittedHosts
      this.cliHosts = cliRes.hosts
      if (!localPreview && cliRes.hosts?.some(h => cliRes.omittedHosts.includes(h.id))) {
        paired = this.pairedReader?.(cliRes).catch(() => undefined)
      }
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
    this.paired = await paired

    // 5. Reconcile opt-in read-only GitHub issue, PR & CI status (batched per host, site and repo)
    const provisional = this.rebuildSnapshotFromState()
    const githubEnabled = !localPreview && this.settings.enableGitHubSync
    if (githubEnabled && this.lastPosted && issueActivityChanged(this.lastPosted, provisional)) {
      // Use the current evidence with its original expiry while GitHub catches up.
      await this.publishSnapshot(provisional, false)
    }
    const ghRes = await syncGitHubHosts(provisional.issues, githubEnabled,
      this.ghPath, this.githubClient, this.remoteGitHub)
    this.githubStatus = localPreview && this.settings.enableGitHubSync ? 'unavailable' : ghRes.status
    this.githubResults = ghRes.results
    this.lastGitHubSyncAt = ghRes.lastSyncAt
    this.githubErrorKind = ghRes.errorKind

    const next = this.rebuildSnapshotFromState()
    await this.publishSnapshot(next, !localPreview)
    // Events may have advanced the snapshot while storage or the status bar was busy.
    return this.snapshot ?? next
  }

  private async reconcileAllWorkspaceAgents(observedAt: number): Promise<void> {
    if (this.hostStatus === 'unavailable') return

    const canQueryByWorkspace =
      this.orca.host.has('agents.list') && this.orca.api.minor >= 10

    if (canQueryByWorkspace) {
      const query = async (ws: HostWorkspaceRecord) => {
        if (!this.trackerFor(ws.id)) return null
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
      if (results.some((item) => item?.current() && !item.ok)) this.hostStatus = 'partial'
      for (const item of results) {
        if (!item?.current()) continue
        const tracker = this.trackerFor(item.ws.id)
        if (!tracker) continue
        if (item.ok && item.agents) {
          tracker.reconcileWorkspaceAgents(
            item.ws.id,
            item.agents,
            observedAt,
            !this.hostTruncated
          )
          if (item.agents.length === 0 && item.ws.status) {
            tracker.applyWorkspaceStatusFallback(item.ws.id, item.ws.status, observedAt)
          }
        } else {
          tracker.reconcileWorkspaceAgents(item.ws.id, [], observedAt, false)
          if (item.ws.status) {
            tracker.applyWorkspaceStatusFallback(item.ws.id, item.ws.status, observedAt)
          }
        }
      }
      return
    }

    // Fallback for Orca hosts older than API 1.10: focused workspace agents + workspace.list status
    await this.refreshFocusedWorkspaceAgents(false)
    for (const ws of this.hostWorkspaces) {
      if (ws.status) {
        this.trackerFor(ws.id)?.applyWorkspaceStatusFallback(ws.id, ws.status, observedAt)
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
      const tracker = this.trackerFor(ctx.workspaceId)
      if (!tracker) return
      const current = this.beginAgentQuery(ctx.workspaceId)
      const observedAt = this.now()
      const scoped = this.orca.api.minor >= 10
      const res = scoped
        ? await this.orca.host.call('agents.list', { workspaceId: ctx.workspaceId })
        : await this.orca.host.call('agents.list')
      if (!scoped && (await this.orca.host.call('workspace.readContext'))?.workspaceId !== ctx.workspaceId) return
      if (!current() || tracker !== this.trackerFor(ctx.workspaceId)) return
      tracker.reconcileWorkspaceAgents(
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

  private rebuildSnapshotFromState(localHistoryChange?: { record: AgentRecord; restore: boolean }): MonitorSnapshot {
    const agentsByWorkspace = new Map<string, AgentRecord[]>()
    for (const [hostId, tracker] of [['local', this.tracker] as const, ...this.remoteTrackers]) {
      for (const agent of tracker.getForSnapshot()) {
        if (!agent.workspaceId || agent.detached || this.workspaceHosts.get(agent.workspaceId) !== hostId) continue
        const list = agentsByWorkspace.get(agent.workspaceId) ?? []
        list.push(agent)
        agentsByWorkspace.set(agent.workspaceId, list)
      }
    }

    // Merge only after local enumeration. A paired workspace must never be
    // supplied to the local SDK or treated as a local action destination.
    const paired = this.paired
    const covered = paired?.host.observedAt ? paired : undefined
    const omitted = this.omittedHosts.filter(id => id !== covered?.host.id)
    const resolved = covered && !omitted.length && this.degradedReason === 'cli-omitted-hosts'
    for (const [id, rows] of covered?.agents ?? []) agentsByWorkspace.set(id, rows)
    const next = reconcileSnapshot({
      now: this.now(),
      paired: paired?.host,
      excludedFolderKeys: covered?.excludedFolderKeys,
      hostWorkspaces: covered
        ? [...this.hostWorkspaces.filter(w => w.hostId !== covered.host.id), ...covered.workspaces]
        : this.hostWorkspaces,
      hostProjects: this.hostProjects,
      hostTruncated: this.hostTruncated,
      hostStatus: this.hostStatus,
      cliWorktrees: covered
        ? [...(this.cliWorktrees ?? []).filter(w => w.hostId !== covered.host.id), ...covered.worktrees]
        : this.cliWorktrees,
      cliHosts: this.cliHosts,
      cliTruncated: this.cliTruncated,
      cliStatus: resolved ? 'ok' : this.cliStatus,
      omittedHosts: omitted,
      degradedReason: resolved ? null : this.degradedReason,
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
      githubResults: this.githubResults,
      agentsByWorkspace,
      detachedAgents: [...this.tracker.getDetached(), ...this.detachedTracker.getDetached()],
      previousSnapshot: this.snapshot,
      localHistoryChange,
      settings: this.settings
    })
    const trial = this.isolation
    if (trial && this.now() < trial.expiresAt) {
      next.isolation = { workspaceId: trial.workspaceId, instance: trial.instance,
        sessions: trial.agents.map(a => 'session:' + a.sessionId) }
    }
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
      snapshot.sourceHealth.hosts?.some(h => h.state === 'partial' || h.state === 'truncated' ||
        h.state === 'unavailable' || (h.state === 'unknown' && h.observedAt !== null)) ||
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

  // Publish activity transitions immediately. Coalesce repeated signals and disk
  // writes in a fixed window so continuous work cannot starve updates.
  private async publishEvent(urgent: boolean) {
    if (this.disposed) return
    const next = this.rebuildSnapshotFromState()
    this.challenge = undefined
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

  private async publishSnapshot(snapshot: MonitorSnapshot, persist: boolean): Promise<boolean> {
    if (this.disposed) return false
    this.challenge = undefined
    this.snapshot = snapshot
    if (this.evidenceTimer) clearTimeout(this.evidenceTimer)
    let expiry = nextEvidenceExpiry(snapshot.issues, snapshot.generatedAt)
    for (const h of snapshot.sourceHealth.hosts ?? []) {
      if (h.id !== 'local' && h.observedAt && h.observedAt + REMOTE_FRESH_MS > snapshot.generatedAt) {
        expiry = Math.min(expiry, h.observedAt + REMOTE_FRESH_MS)
      }
    }
    if (Number.isFinite(expiry)) {
      // Reclassify the cached evidence locally, without polling GitHub or the host.
      this.evidenceTimer = setTimeout(() => {
        if (this.disposed || this.inFlightRefresh) return
        void this.publishSnapshot(this.rebuildSnapshotFromState(), false)
      }, Math.max(1, expiry - this.now()))
    }
    if (persist && this.eventTimer) {
      clearTimeout(this.eventTimer)
      this.eventTimer = undefined
    }
    if (persist) this.persistSnapshot(snapshot)
    const writes = this.writes
    await this.broadcast(snapshot)
    return persist ? writes : true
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
        const writes = await Promise.allSettled([
          this.orca.storage.set(STORAGE_KEY_SNAPSHOT, toJsonValue({ ...snapshot, isolation: undefined })),
          this.orca.storage.set(STORAGE_KEY_AGENTS, toJsonValue(agentCache)),
          this.orca.storage.set(STORAGE_KEY_WORKFLOW, toJsonValue(workflowCache))
        ])
        return writes[0].status === 'fulfilled' && writes[1].status === 'fulfilled'
      } catch {
        return false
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
