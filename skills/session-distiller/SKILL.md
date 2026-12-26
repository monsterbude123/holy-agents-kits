---
name: session-distiller
description: "从完整会话历史中蒸馏出可验证、可复用、非空泛的技能包（SKILL.md + references + templates）。做去重检查、错误路径诊断（反复道歉 → 反向提示词）、输入端情绪中性化与温度值（保留严重程度信号）、Agent-子代理交互质量分析。用户说提炼技能、蒸馏会话、生成技能包、整理方法论、总结最佳实践、整理经验、沉淀经验、经验台账、复盘经验、经验蒸馏、诊断反复道歉、反向提示词、情绪中性化、减少内耗、温度值时用。"
license: MIT
owns: [session-distillation]
requires-skills: []
requires-optional: [adversarial-design-review, analysis-codegraph, pyramid-orchestration, session-memory-backfill, skill-creator-v2, vibe-coding-standards, win-shell-craft]
---

# Session Distiller — 会话蒸馏器

输入：一段完整会话（含子代理往来）。产出：一个能直接装进 `~/.agents/skills/` 的技能包。
流程 = **五步 + 两道门 + 一道落点去重**（Step 1.5 源覆盖盘点、Step 2.5 落点去重与指路改写、Step 5.5
对抗评审门）——低于 4.0 分不许交付，
对抗门不通过也不许交付。
**会话横跨多个可蒸馏主题（研究/设计/评审/部署/运维…）时，五步按簇循环执行，一次只蒸一簇。**

## 怎么用

| 用户要什么 | 你做什么 |
|---|---|
| 提炼技能 / 蒸馏会话 / 整理方法论 | 走下面五步 + 两道门（第 2 步扫已有技能、Step 2.5 扫仓内文档，两道去重别跳；Step 1.5/5.5 是门，别省） |
| 诊断反复道歉 / 要反向提示词 | 只走下面「错误路径诊断」那条路 |
| 复盘最近 N 天 / 找重复错误 / 经验盘点（跨会话） | 先走下面「多会话语料复盘」取数与扫描，再按簇进五步或诊断 |
| 情绪中性化 / 算温度值 / 减少内耗 | 只走下面「情绪中性化」那条路，跑脚本 |

各条入口互不依赖；同一轮会话既蒸馏又诊断时，先蒸馏（诊断结论是素材之一）；多会话复盘先取语料再按簇进各路。

---

## 五步（主路径）

**Step 1 判要不要提炼**
一次性任务不提炼；只有「下次还会遇到」的流程才值得。判据：能在下一轮会话里复用 → 继续；不能 → 停。

**Step 1.5 全量工作簇盘点（防漏蒸的门）**
多簇会话只锚定一个指纹，会天然漏掉其余簇——漏蒸没有任何机制暴露，所以先把机制补上：
遍历会话列出**全部**工作簇，逐簇落一行裁决（盘点裁决表模板 →
[distillation-steps.md](references/distillation-steps.md)）。
完整性判据可数：**裁决行数 = 工作簇数**；「跳过」必须带理由（无证据的跳过 = 漏蒸的藏身处）。
裁决表落盘后可用 `scripts/check_warden_table.py --file <表.md> --clusters <簇数>` 机械校验
（行数=簇数、取值合法、跳过带理由，issue #122）；语料口径（model-io jsonl 滚动窗口四层坑、
两栏计数）→ [distillation-steps.md](references/distillation-steps.md) §十一。
每行带**「本次是否用过」**列，让每个裁决可判定：被加载并实际约束了决策 = 用过；只扫过标题/结构 = 没用过。
单簇会话此步一行即可，不许省表。

**子 agent 带出的簇单列成行（召回门）**：子 agent 的产出**不是主 agent 的一个簇**——它可能带出主 agent
完全没有的独立经验簇（踩坑、反例、成本账）。裁决表增一列**「来源」**（`主 agent` / `子代理:<dispatch_id>`），
子 agent 带出的每个独立簇**各占一行**。完整性判据随之变成：**裁决行数 = 工作簇数 + 子代理独立簇数**
（两个数分开报，不许把子代理簇折进主 agent 簇；跑 `check_warden_table.py` 时 `--clusters` 传两数之和）。
「来源」列是落库数的取数面（对账按 `dispatch_id` 去重算，不按行数算）——台账字段、回报契约与对账口径 →
[subagent-recall.md](references/subagent-recall.md)。

**Step 2 生成主题指纹并扫已有技能（归属候选集 = 两个集合的并，issue #107）**
用一句话写清「这轮解决的核心问题 + 解法 + 关键词」。归属候选集：**Set A = 本会话实际使用过的技能**
（不分 kit/全局/项目）∪ **Set B = 项目技能清单全集**——只扫 Set A 会把「主题属于某项目技能但本次没
加载」直接滑向新建（实测误新建过独立技能，被否后解散收编进已有项目技能）。
Set B 中未加载的候选先做**主题归属审查**（读 SKILL.md 与结构，判断主题是否其子流程）再分发；
审查按**活动类型归属**判断，不按关键词 grep（「合并 upstream = 本仓库开发活动的子流程」这类归属
grep 匹配不出）；审查结论写进交付说明。
**四向分发 + 新建兜底**：①通用方法论/跨仓经验 → kit 技能提 issue（kit 来源技能本地改会被重装覆盖，
仍按 issue #49 只读）；②项目特有流程/约束 → 项目技能**直改**（本次未加载也允许——先读再审即授权判据）；
③本地全局私产（目录无 `.git` 且文件尾无 kit 反馈入口）→ **直改本地文件**，不走 issue；④仓内文档已有
口径 → Step 2.5 ssot 指路；四向都不合 → **新建兜底**（仍过同粒度重叠审查）。新建前必答一问：
**「这个主题是哪个已有技能的子流程？」**——答不出再新建。
产出交付物含**分发清单**：`内容块 → 落点技能/文档 → 渠道（直改/issue/指路）`——每个内容块都有归属
才算蒸馏完成。
**扫描范围默认锁在项目内**（项目根的 `skills/`、`.agents/skills/`、`AGENTS.md`、项目 rules）；
`~/.agents/skills/` 等全局库与其它项目**只有用户明确要求才看**，并要在产出里注明「已超出项目范围（用户要求）」。
流程与相似度算法 → [skill-dedup.md](references/skill-dedup.md)；示例与清单 → [skill-dedup-examples.md](references/skill-dedup-examples.md)。

**Step 2.5 落点去重与指路改写（口径 vs 仓内文档，issue #97）**
要沉淀的经验已先写进仓内文档（README / docs / rules / AGENTS.md）是高频路径；Step 2 的四向分发主体对着
已有技能，覆盖不到这一路。抽任何一条口径进 skill 前：
- **先搜仓内文档**是否已有该经验的表述；已存在 ⇒ **口径只维护一处**：skill 持有可复用口径正文，
  仓内文档改成「指路 + 本实例证据」。
- 界线：口径 = 换个会话仍成立的判据/流程/反例（进 skill）；实例证据 = 具体 id、时间戳、hash、堆栈、
  命令输出（留文档）。
- **搬进 skill 前必须重核事实**：文档可能是上一轮的错误结论——反例：只凭一条日志告警断言「平台只认
  一个技能目录」，写进文档后差点被原样搬进 skill，错话固化两处且无人再核。至少给出可核对来源
  （文件:行 / 实跑命令）；「文档已经这么写了」不算来源。
流程、判据与指路改写模板 → [ssot-landing.md](references/ssot-landing.md)。

**Step 3 提取模式**
把重复操作、决策路径、边界条件列出来再归纳。每条都要能回答「下次在什么信号下照做」。
**输入含子 agent 的经验候选**（回报第 6 段）——主 agent 只看见回报正文，子 agent 的过程默认被丢掉。

**Step 4 提炼铁律 + 反例**
MUST / NEVER / ROLLBACK 三类不可协商规则，**每条都要能被机器或人一眼判定**——
"函数 ≤ 50 行"能判，"保持代码整洁"不能判；后者直接丢弃重写。
同时记下踩过的坑：当时以为 X、实际是 Y、教训是 Z。**只写正例的产出视为未完成**。
**子 agent 的踩坑账（回报第 5 段）逐条进本步**——子 agent 踩的坑是最便宜的来源（现场已付出代价）。
**判据 ⇒ 断言（#137）**：每条结构/行为判据在被改造仓落一个**可跑断言**，挂进该仓**既有**测试链
（不新增依赖）；落不了 ⇒ 显式标「待标定」+ 写明缺什么 + 登记未裁定项。断言三档形态按可判定程度
优先低档：纯函数断言 / 源码哨兵（附扫描范围）/ 真浏览器量测。每条断言至少做一次**变异注入**
（把被测条件改成错值，断言必须红——哨兵会被恒真吃掉，实测 0==0 假绿）；对比型断言先断言
**基线侧非零/非空**，否则 0==0 假绿。细则 → quality-checklist.md §1.1。
提问清单 → [distillation-steps.md](references/distillation-steps.md)。

**Step 5 产出并自评（初筛）**
生成 SKILL.md（正文 ≤150 行，第一屏必须是主轴）+ references + templates。
然后逐项打五项分（验证性 / 具体性 / 完整性 / 反例 / 可执行性）：**≥4.0 才有资格进 Step 5.5，<4.0 直接返工**。
打分前先过来源硬检查（完整性 3.5）：**每条进 skill 的口径都要有可复跑/可核对来源**——文件:行 / 实跑命令 /
明确标注「经验判断」；「文档已经这么写了」不算来源，没有来源的口径不进 skill。
清单 → [quality-checklist.md](references/quality-checklist.md)；算分与常见问题 → [quality-scoring.md](references/quality-scoring.md)。
**产出物一致性 + 未裁定项落点 + 路径纪律（#137）**：多份留痕件之间同一事实只在一处
（裁决表/交付说明为权威件，其余留痕不复述数字，数字一律现算）；改任一权威件事实后回扫其余留痕
全部出现位置；未裁定项落会话待办文档（每条带：待裁什么/为何裁不了/裁了改哪处），**收口逐条带出**；
留痕件是要提交进仓的产物 ⇒ 路径只写仓相对路径或占位符，提交前 grep 本机路径形态命中数必须为 0。
细则 → [ssot-landing.md §六](references/ssot-landing.md)。

**Step 5.5 对抗/独立评审门（交付前最后关卡）**
自评分是初筛不是门——打分者与产出者同一，产出者自己看不见的缺陷（覆盖面、判据比引用的反例更窄）
无法被自己的分数暴露。交付前**派对抗子代理（或另一独立上下文）**按质量清单独立打分并主动攻击：
盲区 / 反例 / 判据可判定性 / 与源会话簇盘点表的覆盖差。对抗子代理的任务书模板（逐字可用）
→ 本仓 adversarial-design-review 技能 `references/task-brief.md`。**对抗裁决表回填（每条：接受→修 /
驳回→理由）之后才可交付**；对抗评分 <4.0 返工，与自评分取两者较低者为准。

**收敛与终止纪律（issue #73：一次真实蒸馏 7 轮不收敛的复盘）**：

- **实测强制**：任务书写明每条发现必须附实测证据（真跑的用例/探针输出），纸面推测不计分——
  连续两轮纸面审打出 3.8 分放行后面真 P0 的教训；「对抗评审不实测 = 假评审」。
- **裁决表接力（同一个 Judge 上下文，issue #153）**：第 N 轮**复用第 1 轮的同一个 Judge 子会话**，
  把上一轮裁决表**追加进同一上下文**（宿主能力：向既有子会话追加任务，而非新建）；已裁定已修的条目
  只验证修复，不重开全量攻击。**冷上下文唯一例外**：只有 Judge 需要核销**自己产出**的内容时才新开冷上下文。
  完整正文（含「轮次 ≠ 子代理数」、回填表的用途等句）→ adversarial-design-review 技能
  `references/task-brief.md` §派发纪律（issue #153，权威正文，本技能不复述——两处各写一遍必然漂移）。
- **轮次上限 2 轮**（issue #180）——第 1 轮未达门槛 → 返工并**只验证「已裁定已修」条目** →
  第 2 轮仍未达门槛 ⇒ **停手，带剩余发现清单升级给用户裁决**，不许静默继续、不许再开第 3 轮。
  派发侧口径（轮次成本记录项、致命项当轮必修、Judge 上下文复用与降级模式）→ 同上 §派发纪律。
- **严重度出口**（仅当本轮对抗评分 ≥4.0 时适用）：仅文档级/nit 发现（措辞/计数/格式）→ 修完即收不复评，交付说明记录即可；P0/P1（安全洞/判据错误/契约矛盾）→ 修 + 复评。当轮 <4.0 时无论剩余发现严重度如何都不适用本出口——照常返工复评。一条计数矛盾和一条符号链接绕过白名单不该在分数上同等致命。

宿主无子代理能力时：冷却后（间隔一轮、不携带产出过程的自我叙事）**只按质量清单空转自审一遍**，
并在交付说明里如实标注「未经独立评审」——标注义务不可省。

> 三条底层取向（为什么这么挑内容）：验证性 > 叙述性、具体性 > 抽象性、反例价值 > 正例。
> 展开与边界原则 → [distillation-methodology.md](references/distillation-methodology.md)。

---

## 子 agent：召回与验收（派过的工不许凭空消失）

派过子 agent 的会话，蒸馏的原料是**整轮工作**：主 agent 的过程 + 每个子 agent 的过程；子 agent 的过程默认被丢掉（主 agent 只看见回报正文），漏蒸没有任何机制会暴露——所以召回是显式一步。

- **派工即记账（三阶段）**：派工落 `dispatched` → 子会话建好后落 `linked`（回填 `orca_session_id` / `workspace`）→ 回报落地后落 `done`（+ 报告路径），同一 `dispatch_id` 的多行按**字段级合并**（后行只覆盖它带来的字段 ⇒ 增量写法合法，不必回头改写旧行）；台账 `.local/subagent-ledger/<session_id>.jsonl`、字段与状态机 → [subagent-recall.md](references/subagent-recall.md)（权威正文）；写侧纪律 → pyramid-orchestration「派工即记账」。
- **台账不是唯一事实源**：事实源是编排器（`orca orchestration worker-list --json` 的 dispatchId 集合）；对账做**双向差集**——编排器有台账无 = 派工未记账，台账有编排器无 = 台账与事实源漂移，都判红并点名。「派工未记账」判红要**三道闸同时成立**（J13：① `in_domain`——只有 LB 能证明在域内；② 派工已收尾（`liveness==exited` 或 `state ∈ {succeeded, stopped, failed, abandoned}`）；③ 可归到被检查的这次 run），不全 ⇒ 不判红（记 `unaccounted_deferred`，可见结论，不假红）；跨 run 的 id 记 `out_of_scope` 不红，**查不到该 id 的 run** ⇒ 记 `unverified_scope` 不红。
- **回报契约**：固定 7 段 → [templates/subagent-completion-report.md](templates/subagent-completion-report.md)，落点 `<会话工作区>/.local/subagent-reports/<dispatchId>.md`（文件名 id 必须等于台账那一行的 `dispatch_id`）；踩坑账**逐条**写「当时以为/实际是/教训是」，试过的死路写第 4 段「死路」小节。
- **机械对账**：三数对账（**派发数 = 回报数 = 落库数**，按 `dispatch_id` 去重算、不按裁决表行数算；对账域 = **成熟行** `status=done` ∪ 已有可读回报——在跑的派工归 `not_yet_reported`「尚未回报」，不判红、不进三数）跑
  `python scripts/check_recall.py --ledger <台账.jsonl> --warden <裁决表.md>`——任一不等 ⇒ 非零退出并点名漏蒸的 `dispatch_id`；另判**来源锚零缺失**与**召回链**（链接后必须带 `orca_session_id`；枚举里暂时查不到的只记 `unverified_session`，不判红；转录用 `worker-read --dispatch` 核验，被截断 ⇒ 判红，除非裁决表标注「仅取到尾部 N 条」）；用例：`scripts/test/subagent-recall.test.mjs`（口径哨兵）+ `scripts/test/check-recall-cli.test.mjs`（黑盒 CLI，先红后绿）。

---

## 多会话语料复盘（跨会话/跨天，issue #114）

触发词：**复盘最近 N 天 / 找重复错误 / 经验盘点**。与单会话五步的区别只在**取数与口径**，聚类后的判定逻辑不变：

1. **语料定位**：真源**按宿主探测**（`scripts/host_corpus.py`：opencode/opencode2 → zcode；**探测不到明确报错、
   不回退旧库**——回退 = 拿 3 天前的数据当今天）；`extract_signals.py` 用 `--host` 或不给（自动探测）；
   载荷在 data JSON 列，json_extract 取；`rollout/model-io-*.jsonl` 有滚动窗口四层坑；
   `log/zcode-*.jsonl` 是心跳日志不是会话记录 → [corpus-locating.md](references/corpus-locating.md) §〇。
2. **信号扫描**：跑 `scripts/extract_signals.py`（工具报错/用户复诉/回滚/道歉/py 异常；去重事件计数 +
   抽样 JSONL），不要每轮现写正则；报错或输出不符预期时才读源码。
3. **甄别与判定**：先过 corpus-locating.md §四 噪声五条，再按**独立日 + 独立根因**判「同一错 ≥3 次」；
   次数分「语料可数 / 会话内确认」两栏（#122），**任一栏达标**即算入选（两栏分开计数、不合并凑数；
   #145，硬判据 → [distillation-steps.md §8.2a](references/distillation-steps.md)）。
4. **输出纪律（#145）**：无值得提案的候选时**完全静默**——不发「无重复错误」、不发「一切正常」、不发通用问候；
   输出「无重复错误」= 把「语料不足」伪装成「检查通过」，是静默失败的文案形态。**例外：语料为空必须报警**
   （空语料 ≠ 无候选，见 §11.1），不得以「无候选」静默掩盖。
5. 聚类后每簇照走五步或错误路径诊断；Step 5.5 对抗门同样适用于多会话复盘产出的提案；
   候选门槛与落点（三道门 / 「次数 × 影响」排序 / 落点四选一）→ [corpus-locating.md](references/corpus-locating.md) §六。

```bash
python "$HOME/.agents/skills/session-distiller/scripts/extract_signals.py" --project <项目路径片段> --since 2026-12-01 --out signals.jsonl
python "$HOME/.agents/skills/session-distiller/scripts/extract_signals.py" --self-test
```

---

## 错误路径诊断（单独的路）

**触发**：同一问题道歉 ≥ 2 次 / "我搞错了"式无效道歉 / "重新尝试"但说不出具体改了什么 /
**或** 自审、对抗审核中发现的重复错误（同一类 ≥ 3 次——这类错往往一次都没道歉，#122；
诊断管「错误模式 → 根因 → 反向提示词」，与提炼路径互补）。

**三步**：识别错误模式（5 大模式）→ 根因归类（技能缺陷 / 提示词歧义 / 工具选错 / 上下文缺失 / 环境事实，第五档处置见 apology-diagnosis.md）
→ 生成反向提示词（把"不要 X"改写成"遇到 Y 时做 Z"）。
诊断命中后照做的处置协议（失败分析 / 子代理产物验证 / Completion Report 校验 / 上下文纪律 / 工具选择）
→ [apology-protocols.md](references/apology-protocols.md)。

模式清单与实战案例 → [apology-diagnosis.md](references/apology-diagnosis.md)；两份完整演练（看生成的禁止项 / 铁律 / 门禁长什么样）→ [examples/](examples/)。

---

## 情绪中性化（单独的路）

**什么时候走**：用户发言带情绪载荷（骂人、连问、叹号），而你要把它变成可执行的诉求。

**三步**：
1. 算温度值 —— `temperature --emotion-score … --history-count … --days-ago …`
2. 做中性化：剥离情绪词、保留事实/意图/约束，**原始话术必须留在输出里**（否则用户失去审计能力）。
3. 跑 `verify` 校验：不通过**不得**进入下游任务。

脚本在本技能安装目录的 `scripts/` 下（下例按默认安装位置展开；装在别处时替换路径前缀）；
**直接执行下面的命令，不要先读脚本源码**；报错或输出不符合预期时才读源码。

```bash
python "$HOME/.agents/skills/session-distiller/scripts/emotional-neutralize.py" --self-test
python "$HOME/.agents/skills/session-distiller/scripts/emotional-neutralize.py" temperature --emotion-score 0.75 --history-count 3 --days-ago 2
python "$HOME/.agents/skills/session-distiller/scripts/emotional-neutralize.py" verify --original "…" --neutral "…" --annotations a.json
```

温度值 = 该诉求域的历史失败累积指数，不是当次情绪强度：**高温 = 规则冲突已固化，先自省再动手**。
公式与六个关注度档位 → [temperature.md](references/temperature.md)；
六步算法与 4 条越权边界 → [emotional-neutralizer.md](references/emotional-neutralizer.md)；
输出格式 → [templates/emotional-neutralize.md](templates/emotional-neutralize.md)；
示例与失败处置矩阵 → [neutralize-examples.md](references/neutralize-examples.md)。

---

## 子代理产物怎么验（不盲信）

委派质量决定成败。四项检查：委派类型对不对 / 白名单有没有越 / Completion Report 的 evidence 与
pass_count 是否真实（主上下文必须自己抽检） / 连续失败 ≥2 换 agent、≥3 出阻塞报告；展开 → [distillation-steps.md](references/distillation-steps.md)。
边界：本技能从会话历史蒸馏；从零新建 / 拆分 / 校验技能走 `skill-creator-v2`；规则归宿与规则层治理归 `vibe-coding-standards`。

---

安装位置：`~/.agents/skills/session-distiller/`（由 kit 安装脚本从本仓同步；本机副本可能滞后于本仓，**以本仓为准**）。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
