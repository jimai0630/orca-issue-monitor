# orca-issue-monitor（Orca Issue 监控插件）

![Issue Monitor for Orca 封面（全合成示例）](assets/cover.png)

[English README](README.md) · [安装与故障排查](docs/setup-and-troubleshooting.zh-CN.md) · [隐私与权限说明](docs/privacy-and-permissions.md) · [变更日志](CHANGELOG.md)

一款面向 Orca 的右侧栏与状态栏插件：跨工作树与实时 AI Agent 追踪 GitHub Issue，覆盖需求分析、多轮评审、本地 PR 就绪度与远端 CI 交付状态，并支持一键安全跳回原对话终端。

---

## 核心特性（`v0.4.0` 开发版）

- **零凭据开箱即用（默认模式）**：按规范主键 `(provider, host, owner/repo, issueNumber)` 聚合工作树与 Agent，不同仓库或企业版 GitHub 的相同编号 Issue 绝不混淆。
- **准确的实时活动与关注状态机**：清晰区分 `已阻塞`、`等待输入`、`运行中`、`空闲`、`未知`；绝不把 Agent 回合结束（`done`）误判为 Issue 已完成或可提 PR；可识别复用窗格并在 Worker 重启后保留过期缓存等待实时校验。
- **安全点击跳转**：点击时实时重新校验目标工作树、终端与会话身份；多目标时弹出选择列表；发现窗格被其他会话复用时主动拒绝误跳并提供「打开工作树」兜底；绝不申请 `terminal:send` 或 `agent:launch`。
- **可选版本化工作流进度源（`v0.2.0`）**：默认关闭。仅读取用户显式指定的本地受限 `.jsonl`/`.ndjson`/`.json` 文件或单层目录，强制拦截路径穿越、符号链接逃逸与超大文件，自动脱敏凭据与转义符；支持完整 7 阶段历史、多轮返工评审、4 类暂停原因（待确认决策 / Agent 等待回复 / 流程阻塞 / 交接状态不明）及严格的**本地 PR 就绪度**推导。面板严格只读，不提供直接审批按钮。
- **可选只读 GitHub PR 与 CI 同步（`v0.3.0`）**：默认关闭。通过本机 `gh api graphql` 按活跃仓库批量合并查询并缓存；区分草稿/开启/未合并关闭/已合并 PR 与 CI 进行中/失败状态；遇到不明确匹配时如实提示而不猜测；已合并 PR 绝不会掩盖尚未解决的本地工作流阻塞。
- **中英双语与明暗主题**：原生支持简体中文与英文一键切换、键盘无障碍操作及明暗双主题。

---

## Agent 操作

输入 `#42` 精确查找 Issue，输入 `PR #107` 查找关联 PR。用 `is:stale` 查看过期记录，用 `is:waiting` 查看等待输入和受阻的会话。按产品、标题或任务搜索时可打开「仅看匹配会话」。大列表支持翻页。命中会话时，面板会临时展开所在分组并标记匹配行。清空搜索可恢复原来的折叠状态。会话名称旁显示 [Orca 同款图标](assets/agents/NOTICE.md)和产品名，缺图时使用原生分类图标。在行尾「…」中可查看原名和工作树，等待确认时可回原对话。

「核验并定位」只会核实空闲回合和终端身份，并定位原终端。请在 Orca 中再次核对后手动关闭。「移除记录」需另行确认，仅清理监控面板中的本地记录。过期记录按 Issue 分组，显示最近活动时间。仅缺少无关远端主机时，身份明确的本地工作树仍可单独复核。列表被截断、目标变化或核验失败时停止清理。详见[会话操作与限制](docs/agent-controls.md)。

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
