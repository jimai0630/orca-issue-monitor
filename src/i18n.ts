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
  SourceStatus,
  WorkflowPauseKind,
  WorkflowStageKind
} from './protocol'

const agentEnglish = {
  previous: 'Previous', next: 'Next',
  onlyMatches: 'Matching sessions only',
  more: 'Actions', detail: 'Details', verify: 'Recheck', remove: 'Remove record',
  clear: 'Clear stale records', stale: 'Stale', conversation: 'Open conversation',
  confirmLocate: 'Verify & focus', confirmRemove: 'Remove locally',
  localOnly: 'Only the local list changes. Terminals and Orca history stay intact.',
  manualOnly: 'Focus only. Check the terminal and close it in Orca.',
  matches: (n: number) => n === 1 ? '1 matching session' : `${n} matching sessions`,
  omitted: (n: number) => n === 1 ? '1 host did not respond.' : `${n} hosts did not respond.`,
  truncated: 'The source list was truncated.',
  cleanupPaused: 'Removal paused. Check the source status above and refresh.',
  refreshFromTop: 'Incomplete data. Use Refresh at the top to check again.',
  ended: 'Turn ended. The terminal may still be open.',
  counts: (trees: number, live: number, stale: number) =>
    `${trees} ${trees === 1 ? 'worktree' : 'worktrees'} · ${live} live · ${stale} stale`,
  noIdentity: 'Cannot verify this session. Refresh or check the worktree.',
  reused: 'This pane now belongs to another session. Only the old record can be removed.',
  missing: 'The session was not found in the latest agent list.',
  pending: 'Session status has not been verified. Recheck before removing records.',
  terminal: 'Terminal', unknown: 'Unknown agent', workspace: 'Workspace status',
  located: 'Terminal focused. Check its status before closing it manually.',
  removed: 'Record removed from the monitor. No terminal was closed.',
  changed: 'Session or status changed. Recheck before continuing.',
  incomplete: 'Incomplete data. Refresh and try again.',
  unavailable: 'Orca could not verify the target or perform the action. Try refreshing.',
  fullTitle: 'Original name', branch: 'Branch', type: 'Type', observed: 'Last seen',
  confirmCount: (n: number) => `Remove ${n} ${n === 1 ? 'record' : 'records'}?`
}

const agentChinese: typeof agentEnglish = {
  previous: '上一页', next: '下一页',
  onlyMatches: '仅看匹配会话',
  more: '操作', detail: '详情', verify: '重新检测', remove: '移除记录',
  clear: '清理过期记录', stale: '过期', conversation: '去原对话',
  confirmLocate: '核验并定位', confirmRemove: '仅移除记录',
  localOnly: '只移除面板记录，终端和 Orca 会话历史保持不变。',
  manualOnly: '仅定位。请在 Orca 核对后手动关闭终端。',
  matches: (n) => `匹配 ${n} 个会话`,
  omitted: (n) => `${n} 个主机未返回数据。`,
  truncated: '返回的列表已截断。',
  cleanupPaused: '数据不全，暂停移除。请查看顶部状态并刷新。',
  refreshFromTop: '数据不全，请先点顶部刷新，再移除旧记录。',
  ended: '回合已结束，终端可能仍处于打开状态。',
  counts: (trees, live, stale) => `${trees} 工作树 · 有效 ${live} · 过期 ${stale}`,
  noIdentity: '无法核实会话身份，请刷新或前往工作树核对。',
  reused: '窗格已复用，仅可移除旧记录。',
  missing: '最近一次 Agent 列表中没有找到原会话。',
  pending: '尚未核实会话状态，请重新检测后再移除记录。',
  terminal: '普通终端', unknown: '未知 Agent', workspace: '工作树状态',
  located: '已定位原终端，请再次确认状态后手动关闭。',
  removed: '已从面板移除记录，未关闭终端。',
  changed: '会话或状态已变化，请重新检测后再操作。',
  incomplete: '数据不完整，请刷新后重试。',
  unavailable: 'Orca 无法核实目标或执行操作，请刷新后重试。',
  fullTitle: '原名称', branch: '分支', type: '类型', observed: '最近观测',
  confirmCount: (n) => `移除 ${n} 条记录？`
}

export interface Messages {
  agent: typeof agentEnglish
  panelTitle: string
  refresh: string
  refreshing: string
  searchLabel: string
  searchPlaceholder: string
  projectFilterLabel: string
  allProjects: string
  allProjectsWithCount: (count: number) => string
  statusFilterLabels: {
    all: string
    attention: string
    working: string
    idle: string
  }
  statusFilterTooltips: {
    all: string
    attention: string
    working: string
    idle: string
  }
  sourceStatusTooltip: string
  sourceHealthyTitle: string
  sourceHealthyBody: (hasWorkflow: boolean, hasGitHub: boolean) => string
  sourceModePill: (hasWorkflow: boolean, hasGitHub: boolean) => string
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
  concurrentWorkHint: (workingCount: number) => string
  staleBadge: string
  paneReusedBadge: string
  sourceStatusNames: Record<SourceStatus, string>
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
  deliveryLabel: string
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
  unassignedSectionTitle: (count: number) => string
  unassignedSectionDesc: string
  unassignedReasonUnlinked: string
  unassignedReasonAmbiguous: string
  detachedSectionTitle: (count: number) => string
  detachedSectionDesc: string
  statusBarText: (uniqueIssues: number, attention: number, working: number, degraded: boolean) => string
  statusBarTooltip: (uniqueIssues: number, attention: number, working: number, degraded: boolean) => string
}

const EN: Messages = {
  agent: agentEnglish,
  panelTitle: 'Issue Monitor',
  refresh: 'Refresh',
  refreshing: 'Refreshing…',
  searchLabel: 'Search issues',
  searchPlaceholder: 'Issue, agent, PR',
  projectFilterLabel: 'Project',
  allProjects: 'All projects',
  allProjectsWithCount: (count) => `All projects (${count})`,
  statusFilterLabels: {
    all: 'All',
    attention: 'Attn',
    working: 'Active',
    idle: 'Idle'
  },
  statusFilterTooltips: {
    all: 'Show all active issues',
    attention: 'Issues needing attention',
    working: 'Issues with active agents',
    idle: 'Idle issues'
  },
  sourceStatusTooltip: 'Toggle data source details',
  sourceHealthyTitle: 'Live data sources',
  sourceHealthyBody: (hasWorkflow, hasGitHub) => {
    const parts = ['local Orca workspaces and live agents']
    if (hasWorkflow) parts.push('local workflow feed')
    if (hasGitHub) parts.push('read-only GitHub sync')
    return `Monitoring ${parts.join(', ')}.`
  },
  sourceModePill: (hasWorkflow, hasGitHub) => {
    if (hasWorkflow && hasGitHub) return 'Local + WF + GH'
    if (hasWorkflow) return 'Local + WF'
    if (hasGitHub) return 'Local + GH'
    return 'Live'
  },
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
  concurrentWorkHint: (n) => `${n} other ${n === 1 ? 'agent' : 'agents'} still working`,
  staleBadge: 'Stale',
  paneReusedBadge: 'Pane reused',
  sourceStatusNames: {
    ok: 'Live',
    partial: 'Partial',
    stale: 'Stale',
    unavailable: 'Unavailable',
    disabled: 'Disabled'
  },
  degradedCliTitle: 'Local Orca CLI unavailable (fallback mode)',
  degradedCliBody:
    'Showing live workspaces and agents from Orca Host API. Linked GitHub issues could not be refreshed; existing links remain marked stale.',
  degradedCliDisabledTitle: 'CLI issue discovery disabled',
  degradedCliDisabledBody:
    'Host API fallback mode is active. Enable CLI discovery in plugin settings to read linked GitHub issues.',
  degradedPartialTitle: 'Partial snapshot (remote host omitted or truncated)',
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
      case 'credentials-unavailable':
        return 'GitHub CLI credentials are unavailable (`gh auth login`). Local issue tracking continues; cached GitHub status stays stale.'
      case 'permission-denied':
        return 'GitHub token lacks read access to one or more repositories. Local progress remains intact.'
      case 'rate-limited':
        return 'GitHub API rate limit reached; backing off and preserving cached status as stale.'
      case 'offline':
        return 'GitHub is unreachable (offline or timeout). Local issue monitoring continues normally.'
      case 'cli-not-found':
        return 'Local `gh` CLI executable was not found. Configure `ghPath` or disable GitHub sync.'
      default:
        return 'Could not refresh GitHub issue/PR status. Preserving cached status as stale.'
    }
  },
  deliveryLabel: 'Delivery',
  deliveryPhases: {
    'preparing-pr': 'Preparing PR',
    'draft-pr': 'Draft PR',
    'waiting-checks': 'Waiting for CI',
    'checks-failing': 'CI failing',
    'awaiting-merge': 'Open PR (CI green)',
    'closed-without-merge': 'PR closed unmerged',
    'merged-with-blocker': 'PR merged · blocker remains',
    'merged-open-issue': 'PR merged (issue open)',
    'closed-no-pr': 'Issue closed (no PR)',
    released: 'Released',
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
    'Link a GitHub issue to an Orca worktree (or expand Unassigned Workspaces below) to track live agent activity here.',
  noMatchesTitle: 'No matching issues',
  noMatchesBody: 'Adjust the project filter or search query to see other tracked issues.',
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
  completedEmpty: 'No completed issues yet. Closed issues stay active while work or blockers remain.',
  completedSyncOff: 'No completed issues yet. GitHub sync is off. Idle agents do not mark an issue complete.',
  completedNoMatches: 'No completed issues match this project and search.',
  unassignedSectionTitle: (n) => `Unassigned workspaces (${n})`,
  unassignedSectionDesc: 'Workspaces without a verified GitHub issue link stay inspectable here.',
  unassignedReasonUnlinked: 'Unlinked',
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
    `Orca Issue Monitor: ${issues} unique issues, ${attention} needing attention, ${working} working${degraded ? ' (degraded/partial source)' : ''}. Click to refresh.`
}

const ZH_CN: Messages = {
  agent: agentChinese,
  panelTitle: 'Issue 监控',
  refresh: '刷新',
  refreshing: '刷新中…',
  searchLabel: '搜索 Issue',
  searchPlaceholder: 'Issue、会话、PR',
  projectFilterLabel: '项目',
  allProjects: '全部项目',
  allProjectsWithCount: (count) => `全部项目 (${count})`,
  statusFilterLabels: {
    all: '全部',
    attention: '待处理',
    working: '运行中',
    idle: '空闲'
  },
  statusFilterTooltips: {
    all: '查看全部活跃 Issue',
    attention: '查看待处理 Issue',
    working: '查看运行中 Issue',
    idle: '查看空闲 Issue'
  },
  sourceStatusTooltip: '点击展开或收起数据源说明',
  sourceHealthyTitle: '数据源状态正常',
  sourceHealthyBody: (hasWorkflow, hasGitHub) => {
    const parts = ['本机工作树与实时 Agent']
    if (hasWorkflow) parts.push('本地工作流 Feed')
    if (hasGitHub) parts.push('GitHub 只读缓存')
    return `已启用${parts.join('、')}。`
  },
  sourceModePill: (hasWorkflow, hasGitHub) => {
    if (hasWorkflow && hasGitHub) return '本机 + 工作流 + GH'
    if (hasWorkflow) return '本机 + 工作流'
    if (hasGitHub) return '本机 + GH'
    return '实时'
  },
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
  concurrentWorkHint: (n) => `另有 ${n} 个 Agent 仍在运行`,
  staleBadge: '已过期',
  paneReusedBadge: '窗格已复用',
  sourceStatusNames: {
    ok: '实时',
    partial: '部分数据',
    stale: '缓存过期',
    unavailable: '不可用',
    disabled: '已关闭'
  },
  degradedCliTitle: '本地 Orca CLI 不可用（已降级）',
  degradedCliBody:
    '当前仅通过 Orca Host API 展示工作树与 Agent 实时状态。未能刷新关联 Issue，已有记录保留为过期状态。',
  degradedCliDisabledTitle: '已关闭 CLI 关联发现',
  degradedCliDisabledBody:
    '当前处于 Host API 降级模式。可在插件设置中重新开启 CLI 读取以获取关联 GitHub Issue。',
  degradedPartialTitle: '部分快照（未覆盖远端主机或已截断）',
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
      case 'credentials-unavailable':
        return '本地 `gh` 凭据不可用（请先执行 gh auth login）。本地监控正常运行，已有远端状态保留为过期。'
      case 'permission-denied':
        return '当前 GitHub 凭据缺少部分仓库只读权限。本地进度展示不受影响。'
      case 'rate-limited':
        return '已触发 GitHub API 速率限制，已自动退避并保留上次缓存状态为过期。'
      case 'offline':
        return '当前离线或无法连接 GitHub，本地工作树与 Agent 监控正常运行。'
      case 'cli-not-found':
        return '未找到本地 `gh` 命令，可在设置中配置 ghPath 或关闭 GitHub 同步。'
      default:
        return '未能刷新 GitHub Issue/PR 状态，已有远端缓存保留为过期。'
    }
  },
  deliveryLabel: '交付',
  deliveryPhases: {
    'preparing-pr': '准备 PR 中',
    'draft-pr': '草稿 PR',
    'waiting-checks': '等待 CI 检查',
    'checks-failing': 'CI 失败',
    'awaiting-merge': 'PR 待合并（CI 通过）',
    'closed-without-merge': 'PR 已关闭未合并',
    'merged-with-blocker': 'PR 已合并·仍有本地阻塞',
    'merged-open-issue': 'PR 已合并（Issue 未关）',
    'closed-no-pr': 'Issue 已关闭（无 PR）',
    released: '已交付完成',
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
    '将 GitHub Issue 关联到 Orca 工作树后即可在此追踪进度，也可展开下方「未归属工作树」查看实时状态。',
  noMatchesTitle: '没有匹配的 Issue',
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
  completedSectionTitle: (n) => `已完成 (${n})`,
  completedEmpty: '暂无已完成的 Issue。已关闭但仍有任务运行或存在阻塞的 Issue 会保留在活动列表中。',
  completedSyncOff: '暂无已完成的 Issue。尚未开启 GitHub 同步，Agent 空闲不会计为完成。',
  completedNoMatches: '当前项目和搜索条件下没有已完成的 Issue。',
  unassignedSectionTitle: (n) => `未归属工作树 (${n})`,
  unassignedSectionDesc: '未关联或关联信息不明确的工作树会保留在此供排查。',
  unassignedReasonUnlinked: '未关联',
  unassignedReasonAmbiguous: '关联不明确',
  detachedSectionTitle: (n) => `未绑定工作树的 Agent (${n})`,
  detachedSectionDesc: '缺少 workspaceId 的 Agent 状态事件独立展示，不会误挂到 Issue。',
  statusBarText: (issues, attention, working, degraded) => {
    const suffix = degraded ? ' !' : ''
    if (attention > 0) return `Issues: ${issues} (${attention} 待处理)${suffix}`
    if (working > 0) return `Issues: ${issues} (${working} 运行中)${suffix}`
    return `Issues: ${issues}${suffix}`
  },
  statusBarTooltip: (issues, attention, working, degraded) =>
    `Orca Issue 监控：${issues} 个唯一 Issue，${attention} 个待处理，${working} 个运行中${degraded ? '（数据源降级/不完整）' : ''}。点击刷新。`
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
