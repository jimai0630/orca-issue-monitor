# Agent controls

## 查找会话

输入产品名、会话原名或精简后的显示名，面板会展开匹配的项目、Issue 和过期分组，标记命中行并显示匹配数。命中已完成 Issue 下的会话时也会展开「已完成」。项目和状态筛选仍生效。搜索期间可手动折叠，清空搜索会恢复此前的状态。也支持工作树名、分支名和已关联的 PR 编号。

| 输入 | 匹配范围 |
| --- | --- |
| `#42` | 精确匹配 Issue 编号 42 |
| `PR #42` | 精确匹配已关联的 PR 编号 42 |
| `is:waiting` | 正在等待输入或受阻的有效会话 |
| `is:stale` | 过期会话 |
| 普通文本 | 仓库、Issue 标题、分支、工作树、产品名、任务或会话名 |

文本搜索时可打开「仅看匹配会话」。使用全部项目和全部状态时，匹配的未归属工作树与未绑定会话单独展示，均不增加 Issue 数量。长列表提供「上一页」和「下一页」，匹配总数涵盖所有页面。修改筛选条件会重置页码。

会话行按 Orca 返回的 Agent 类型显示 14px 的[产品图标](../assets/agents/NOTICE.md)，保留产品名和会话名。Codex 等单色图标随深浅主题切换，Antigravity 和 Claude Code 等彩色图标保留原色。缺图或类型未收录时显示通用机器人。普通终端、工作树状态和类型缺失的记录分别使用终端、活动和信息图标。新会话缺少产品类型时，插件会按工作树补查，必须能唯一匹配会话和终端。仅有标题时不会推测产品类型。同名会话优先补充任务名，其次使用工作树名，仍然相同时附加序号。过期分组中的时间表示最近一次观测。

## 定位、关闭与移除

- 在行尾打开菜单可以查看会话原名和分支。运行中可跳转，等待输入或受阻时可以回原对话。面板不会代为答复。
- 对已结束的空闲回合，点「核验并定位」会重新核对工作树、终端、会话身份和回合开始时间，核验成功后定位原终端。若要关闭，请在 Orca 中再次检查前台终端和运行状态，手动关闭。回合结束并不代表终端已关闭或 Issue 已完成。
- 「移除记录」需确认「仅移除记录」。它只改变本地面板，保留终端和 Orca 历史。同一会话关联多个 Issue 时，会同步更新这些卡片。新回合开始后会话会再次出现。
- 普通跳转要求唯一匹配的会话和终端。原会话迁移到另一个终端后可以跟随，身份不明确时改用工作树入口。
- 过期记录可以重新检测。窗格已复用时只可移除旧记录。数据不全时请查看顶部数据源状态并刷新。身份无法确认时请到工作树核对。定位和移除都会先复核目标。
- 「清理过期记录」只对当前 Issue 下全部可核实的过期记录开放。搜索只命中其中一部分或需要翻页时不展示批量入口。任何目标发生变化、恢复活动或宿主查询失败时整批保留。目标证据不完整会取消待确认的清理操作，恢复后需要重新选择。
- 如果只有无关远端主机未返回，CLI 与 Host 的本地身份和路径必须唯一对应。确认时再次读取工作树与 Agent 列表并核对身份。列表截断、路径变化或来源不明确时仍会阻止清理。

## Host API and safety limits

Orca 1.4.320 exposes category icons to plugins and keeps its provider components internal. The monitor uses the native `Image` component with [local PNGs from that version](../assets/agents/NOTICE.md). The worker checks the fixed file list at startup. Live, stale and detached rows share the same mapping. An Orca upgrade does not automatically update the bundled images.

Orca Host API 1.10 supports workspace-specific `agents.list`. **Verify & focus** compares the selected idle turn with a fresh workspace, terminal and agent list. A missing or ambiguous identity, a changed turn, a reused pane or incomplete host evidence blocks this handoff. Earlier hosts cannot verify it. Recheck the foreground terminal in Orca before closing it manually.

The host's `terminal.close` requires `terminal:send`, can stop a running process, and takes only a terminal ID. It cannot atomically verify the expected session and turn. The monitor uses only `terminal.focus` under the existing `workspace:write` grant.

**Remove record** requires a separate confirmation. The monitor retains up to 200 dismissed turn identifiers (session key, workspace, terminal, turn start) in its existing cache. An identified, dismissed turn and older observations of that session stay hidden across refreshes and restarts. New activity reappears. The monitor checks all selected records before clearing any. If only unrelated remote hosts were omitted, the local workspace ID or Orca identity alias and the path must match uniquely. The monitor rechecks the live workspace and agents before removal. Missing evidence cancels pending removal. Bulk cleanup is unavailable if filtering or paging hides any stale rows in that Issue.
