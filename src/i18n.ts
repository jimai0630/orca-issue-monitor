import type { IssueCategory, IssueReason } from './domain/issue-status'
import type {
  ActivityState,
  GitHubCiState,
  GitHubDeliveryPhase,
  GitHubErrorKind,
  GitHubPrState,
  LanguageSetting,
  LocalPrReadinessReason,
  LocalPrReadinessState,
  NextActionKind,
  ResolvedLocale,
  WorkflowPauseKind,
  WorkflowStageKind
} from './protocol'

const dataEnglish = {
  lastUpdate: 'Last update', unknown: 'Time unknown', failed: 'Sync failed',
  hostError: 'Host unavailable', partial: 'Partial data', githubGap: 'GitHub partial',
  githubError: 'GitHub unverified', cliError: 'Links unavailable',
  sync: (on: boolean): string => on ? 'GitHub sync on · Read only' : 'GitHub sync off',
  manage: 'Manage', settings: 'Sync settings', back: 'Back to status',
  allHosts: 'Changes apply to all hosts and projects, including those outside the current filters.',
  read: 'Read'
}
const dataChinese: typeof dataEnglish = {
  lastUpdate: '上次更新', unknown: '时间未知', failed: '同步失败',
  hostError: '主机读取失败', partial: '覆盖不全', githubGap: 'GitHub 部分未核实',
  githubError: 'GitHub 未核实', cliError: '关联读取失败',
  sync: on => on ? 'GitHub 同步已开启 · 只读' : 'GitHub 同步已关闭',
  manage: '管理设置', settings: '同步设置', back: '返回数据状态',
  allHosts: '设置对全部主机和项目生效，不受当前筛选限制。',
  read: '已读取'
}

const hostEnglish = {
  filter: 'Host', all: 'All hosts', local: 'Local', unknownHost: 'Unassigned host',
  readOnly: 'Read only', lastSeen: 'Last seen', noCoverage: 'No current workspace data',
  missing: 'The local snapshot does not cover this host. Its connection status is unknown.',
  agents: (n: number) => `${n} agent${n === 1 ? '' : 's'}`,
  counts: (n: number) => `${n} hosts`, omitted: (n: number) => `${n} not covered`,
  folders: (n: number) => `${n} agents in folder workspaces`,
  unmatched: (n: number) => `${n} agents without a verified worktree`,
  missingAgents: 'Agent list unavailable', back: 'All hosts',
  state: { paired: 'Read', partial: 'Partial', unavailable: 'Read unavailable', local: 'Local data', visible: 'Connection unknown', omitted: 'Not covered',
    truncated: 'Truncated', unknown: 'Status unknown' }
}

const hostChinese: typeof hostEnglish = {
  filter: '主机', all: '全部主机', local: '本机', unknownHost: '主机未识别',
  readOnly: '只读', lastSeen: '上次观测', noCoverage: '暂无当前工作区数据',
  missing: '本机快照未覆盖此主机，无法判断是否在线。',
  agents: n => `${n} Agent`,
  counts: n => `${n} 台主机`, omitted: n => `${n} 台未覆盖`,
  folders: n => `${n} 个 Agent 在文件夹工作区`,
  unmatched: n => `${n} 个 Agent 未匹配工作树`,
  missingAgents: 'Agent 列表不可用', back: '全部主机',
  state: { paired: '已读取', partial: '部分覆盖', unavailable: '本次读取失败', local: '本机可读', visible: '连接未知', omitted: '未覆盖', truncated: '已截断', unknown: '状态未知' }
}

const agentEnglish = {
  states: { running: 'Running', waiting: 'Waiting', completed: 'Completed', failed: 'Failed', idle: 'Idle', stale: 'Expired' },
  previous: 'Previous', next: 'Next',
  onlyMatches: 'Matching sessions only',
  actions: 'Session actions', detail: 'Details', hideDetail: 'Hide details', verify: 'Recheck',
  locate: 'Focus original session',
  undo: 'Undo', hideUndo: 'Dismiss removal notice', removedOne: 'Record cleared · History kept',
  cacheWarning: 'List updated. Cache write failed. This record may return after restart.',
  restoredUncached: 'Restored in this list. Cache write failed.',
  expired: 'Undo is no longer available.',
  conversation: 'Open conversation',
  finished: 'Ended',
  matches: (n: number) => n === 1 ? '1 matching session' : `${n} matching sessions`,
  omitted: (n: number) => n === 1 ? '1 host did not respond.' : `${n} hosts did not respond.`,
  truncated: 'The source list was truncated.',
  deleteAgent: 'Delete Agent session', clearRecord: 'Clear only this monitor record · Keep conversation history · Undo available',
  trial: {
    title: 'Local isolation test', dirty: 'Files have changed. Removal blocked.', blocked: 'Target or state changed, or confirmation expired. Action blocked.',
    unknown: 'Result unknown. Check independently before retrying.', unsynced: 'Operation verified, but the monitor cache could not be verified.',
    closed: 'Terminal closed. Monitor cache verified. No undo.', deleted: 'Worktree removed. Monitor cache verified. Branch retained.',
    warning: 'Only the test target below. Cannot be undone. Confirm within 30 seconds.',
    sessions: 'Close each test session separately first.', tree: 'Confirm removal', agent: 'Confirm close'
  },
  closeIdle: 'Close idle terminal immediately · Keep history · Cannot undo',
  closed: 'Terminal closed. Conversation history kept.',
  closeUnknown: 'Close result unknown. Check the terminal in Orca. Do not retry.',
  closeUnsynced: 'Terminal closed. Monitor state could not be verified. Refresh the list.',
  blockedClose: 'Only verified idle agents in dedicated local terminals can be closed. Local CLI discovery is required.',
  closeImpact: 'Closing would stop only this Agent in its dedicated terminal. Keep history, worktree and other sessions.',
  deleteTree: 'Delete worktree', treeImpact: 'Removing the directory and its files would stop sessions in it. History, branches and the Issue must be kept. This cannot be undone here.',
  treeBusy: 'There are running sessions or requests awaiting input. Removal is blocked.',
  treeBlocked: 'Orca does not expose safe worktree removal or verify the main checkout and unsaved work. Nothing was deleted.',
  noSessions: 'No sessions',
  protectedTurn: 'Active sessions and sessions awaiting input cannot be removed.',
  cleanupPaused: 'Removal paused. Check the source status above and refresh.',
  ended: 'Turn ended. The terminal may still be open.',
  findRemote: 'Find read-only session',
  remoteGuide: 'Read-only. Find the project and worktree in Orca on the remote host.',
  compareHint: 'Use Copy Orca Session ID on a candidate. Paste here and press Enter to compare locally.',
  compareLabel: 'Check Orca session ID',
  match: 'Exact session ID match for this snapshot.',
  mismatch: 'Different session ID.',
  unverified: 'Cannot verify. Check the full ID and snapshot age.',
  remoteNoId: 'Remote Orca has not provided a session ID. Once it syncs, reopen details to check the ID.',
  remoteTab: (index: number, total: number) => `Terminal in tab ${index} of ${total}. This position alone cannot confirm the session.`,
  remoteExpired: 'The remote snapshot has expired. Refresh before checking the session.',
  remoteUnavailable: 'Remote host is unavailable. Check the connection in Orca.',
  remotePartial: 'Remote data is incomplete. Check host coverage before comparing IDs.',
  remoteUnpaired: 'Session ID checks require a paired host snapshot.',
  remoteTree: 'The worktree could not be verified. Check it on the remote host.',
  remoteInactive: 'This agent is no longer confirmed in the remote worktree.',
  noTerminal: 'Cannot verify this session without a terminal ID. Recheck or open the workspace.',
  noIdentity: 'Cannot verify this session. Refresh or check the worktree.',
  reused: 'This pane now belongs to another session. The new session is unaffected.',
  missing: 'The session was not found in the latest agent list.',
  pending: 'The current terminal status is unknown.',
  terminal: 'Terminal', unknown: 'Unknown agent', workspace: 'Workspace status',
  located: 'Original session focused.',
  removed: 'Record removed from the monitor. No terminal was closed.',
  changed: 'Session or status changed. Recheck before continuing.',
  incomplete: 'Incomplete data. Refresh and try again.',
  unavailable: 'Orca could not verify the target or perform the action. Try refreshing.',
  fullTitle: 'Original name', branch: 'Branch', type: 'Type', observed: 'Last seen',
}

const agentChinese: typeof agentEnglish = {
  states: { running: '运行中', waiting: '待确认', completed: '已完成', failed: '执行失败', idle: '空闲', stale: '已过期' },
  previous: '上一页', next: '下一页',
  onlyMatches: '仅看匹配会话',
  actions: '会话操作', detail: '详情', hideDetail: '收起详情', verify: '重新检测',
  locate: '定位原会话',
  undo: '撤销', hideUndo: '收起移除提示', removedOne: '仅清除监控记录，已保留历史对话',
  cacheWarning: '列表已更新，缓存写入失败，重启后记录可能再次出现。',
  restoredUncached: '列表已恢复，缓存写入失败。',
  expired: '这次移除已无法撤销。',
  conversation: '去原对话',
  finished: '已结束',
  matches: (n) => `匹配 ${n} 个会话`,
  omitted: (n) => `${n} 个主机未返回数据。`,
  truncated: '返回的列表已截断。',
  deleteAgent: '删除 Agent 会话', clearRecord: '仅清除这条监控记录，保留历史对话，可撤销',
  trial: {
    title: '本机隔离验证', dirty: '目录有改动或新增文件，已阻止移除。', blocked: '目标、状态已变化或确认失效，已阻止操作。',
    unknown: '结果未知，请先独立核实，勿重复执行。', unsynced: '实际操作已核实，监控缓存尚未核实。',
    closed: '终端已关闭，已核实监控缓存。不可撤销。', deleted: '工作树已移除，已核实监控缓存。分支保留。',
    warning: '仅限本次测试对象。不可撤销，请在 30 秒内确认。',
    sessions: '请先逐一关闭测试会话。', tree: '确认移除工作树', agent: '确认关闭终端'
  },
  closeIdle: '立即关闭空闲终端，保留对话历史，不可撤销',
  closed: '终端已关闭，已保留对话历史。',
  closeUnknown: '关闭结果未知，请在 Orca 核对终端，勿重复操作。',
  closeUnsynced: '终端已关闭，监控状态尚未核实，请刷新列表。',
  blockedClose: '仅可关闭已核实的本机独立空闲终端，需要启用本机 CLI 发现。',
  closeImpact: '仅可关闭该 Agent 的独立终端，保留历史对话、工作树和其他会话。',
  deleteTree: '删除工作树', treeImpact: '删除目录及其文件会停止其中的会话。需保留历史、分支和 Issue。面板无法撤销此操作。',
  treeBusy: '仍有运行中或待确认的任务，禁止删除。',
  treeBlocked: 'Orca 插件接口无法核实主工作区和未保存改动，也不支持安全移除工作树。未执行删除。',
  noSessions: '暂无会话',
  protectedTurn: '运行中或待确认的会话不能删除。',
  cleanupPaused: '数据不全，暂停移除。请查看顶部状态并刷新。',
  ended: '回合已结束，终端可能仍处于打开状态。',
  findRemote: '查找只读会话',
  remoteGuide: '只读会话，请在远端 Orca 中查找对应的项目和工作树。',
  compareHint: '在候选会话上复制 Orca 会话 ID，粘贴后回车，仅在本机核对。',
  compareLabel: '核对 Orca 会话 ID',
  match: '会话 ID 与这次快照完全匹配。',
  mismatch: '会话 ID 不匹配。',
  unverified: '无法核实，请检查完整 ID 和快照时效。',
  remoteNoId: '远端 Orca 尚未提供会话 ID。ID 自动同步后，重新展开详情即可核对。',
  remoteTab: (index, total) => `终端在第 ${index} 个标签页（共 ${total} 个）。位置仅供查找，不能确认会话身份。`,
  remoteExpired: '远端快照已过期，请刷新后再核对会话。',
  remoteUnavailable: '远端主机暂不可用，请在 Orca 中检查连接。',
  remotePartial: '远端数据不完整，请检查主机覆盖情况后再核对。',
  remoteUnpaired: '仅支持核对已配对主机快照中的会话 ID。',
  remoteTree: '无法确认工作树，请在远端主机上查看。',
  remoteInactive: '当前无法确认此 Agent 仍在远端工作树中。',
  noTerminal: '缺少终端标识，无法定位。请重新检测或打开工作树。',
  noIdentity: '无法核实会话身份，请刷新或前往工作树核对。',
  reused: '窗格已复用。清除旧记录不会影响新会话。',
  missing: '最近一次 Agent 列表中没有找到原会话。',
  pending: '当前终端状态未知。',
  terminal: '普通终端', unknown: '未知 Agent', workspace: '工作树状态',
  located: '已定位原会话。',
  removed: '已从面板移除记录，未关闭终端。',
  changed: '会话或状态已变化，请重新检测后再操作。',
  incomplete: '数据不完整，请刷新后重试。',
  unavailable: 'Orca 无法核实目标或执行操作，请刷新后重试。',
  fullTitle: '原名称', branch: '分支', type: '类型', observed: '最近观测',
}

export interface Messages {
  data: typeof dataEnglish
  host: typeof hostEnglish
  agent: typeof agentEnglish
  panelTitle: string
  refresh: string
  refreshing: string
  searchLabel: string
  searchPlaceholder: string
  queryFilters: string
  resetScope: string
  collapseFilters: string
  removeFilter: (name: string, value: string) => string
  projectFilterLabel: string
  allProjects: string
  allProjectsWithCount: (count: number) => string
  issueStates: Record<IssueCategory, string>
  githubCoverage: (fresh: number, total: number, unavailable: number, expired: number) => string
  githubScope: string
  prSource: { linked: string; registered: string; approved: string; review: string; none: string }
  githubToggle: (enabled: boolean) => string
  githubSettingError: string
  githubIssue: (closed: boolean) => string
  issueReasons: Record<IssueReason, string>
  unknownCount: (count: number) => string
  workflowSource: string
  statusFilterLabels: {
    all: string
    start: string
    attention: string
    progress: string
    merge: string
    completed: string
  }
  statusFilterTooltips: {
    all: string
    start: string
    attention: string
    progress: string
    merge: string
    completed: string
  }
  sourceStatusTooltip: string
  compactWorktreeAgentSummary: (worktrees: number, totalAgents: number) => string
  runningCount: (count: number) => string
  stepperTooltip: string
  noMatchingTabBody: string
  languageToggleLabel: string
  stageNames: Record<WorkflowStageKind, string>
  revisionBadge: (rev: number) => string
  reviewRoundsBadge: (rounds: number) => string
  pauseKindNames: Record<Exclude<WorkflowPauseKind, 'none'>, string>
  jumpConversationAction: string
  noPanelApprovalHint: string
  stageHistoryTitle: (activeCount: number, supersededCount: number) => string
  activeRunHeading: (label: string) => string
  supersededRunHeading: (label: string, replacedBy: string | null) => string
  supersededBadge: string
  readinessLabel: string
  readinessStates: Record<LocalPrReadinessState, string>
  readinessReasons: Record<LocalPrReadinessReason, string>
  unverifiedChecksLabel: (checks: readonly string[]) => string
  existingPrDistinctNote: (prNumbers: readonly number[]) => string
  activityNames: Record<ActivityState, string>
  nextActions: Record<NextActionKind, string>
  staleBadge: string
  paneReusedBadge: string
  degradedCliTitle: string
  degradedCliBody: string
  degradedCliDisabledTitle: string
  degradedCliDisabledBody: string
  degradedPartialTitle: string
  degradedPartialBody: string
  degradedHostTitle: string
  degradedHostBody: string
  degradedWorkflowTitle: string
  degradedWorkflowBody: (reason: string | null, unsupportedVersions: readonly (string | number)[]) => string
  degradedGitHubTitle: string
  degradedGitHubBody: (errorKind: GitHubErrorKind | null) => string
  deliveryPhases: Record<GitHubDeliveryPhase, string>
  prStateNames: Record<GitHubPrState, string>
  ciStateNames: Record<GitHubCiState, string>
  ambiguousPrHint: (prNumbers: readonly number[]) => string
  mergedBlockerWarning: string
  multiplePrsSummary: (count: number) => string
  loadingTitle: string
  loadingBody: string
  emptyTitle: string
  emptyBody: string
  noMatchesTitle: string
  noMatchesBody: string
  clearFilters: string
  jumpAction: string
  openWorkspaceAction: string
  chooseDestinationTitle: string
  chooseDestinationBody: string
  cancel: string
  navigationStaleTitle: string
  navigationReasons: {
    'pane-reused': string
    'session-missing': string
    'terminal-missing': string
    'workspace-missing': string
    'focus-unavailable': string
    'permission-denied': string
  }
  completedSectionTitle: (count: number) => string
  completedEmpty: string
  completedSyncOff: string
  completedNoMatches: string
  showTrees: string
  hideTrees: string
  extraTrees: (count: number) => string
  otherProjects: string
  mainWorktree: string
  unassignedReasonUnlinked: string
  unassignedReasonAmbiguous: string
  detachedSectionTitle: (count: number) => string
  detachedSectionDesc: string
  statusBarText: (uniqueIssues: number, attention: number, working: number, degraded: boolean) => string
  statusBarTooltip: (uniqueIssues: number, attention: number, working: number, degraded: boolean) => string
}

const EN: Messages = {
  data: dataEnglish,
  host: hostEnglish,
  agent: agentEnglish,
  panelTitle: 'Issue Monitor',
  refresh: 'Refresh',
  refreshing: 'Refreshing…',
  searchLabel: 'Search issues',
  searchPlaceholder: 'Issue, worktree, agent, PR',
  queryFilters: 'Filter',
  resetScope: 'Reset',
  collapseFilters: 'Done',
  removeFilter: (name, value) => `Remove filter · ${name} · ${value}`,
  projectFilterLabel: 'Project',
  allProjects: 'All projects',
  allProjectsWithCount: (count) => `All projects (${count})`,
  issueStates: {
    attention: 'Needs attention', progress: 'In progress', merge: 'Ready to merge',
    start: 'Not started', completed: 'Completed', unknown: 'Data issue'
  },
  githubCoverage: (fresh, total, unavailable, expired) => `GitHub verified ${fresh}/${total}` +
    (unavailable ? ` · ${unavailable} unavailable` : '') + (expired ? ` · ${expired} expired` : ''),
  githubScope: 'Each host checks its own issues, closing PRs and same-repository worktree PRs with its own gh login.',
  prSource: { linked: 'GitHub link', registered: 'Worktree', approved: 'Approved', review: 'Review required', none: 'No review decision' },
  githubToggle: enabled => enabled ? 'Turn off GitHub sync' : 'Enable read-only GitHub sync for all hosts',
  githubSettingError: 'Could not save GitHub sync setting',
  githubIssue: closed => closed ? 'GitHub closed' : 'GitHub open',
  issueReasons: {
    decision: 'Decision required', handoff: 'Check interrupted handoff', blockage: 'Workflow blocked',
    prompt: 'Waiting for your response', blocked: 'Agent needs your input', failed: 'Check failed turn',
    ciFailed: 'CI failed', conflict: 'Resolve merge conflict', changes: 'Review requests changes',
    agent: 'Orca activity', workflow: 'Workflow', checks: 'CI pending', ready: 'GitHub verified',
    closed: 'Issue closed on GitHub', ambiguous: 'Unclear PR match', inconsistent: 'Conflicting evidence',
    draft: 'Draft PR', unverified: 'Merge not verified', local: 'Local checks only',
    githubUnavailable: 'GitHub unavailable', githubNotFound: 'Repository or issue not found or inaccessible',
    incompleteLinks: 'Partial PR evidence', openIssue: 'Issue open, no current progress signal',
    staleGitHub: 'GitHub data expired', staleWorkflow: 'No current workflow', staleLink: 'Link needs refresh',
    disabled: 'GitHub sync off', candidateFailure: 'Worktree PR unavailable', openPr: 'Open PR',
    reviewRequired: 'Review required', reviewUnknown: 'No approval or verified review exemption',
    linked: 'PR number only, GitHub link unverified', merged: 'PR merged, issue still open', missing: 'No current progress signal'
  },
  unknownCount: n => `${n} without current status · see All`,
  workflowSource: 'Workflow',
  statusFilterLabels: {
    all: 'All',
    start: 'To do',
    attention: 'Attn',
    progress: 'Active',
    merge: 'Merge',
    completed: 'Done'
  },
  statusFilterTooltips: {
    all: 'Show all issues, including completed issues',
    start: 'Open issues without current activity',
    attention: 'Issues needing attention',
    progress: 'Issues in progress',
    merge: 'Issues with a verified PR ready to merge',
    completed: 'Completed issues'
  },
  sourceStatusTooltip: 'Show or hide data status',
  compactWorktreeAgentSummary: (worktrees, agents) =>
    `${worktrees} ${worktrees === 1 ? 'worktree' : 'worktrees'} · ${agents} ${agents === 1 ? 'agent' : 'agents'}`,
  runningCount: (count) => `${count} active`,
  stepperTooltip: 'Analysis → Plan → Dev → Review → Ready',
  noMatchingTabBody: 'No issues match this filter. Switch status tabs or clear filters.',
  languageToggleLabel: '中文',
  stageNames: {
    'local-preview': 'Local preview',
    analysis: 'Analysis',
    'plan-decision': 'Plan decision',
    development: 'Development',
    'review-decision': 'Review decision',
    review: 'Review',
    rework: 'Rework',
    finalization: 'Finalization'
  },
  revisionBadge: (rev) => `Rev ${rev}`,
  reviewRoundsBadge: (rounds) => `${rounds} review ${rounds === 1 ? 'round' : 'rounds'}`,
  pauseKindNames: {
    decision: 'Requested decision',
    'agent-prompt': 'Agent prompt',
    'workflow-blockage': 'Workflow blockage',
    'uncertain-handoff': 'Uncertain handoff'
  },
  jumpConversationAction: 'Jump to original conversation',
  noPanelApprovalHint: 'This panel is read-only. Reply in the conversation.',
  stageHistoryTitle: (activeCount, supersededCount) =>
    supersededCount > 0
      ? `Stage history (${activeCount} active · ${supersededCount} superseded)`
      : `Stage history (${activeCount})`,
  activeRunHeading: (label) => `Current run: ${label}`,
  supersededRunHeading: (label, replacedBy) =>
    replacedBy ? `Superseded run: ${label} (replaced by ${replacedBy})` : `Superseded run: ${label}`,
  supersededBadge: 'Superseded',
  readinessLabel: 'Local PR readiness',
  readinessStates: {
    ready: 'Ready locally',
    'not-ready': 'Not ready',
    invalidated: 'Invalidated',
    'not-applicable': 'No workflow evidence'
  },
  readinessReasons: {
    'no-workflow-evidence': 'No opt-in workflow evidence',
    'run-retired-or-superseded': 'Run is retired or superseded',
    'missing-candidate': 'No code candidate recorded for current revision',
    'missing-explicit-ready': 'Missing explicit ready outcome',
    'missing-independent-review': 'Passing independent review required for current candidate',
    'conditional-review-or-outcome': 'Conditional review or outcome cannot grant readiness',
    'missing-finalization': 'Finalization not passed for current candidate',
    'unresolved-blockers': 'Unresolved blockers remain',
    'unresolved-handoff': 'Unresolved or interrupted handoff',
    'pending-decision': 'Pending decision must be resolved first',
    'newer-revision': 'Approval from an older revision does not carry over',
    'changed-work-dirty': 'Uncommitted worktree changes invalidated evidence',
    'changed-work-candidate-mismatch': 'Code or branch changed after review/finalization',
    'active-work-after-finalization': 'Live agent is still working after finalization',
    'stale-evidence': 'Workflow evidence is stale',
    'failed-or-pending-checks': 'Required checks are failed or still pending'
  },
  unverifiedChecksLabel: (checks) => `Unverified checks: ${checks.join(', ')}`,
  existingPrDistinctNote: (prs) =>
    `Linked PR ${prs.map((n) => `#${n}`).join(', ')}`,
  activityNames: {
    blocked: 'Blocked',
    waiting: 'Waiting',
    working: 'Working',
    idle: 'Idle',
    unknown: 'Unknown'
  },
  nextActions: {
    'jump-decision': 'Respond to requested decision in original conversation',
    'jump-handoff': 'Inspect uncertain or interrupted handoff in original conversation',
    'jump-blockage': 'Resolve workflow blockage in original conversation',
    'jump-blocked': 'Jump to blocked agent',
    'jump-waiting': 'Jump to waiting agent',
    'monitor-working': 'Inspect active agent',
    'inspect-unknown': 'Verify stale or unknown session',
    'review-idle': 'Inspect idle worktree (turn ended — not complete)',
    'inspect-empty': 'Open worktree to inspect progress'
  },
  staleBadge: 'Stale',
  paneReusedBadge: 'Pane reused',
  degradedCliTitle: 'Local Orca CLI unavailable (fallback mode)',
  degradedCliBody:
    'Showing live workspaces and agents from Orca Host API. Linked GitHub issues could not be refreshed; existing links remain marked stale.',
  degradedCliDisabledTitle: 'CLI issue discovery disabled',
  degradedCliDisabledBody:
    'Host API fallback mode is active. Enable CLI discovery in plugin settings to read linked GitHub issues.',
  degradedPartialTitle: 'Incomplete host coverage',
  degradedPartialBody:
    'Fresh local issues stay live. Unreturned rows remain marked stale and are never marked complete.',
  degradedHostTitle: 'Orca Host API degraded',
  degradedHostBody:
    'Could not read the latest workspace list. Displaying last known state as stale.',
  degradedWorkflowTitle: 'Workflow feed degraded or stale',
  degradedWorkflowBody: (reason, unsupportedVersions) => {
    const ver =
      unsupportedVersions.length > 0
        ? ` Unsupported schema version(s): ${unsupportedVersions.join(', ')}.`
        : ''
    const detail = reason ? ` (${reason})` : ''
    return `Opt-in workflow feed could not be fully refreshed${detail}.${ver} Preserving last valid progress as stale.`
  },
  degradedGitHubTitle: 'GitHub status sync degraded',
  degradedGitHubBody: (errorKind) => {
    switch (errorKind) {
      case 'host-unavailable':
        return 'No verified GitHub connection for this host. No other account was used.'
      case 'not-found':
        return 'A repository or issue is missing or inaccessible to this host’s GitHub account.'
      case 'credentials-unavailable':
        return 'This host’s gh login is unavailable. Local issue tracking continues.'
      case 'permission-denied':
        return 'GitHub token lacks read access to one or more repositories. Local progress remains intact.'
      case 'rate-limited':
        return 'GitHub rate-limited this host. Try again later.'
      case 'offline':
        return 'GitHub is unreachable (offline or timeout). Local issue monitoring continues normally.'
      case 'cli-not-found':
        return 'This host could not find gh.'
      default:
        return 'Check this host’s connection and gh login.'
    }
  },
  deliveryPhases: {
    'preparing-pr': 'No confirmed PR',
    'draft-pr': 'Draft PR',
    'waiting-checks': 'Waiting for CI',
    'checks-failing': 'CI failing',
    'awaiting-merge': 'Checks passed',
    'open-unverified': 'Open PR · merge not verified',
    'closed-without-merge': 'PR closed unmerged',
    'merged-with-blocker': 'PR merged · blocker remains',
    'merged-open-issue': 'PR merged (issue open)',
    'closed-no-pr': 'Issue closed (no PR)',
    released: 'Issue closed · PR merged',
    'ambiguous-pr': 'Ambiguous PR match',
    unavailable: 'GitHub unavailable'
  },
  prStateNames: {
    draft: 'Draft',
    open: 'Open',
    'closed-unmerged': 'Closed unmerged',
    merged: 'Merged'
  },
  ciStateNames: {
    passing: 'CI passing',
    pending: 'CI pending',
    failing: 'CI failing',
    none: 'No CI checks',
    unknown: 'CI unknown'
  },
  ambiguousPrHint: (prs) =>
    `Ambiguous PR match (${prs.map((n) => `#${n}`).join(', ')}) — link explicitly instead of guessing`,
  mergedBlockerWarning: 'PR is merged, but a local workflow blocker still requires attention.',
  multiplePrsSummary: (count) => `${count} matched PRs`,
  loadingTitle: 'Loading linked issues…',
  loadingBody: 'Reading Orca workspaces, linked issues, and live agent sessions.',
  emptyTitle: 'No linked GitHub issues yet',
  emptyBody:
    'Link a GitHub issue to an Orca worktree to track live agent activity here.',
  noMatchesTitle: 'No matching results',
  noMatchesBody: 'Try a different project, host or search term.',
  clearFilters: 'Clear filters',
  jumpAction: 'Jump',
  openWorkspaceAction: 'Open workspace',
  chooseDestinationTitle: 'Choose a live destination',
  chooseDestinationBody:
    'Multiple live terminals or worktrees match this issue. Pick the one you want to focus (no input is sent).',
  cancel: 'Cancel',
  navigationStaleTitle: 'Could not focus target directly',
  navigationReasons: {
    'pane-reused':
      'The pane was reused by a different agent session. Open the workspace or refresh instead.',
    'session-missing':
      'That agent session is no longer running. Open the workspace or refresh to update.',
    'terminal-missing':
      'That terminal pane is no longer open. Open the workspace or refresh to update.',
    'workspace-missing': 'That workspace no longer exists in Orca. Refresh the list.',
    'focus-unavailable':
      'Orca desktop focus was unavailable. Try opening the workspace directly.',
    'permission-denied':
      'Grant workspace:write access in Orca plugin settings to focus terminals or open workspaces.'
  },
  completedSectionTitle: (n) => `Completed (${n})`,
  completedEmpty: 'No completed issues yet. GitHub must confirm closure. Agent activity is tracked separately.',
  completedSyncOff: 'No completed issues yet. GitHub sync is off. Neither idle nor completed agent turns mark an issue complete.',
  completedNoMatches: 'No completed issues match this project and search.',
  showTrees: 'Show remaining worktrees',
  hideTrees: 'Hide remaining worktrees',
  extraTrees: n => `${n} running worktree${n === 1 ? '' : 's'} · excluded from issue counts`,
  otherProjects: 'Other projects',
  mainWorktree: 'Main worktree',
  unassignedReasonUnlinked: 'No linked issue',
  unassignedReasonAmbiguous: 'Ambiguous link',
  detachedSectionTitle: (n) => `Detached agents (${n})`,
  detachedSectionDesc: 'Agent events received without a workspace ID are kept separate.',
  statusBarText: (issues, attention, working, degraded) => {
    const suffix = degraded ? ' !' : ''
    if (attention > 0) return `Issues: ${issues} (${attention} attn)${suffix}`
    if (working > 0) return `Issues: ${issues} (${working} active)${suffix}`
    return `Issues: ${issues}${suffix}`
  },
  statusBarTooltip: (issues, attention, working, degraded) =>
    `Orca Issue Monitor: ${issues} unique issues, ${attention} needing attention, ${working} in progress${degraded ? ' (degraded/partial source)' : ''}. Click to refresh.`
}

const ZH_CN: Messages = {
  data: dataChinese,
  host: hostChinese,
  agent: agentChinese,
  panelTitle: 'Issue 监控',
  refresh: '刷新',
  refreshing: '刷新中…',
  searchLabel: '搜索 Issue',
  searchPlaceholder: 'Issue、工作树、Agent、PR',
  queryFilters: '筛选',
  resetScope: '重置',
  collapseFilters: '收起',
  removeFilter: (name, value) => `取消筛选 · ${name} · ${value}`,
  projectFilterLabel: '项目',
  allProjects: '全部项目',
  allProjectsWithCount: (count) => `全部项目 (${count})`,
  issueStates: {
    attention: '待处理', progress: '进行中', merge: '待合并', start: '待开始', completed: '已完成', unknown: '数据异常'
  },
  githubCoverage: (fresh, total, unavailable, expired) => `GitHub 已核实 ${fresh}/${total}` +
    (unavailable ? ` · ${unavailable} 不可用` : '') + (expired ? ` · ${expired} 已过期` : ''),
  githubScope: '各主机使用自己的 gh 登录，只读核验本端 Issue、GitHub 明确关联的 PR 和工作树登记的同仓 PR。',
  prSource: { linked: 'GitHub 关联', registered: '工作树登记', approved: '评审通过', review: '等待评审', none: '暂无评审结论' },
  githubToggle: enabled => enabled ? '关闭 GitHub 同步' : '开启所有主机的 GitHub 只读同步',
  githubSettingError: '无法保存 GitHub 同步设置',
  githubIssue: closed => closed ? 'GitHub 已关闭' : 'GitHub 开放中',
  issueReasons: {
    decision: '需要你决策', handoff: '请核实交接情况', blockage: '工作流受阻',
    prompt: '等待你回复', blocked: '需要你确认', failed: '请检查失败回合',
    ciFailed: 'CI 失败', conflict: '请解决合并冲突', changes: '评审要求修改',
    agent: 'Orca 正在执行', workflow: '工作流推进中', checks: 'CI 检查中', ready: 'GitHub 已核实',
    closed: 'GitHub 已关闭 Issue', ambiguous: 'PR 关联不明确', inconsistent: '状态冲突，需核实',
    draft: '草稿 PR', unverified: '合并条件未核实', local: '仅本地就绪',
    githubUnavailable: 'GitHub 不可用', githubNotFound: '仓库或 Issue 不存在或无权访问',
    incompleteLinks: 'PR 关联信息不完整', openIssue: 'Issue 开放，暂无推进依据',
    staleGitHub: 'GitHub 数据已过期', staleWorkflow: '工作流无有效更新', staleLink: '关联待刷新',
    disabled: 'GitHub 同步未启用', candidateFailure: '工作树 PR 核验失败', openPr: 'PR 开放中',
    reviewRequired: '仍需评审', reviewUnknown: '未确认评审通过或免审',
    linked: '只有 PR 编号，GitHub 未确认关联', merged: 'PR 已合并，Issue 仍开放', missing: '暂无推进依据'
  },
  unknownCount: n => `${n} 项缺少有效状态，见「全部」`,
  workflowSource: '工作流',
  statusFilterLabels: {
    all: '全部',
    start: '待开始',
    attention: '待处理',
    progress: '进行中',
    merge: '待合并',
    completed: '已完成'
  },
  statusFilterTooltips: {
    all: '查看全部 Issue，包含已完成',
    start: '查看待开始 Issue',
    attention: '查看待处理 Issue',
    progress: '查看进行中的 Issue',
    merge: '查看已核实 PR 可合并的 Issue',
    completed: '查看已完成的 Issue'
  },
  sourceStatusTooltip: '查看或收起数据状态',
  compactWorktreeAgentSummary: (worktrees, agents) => `${worktrees} 工作树 · ${agents} Agent`,
  runningCount: (count) => `${count} 运行中`,
  stepperTooltip: '分析 → 方案 → 开发 → 评审 → 就绪',
  noMatchingTabBody: '当前筛选条件下暂无 Issue，可切换状态标签或清除筛选。',
  languageToggleLabel: 'EN',
  stageNames: {
    'local-preview': '本地预览',
    analysis: '需求分析',
    'plan-decision': '方案决策',
    development: '功能开发',
    'review-decision': '评审决策',
    review: '独立评审',
    rework: '返工修复',
    finalization: '收尾验证'
  },
  revisionBadge: (rev) => `第 ${rev} 版`,
  reviewRoundsBadge: (rounds) => `${rounds} 轮评审`,
  pauseKindNames: {
    decision: '待确认决策',
    'agent-prompt': 'Agent 等待回复',
    'workflow-blockage': '流程阻塞',
    'uncertain-handoff': '交接状态不明'
  },
  jumpConversationAction: '去原对话',
  noPanelApprovalHint: '此处只读，请在原对话处理。',
  stageHistoryTitle: (activeCount, supersededCount) =>
    supersededCount > 0
      ? `阶段历史 (${activeCount} 当前 · ${supersededCount} 已取代)`
      : `阶段历史 (${activeCount})`,
  activeRunHeading: (label) => `当前轮次：${label}`,
  supersededRunHeading: (label, replacedBy) =>
    replacedBy ? `已取代轮次：${label}（已被 ${replacedBy} 取代）` : `已取代轮次：${label}`,
  supersededBadge: '已取代',
  readinessLabel: '本地 PR 就绪度',
  readinessStates: {
    ready: '本地已就绪',
    'not-ready': '未就绪',
    invalidated: '已失效',
    'not-applicable': '无工作流证据'
  },
  readinessReasons: {
    'no-workflow-evidence': '尚未接入可选工作流证据',
    'run-retired-or-superseded': '当前运行轮次已退役或被取代',
    'missing-candidate': '当前版本缺少代码候选标识',
    'missing-explicit-ready': '缺少明确的就绪（ready）结论',
    'missing-independent-review': '当前候选尚未通过独立评审',
    'conditional-review-or-outcome': '有条件通过不能直接视为可提 PR',
    'missing-finalization': '当前候选尚未通过收尾验证',
    'unresolved-blockers': '仍存在未解决的阻塞项',
    'unresolved-handoff': '存在未确认或中断的交接',
    'pending-decision': '存在待确认决策',
    'newer-revision': '旧版本审批不能沿用到新版本',
    'changed-work-dirty': '工作树存在未提交改动，原证据已失效',
    'changed-work-candidate-mismatch': '评审或收尾后代码/分支已变更',
    'active-work-after-finalization': '收尾后仍有活跃 Agent 正在改动',
    'stale-evidence': '工作流证据已过期',
    'failed-or-pending-checks': '存在失败或进行中的检查项'
  },
  unverifiedChecksLabel: (checks) => `未验证检查：${checks.join('、')}`,
  existingPrDistinctNote: (prs) =>
    `已关联 PR ${prs.map((n) => `#${n}`).join('、')}`,
  activityNames: {
    blocked: '已阻塞',
    waiting: '等待输入',
    working: '运行中',
    idle: '空闲',
    unknown: '未知'
  },
  nextActions: {
    'jump-decision': '前往原对话回应待确认决策',
    'jump-handoff': '前往原对话核查中断或不确定的交接',
    'jump-blockage': '前往原对话处理流程阻塞',
    'jump-blocked': '前往阻塞的 Agent',
    'jump-waiting': '前往等待输入的 Agent',
    'monitor-working': '查看运行中的 Agent',
    'inspect-unknown': '核对过期或未知会话',
    'review-idle': '复核空闲工作树（回合已结束，未标记完成）',
    'inspect-empty': '打开工作树查看进度'
  },
  staleBadge: '已过期',
  paneReusedBadge: '窗格已复用',
  degradedCliTitle: '本地 Orca CLI 不可用（已降级）',
  degradedCliBody:
    '当前仅通过 Orca Host API 展示工作树与 Agent 实时状态。未能刷新关联 Issue，已有记录保留为过期状态。',
  degradedCliDisabledTitle: '已关闭 CLI 关联发现',
  degradedCliDisabledBody:
    '当前处于 Host API 降级模式。可在插件设置中重新开启 CLI 读取以获取关联 GitHub Issue。',
  degradedPartialTitle: '主机数据覆盖不全',
  degradedPartialBody:
    '本机实时 Issue 正常显示；未返回条目保留为过期状态，绝不误标为已完成。',
  degradedHostTitle: 'Orca Host API 暂不可用',
  degradedHostBody: '未能拉取最新工作树列表，当前展示上次缓存并标记为过期。',
  degradedWorkflowTitle: '工作流进度源已降级或过期',
  degradedWorkflowBody: (reason, unsupportedVersions) => {
    const ver =
      unsupportedVersions.length > 0
        ? ` 检测到不支持的 Schema 版本：${unsupportedVersions.join(', ')}。`
        : ''
    const detail = reason ? `（${reason}）` : ''
    return `可选本地工作流进度源未能完整刷新${detail}。${ver}已保留上次有效记录并标记为过期。`
  },
  degradedGitHubTitle: 'GitHub 状态同步已降级',
  degradedGitHubBody: (errorKind) => {
    switch (errorKind) {
      case 'host-unavailable':
        return '此主机的 GitHub 查询通道未验证或不可用，未使用其他账号。'
      case 'not-found':
        return '部分仓库或 Issue 不存在，或该主机 GitHub 账号无权访问。'
      case 'credentials-unavailable':
        return '此主机的 gh 登录不可用。工作树与 Agent 监控不受影响。'
      case 'permission-denied':
        return '当前 GitHub 凭据缺少部分仓库只读权限。本地进度展示不受影响。'
      case 'rate-limited':
        return '此主机触发了 GitHub API 速率限制，请稍后重试。'
      case 'offline':
        return '当前离线或无法连接 GitHub，本地工作树与 Agent 监控正常运行。'
      case 'cli-not-found':
        return '此主机未找到 gh 命令。'
      default:
        return '未能刷新 GitHub Issue/PR 状态，请检查该主机的连接和 gh 登录。'
    }
  },
  deliveryPhases: {
    'preparing-pr': '未核实关联 PR',
    'draft-pr': '草稿 PR',
    'waiting-checks': '等待 CI 检查',
    'checks-failing': 'CI 失败',
    'awaiting-merge': '检查通过',
    'open-unverified': 'PR 开放，合并条件未核实',
    'closed-without-merge': 'PR 已关闭未合并',
    'merged-with-blocker': 'PR 已合并·仍有本地阻塞',
    'merged-open-issue': 'PR 已合并（Issue 未关）',
    'closed-no-pr': 'Issue 已关闭（无 PR）',
    released: 'Issue 已关闭，PR 已合并',
    'ambiguous-pr': 'PR 匹配不明确',
    unavailable: 'GitHub 不可用'
  },
  prStateNames: {
    draft: '草稿',
    open: '开启',
    'closed-unmerged': '已关闭未合并',
    merged: '已合并'
  },
  ciStateNames: {
    passing: 'CI 通过',
    pending: 'CI 进行中',
    failing: 'CI 失败',
    none: '无 CI 检查',
    unknown: 'CI 未知'
  },
  ambiguousPrHint: (prs) =>
    `存在不明确的候选 PR（${prs.map((n) => `#${n}`).join('、')}），未做猜测，请显式关联`,
  mergedBlockerWarning: '远端 PR 已合并，但本地工作流仍存在未解决的阻塞项，请复核。',
  multiplePrsSummary: (count) => `已匹配 ${count} 个 PR`,
  loadingTitle: '正在加载关联 Issue…',
  loadingBody: '正在读取 Orca 工作树、关联 Issue 与实时 Agent 会话。',
  emptyTitle: '暂无已关联的 GitHub Issue',
  emptyBody:
    '将 GitHub Issue 关联到 Orca 工作树后即可在此追踪进度。',
  noMatchesTitle: '没有匹配的结果',
  noMatchesBody: '请调整项目筛选或搜索关键词后重试。',
  clearFilters: '清除筛选',
  jumpAction: '跳转',
  openWorkspaceAction: '打开工作树',
  chooseDestinationTitle: '选择跳转目标',
  chooseDestinationBody:
    '该 Issue 关联了多个活跃终端或工作树，请选择要聚焦的目标（不会发送任何输入）。',
  cancel: '取消',
  navigationStaleTitle: '无法直接聚焦原终端',
  navigationReasons: {
    'pane-reused': '原终端窗格已被其他 Agent 会话复用，已阻止误跳。请改用打开工作树或先刷新。',
    'session-missing': '原 Agent 会话已不在运行，可打开对应工作树或刷新状态。',
    'terminal-missing': '原终端窗格已关闭，可打开对应工作树或刷新状态。',
    'workspace-missing': '对应工作树已不存在，请刷新列表。',
    'focus-unavailable': '桌面窗口未能切换焦点，可尝试直接打开工作树。',
    'permission-denied': '请在 Orca 插件设置中授予 workspace:write 权限以支持跳转。'
  },
  completedSectionTitle: (n) => `已完成 Issue (${n})`,
  completedEmpty: '暂无已完成的 Issue。已关闭的 Issue 由 GitHub 核实，Agent 活动单独显示。',
  completedSyncOff: '暂无已完成的 Issue。尚未开启 GitHub 同步。Agent 空闲或本轮完成，都不会将 Issue 标为已完成。',
  completedNoMatches: '当前项目和搜索条件下没有已完成的 Issue。',
  showTrees: '展开其余工作树',
  hideTrees: '收起其余工作树',
  extraTrees: n => `另有 ${n} 个运行中工作树，未计入 Issue 数`,
  otherProjects: '其他项目',
  mainWorktree: '主工作树',
  unassignedReasonUnlinked: '未关联 Issue',
  unassignedReasonAmbiguous: '关联待核实',
  detachedSectionTitle: (n) => `未绑定工作树的 Agent (${n})`,
  detachedSectionDesc: '缺少 workspaceId 的 Agent 状态事件独立展示，不会误挂到 Issue。',
  statusBarText: (issues, attention, working, degraded) => {
    const suffix = degraded ? ' !' : ''
    if (attention > 0) return `Issues: ${issues} (${attention} 待处理)${suffix}`
    if (working > 0) return `Issues: ${issues} (${working} 进行中)${suffix}`
    return `Issues: ${issues}${suffix}`
  },
  statusBarTooltip: (issues, attention, working, degraded) =>
    `Orca Issue 监控：${issues} 个唯一 Issue，${attention} 个待处理，${working} 个进行中${degraded ? '（数据源降级/不完整）' : ''}。点击刷新。`
}

export function resolveLocale(
  setting: LanguageSetting,
  hostLocale: string | null | undefined
): ResolvedLocale {
  if (setting === 'en') return 'en'
  if (setting === 'zh-CN') return 'zh-CN'
  if (hostLocale && hostLocale.toLowerCase().startsWith('zh')) {
    return 'zh-CN'
  }
  return 'en'
}

export function getMessages(locale: ResolvedLocale): Messages {
  return locale === 'zh-CN' ? ZH_CN : EN
}
