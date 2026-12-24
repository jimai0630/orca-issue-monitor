# Agent controls

## 查找会话

输入产品名、会话原名或精简后的显示名，面板会展开匹配的项目、Issue 和过期分组，标记命中行并显示匹配数。命中已完成 Issue 下的会话时也会展开「已完成」。项目和状态筛选仍生效。搜索期间可手动折叠，清空搜索会恢复此前的状态。也支持工作树名、分支名和已关联的 PR 编号。

会话行按 Orca 返回的 Agent 类型显示 14px 的[产品图标](../assets/agents/NOTICE.md)，保留产品名和会话名。Codex 等单色图标随深浅主题切换，Antigravity 和 Claude Code 等彩色图标保留原色。缺图或类型未收录时显示通用机器人。普通终端、工作树状态和类型缺失的记录分别使用终端、活动和信息图标。仅有会话标题时不会推测产品类型。

## 定位、关闭与移除

- 在行尾打开菜单可以查看会话原名和分支。运行中可跳转，等待输入或受阻时可以回原对话。面板不会代为答复。
- 对已结束的空闲回合，点「核验并定位」会重新核对工作树、终端、会话身份和回合开始时间，核验成功后定位原终端。若要关闭，请在 Orca 中再次检查前台终端和运行状态，手动关闭。回合结束并不代表终端已关闭或 Issue 已完成。
- 「移除记录」需确认「仅移除记录」。它只改变本地面板，保留终端和 Orca 历史。同一会话关联多个 Issue 时，会同步更新这些卡片。新回合开始后会话会再次出现。
- 过期记录可以重新检测。窗格已复用时只可移除旧记录。数据不全时请查看顶部数据源状态并刷新。身份无法确认时请到工作树核对。定位和移除都会先复核目标。
- 「清理过期记录」只对当前 Issue 下全部可核实的过期记录开放。搜索只命中其中一部分时不展示批量入口。任何目标发生变化、恢复活动或宿主查询失败时整批保留。快照不完整会取消待确认的清理操作，恢复后需要重新选择。

## Host API and safety limits

Orca 1.4.320 exposes category icons to plugins and keeps its provider components internal. The monitor uses the native `Image` component with [local PNGs from that version](../assets/agents/NOTICE.md). The worker checks the fixed file list at startup. Live, stale and detached rows share the same mapping. An Orca upgrade does not automatically update the bundled images.

Orca Host API 1.10 supports workspace-specific `agents.list`. **Verify & focus** compares the selected idle turn with a fresh workspace, terminal and agent list. A missing or ambiguous identity, a changed turn, a reused pane or incomplete host evidence blocks this handoff. Earlier hosts cannot verify it. Recheck the foreground terminal in Orca before closing it manually.

The host's `terminal.close` requires `terminal:send`, can stop a running process, and takes only a terminal ID. It cannot atomically verify the expected session and turn. The monitor uses only `terminal.focus` under the existing `workspace:write` grant.

**Remove record** requires a separate confirmation. The monitor retains up to 200 dismissed turn identifiers (session key, workspace, terminal, turn start) in its existing cache. A matching ended turn stays hidden across refreshes and restarts. New activity reappears. The monitor checks all selected records before clearing any. Incomplete discovery cancels pending removal and hidden search results are excluded from bulk cleanup.
