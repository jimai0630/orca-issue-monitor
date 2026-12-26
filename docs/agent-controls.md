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

Agent 启动时，Orca 可能先报告运行状态，稍后才提供会话 ID。同一工作树和终端的两次运行状态起始时间相差不超过 2 秒时，插件会核对窗格，或通过完整列表核对唯一匹配的 Agent 类型。核对成功后只显示正式会话。两个不同的会话 ID 始终分开保留。

旧版本缓存里的临时行没有会话 ID。若同一工作树、终端、窗格和 Agent 类型能唯一对应到当前会话，且临时行没有单独任务或结束结果，面板会隐藏这条重复的运行记录。原始缓存保留，无法核实时仍显示历史记录。

Orca 的 `agents.list` 不含回合结果。面板只接受 `agent.status.changed` 中主 Agent 的明确结果。刷新时，工作树、会话、终端和 `done` 状态开始时间都要吻合才能保留结果。历史记录和重启时的旧缓存不会直接恢复成功标记。会话行显示「已完成」只表示本次执行成功，终端仍可能打开。

收到本机 Agent 状态变化时，面板会同时更新会话行、Issue 分组和顶部计数。工作区的临时状态只在缺少 Agent 明细时使用。配对端在每次同步时采集，读到变化后先更新列表，随后再根据 GitHub 查询结果核对交付状态。若同一 Issue 还有其他 Agent 在运行，或开放的 PR 仍待评审，单个 Agent 结束后，Issue 仍可能显示「进行中」。

顶部筛选按当前主机和项目计数。同一 GitHub 站点、仓库、Issue 编号只统计一次。搜索只过滤显示内容。「全部」包含以下五类及数据不完整的条目。「待开始」在筛选区中可选。搜索 `PR #42` 可定位相关卡片。

| Issue 状态 | 判断依据 |
| --- | --- |
| 已完成 | 有效的 GitHub 状态确认 Issue 已关闭，优先于 Agent 与 PR 进度。展开可继续查看真实的 Agent 状态。 |
| 待处理 | 开放事项存在待确认、阻塞、评审退回、合并冲突或 CI 失败。 |
| 进行中 | Agent 或工作流正在推进，有草稿、在执行的 CI，或有开放 PR 但未满足全部合并条件。 |
| 待合并 | 当前开放 PR 均为非草稿、CLEAN 且 MERGEABLE，评审明确为 APPROVED，检查的提交与最新提交一致且汇总成功，没有其他阻塞。 |
| 待开始 | 核实开放且没有当前活动、待处理信号或开放 PR。仅有已合并的历史 PR 时明确说明 Issue 仍开放。 |

先读取 GitHub 明确的关闭关联，再按原主机核验当前工作树登记的同站点、同仓库 PR。两种来源分别显示。任何 PR 已合并都不能替代 Issue 关闭。REVIEW_REQUIRED 表示仍需评审，CHANGES_REQUESTED 表示需修改。评审结论为空或缺失无法证明通过或免审，保留进行中。插件不查询仓库管理规则。

点击标题行的数据库图标可查看最近一次成功读取工作区的时间、主机覆盖情况和 GitHub 核实数量。选中远端主机时，详情显示该主机的观测时间。进入「管理设置」后可切换 GitHub 只读同步，默认关闭。各主机用各自已有的 gh 登录，按站点、仓库及编号查询本端监控的 Issue。仅在远端出现的 Issue 不发往本机 gh。缺少[专用绑定](privacy-and-permissions.md)或身份检查失败时，该主机的 GitHub 信息不可用。切换主机或项目只改变显示范围。共享 Issue 在全部主机中去重，单端只显示该端有权获取的证据。GitHub 已核实数统计有效的 Issue 开关状态。权限不足、查询失败或无法消解的证据冲突标为数据异常。未启用和已过期分别提示。缺失证据不能用于判定待开始或已完成。

插件启动时立即刷新，随后每 30 秒同步一次已启用的数据源。若上一轮同步或会话操作仍在执行，跳过本次定时刷新。同步失败或读取不完整时，刷新图标显示红色感叹号。点击图标可手动重试，成功后恢复普通图标。GitHub 快照有效期为 60 秒。工作流事件超过 1 小时、远端工作区快照超过 5 分钟后不再作为当前进展。证据到期只触发本地重新判定。

## 主机与只读边界

主机筛选默认使用本机 Orca 已列出的工作区。开发版可额外绑定一台已配对环境。只有本机明确列出唯一的配对 ID、名称无歧义且 ID 与本地绑定完全一致时才会定向读取。插件激活或刷新时采集，切换主机只过滤快照，不发起连接。配对返回的 local 属于配对设备，按其配对 ID 隔离。未关联 Issue 的工作树与文件夹会话保留在「未关联工作区」。

主机栏显示最近观测时间及覆盖范围。「已读取」只说明这次读取成功。未覆盖、截断、部分覆盖、读取失败和状态未知分别提示，无法据此判断设备离线。读取失败保留既有观测，禁止将旧状态当成当前进展。远端只提供详情和本机 ID 核对。定位、移除和撤销只支持本机会话。

远端会话的定位准星和垃圾桶均为禁用状态。点 Issue 下的会话行或信息图标查看「查找只读会话」。请在远端 Orca 中按主机、仓库、Issue 和工作树查找候选会话。

- **有会话 ID**。从候选会话菜单复制 Orca 会话 ID，粘贴到详情的核对框并回车。插件在本机内存中核对完整 ID、主机和工作树对应的摘要，不保存输入，不操作会话。匹配只对该次快照有效。
- **尚无会话 ID**。终端可能已经在运行或等待确认，Orca 仍未收到会话 ID。布局能唯一对应时，详情会显示终端所在的标签页序号。标签页能移动或复用，位置仅供查找。Orca 上报有效 ID 后，下一次成功同步会自动识别。重新点开该行即可核对。
- **无法核对**。主机不可用、数据不完整、工作树或 Agent 无法确认时，详情分别说明原因。远端快照达到 5 分钟才提示过期，此时可手动刷新。旧的核对结果不会带到新会话。

## 项目中的工作树

只有空闲工作树的项目默认只显示箭头和项目名。点一次项目名即可查看工作树，再点一次收起。混合项目默认展示未完成 Issue、运行中和待确认的未关联工作树。点项目名右侧的分支图标，可以单独展开或收起其余工作树。已完成 Issue 保持独立折叠，「已完成」筛选直接列出已完成的 Issue。原有的展开未关联工作区设置仍可选择默认展开。

工作树已经关联 Issue 时只显示在相应 Issue 内。未绑定 Issue 时，Orca 明确标记的主工作树显示「主工作树」，其余显示「未关联 Issue」。插件不根据分支名判断主工作树。关联信息有歧义时优先显示「关联待核实」。

没有可靠仓库标识的工作树和文件夹工作区放入「其他项目」，不按名称或分支推断关联。

列表、搜索、项目筛选和统计会跳过 Orca 自用的 `~/.orca/bots` 根文件夹及其下的文件夹。普通同名项目、真实 Issue 和有 Bot 参与的 Git 工作树及其 Agent 仍会显示。旧配对快照未记录真实路径，升级后需等原主机重新核实文件夹才会显示。若未能核实，主机提示覆盖不完整。

本机 macOS 上，Orca 的 `chat-scratch` 目录可能留有 CLI 隔离测试仓库。仅当 `cli-isolation-<标识>/orca-probe-<标识>` 两级目录的标识一致，且工作树未关联 Issue、PR 或外部项目时，监控面板才会将其从「其他项目」排除。此规则不会删除仓库、改变 Orca 的项目登记或关闭会话。

点击分支图标所在行查看 Agent、分支和已登记的 PR。相同名称会显示项目、主机和本机路径末段。配对端不提供真实路径，使用分支及匿名标识末段辅助区分。只有有效本机工作树提供「打开工作树」，远端仅供查看。Agent 数分别标注当前和过期记录。仅有工作树状态时不虚增 Agent 数。过期状态仍显示在对应工作树行。

项目和主机筛选同时作用于两类条目。「进行中」会另列有有效运行中 Agent 的未关联工作树，不计入顶部 Issue 数。其他交付状态仅展示 Issue。搜索会暂时展开命中的项目和工作树，清空后恢复。

## 查找会话

输入产品名、会话原名或精简后的显示名，面板会展开匹配的项目和 Issue，标记命中行并显示匹配数。命中已完成 Issue 下的会话时也会展开「已完成」。项目和状态筛选仍生效。搜索期间可手动折叠，清空搜索会恢复此前的状态。也支持工作树名、分支名和已关联的 PR 编号。

| 输入 | 匹配范围 |
| --- | --- |
| `#42` | 精确匹配 Issue 编号 42 |
| `PR #42` | 精确匹配 Issue 或工作树已登记的 PR 编号 42 |
| `is:waiting` | 正在等待输入或受阻的有效会话 |
| `is:stale` | 过期会话 |
| 普通文本 | 仓库、Issue 标题、分支、工作树、产品名、任务或会话名 |

文本搜索时可打开「仅看匹配会话」。未绑定工作区的会话仅在全部主机、全部项目和全部状态下单独展示，不增加 Issue 数量。长列表提供「上一页」和「下一页」，匹配总数涵盖所有页面。修改筛选条件会重置页码。

会话行按 Orca 返回的 Agent 类型显示 14px 的[产品图标](../assets/agents/NOTICE.md)，保留产品名和会话名。Codex 等单色图标随深浅主题切换，Antigravity 和 Claude Code 等彩色图标保留原色。缺图或类型未收录时显示通用机器人。普通终端、工作树状态和类型缺失的记录分别使用终端、活动和信息图标。新会话缺少产品类型时，插件会按工作树补查，必须能唯一匹配会话和终端。仅有标题时不会推测产品类型。同名会话优先补充任务名，其次使用工作树名，仍然相同时附加序号。过期会话和当前会话同列，状态列显示「已过期」，详情中可查看最近观测时间。

## 定位、详情与移除

- 展开 Issue 卡片或未关联工作树后，Agent 行右侧固定显示定位、详情和垃圾桶。无法定位时准星变灰，需要核实时会在准星左侧显示重新检测按钮。名称过长会截断，点击详情可查看全名。对当前会话，运行中、待确认、身份或数据不完整时垃圾桶变灰，详情会解释原因。配对端只提供只读详情。
- 点击可定位的会话行或行尾空心准星，核验成功后直接切换到原会话。等待输入或受阻时可以回原对话，面板不会代为答复。
- 悬停或用键盘聚焦详情、重新检测和垃圾桶图标可查看操作提示。点「详情」可展开或收起原名、分支和最近观测时间。无法定位时，点击行主体也只展开或收起详情。
- 定位空闲会话时会额外核对原终端、回合开始时间和空闲状态。无法确认时请重新检测。回合结束并不代表终端已关闭或 Issue 已完成。
- **本机「空闲」行点一次垃圾桶即可关闭独立终端，无需确认，无法撤销。** 保留历史对话、工作树、分支和其他会话。仅支持已启用本机 CLI 发现、可核实的 Git 工作树。需要本机 Orca CLI 和 `/usr/bin/jq`。运行中、待确认、已成功或失败、远端、共享标签页以及身份不明的会话均不执行关闭。
- 插件会复查本机运行时、工作树、终端实例、会话和空闲回合。发现变化时取消关闭。Orca 无法在关闭的同一操作中核对回合，最后一次检查后若立即开始新回合，仍可能中断该回合。请避免同时在目标终端发起任务。
- 核实原终端退出、会话不再占用终端后，插件移除对应监控行。若提示关闭结果未知，请在 Orca 查看原终端，插件不会自动重试。已关闭但监控状态尚未核实时请刷新列表。
- 本机 Issue 和未关联工作树的已过期行，点垃圾桶立即清除单条监控记录，保留终端、历史对话、工作树和分支。无需先重检或确认，即使旧窗格已复用或会话标识丢失也可清除。插件只比对本机工作树、记录键和版本，不请求终端。仍在活动但因采集失败暂时失去状态的行受保护。
- 点「撤销」可恢复最近清除的一条记录。新活动占用同一记录键时无法覆盖，恢复旧行也不会改变当前窗格。下一次清除或插件重启后旧撤销失效。缓存写入失败时面板会提示。
- 本机 Git 工作树的垃圾桶展示目录、分支和会话影响。当前插件接口不能保证主工作区、未保存文件、运行中及待确认任务的保护，删除按钮禁用。不会调用 CLI 强删、停止任务或删除分支。主机未识别及配对端保持只读。

## Host API and safety limits

Orca 1.4.320 exposes category icons to plugins and keeps its provider components internal. The monitor uses the native `Image` component with [local PNGs from that version](../assets/agents/NOTICE.md). The worker checks the fixed file list at startup. Live, stale and detached rows share the same mapping. An Orca upgrade does not automatically update the bundled images.

Orca Host API 1.10 supports workspace-specific `agents.list`. Selecting an idle row or its focus icon compares the selected turn with fresh workspace, terminal and agent lists. A missing or ambiguous identity, a changed turn, a reused pane or incomplete host evidence blocks this handoff. Earlier hosts cannot verify it. Recheck the foreground terminal in Orca before closing it manually.

The trash icon closes only an agent shown as **Idle** in a dedicated local worktree terminal. One click starts verification without a confirmation dialog. The worker requires local CLI discovery and checks the Host API session and turn twice. It matches the local CLI runtime and worktree, verifies a unique session on the same pane, and checks the terminal instance and PTY twice before issuing one scoped `orca terminal close`. The Host API's `terminal.close` requires `terminal:send` and is unused. Neither interface offers an atomic check of the session and turn at close time. A turn started immediately after the final check could be interrupted.

After a close, the worker verifies the exit and session locations before removing the row. It never automatically retries a close. Check the terminal in Orca if the result is unknown. Closing a terminal cannot be undone. Worktree removal remains disabled. For expired local rows, the trash icon clears a single monitor record immediately. It checks the local record revision without querying the terminal. Pane reuse or a missing session ID does not block cleanup. Undo never takes ownership of a reused pane or replaces a new record.

## Local isolation checks / 本机隔离验证

An isolated development run may replace the regular one-click action with a short-lived test adapter at worker activation for a single disposable local Git worktree. No setting, cached snapshot, title or path can grant this test access. An adapter must independently verify the exact local runtime, checkout instance, Git safety, session, terminal incarnation, idle turn and exit or removal. Only this test flow uses a single-use confirmation. Treat ambiguous results as locked until independently verified.

开发实例临时绑定专用测试对象后，面板显示隔离标识，暂停普通的一键关闭，改用单独确认。关闭终端和移除工作树都不可撤销。核实原终端退出后，清除对应监控行，保留同回合的防重现标记。核实工作树移除后，释放该实例的对应标记。若操作已经核实但缓存回读异常，显示缓存未核实并停止后续执行。过期记录的「仅清除记录」和撤销仍走独立流程。常规入口不加载隔离测试适配器，不保存验证资格。
