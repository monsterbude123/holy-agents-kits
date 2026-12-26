# 子 agent 工作召回契约（召回，不是盲信）

> **本文是台账格式 + 回报契约 + 召回判据的唯一正文。**
> 派工侧怎么写台账 → 本仓 `pyramid-orchestration` 技能「派工即记账」（写侧纪律）。
> 派工时塞给 worker 的**上下文头部**（工具授权 / 索引归属 / 红线）→ `skills/analysis-codegraph/references/subagent-contract.md`
> —— 那是**派发侧契约**（管「worker 开工前看到什么」）；本文是**召回侧契约**（管「worker 干完的东西怎么被收回来、怎么被核销」）。
> 同一事实两处全文 = 口径迟早漂；这里只定「写出来的东西必须长什么样」与「怎么核销」。

## 〇、为什么需要它（漏蒸没有暴露机制）

蒸馏的原料是**整轮工作**：主 agent 的过程 + 每个子 agent 的过程。
子 agent（Orca worker / 子会话 / 独立上下文）的过程默认**被系统性忽略**——主 agent 只看见回报，
看不见过程；而子 agent 的踩坑经验往往是任务的基石。

漏蒸没有任何机制会暴露：裁决表行数 = 工作簇数 这条判据只数**主 agent 眼里的**簇，
子 agent 的独立簇根本不在视野里，于是「漏蒸」看起来像「本来就没有可蒸的东西」。

### 〇.1 三个真实丢失实例（来源：Kb manager bot 本周实例，一手证据）

同一台 Orca 上、另一条流水线的 bot 独立踩过同一类坑，三例都**不是理论推演**：

1. **根因诊断型**（飞书通道「Model unavailable」）：主会话只看见症状；子会话挖出根因
   （全局配置 provider 改名 `opencode2 → gateway`，运行时库 20 个会话的 `session_v2.model`
   指向已死 provider）。**「诊断入口 + 修法」只在子会话写进 MEMORY 时才活下来**；
   不写就随那条转录一起消失。
2. **死路型**（L2 抽取 worker 遇 9 个解析失败批、经 `--resume` 恢复）：回报只有「9 批恢复完」的结论；
   **哪种 JSON 形状把解析打坏只存在于该轮日志与转录里**，主 agent 写教训行只能写到
   「检查点不是真源」这一层，再下一层细节在回报压缩时丢了。
3. **半死型**（worker 撞 `notSignedIn` 停摆、升级给主 agent）：它「死前做到哪一步」要靠
   `worker-show` / `worker-read` / 升级 payload 才能捞回；**主 agent 不查，这份状态随终端消失**。

它归纳的丢失点：「子完成→回报」的**压缩步**（死路与中间态被丢弃）+「主接收→持久化」步
（主只能写回报里有的东西）。**转录是最全来源但没人挖——太长，且主默认信摘要。**

⇒ 本契约的两条承重墙由此确定：**回报文件必须逐条留下三要素与死路**（主源，完整性可机械判定），
**transcript 是辅源**（可截断，必须带截断标记）。

### 〇.2 机器层面的根因（Why：连库内现成路径都不管用）

- 实测：Orca 托管会话在会话库里的 `session.parent_id` **全为 NULL**（12/12）
  ⇒ 「按父子链接找子代理」这条现成路径在 Orca 宿主上**静默返回空集**——「做了也不管用」。
  这正是「蒸馏完全忽略子 agents」的机制根因。
- 因此召回入口是 **`orca agent list --json`**（按 workspace / worktreeId 关联到派发记录），
  不是库内 `parent_id`，也不是 `worker-list`（它给的是 terminal handle，`orca agent read` 明确拒收）。
- ⚠️ **实测边界**：`orca agent list --json` 是**有界活视图**（当前只列 `kind:"chat"` 的会话）。
  已释放的 worker 会掉出这个列表，但 `orca agent read <orcaSessionId> --json` 仍然读得到
  ⇒ **「枚举里查不到」≠「召回链断了」**，详见 §四 J9 的口径。

**召回 ≠ 盲信**：召回只保证子 agent 的经验**进了候选池**；「产物可不可信」是另一件事
（委派类型 / 白名单 / evidence 真实性 / 连续失败换 agent → `distillation-steps.md` §九）。

---

## 一、派工台账（宿主无关，三阶段）

### 1.1 位置与形状

- 路径：会话工作区的 `.local/subagent-ledger/<session_id>.jsonl`（`.local/` 是过程产物，不入库）。
- 形状：**一行一条 JSON**（JSONL）；不追加注释行、不加 BOM、UTF-8。
- 主键：`dispatch_id`（派工唯一标识）。同一 `dispatch_id` 出现多行时按**字段级合并**：
  后一行**只覆盖它带来的字段**（空值不算覆盖）⇒ 首行写全派工列、后续行只写本阶段新增的列
  （先写 dispatched、再 linked、再 done，不必回头改写旧行 → 崩溃安全）。
  派工列只在**该 dispatch_id 的首行**要求齐全；阶段列（链接列/回报列）在**合并后的最终行**上判。
  台账被压成末行（只剩最后一行）时该派工**仍计入派发数**并被点名，不静默消失。

> **计数按 `dispatch_id`，不按 `task_id`**：同一个 task 可能有多次 Dispatch
> （`followUpOf` = 追问轮次），按 task 计数会把「同一个活干了两轮」误判成「重复派工」。

### 1.2 字段（派工列 / 链接列 / 回报列）

| 字段 | 派工时 | 链接后 | 回报后 | 说明 |
|---|---|---|---|---|
| `dispatch_id` | ✓ | ✓ | ✓ | 派工唯一标识，台账主键 |
| `task_id` | ✓ | ✓ | ✓ | 任务标识（**不用于计数**） |
| `agent` | ✓ | ✓ | ✓ | 执行者标识（角色名/子代理名） |
| `worktree` | ✓ | ✓ | ✓ | 工作副本标识（worktree 名或路径占位符） |
| `task_brief` | ✓ | ✓ | ✓ | 派工简述（一句话 + 判据） |
| `done_means` | ✓ | ✓ | ✓ | **完成判据，逐字**；worker 回报第 1 段必须逐字复述 |
| `started_at` | ✓ | ✓ | ✓ | ISO8601 时间戳 |
| `status` | `dispatched` | `linked` | `done` / `cancelled` | 状态机，见 1.3 |
| `orca_session_id` | — | ✓ | ✓ | worker 的 Orca 会话 id（**回填**；回填手段 = `orca agent list --json` 按 workspace 匹配） |
| `workspace` | — | ✓ | ✓ | worker 工作区标识（关联 `orca agent list` 的 `workspace`） |
| `linked_at` | — | ✓ | ✓ | 回填链接的时间戳 |
| `ended_at` | — | — | ✓ | ISO8601 时间戳 |
| `report_path` | — | — | ✓ | 回报文件路径（见 1.4） |

**哪一行必须带哪些列（按 §1.5 的三阶段写法）**：

- **派工列**（`dispatch_id` / `task_id` / `agent` / `worktree` / `task_brief` / `done_means` /
  `started_at` / `status`）只在**该 `dispatch_id` 的首行**要求齐全——后续的 linked 行 / done 行
  只带本阶段新增的列（**增量写法是合法的**，不判红）；
- **链接列**（`orca_session_id` / `workspace` / `linked_at`）与**回报列**（`report_path` / `ended_at`）
  在**合并后的最终行**上判：最终态是 `linked` / `done` 就必须齐；
- 首行缺派工列 ⇒ **仍计入派发数**并被点名（判词里写清「按这行计入派发数，不静默丢弃」），
  不许让这个派工从三数里悄悄消失。

可选：`outcome`（`succeeded` / `failed`，任务成败——与「回报是否落地」是两件事，
失败的回报照样是回报）、`notes`（备注）。

### 1.3 状态机（三态 + 一个作废态，别发明第五态）

| status | 含义 | 计入派发数 | 计入回报数 | 计入召回数 |
|---|---|---|---|---|
| `dispatched` | 已派发，worker 会话尚未回填 | ✓ | ✗ | ✗ |
| `linked` | 已回填 `orca_session_id`（召回链已通） | ✓ | ✗ | ✓ |
| `done` | 回报已落地（`report_path` 存在且可读） | ✓ | ✓ | ✓ |
| `cancelled` | 派工作废（未开工/取消），不产生报告 | ✗ | ✗ | ✗ |

`outcome=failed` **不是**另一个 status：任务失败但有回报（阻塞报告）时 status 仍是 `done`，
成败由 `outcome` 承载。「派工作废」与「任务失败」是两件事，混成一个态就再也分不清。

**每个 `dispatched` 必须走到 `linked`**（机械判据）：worker 建好会话后才有 id，
所以「派了工但没回填会话 id」= 召回链断在这一环。回填手段 = `orca agent list --json`
按 workspace 匹配出 `orcaSessionId`。**判死的是「id 没回填」，不是「id 回填了但现在枚举里看不到」**
——后者是活视图的正常现象（见 §四 J9）。

### 1.4 路径写法与回报落点

- 回报落点（约定）：**`<会话工作区>/.local/subagent-reports/<dispatchId>.md`**
  —— 文件名里的 id **必须等于**台账那一行的 `dispatch_id`（防张冠李戴：回报 A 记到派工 B 上）。
- **防串号的比对面 = 落点串**（独立审查缺陷②更正）：比对的是台账 `report_path`
  **原样写法**（或约定落点路径），不是解析后的绝对路径。根目录里碰巧带别的
  `ctx_` token（如 `<工作区>\ctx_other999-…`）不参与比对 ⇒ 不构成假红。
- **存在性规则**：落点串必须含 `ctx_` 派工 token 或本派工 `dispatch_id` 字面；
  两者都没有（如两份派工共用一份不带 id 的 `shared.md`）⇒ 判红
  「回报落点没有带本派工的 dispatch_id（防串号·一份回报不能顶多个派工）」。
  只在落点串里没有任何 `ctx_` token 时才触发（避免与「id 对不上」规则双红）。
- `report_path` 仍写相对路径（仓相对或会话工作区相对）；机器绝对路径不入库。
- 相对路径解析顺序：**会话工作区根 → 当前工作目录 → 台账目录**，第一个存在的即采用。
- **归属必须可证（判据 J2）**：命中回报文件后，脚本要求能证明这份回报属于这个派工——
  ① 文件名**逐字**等于 `<dispatch_id>.md`（落点约定），或 ② 路径里出现的 id token
  **逐字**等于台账那一行的 `dispatch_id`（子串不算）。
  两者都不成立 ⇒ **判红**「回报落点与台账 dispatch_id 不符：<路径>」。
  为什么必须强制：只按「路径里有没有 id token」判 ⇒ 路径里没有 token 时整条判据**空转**
  ⇒ **一份回报可以顶两个派工**（三数照样对平 ⇒ exit 0 假绿）。
  路径里的 id token 与台账不一致 ⇒ 另一条判词「回报路径里的 dispatchId 与台账不一致（防串号）」。

### 1.5 三阶段写法（派工即记账）

1. **派工前**写一行 `status:"dispatched"`——派完就崩也要留痕（崩了就是「派发数 > 回报数」，
   对账会点名它）。**这一行要带全派工列**（§1.2 的必填列）。
2. **worker 会话建好后**追加一行同 `dispatch_id` 的 `status:"linked"` + `orca_session_id`
   + `workspace` + `linked_at`（**只带这四列即可**，不必重复派工列）。
3. **回报落地后**追加一行同 `dispatch_id` 的 `status:"done"` + `report_path` + `ended_at`
   （+ `outcome`）。不要回头改写旧行（**字段级合并**免改写）。

⇒ 这三行会被**字段级合并**成一条最终态（后行只覆盖它带来的字段）⇒ 判据按合并后的最终态算，
所以 §1.5 的写法**不会**被自己的脚本判红；反过来，脚本**不会**因为后两行「缺派工列」就丢掉它们。

### 1.6 台账不是唯一事实源（为什么还要编排器那一路）

台账是**主 agent 手写的**——台账漏写一行 ⇒ 那个派工完全不在对账视野里 ⇒ 漏蒸不可检出
（洞只是从「子 agent 过程被丢掉」挪到「台账漏写」）。
所以对账**另取一路独立输入**：编排器的派发集合（`orca orchestration worker-list --json`
的 `result.workers[].dispatchId`；不可得时退回 `orca agent list --json`），
两路做**双向差集**，任一侧有缺口 ⇒ 非零退出并点名（见 §四 J7）。

台账与编排器的关系：**编排器 = 事实源（谁真的派过工），台账 = 被校验的一路（谁被记了账）**。
台账不是事实源，但它必须与事实源一致；不一致的两种形态都要判红。

---

## 二、子 agent 工作回报契约（固定 7 段，逐段可机械核验）

模板（逐字可填）→ `../templates/subagent-completion-report.md`。
段号与标题**固定**：核销脚本按段号切段，标题可以带补充说明，但 3/5 两段的关键词不许改
（`证据` / `踩坑`）。

| # | 段 | 必填内容 | 机器判据 |
|---|---|---|---|
| 1 | 任务与判据 | `done_means` **逐字**复述 + 本次实际做了什么 | 段落存在；`done_means` 逐字出现 |
| 2 | 交付物清单 | 文件 / 提交 / PR / 链接（路径用相对路径） | 段落存在 |
| 3 | 证据 | 命令 + 关键输出 + `file:line` | 段落存在且**非空** |
| 4 | 偏离与未决项 | 与任务书的偏离、遗留、阻塞 | 段落存在 |
| 5 | **踩坑账** | **逐条** `当时以为 X / 实际是 Y / 教训是 Z`（≥1 条） | 段落存在且**非空**；**每条**都含三要素 |
| 6 | 经验候选 | 触发信号 + 规则（可复用的判据） | 段落存在 |
| 7 | 成本账 | 耗时 / 评审轮次 / 是否复用同一上下文 | 段落存在 |

- **踩坑账是蒸馏的主要燃料**，不许空。真的没踩坑也要写最接近的一条
  （例：「以为能直接开工 / 实际被 X 挡住 / 教训：先跑 Y 探针」）——「没踩坑」本身就是一条可蒸馏的经验。
- **第 5 段逐条判定**：一条踩坑 = 一个**列表项**（三要素齐全）。
  写了两条却只有一条带三要素 ⇒ 判红并点名第几条不全（Kb manager 一手教训：
  「蒸馏最常缺的就是这个字段」——试过的死路每条一行）。
  **首个列表项之前的散文行 = 段说明，不算条目**（不许因为一句引导语就报「第 5 段第 2 条缺要素」）。
- **死路与踩坑账分开**：第 5 段写「已踩的坑」，试过但走不通的路写进第 4 段的「死路」小节，
  每条一行（**别压缩成一句结论**——Kb manager 实例 2 就是在压缩步丢掉的）。
- 第 3/5 段的「非空」判定：只剩空行、或只剩 `无` / `N/A` / `-` / `—` / `（无）` 这类否定标记
  ⇒ 判为空（应付性汇报的典型形态）。
- 第 1 段的 `done_means` 与台账里那一行**逐字一致**：不一致 = 双方对「做完」的理解不同，
  对账会点名。

---

## 三、召回是双源（回报文件 = 主源，transcript = 辅源）

### 3.1 主源：回报文件

worker **自己把回报写成文件**才是承重墙——文件不受 transcript 截断影响，完整性可机械判定
（落点见 §1.4，路径含 dispatchId ⇒ 防张冠李戴）。

### 3.2 辅源：transcript（两条通道，各自前提不同）

| 通道 | 命令 | 前提 | 坑 |
|---|---|---|---|
| 按 dispatch 直读（主通道） | `orca orchestration worker-read --dispatch <dispatch_id> --json` | 不需要 workspace→会话 id 映射 | **单次上限 50 条、返回尾部窗口、cursor 恒指流尾（翻页取不到更早内容）** |
| 按会话 id 读全转录（补充通道） | `orca agent read <orcaSessionId> --json` | 需要 workspace→orcaSessionId 映射（`orca agent list --json` 给） | `--limit` 默认 20、上限 100；**拒收 terminal handle**（`structworker_*` ⇒ `agent_terminal_handle`） |

**截断 = red flag，绝不放过**：`worker-read` 的 `warnings` 里出现
`Older journal items were omitted from this page.` ⇒ 该 dispatch 的 transcript 召回**不完整**
⇒ 要么判红，要么在裁决表里显式标注「仅取到尾部 N 条」。同理
`Oversized transcript text was clipped.` / `Oversized tool input was clipped.`。
运行中 worker 用旧 cursor 翻页会拿到硬错误 `source_changed: ... Start a fresh worker-read without the old cursor.`
⇒ **cursor 不可信，判据不能建立在「翻页取完」上**。

⇒ 结论（架构修正）：**「读 worker 的 transcript」这条路单独用，天然漏蒸。**
主源必须是回报文件，transcript 只作补充且必须带截断标记。

### 3.3 发现通道 vs 核验通道（两路用途不同，别混用）

| 角色 | 命令 | 回答什么问题 | 能不能当完整性判据 |
|---|---|---|---|
| **发现通道** | `orca agent list --json` | 「workspace ↔ orcaSessionId 怎么对上」 | **不能**——它是有界活视图（只列 `kind:"chat"`，已释放的 worker 会掉出列表） |
| **核验通道** | `orca orchestration worker-read --dispatch <id> --json` | 「这个派工的转录到底读不读得到」 | **能**——按 dispatch 直读，不依赖会话枚举 |

⇒ 台账回填 `orca_session_id` 用**发现通道**（`orca agent list` 按 workspace 匹配）；
**核验召回链通不通用核验通道**（`worker-read --dispatch`）。
**「枚举里查不到」不判红**（J9b：记 `unverified_session` 并点名）；
**「转录读不到 / 被截断」按 J10 判**（读不到 ⇒ 报告项并点名；截断 ⇒ 判红，除非裁决表显式标注）。

**翻页行为的实测事实（本机 2026-12-26，`ctx_bfba935e08c7`）**——写判据前先看这三条：

- `worker-read` 输出里**不出现 `nextCursor`**（`--limit 2` 与 `--limit 3` 都是 `undefined`）；
- 手动把 `cursor` 传回去（`--cursor <cursor>`）⇒ 返回 **0 条消息**（翻页取不到更早内容，cursor 恒指流尾）；
- 截断信号**只出现在 `warnings` 里**：`Older journal items were omitted from this page.` /
  `Oversized transcript text was clipped.` / `Oversized tool input was clipped.`。

⇒ **「翻页取完」在本机只能判成**：`nextCursor` 为空（CLI 没给出更多页）**且** warnings 无截断信号；
页数撞上限（`--max-pages`，默认 5）**或**有截断信号 ⇒ 如实标 `truncated`。
**静默截断 = 又一次漏蒸**，所以 `check_recall.py` 把截断设成硬判据（J10）。

### 3.4 准入纪律：召回进来的经验，先过这五条

来源：Github repo mgr bot 的一手实测（五条都是它自己仓内的实测教训）。**召回 ≠ 采信**——
召回只保证子 agent 的经验进了候选池；进主流程前必须过这五条：

| # | 纪律 | 判据 |
|---|---|---|
| C1 | **自报完成 ≠ 落地**：完成判定只看状态工件，不看过程报告 | 召回条目里引用「已完成/已修复」的，必须附**可复跑判据**（命令 + 退出码） |
| C2 | **并行写同一份账本会丢更新**：共享账本不许并发写 | 召回核对走三口径（计数字段 vs 实际条数 / 重复检测 / 预期清单逐条在案） |
| C3 | **经验带版本漂移**：行号、路径、commit 会随上游提交漂移 | 召回条目入主流程前**对当前 HEAD 重验**（路径存在性、历史断言走 API） |
| C4 | **工作现场污染导致错误归因**：在镜像目录/特性分支干活，状态被记成上游状态 | 「仓库状态」类断言先对 HEAD 实测再采信 |
| C5 | **上下文爆炸与 PR 噪音**：派工任务书要写明条目上限；子 agent 的经验**不得直接变成对外 PR** | 对外可见交付物改动前须 owner 确认 |

### 3.5 仓库侧归属 trailer（不是台账，是写入时刻的痕迹）

派工产出要能被蒸馏反查，**唯一该新增的落点是 trailer，不新建索引文件**：

- worker 产出的 commit message 或 PR body 里带 **`Worker: dispatch:<id>`**（或等价 Item 链接）；
- trailer 是**写入时刻纪律**（谁产出的，一眼可追），**不是**一份镜像清单——
  镜像台账/索引 = 与编排器平行的第二套清单，必然漂移（并行写还会丢更新）；
- 归属 trailer 的**判定**：台账那行 `dispatch_id` 已经在事实源里（编排器 worker-list）⇒
  trailer 是**冗余但零成本**的痕迹，不承担完整性判据；完整性判据仍然是双向差集 + 三数对账。

---

## 四、召回对账（三数对账 + 集合差 + 双向差集）

### 4.1 三个数（外加两个召回数）

| 数 | 定义 |
|---|---|
| 派发数（`dispatched`） | 台账里 `dispatch_id` 去重计数（`status ∈ {dispatched, linked, done}`；`cancelled` 不计）——**台账行总数，含在跑行** |
| 成熟派发数（`matured_dispatched`） | 对账域里的派工数 = 台账行 **减去**尚未回报的在跑行（`status=done` ∪ 已有可读回报）——**三数对账用的派发数是这个** |
| 回报数 | 上面那些里 `status == "done"` 且 `report_path` 存在**且可读**的计数 |
| 落库数 | 蒸馏裁决表「来源」列里出现过的 `dispatch_id` 去重计数 |
| `recalled_session`（会话召回数） | 台账里 `status ∈ {linked, done}` 且 `orca_session_id` **能在 `orca agent list --json` 里查到**的计数（= **枚举**命中数） |
| `recalled_corpus`（语料召回数） | 派工的**工作区**能在宿主语料库里 join 到会话（语料会话存在）的计数（= **语料**命中数） |
| 未核实会话数（附加数） | 召回了但**当前枚举里查不到**的会话（`unverified_session`）——**报告项，不判红**，见 J9 |

**两个召回数不许混成一个数**（第十四封 §五）：`recalled_session` 问的是「会话枚举里还在不在」（活视图，有界），
`recalled_corpus` 问的是「语料库里有没有这个 worker 的会话」（落库事实）；旧字段 `recalled`（含义不清：一个数同时被当成这两件事）已删除——不许复活。

**成熟派发数 = 回报数 = 成熟落库数** 必须成立（三个数都按 dispatch_id 去重算），任一不等 ⇒ 脚本非零退出，并逐条点名差在哪。
（对账用的派发数是 `matured_dispatched`，**不是** `dispatched`——后者含在跑行，与回报数不相等是正常的，差值 = `not_yet_reported` 的个数。）

**对账域 = 成熟行**（协调者裁决 2026-12-27）：成熟行 = `status=done` ∪ 已有可读回报（`reported_ids`）。
在跑的派工（`dispatched`/`linked` 且尚无回报）台账里本来就没有回报行，判「缺回报/漏蒸」是假红
⇒ 归「**尚未回报**」（输出字段 `not_yet_reported`，可见、不判红、不进三数）。
「缺回报的派工」只判 **done** 行：`status=done` 却既没有回报列、也没有对应报告文件 ⇒ 真缺回报。

「有回报但没落库的派工（漏蒸）」与「派工在裁决表里没有任何来源行（漏蒸）」是**两个独立口径**，分别报、分别点名——前者是「产出没进库」，后者是「来源锚缺失」。
另外，**还没回报的派工**（`status == dispatched`）在裁决表里没有来源行是**正常**的 ⇒ 判词说
「派工 <id> 尚未回报（还没到可落库的时候）」，**不许**说成「漏蒸」（这两句语义相反）。

⚠️ **「有回报但没落库」的集合口径是 `回报数 − 落库数`**（J12），**不是** `派发数 − 落库数`：
一个「既没回报也没落库」的 **done** 派工只该被「缺回报的派工」与 J4 点名（在跑的 dispatched/linked 行归 `not_yet_reported`，不判红）；
若把它也算进「有回报但没落库」，同一条 dispatch 会被两条**语义相反**的消息同时点名
（文案说「有回报」，实际没有）⇒ 自相矛盾的判词比没有判词更坏。

### 4.2 集合差，不是计数差（Kb manager 的一手教训）

光「条数相等」不够：派发集合 `{A,B}` 而落库集合 `{A,A}`，条数也是 2 但成员不符，**仍必须判红**。
⇒ 脚本用**集合比较**实现（缺谁、多了谁，逐个点名）。

### 4.3 编排器双向差集（J7）

| 形态 | 判词 | 是否红 |
|---|---|---|
| 编排器有、台账无 | 派工未记账 | **红**（点名 dispatch_id；三道闸见 J13） |
| 台账有、编排器**不认这个派工**（id 不在编排器已知的派工集合里） | 台账与事实源漂移 | **红**（点名 dispatch_id） |
| 台账有、编排器**认这个派工**、且它的 run == 被检查的这次 run | 台账与事实源漂移 | **红**（点名 dispatch_id） |
| 台账有、编排器认这个派工、但它的 run **跨 run** | 记在 `out_of_scope`（不是本 run 的派工） | 不红 |
| 台账有、编排器认这个派工、但**查不到它的 run** | 记在 `unverified_scope`（**可见、不点名漂移**） | 不红（宁可不红，不许假红） |
| 编排器这一路不可得 | `orchestrator: "unavailable"` + 计数 | 不红，但**必须显式报**，不许静默 |

⇒ 漂移红线**不按 `scope.source` 分支**：`scope=all`（现场默认形态）下同样会红，
只有「查不到 run」这一档不红（判据查不到就不判，宁可不红）。

### 4.4 裁决表的「来源」列怎么写

来源列**整格**只认三种形态：

- `主 agent` —— 本会话主 agent 自己的工作簇；
- `子代理:<dispatch_id>` —— 该簇由哪个子 agent 独立产出（**必须能追到台账里的 id**）；
- 裸 `<dispatch_id>` —— 已知派工的 id（等价写法）。

其它形态（`子代理:ctx_x（独立簇）`、`子代理:ctx_x，见 Step 4` 这类**跟了说明文字**的格子）
⇒ 只报**一条**「来源列格式非法（只认 `主 agent` / `子代理:<dispatch_id>`）：<原文>」并原文点名那一格。
**不许**把错字当 id 报成幽灵锚（同一格造出一串假问题 = 又一条假红）。

来源列同时是**落库数**的取数面，也是**来源锚零缺失门禁**的取数面：
每一个合法形态解析出的 `子代理:<dispatch_id>` 都必须 ∈ 派发集合，否则**点名那个 id**并判红
（`ctx_ghost999` 这类「看起来像 id 其实查无此派工」的锚，必须红）。
（同一事实只报一次：幽灵锚由 J8 报，不另加一条同义的「落库数里有台账之外的 dispatch_id」。）

### 4.5 跑法

```bash
python "$HOME/.agents/skills/session-distiller/scripts/check_recall.py" --ledger <台账.jsonl> --warden <裁决表.md>
python "$HOME/.agents/skills/session-distiller/scripts/check_recall.py" --self-test
```

常用参数：`--orchestrator <worker-list.json>`（编排器派工集合）、`--agent-list <orca agent list.json>`、
`--run <runId>`（限定本 run 的派工集合）、`--ignore-dispatch <id>`（显式豁免**别的会话**的派工，
豁免会写进输出，不许无声消失）、`--workspace-root <dir>`（相对路径解析根）、
`--worker-read <核验结果.json>`（转录召回核验结果；省略则**不核验**，输出标 `worker_read:"skipped"`）、
`--probe-worker-read`（现场逐个跑 `worker-read --dispatch`，台账里的本会话派工，页数上限 `--max-pages`，默认 5）。

#### 4.5.1 两路输入的分工（不许含糊）

| 参数 | 是什么 | 会不会改变「派发集合」 |
|---|---|---|
| `--orchestrator` | 编排器派工集合 = **事实源**（谁真的派过工） | **会**（决定派发数与 J7 双向差集） |
| `--dispatch-facts` | 每个派工的**附加事实**（时间界 / 状态 / 宿主 / 工作区 / 语料会话） | **不会**（**补充**：只补事实，不增不减派工） |

`--dispatch-facts` 吃三种形态（自动识别）：

```jsonc
// ① 映射形：dispatch_id → 事实　{ "ctx_xxx": { "lb": "<ISO8601>", "ub": "<ISO8601>" } }
// ② 列表形：每条一个事实（字段名可用别名）
[{ "dispatch_id": "ctx_xxx", "run_id": "run_x", "host": "local", "corpus_session_created_at": "…",
   "worker_read_ub": "…", "workspace": "wt::<repo>/wt", "state": "succeeded", "liveness": "exited" }]
// ③ 包一层形
{ "ok": true, "result": { "dispatchFacts": [ { "dispatchId": "ctx_xxx", "lb": "…" } ] } }
```

- 别名：`lb` ≡ `corpus_session_created_at`（语料会话创建时刻），`ub` ≡ `worker_read_ub`（语料尾部上界）。
- **状态类字段（state / liveness / outcome / host / workspace / run_id）以 facts 为准**，
  与编排器取值冲突时记进 `dispatch_facts_conflicts`（**点名，不静默**）。
- facts 里有、编排器没有的 id ⇒ 记 `dispatch_facts_only`（**不进派发集合**，不许凭空多出一个派工）。
- 读不了事实文件 ⇒ **非零退出 + 明确报错**（不许静默跳过）。

#### 4.5.2 机制生效时刻与语料探测

- `--mechanism-since <ISO8601>`：显式给 D1 的阈值 T。省略时的取值优先级：
  台账文件名就是协调者 session id（`ses_xxx.jsonl`）⇒ 查该会话在语料库里的创建时刻；
  否则退回台账并集 `min(started_at)`（此时输出里的 `threshold_note` 会明说「阈值随台账漂移」）。
- `--no-corpus`：跳过语料探测（离线夹具用：自检不许碰真库）。跳过时 `corpus_status:"skipped"`、
  `recalled_corpus:0`；探测不到真源时 `corpus_status:"unavailable: …"`（**不回退到别的库**）。
- 语料探测**只读**（不写库），**只在一处影响退出码**：D8 的语料存在性（判据 J15）——
  台账行带 `workspace` 却 join 不到语料会话 ⇒ **判红并点名**（子代理的活儿没留下语料，召不回来）；
  两个例外**不判红**：库被轮转/重建（台账行自称的语料会话创建时刻**早于**库里最早可用时刻）
  ⇒ `unavailable`；派工刚发生（`status==dispatched` 且在宽限窗口内，默认 1440 分钟）⇒ `pending`。
  再加两道「宁可不红，不许假红」：域判定 `undetermined`（连 LB 都查不到）⇒ 只记可见结论；
  不在被检查的这一个台账里（别的会话的派工）⇒ 只记可见结论。
  判定记录落在 `corpus_missing_detail` / `corpus_unavailable` / `corpus_pending`（可见，不静默）。
  其余情况（探测不到真源、库打不开、`--no-corpus`）**不影响退出码**，只补 `recalled_corpus` 与 D1 的时间界；
  语料不可得时 D1 的阈值 T 按优先级退回 `--mechanism-since` / 台账 `min(started_at)`（`threshold_source` 如实报来源）。

- stdout：一行 JSON `{ok, dispatched, matured_dispatched, reported, distilled, recalled_session, recalled_corpus,
  linked, rows_by_dispatch, main_agent_rows, pending_dispatch, not_yet_reported, unlinked_dispatch, orchestrator,
  orchestrator_scope, orchestrator_run, orchestrator_dispatch_count, orchestrator_known_count,
  agent_list, agent_count, worker_read, transcript_recalled, transcript_unreadable,
  transcript_truncated, transcript_pages, out_of_scope, unverified_scope, unverified_session,
  ignored_dispatch, threshold, threshold_source, threshold_note, scope_by_dispatch,
  session_evicted, session_evicted_detail, unverifiable_host, corpus_status, corpus_hit,
  corpus_missing_detail, corpus_unavailable, corpus_pending, corpus_earliest,
  unaccounted_deferred, checked_run,
  dispatch_facts_status, dispatch_facts_count, dispatch_facts_conflicts, dispatch_facts_only,
  problems}`；
- 退出码：0 = 对平；1 = 有缺口（三数不等 / 双向差集有缺口 / 来源锚缺失 / 回报不可读 / 回报缺段 /
  踩坑账或证据为空 / 踩坑账某条缺三要素 / 转录召回被截断 / D3 判定会话被回收）；2 = 用法错；
- 判据指向**可观测事实**（行数、集合成员、文件是否存在、段落是否为空），不靠 prose。

### 4.6 判据清单（改动判据时逐条对账）

| # | 判据 | 失败形态 |
|---|---|---|
| J1 | 三数对账（对账域 = **成熟行**：`status=done` ∪ 已有可读回报）：成熟派发数 = 回报数 = 成熟落库数（按 dispatch_id 去重）；在跑的派工归 `not_yet_reported`（尚未回报，不判红、不进三数）；`dispatched` 是台账行总数（含在跑行），**不是**对账用的派发数 | 非零退出 + 逐个 dispatch_id 点名差异 |
| J2 | 每个 `done` 的 `report_path` 存在且可读；**归属必须可证**：比对面 = **落点串**（台账 `report_path` 原文 / 落点约定路径，**不比解析后绝对路径**——工作区目录名里的 id token 是假红来源）；落点串里的 id token 必须逐字 == 台账 `dispatch_id`，或文件名逐字 == `<dispatch_id>.md`；两者都不成立 ⇒ 判红 | 点名哪个回报读不到 / 哪个 id 对不上 / **落点没带 id**（判词「回报落点与台账 dispatch_id 不符」）——归属证明不出来 ⇒ 判红，不许空转放过 |
| J3 | 每份回报含 7 段且第 3/5 段非空；**第 5 段逐条**含「当时以为/实际是/教训是」 | 点名缺段/空段/第几条不全 |
| J4 | 每个**成熟行**派工在裁决表里 ≥1 行（集合语义，不是计数语义；在跑行还没落库是正常的，不判）；措辞按 status 分流（在成熟行域内）：成熟行没落库 = 「漏蒸」；**在跑行**（`dispatched`/`linked` 且尚无回报）= 「尚未回报」（归 `not_yet_reported`，可见、不判红），**不许**被说成「漏蒸」 | 点名「派工 <id> 在裁决表里没有任何来源行（漏蒸）」 |
| J5 | 台账每行是合法 JSON、必填字段齐、status 合法；**同一 dispatch_id 的多行按字段级合并**（后行只覆盖它带来的字段，空串/None 不算覆盖）；派工列只在**首行**要求齐全，阶段列在**合并后的最终行**上判 | 点名行号与缺失字段；压成末行时点名该派工（不许从三数里消失） |
| J6 | 台账里仍是 `dispatched`（未链接）的派工 | 点名（**可见面**，本身不判死；在跑未回报归 `not_yet_reported`，不判红） |
| J7 | 台账 ↔ 编排器**双向差集**；漂移红线（两条任一成立才红）：① 该 id 的 run == 被检查的这次 run；② 该 id **不在编排器已知的派工集合里**（`known`，含跨 run）；第三态：查不到该 id 的 run ⇒ 记 `unverified_scope`（**可见、不点名漂移**，宁可不红不许假红）；编排器这一路整体**不可得**（`unavailable`）⇒ 同样不判漂移 | 点名「派工未记账」/「台账与事实源漂移」；跨 run 记 `out_of_scope` 不红；查不到 run 记 `unverified_scope` 不红 |
| J8 | 来源锚零缺失：每个 `子代理:<id>` ∈ 派发集合（**整格**匹配，id 只吃 token 字符） | 点名那个 id（如 `ctx_ghost999`）；来源格不合法（既不是 `主 agent`、也不是 `子代理:<id>`、也不是已知 id）⇒ 只报**一条**「来源列格式非法」并原文点名那一格，**不许**把错字当 id 报成幽灵锚 |
| J9a | 链接后的派工（`status ∈ {linked, done}`）必须带 `orca_session_id`（召回把手） | 点名缺必填字段 `orca_session_id`（**红**） |
| J9b | 召回了但当前枚举里查不到的会话 | 记进 `unverified_session` 并点名（**不红**：枚举是有界活视图） |
| J10 | 转录召回截断：`worker-read` 的 warnings 里有截断信号 ⇒ 该派工的转录召回不完整 | 点名该 `dispatch_id`（**红**），除非裁决表里显式标注「仅取到尾部 N 条」（标注须与该 id 同行、措辞显式指认转录——泛用词不算；id **逐字**比对，`ctx_ab` 不许被 `ctx_abc` 的标注豁免——子串不算） |
| J11 | 死路小节（第 4 段 `### 死路`）必须被**明确回答**：**完全没有该小节** ⇒ 判红；整段留空 ⇒ 判红；写「无」⇒ 判绿（两种红形态的判词必须可区分） | 点名「缺第 4 段的『死路』小节」/「『死路』小节为空」/「仍是模板占位符未填」 |
| J12 | 「有回报但没落库」的集合口径 = **回报数 − 落库数**（严格含义：确实有回报、确实没落库）；「既没回报也没落库」只判 **done** 行（在跑的 dispatched/linked 行归 `not_yet_reported`，不判红） | 一条 dispatch 被「缺回报」与「有回报但没落库」**同时**点名 ⇒ 自相矛盾（判红，但问题在判词） |
| J13 | 域判定（D1）与会话回收（D3）：D1 三档 `out_of_scope_pre_mechanism` / `in_domain` / `undetermined`（**只有 LB 能证明在域内**）；**「派工未记账」只有三道闸同时成立才判红**：① `in_domain`（只有 LB 能证明）② 派工**已收尾**（`liveness==exited` 或 `state ∈ {succeeded, stopped, failed, abandoned}`）③ 可归到被检查的这次 run（**三档**：按构造成立 / 直接比对 / **查不到不判**——口径见下）；D3 四条**同时**成立（`status==linked` ∧ `liveness==live` ∧ 未截断 ∧ host 在 `hostScope` 内）⇒ 会话在枚举里查不到 = 召回链真的断了 | D3 判红时点名该 `dispatch_id`；D1 结论报在 `scope_by_dispatch`（**可见，不判红**）；三道闸不全 ⇒ 「派工未记账」**不判红**（记进 `unaccounted_deferred`，可见结论，不假红） |
| J14 | 三数对账的**取数域**（D4）：派发数 / 回报数 / 落库数只从**被检查的那一个台账文件**的 `dispatch_ids` 算；别的会话的派工只出现在 D1/D2 的**可见字段**里，不进三数、也不判「漏蒸」 | 三数域被算成「台账 ∪ 编排器可比集」⇒ 派发数随**别人的派工**变化（同一份代码两个时刻两个结论，基线不可复跑） |
| J15 | 语料存在性（D8）：台账行带 `workspace` ⇒ 按工作区 join 宿主语料库；命中 = 有语料（进 `recalled_corpus`），**不命中 ⇒ 判红并点名**（子代理的活儿没留下语料，召不回来）；两个例外**不判红**：① 台账行自称的语料会话创建时刻**早于**库里最早可用时刻（库被轮转/重建）⇒ `unavailable`；② `status==dispatched` 且在宽限窗口内（派工刚发生，**默认 1440 分钟**）⇒ `pending`；再两道「宁可不红」：域判定 `undetermined`、或不在被检查的这一个台账里 ⇒ 只记可见结论 | 点名那个 join 不到语料的 `dispatch_id`；两个例外与两道「宁可不红」只记可见结论（`corpus_missing_detail` / `corpus_unavailable` / `corpus_pending`） |

**J12 为什么值得单列一条**：判词与集合必须对得上——文案说「有回报」，集合就得是 `reported − distilled`；写成 `dispatch − distilled` ⇒「既没回报也没落库」的派工会被两条**语义相反**的消息同时点名 ⇒ 自相矛盾的判词比没有判词更坏。
⇒ 脚本里这一行有**源码哨兵**（`missing_landing` 必须写成 `reported_ids − distilled_ids`），谁改回去自检立刻红。

**J13 的三条口径（宁可不红，不许假红）**：

- **D1 域判定**：`UB` 已知且 `UB < T` ⇒ `out_of_scope_pre_mechanism`（可见，不判红）；
  `LB` 已知且 `LB >= T` ⇒ `in_domain`（**只有 LB 能证明在域内**，UB 只能证明在域外）；
  其它（含 `T` 查不到）⇒ `undetermined`（可见，不判红）。
- **D1 判红的闸（三道同时成立才红）**：「派工未记账」（编排器有、台账无）只有在
  ① **在域内**（`in_domain`——只有 LB 能证明）、② **派工已收尾**（`liveness==exited`
  或 `state ∈ {succeeded, stopped, failed, abandoned}`）、③ **可归到被检查的这次 run**
  （口径见下一条）时判红并点名。
  任一条不成立 ⇒ 只记可见结论（`out_of_scope` / `undetermined`），**不判红**。
  为什么要有第②道：还在跑的派工此刻没有回报可落、台账那一行也可能还没落盘 ⇒ 拿它判「未记账」是假红；
  第③道：别的 run 的派工落到这台账上不是「漏记」，是**串台**。
- **第③道「可归到被检查的这次 run」怎么判（三档，**宁可不红，不许假红**）**：
  - **按构造成立**（`same_run=true`）：可比集本来就**按 run 收窄过**（编排器 `scope.source ∈ {bound, flag}`，
    或用 `--run` 收窄）⇒ 可比集里的派工**按构造就是本 run 的** ⇒ 第③道直接成立，不看 run id。
  - **直接比对**（`same_run=true/false`）：可比集没收窄过 ⇒ 比对该派工自己的 run id
    （facts 的 `run_id` / 编排器的 `run_id`/`runId` / worker-show 的 `runId`）与**被检查的这次 run**
    （编排器 `scope.run` 优先；没有 ⇒ 台账行里的 `run_id`，且**只有一个取值**时才算数）；
    两者**都已知** ⇒ 相同即成立，不同即**串台**（不是漏记 ⇒ 不判红）。
  - **不判**（`same_run=null`）：任一 run id **查不到** ⇒ 判断不了 ⇒ 第③道**不成立** ⇒ 不判红。
    「查不到就不判」是这里的设计取舍（宁可不红），**不是漏判**。
  ⇒ 三档结果逐条落在 `unaccounted_deferred`（连同 `in_domain` / `terminal` 两闸）：哪一闸没过、为什么没红，
  **看得见，不静默**。
- **D3 会话回收**：会话在枚举里查不到**不等于**召回链断了——只有**四条同时成立**才判红：
  `status == linked` ∧ `liveness == live` ∧ 转录未截断 ∧ host 在本次枚举的 `hostScope` 内。
  任一条**查不到**（未知）⇒ 视同未成立 ⇒ **不判红**；`hostScope` 未知（agent list 里没这一段）
  ⇒ 第四条永远不成立 ⇒ D3 恒不判红（`unverifiable_host` 里点名「第四条判不了」）。
  `status == done` 的派工**不参与** D3（worker 正常结束就会掉出枚举，不是被回收）。

**J9 的口径为什么这么定（实测，不是推测）**：`orca agent list --json` 当前只列 `kind:"chat"` 的
会话（2026-12-26 当天实测 40 条，会话数随时间变），已释放的 worker 会从列表里掉出，但
`orca agent read <orcaSessionId> --json` 对同一个 id 仍然返回完整转录
（实测：`29e8a78c-…` 不在枚举里，`orca agent read` 退出码 0）。
⇒ 把「枚举查不到」判红 = 把活视图当完整性判据 = **假红**（会把已经完成的派工判成漏蒸）。
⇒ 硬判据落在**台账侧**（J9a：id 必须回填），枚举只做**报告面**（J9b）。
⇒ **权威召回探针是 `orca agent read <orcaSessionId>`**，不是枚举。

**J11 的「死路」与第 5 段「踩坑账」故意分开判**：
踩坑账 = **已经踩了的坑**（每条含「当时以为/实际是/教训是」）——写「无」= 判红
（「没踩坑」本身也是一条可蒸馏的经验）；
死路 = **试过但走不通的路**（第 4 段的 `### 死路` 小节，每条一行）——写「无」= **显式声明没有死路** = 判绿，
但**整段留空 / 只留模板占位符 / 根本没有这个小节 = 判红**（Kb manager 实例 2：哪种 JSON 形状把解析打坏只存在于该轮日志与转录里，
回报只写「9 批恢复完」——死路是压缩步里最先被丢掉的东西，所以它必须被单独点名一次）。
「没有小节」与「小节留空」是**两种不同的失败形态**，判词分别写（前者说「缺第 4 段的『死路』小节」，
后者说「『死路』小节为空」）——合成一句话就看不出是哪一种坏了。

**J10 的「显式标注」怎么写才算数（实测踩过的坑）**：标注必须**与该 `dispatch_id` 同行**，
且措辞**显式指认转录**（「仅取到尾部 N 条」「转录截断」…）。
id 比对是**逐字**的：`ctx_ab` 的截断**不许**被写给 `ctx_abc` 的标注豁免掉（子串判 = 判据漏检自己）。
实测真实裁决表里有一行的主题就叫「构建输出截断」、同一行的来源列带着那个 dispatch id ——
若把泛用词「截断」当标注，这行会被误读成「已承认转录截断」⇒ **静默漏蒸**（判据自己漏检自己）。
⇒ 泛用词一律不算标注；宁可判红，让人显式补一句。

---

## 五、宿主语料真源（按宿主探测，不写死）

蒸馏的语料来自会话库，而**会话库随宿主而变**：

| 宿主 | 真源 | 备注 |
|---|---|---|
| opencode / opencode2（**本机当前**） | `~/.local/share/opencode/opencode.db` | schema 探测要 `session`/`message`/`part` 三表齐；**正文在 v2 形态的 `session_v2`/`session_message`/`session_part`**（旧 `message`/`part` 表 0 行只是没被填） |
| zcode | `~/.zcode/cli/db/db.sqlite` | 同构 |
| ~~rune-opencode.stable~~ | `~/AppData/Roaming/rune-opencode.stable/opencode.sqlite` | **不是语料真源**：schema 不同（document/state/session_preview，无 session 表） |

- 真源解析只有一处实现 → `scripts/host_corpus.py`（按宿主探测；**探测不到明确报错，不静默回退**
  ——静默回退 = 拿 3 天前的旧库当今天，会产出假结论）。
- `extract_signals.py` 不再写死 zcode 路径：给 `--host opencode|zcode` 或不给（自动探测），
  也可 `--db` 显式指定；探测不到（或指定的库不合 schema）⇒ **退出码 2** + 错误文案，不回退。
- ⚠️ 本机 opencode.db **能 join 出「worker 是哪个 opencode2 会话」**（`session_v2.directory` = worker 工作区），
  **也有正文**（v2 形态的 `session_message`/`session_part`）——旧 `message`/`part` 表 0 行只是**遗留 schema 没被填**，
  **不代表库里没有正文**（2026-12-26 实测复核；新旧口径对照见
  [corpus-locating.md](corpus-locating.md) §〇）。
  读 worker 正文**就是**方案：用 `host_corpus.sessions_by_workspace`（仓内唯一实现），**别自己写 sqlite 查询**
  ——自己写 = 第二套取数面 = 口径漂移。

#### 五.1 语料 join（召回对账怎么用它）

`scripts/host_corpus.py` 是语料真源的**唯一**实现，对账脚本只调它（不另写一份探测）：

| API | 回答什么问题 | 用在哪 |
|---|---|---|
| `sessions_by_workspace(workspace, db_path)` | 这个工作区在语料库里对应哪些会话（按 `created_at` 排序） | D8：语料里有没有这个 worker 的会话 ⇒ `recalled_corpus` |
| `session_created_at(session_id, db_path)` | 这个会话什么时候建的 | D1 的阈值 T（台账文件名 = 协调者 session id 时） |

- **join 键 = worker-list 的 `workspace` 去掉 `::` 之后的那半**（编排器给的是
  `工作区名::绝对路径`，语料库 `session_v2.directory` 存的是绝对路径那一半）。
- 同一个目录在语料库里**可能有多个会话**（同一目录被复用）⇒ join 返回**列表**，
  取「第一个 `parts_count > 0` 的会话」当作 worker 会话，别拿「最新一个」当答案。
- 语料 join 是**只读**的；它**唯一**影响退出码的地方是 D8 的语料存在性（判据 J15：
  台账行带 `workspace` 却 join 不到语料会话 ⇒ 判红并点名；例外 = 库被轮转/重建 ⇒ `unavailable`、
  派工刚发生（在宽限窗口内，默认 1440 分钟）⇒ `pending`；域判定 `undetermined` 与别的会话的派工 ⇒ 只记可见结论）；
  语料不可得（探测不到真源）⇒ `corpus_status:"unavailable: …"`（**明确报，不静默回退到别的库**），
  此时 D8 无 join 结果可判 ⇒ **不影响退出码**（但 D1 的阈值 T 会按优先级退回
  `--mechanism-since` / 台账 `min(started_at)`，`threshold_source` / `threshold_note` 如实报来源）。

---

## 六、边界与降级

- **宿主没有子代理能力**（纯单 agent 会话）：没有台账、没有子代理簇 ⇒ 对账不适用，
  在交付说明里写明「本次无子代理，未走召回路径」，不许伪造台账行凑数。
- **子 agent 只回一句结论、没有回报文件**：那就没有「回报」——要么让它补回报，
  要么在台账里标 `cancelled` 并写明原因（作废 = 不计入派发数）。
- **跨会话的派工**：本 run 里没有的 dispatch_id 记 `out_of_scope`（不红）；
  同一 run 里「台账有、编排器无」= 漂移（红）。
- **降级模式**：宿主只能新建子会话、做不到「向既有子会话追加」时，
  对抗评审的接力按 `adversarial-design-review` 技能 `references/task-brief.md` §派发纪律
  标注「降级模式」并把重读成本计入成本账；本契约的台账照记（多行 last-wins），
  但**同一个 dispatch_id 的多轮产物要合并成一份回报**（第 2 轮的裁决表追加进第 1 轮的回报文件）。
- **只读召回**：召回脚本只读台账、回报、裁决表与枚举输出，不写任何业务文件；
  唯一写入是它自己的 `--out`（可选）。
