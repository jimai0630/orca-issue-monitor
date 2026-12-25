# Agent controls

## Agent 当前回合与 Issue 筛选

| 会话行 | 显示依据 |
| --- | --- |
| 蓝点 · 运行中 | Orca 报告 `working` |
| 橙点 · 待确认 | Orca 报告 `waiting` 或 `blocked` |
| 绿点 · 已完成 | 本轮结束且明确报告 `success` |
| 红点 · 执行失败 | 本轮结束且明确报告 `failure` |
| 空闲 | 未执行、只有 `done`、取消、中断、被取代或无法核实结果 |
| 已过期 | 原会话已失效、窗格已复用，或记录正在等待重新核实 |

Orca 的 `agents.list` 不含回合结果。面板只接受 `agent.status.changed` 中主 Agent 的明确结果。刷新时，工作树、会话、终端和 `done` 状态开始时间都要吻合才能保留结果。历史记录和重启时的旧缓存不会直接恢复成功标记。会话行显示「已完成」只表示本次执行成功，终端仍可能打开。

顶部筛选按当前主机和项目计数。同一 GitHub 站点、仓库、Issue 编号只统计一次。搜索只过滤显示内容。「全部」包含以下五类及数据不完整的条目。「待开始」在筛选区中可选。搜索 `PR #42` 可定位相关卡片。

| Issue 状态 | 判断依据 |
| --- | --- |
| 已完成 | 有效的 GitHub 状态确认 Issue 已关闭，优先于 Agent 与 PR 进度。展开可继续查看真实的 Agent 状态。 |
| 待处理 | 开放事项存在待确认、阻塞、评审退回、合并冲突或 CI 失败。 |
| 进行中 | Agent 或工作流正在推进，有草稿、在执行的 CI，或有开放 PR 但未满足全部合并条件。 |
| 待合并 | 当前开放 PR 均为非草稿、CLEAN 且 MERGEABLE，评审明确为 APPROVED，检查的提交与最新提交一致且汇总成功，没有其他阻塞。 |
| 待开始 | 核实开放且没有当前活动、待处理信号或开放 PR。仅有已合并的历史 PR 时明确说明 Issue 仍开放。 |

先读取 GitHub 明确的关闭关联，再按原主机核验当前工作树登记的同站点、同仓库 PR。两种来源分别显示。任何 PR 已合并都不能替代 Issue 关闭。REVIEW_REQUIRED 表示仍需评审，CHANGES_REQUESTED 表示需修改。评审结论为空或缺失无法证明通过或免审，保留进行中。插件不查询仓库管理规则。

标题行显示上次成功读取工作区的时间，选中远端主机时显示该主机的观测时间。异常提示优先显示。点击时间或提示可查看主机读取情况及 GitHub 核实数量与时效。进入「管理设置」后可切换 GitHub 只读同步，默认关闭。各主机用各自已有的 gh 登录，按站点、仓库及编号查询本端监控的 Issue。仅在远端出现的 Issue 不发往本机 gh。缺少[专用绑定](privacy-and-permissions.md)或身份检查失败时，该主机的 GitHub 信息不可用。切换主机或项目只改变显示范围。共享 Issue 在全部主机中去重，单端只显示该端有权获取的证据。GitHub 已核实数统计有效的 Issue 开关状态。权限不足、查询失败或无法消解的证据冲突标为数据异常。未启用和已过期分别提示。缺失证据不能用于判定待开始或已完成。

每次刷新重新查询，GitHub 快照有效期为 60 秒。工作流事件超过 1 小时、远端工作区快照超过 5 分钟后不再作为当前进展。到期只在本机重新判定，不会发起轮询。刷新可重新读取已启用的数据源。

## 主机与只读边界

主机筛选默认使用本机 Orca 已列出的工作区。开发版可额外绑定一台已配对环境。只有本机明确列出唯一的配对 ID、名称无歧义且 ID 与本地绑定完全一致时才会定向读取。插件激活或刷新时采集，切换主机只过滤快照，不发起连接。配对返回的 local 属于配对设备，按其配对 ID 隔离。未关联 Issue 的工作树与文件夹会话保留在「未关联工作区」。

主机栏显示最近观测时间及覆盖范围。「已读取」只说明这次读取成功。未覆盖、截断、部分覆盖、读取失败和状态未知分别提示，无法据此判断设备离线。读取失败保留既有观测，禁止将旧状态当成当前进展。远端只有详情。定位、移除、撤销和批量清理均只支持本机，目标身份有歧义时停止操作。

远端会话没有定位准星。点会话行或信息图标查看「查找只读会话」。按提示在 Orca 中找对应主机、仓库、Issue 和工作树，再从候选会话的菜单复制 Orca 会话 ID，粘贴到详情的核对框并回车。仅在本机内存核对完整 ID、主机和工作树对应的摘要，不保存输入，不跳转或操作会话。匹配只说明是该次快照中的会话。身份缺失、来源不完整或快照超过 5 分钟时不能核对。若本机没有显示该端的会话，请在源主机的 Orca 中查看。不要只凭工作树名或 Agent 类型判断。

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

## 定位、详情与移除

- 在 Issue 卡片中，点击可定位的会话行或行尾空心准星，核验成功后直接切换到原会话。等待输入或受阻时可以回原对话，面板不会代为答复。
- 悬停或用键盘聚焦详情、重新检测和垃圾桶图标可查看操作提示。点「详情」可展开或收起原名、分支和最近观测时间。无法定位时，点击行主体也只展开或收起详情。
- 定位空闲会话时会额外核对原终端、回合开始时间和空闲状态。无法确认时请重新检测。回合结束并不代表终端已关闭或 Issue 已完成。
- 单击行尾垃圾桶，核验成功后立即移除这一条监控记录，保留终端和 Orca 历史。同一会话关联多个 Issue 时，会同步更新这些卡片。新回合开始后会话会再次出现。
- 点击移除提示中的「撤销」可恢复最近一次单条移除。原卡片被搜索或筛选隐藏时，提示移到结果上方。关闭提示、再次单条移除或重载面板后，旧入口失效。撤销会重新核验原记录，拒绝覆盖新回合。恢复旧记录不会占用已复用的窗格。
- 普通跳转要求唯一匹配的会话和终端。原会话迁移到另一个终端后可以跟随，身份不明确时改用工作树入口。
- 过期记录可以重新检测。已结束的历史回合和窗格已复用的旧会话仅提供详情和移除记录。数据不全时请查看顶部数据源状态并刷新。身份无法确认时请到工作树核对。定位和移除都会先复核目标。
- 「清理过期记录」仍需确认，且只对当前 Issue 下全部可核实的过期记录开放。搜索只命中其中一部分或需要翻页时不展示批量入口。任何目标发生变化、恢复活动或宿主查询失败时整批保留。目标证据不完整会取消待确认的清理操作，恢复后需要重新选择。
- 如果只有无关远端主机未返回，CLI 与 Host 的本地身份和路径必须唯一对应。操作时再次读取工作树与 Agent 列表并核对身份。列表截断、路径变化或来源不明确时仍会阻止清理。

## Host API and safety limits

Orca 1.4.320 exposes category icons to plugins and keeps its provider components internal. The monitor uses the native `Image` component with [local PNGs from that version](../assets/agents/NOTICE.md). The worker checks the fixed file list at startup. Live, stale and detached rows share the same mapping. An Orca upgrade does not automatically update the bundled images.

Orca Host API 1.10 supports workspace-specific `agents.list`. Selecting an idle row or its focus icon compares the selected turn with fresh workspace, terminal and agent lists. A missing or ambiguous identity, a changed turn, a reused pane or incomplete host evidence blocks this handoff. Earlier hosts cannot verify it. Recheck the foreground terminal in Orca before closing it manually.

The host's `terminal.close` requires `terminal:send`, can stop a running process, and takes only a terminal ID. It cannot atomically verify the expected session and turn. The monitor uses only `terminal.focus` under the existing `workspace:write` grant.

Click the trash icon once to remove just the selected record. **Undo** is available for the latest single removal until you dismiss the notice, remove another record or reload the panel. The worker keeps that record in memory and verifies its identity again before restoring it. A restored historical row cannot take over a reused terminal. Bulk cleanup requires confirmation. The monitor retains up to 200 dismissed turn identifiers (session key, workspace, terminal, turn start) in its existing cache. An identified, dismissed turn and older observations of that session stay hidden across refreshes and restarts. New activity reappears. The monitor checks all selected records before clearing any. If only unrelated remote hosts were omitted, the local workspace ID or Orca identity alias and the path must match uniquely. The monitor rechecks the live workspace and agents before removal. Missing evidence cancels pending removal. Bulk cleanup is unavailable if filtering or paging hides any stale rows in that Issue.
