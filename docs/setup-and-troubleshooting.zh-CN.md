# 安装与故障排查指南（简体中文）

## 1. 首次安装与配置

1. 确认已安装并启动 **Orca 桌面端**（`>= 1.4.259`），且已启用插件系统（`orca plugin system on`）。
2. 从已发布标签安装（`orca plugin install https://github.com/jimai0630/orca-issue-monitor#v0.3.0`）或从本地源码目录加载（`orca plugin dev load .`）。
3. 在 Orca 授权提示中核对权限（`workspace:read`、`workspace:write`、`agent:read`、`storage:own`、`settings:own`）后确认启用。
4. 在 Orca 右侧栏打开 **Issue Monitor**。默认本地预览模式无需任何工作流导出源或 GitHub 凭据。

### 设置项说明

| 设置键 | 默认值 | 说明 |
| --- | --- | --- |
| `language` | `"auto"` | 跟随 Orca 语言，或手动固定为 `"en"` / `"zh-CN"`；面板右上角也支持一键切换。 |
| `enableCliDiscovery` | `true` | 以只读方式执行 `orca worktree list --limit 200 --json` 获取工作树关联的 GitHub Issue。 |
| `cliPath` | `""` | 若 `orca` 不在 `PATH` 中，可指定可执行文件的绝对路径。 |
| `showUnassignedByDefault` | `false` | 是否默认展开「未归属工作树」折叠区。 |
| `enableWorkflowFeed` | `false` | 可选：开启后读取本地受限工作流进度源（`schemaVersion: 1`）。 |
| `workflowFeedPath` | `""` | 本地进度源的绝对路径（支持 `.jsonl`、`.ndjson`、`.json` 文件或单层目录）。 |
| `enableGitHubSync` | `false` | 可选：开启后通过本机 `gh` 只读同步 GitHub Issue / PR / CI 状态。 |
| `ghPath` | `""` | 若 `gh` 不在 `PATH` 中，可指定其可执行文件绝对路径。 |

---

## 2. 常见问题排查

### 提示「本地 Orca CLI 不可用（已降级）」
- **原因**：插件 Worker 的 `PATH` 中找不到 `orca`，或命令超时/输出异常。
- **处理**：在终端运行 `which orca`（Windows 运行 `where orca`），将完整路径填入设置中的 `cliPath`。降级期间，Orca Host API 仍正常实时展示工作树与 Agent 状态（位于「未归属工作树」）。

### 已有工作树，但显示「暂无已关联的 GitHub Issue」
- **原因**：对应工作树尚未在 Orca 中关联 GitHub Issue，或仅有纯数字编号缺少仓库身份（被归为 `关联不明确`）。
- **处理**：运行 `orca reference add <issue-url> --worktree <selector>` 关联完整 Issue URL，或在创建工作树时使用 `--issue <编号>`。可展开下方「未归属工作树」排查具体原因。

### 提示「工作流进度源已降级或过期」
- `path-traversal-rejected` / `relative-path-rejected`：必须填写绝对路径，且不能包含 `..` 路径穿越段。
- `symlink-rejected` / `symlink-escape-rejected`：出于安全限制，插件拒绝符号链接与符号链接逃逸，请直接指向真实文件或目录。
- `oversized-feed`：单源总大小超过 `2 MiB` 上限，请轮转或压缩历史 NDJSON 记录。
- `unsupported-schema-version`：文件中包含非 `schemaVersion: 1` 的记录，请对照 [docs/workflow-event-schema.md](workflow-event-schema.md) 调整导出器。
- `malformed-snapshot`：请使用原子写入（先写 `.tmp` 再 `rename`）更新 `.json` 快照，或改用每行以 `\n` 结尾的 `.jsonl`。

### 提示「GitHub 状态同步已降级」
- **凭据不可用**：请在终端执行 `gh auth login` 并用 `gh auth status` 确认已登录。
- **权限不足**：请检查令牌是否具备目标仓库只读权限（企业组织需完成 SSO 授权）。
- **速率限制**：插件会自动退避 2 分钟并保留上次缓存为 `已过期`，不会反复请求。
- **离线/网络不可达**：本地工作树、Agent 与工作流监控不受影响，恢复联网后点击右上角「刷新」即可。

### 点击跳转提示「无法直接聚焦原终端」（窗格已复用 / 会话缺失）
- **原因**：原终端窗格已关闭，或已被另一条 Agent 会话复用。为避免误跳到错误对话，插件主动阻止直接聚焦。
- **处理**：点击提示条中的「打开工作树」，或点击「刷新」同步最新活跃终端。

### 查看插件日志
```sh
orca plugin logs local.issue-monitor
```
（若通过远程安装，请先用 `orca plugin list` 查看实际 `pluginKey`。）
