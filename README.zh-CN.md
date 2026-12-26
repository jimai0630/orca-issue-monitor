# orca-issue-monitor（Orca Issue 监控插件）

![Issue Monitor for Orca 封面（全合成示例）](assets/cover.png)

[English README](README.md) · [安装与故障排查](docs/setup-and-troubleshooting.zh-CN.md) · [隐私与权限说明](docs/privacy-and-permissions.md) · [变更日志](CHANGELOG.md)

一款面向 Orca 的右侧栏与状态栏插件：跨工作树与实时 AI Agent 追踪 GitHub Issue，覆盖需求分析、多轮评审、本地 PR 就绪度与远端 CI 交付状态，并支持一键安全跳回原对话终端。

---

## 核心特性（`v0.4.0` 开发版）

- **零凭据开箱即用（默认模式）**：按规范主键 `(provider, host, owner/repo, issueNumber)` 聚合工作树与 Agent，不同仓库或企业版 GitHub 的相同编号 Issue 绝不混淆。
- **Agent 回合与 Issue 状态分开显示**。会话行区分运行中、待确认、已完成、执行失败、空闲和已过期。只有本轮有明确结果时才显示完成或失败，单独的 `done` 仍显示空闲。
- **按 Issue 查看交付进展**。顶部保留「全部、待处理、进行中、待合并、已完成」，展开筛选可选「待开始」。同一站点、仓库和编号跨主机只计一次。GitHub 核实关闭优先列为已完成，Agent 状态独立显示。工作树登记和 GitHub 明确关联的 PR 分别标注来源。待合并须明确评审通过、可合并且同提交 CI 成功。详见[判定规则](docs/agent-controls.md)。
- **按项目查看工作树**。仅有空闲工作树时默认只显示项目名，点击即可展开。混合项目可用项目名右侧的分支按钮单独查看其余工作树。搜索分支或 Agent 时会展开命中项。「进行中」另列运行中工作树，顶部只统计 Issue。配对端保持只读。
- **按主机筛选**。默认使用本机 Orca 已返回的数据。本地开发版可绑定一台已配对设备，刷新时单独读取工作树、Issue 关联与 Agent 状态。切换筛选只处理已有快照。远端只读，未覆盖或读取失败时不会推断离线。详见[主机与只读边界](docs/agent-controls.md)。
- **安全点击跳转**：点击时实时重新校验目标工作树、终端与会话身份；多目标时弹出选择列表；发现窗格被其他会话复用时主动拒绝误跳并提供「打开工作树」兜底；绝不申请 `terminal:send` 或 `agent:launch`。
- **可选版本化工作流进度源（`v0.2.0`）**：默认关闭。仅读取用户显式指定的本地受限 `.jsonl`/`.ndjson`/`.json` 文件或单层目录，强制拦截路径穿越、符号链接逃逸与超大文件，自动脱敏凭据与转义符；支持完整 7 阶段历史、多轮返工评审、4 类暂停原因（待确认决策 / Agent 等待回复 / 流程阻塞 / 交接状态不明）及严格的**本地 PR 就绪度**推导。面板严格只读，不提供直接审批按钮。
- **可选只读 GitHub PR 与 CI 同步（`v0.3.0`）**：默认关闭。各主机用各自的 `gh api graphql` 按站点和仓库批量查询；区分草稿/开启/未合并关闭/已合并 PR 与 CI 进行中/失败状态；遇到不明确匹配时如实提示而不猜测；已合并 PR 绝不会掩盖尚未解决的本地工作流阻塞。
- **中英双语与明暗主题**：原生支持简体中文与英文一键切换、键盘无障碍操作及明暗双主题。

---

## Agent 操作

插件运行时每 30 秒自动同步已启用的数据源。同步失败或读取不完整时，刷新图标会显示红色感叹号。点击图标可立即重试，同步成功后感叹号消失。

输入 `#42` 精确查找 Issue，输入 `PR #107` 查找关联 PR。用 `is:stale` 查看过期记录，用 `is:waiting` 查看等待输入和受阻的会话。按产品、标题或任务搜索时可打开「仅看匹配会话」。大列表支持翻页。命中会话时，面板会临时展开所在分组并标记匹配行。清空搜索可恢复原来的折叠状态。会话名称旁显示 [Orca 同款图标](assets/agents/NOTICE.md)和产品名，缺图时使用原生分类图标。点击可定位的会话行或行尾准星，核验通过后直接回到原会话。点「详情」可查看原名和工作树，当前终端保持不变。

**本机「空闲」Agent 点一次垃圾桶，核验通过后立即关闭该独立终端，无需确认、不可撤销。** 需启用本机 CLI 发现。保留对话历史、工作树、分支和其他会话。最后一次核验与关闭之间若启动新回合，仍可能中断它。详见[会话操作与限制](docs/agent-controls.md)。

本机「已过期」行的垃圾桶只清除该条监控记录，保留终端，最近一次清除可撤销。工作树删除仍然禁用。

点开配对主机的 Issue 下的 Agent，可在本机核对 Orca 会话 ID。若远端尚未上报 ID，详情会在位置明确时给出标签页序号，方便查找。ID 自动同步后，重新展开详情即可核对。远端终端保持只读。

## 界面预览（100% 合成数据）

| 深色主题（英文 · 阶段历史与本地 PR 就绪度） | 浅色主题（简体中文 · 双语界面与 CI 交付状态） |
| --- | --- |
| ![深色主题合成截图](assets/screenshot-workflow-dark.png) | ![浅色简体中文合成截图](assets/screenshot-bilingual-light.png) |

---

## 快速安装

### 环境要求

- **Orca 桌面端** `>= 1.4.259`（已在 macOS + **Orca 1.4.319** 实机验证）
- 本地 `orca` CLI 在 `PATH` 中（可选；缺失或关闭时自动降级为 Orca Host API 模式）
- 如需开启可选 GitHub 状态同步，需本地已安装并登录 `gh` CLI（`gh auth login`）

### 方式一：从 Git 标签安装（待维护者发布 `v0.3.0` 标签后）

```sh
orca plugin install https://github.com/jimai0630/orca-issue-monitor#v0.3.0
```

### 方式二：本地源码加载

```sh
git clone https://github.com/jimai0630/orca-issue-monitor.git
cd orca-issue-monitor
orca plugin validate . --json
orca plugin dev load .
```

请在 Orca 弹窗中核对最小权限集合（`workspace:read`、`workspace:write`、`agent:read`、`storage:own`、`settings:own`）后再批准启用，随后在右侧栏打开 **Issue Monitor**。

---

## 可选集成（默认关闭）

1. **本地工作流进度源**（`enableWorkflowFeed: false`）：
   - 协议规范见 [工作流事件 Schema v1](docs/workflow-event-schema.md)，接入说明见 [私有适配器接入指南](docs/private-adapter-guide.md)。
   - 可运行内置全合成参考导出器体验：
     ```sh
     node examples/reference-exporter.mjs --mode ndjson --out /tmp/orca-issue-monitor-demo/feed.jsonl
     ```
2. **只读 GitHub PR 与 CI 状态同步**（`enableGitHubSync: false`）：
   - 先在本机完成 `gh auth login`，再在插件设置中开启「Reconcile GitHub Issue, PR & CI Status」。
   - 点击标题行的数据库图标，查看主机读取和 GitHub 核实情况。进入「管理设置」后才能更改同步，查看详情不会切换开关。各主机仅查询自己的监控 Issue。开发版支持一台[明确绑定的 Parallels 虚拟机](docs/privacy-and-permissions.md)，缺少受信查询通道的主机会提示不可用，不会改用本机账号。主机筛选不改变请求范围。面板分别统计已核实、不可用及已过期的记录。

---

## 公测版限制与跨平台验证状态

- **macOS** 已在 Orca 1.4.319 上完成全部 63 项自动化测试与实机加载验证。
- **Windows 与 Linux** 当前标注为**尚未在原生系统实机验证**（代码已内置跨平台防护，详见 [验证与跨平台证据矩阵](docs/validation-evidence-matrix.md)）。
- 侧栏对审批与决策严格只读，所有确认均需跳回原 Agent 对话完成。
- 若本机 CLI 快照未覆盖远端主机，相关条目会标记为 `部分数据/已过期` 而不会被误删或误标完成。

---

## 相关文档

- [安装与故障排查（简体中文）](docs/setup-and-troubleshooting.zh-CN.md) · [Setup & Troubleshooting (English)](docs/setup-and-troubleshooting.md)
- [隐私、信任模型与权限说明](docs/privacy-and-permissions.md)
- [验证与跨平台证据矩阵](docs/validation-evidence-matrix.md)
- [变更日志 (CHANGELOG.md)](CHANGELOG.md) · [v0.3.0 发布检查清单](docs/release-checklist-v0.3.0.md)
