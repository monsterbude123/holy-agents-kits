---
name: skill-creator-v2
description: 创建、改造、校验与评审 Agent Skill——生成技能骨架、把超长 SKILL.md 拆到 references/、把重复代码固化成 scripts/、校验技能是否符合规范、评审入库前的技能（命令对账、脱敏、分级）、跑测试用例并根据人工反馈迭代、优化 description 触发率。当用户要「写一个 skill」「改 skill」「新增技能」「SKILL.md 太长」「拆分 references」「技能校验」「评审 skill」「技能评审」「打包 skill」「评测 skill」时加载。触发词：skill、技能、SKILL.md、frontmatter、references、scripts、scaffold、触发率、评测、评审、benchmark。
owns: [skill-authoring, skill-qa]
requires-skills: []
requires-optional: [vibe-coding-standards, human-docs, session-distiller, idea-backend, vscode-backend, gate-craft, generic-storage-sync, kb-flow, kb-rag, kb-distill, codebase-slimming, fy-new-api-app-framework, fy-newapi-cli, jenkins-cli, baidu-netdisk-mcp]
---

# skill-creator · 技能的开发、维护与评测

这个技能管的是**技能本身**：怎么立项、怎么搭骨架、细节放哪、重复代码放哪、怎么被校验、怎么被评测。
它不生产业务技能的内容，它生产**生产技能的方法**。

---

## §1 骨架流程

新建或改造一个技能，按这六步走，**不跳步**。

```
① 立边界 → ② 起骨架 → ③ 填核心 → ④ 溢出外迁 → ⑤ 过校验 → ⑥ 跑评测
```

| 步 | 做什么 | 产出 |
|---|---|---|
| ① 立边界 | 说清技能替 agent 承担了什么、什么**不**归它管；列出触发词 | 职责一句话 + 触发词清单 |
| ② 起骨架 | 用 `scaffold_skill.py` 生成目录与正文占位 | `SKILL.md` + `references/` + `scripts/` |
| ③ 填主轴 | 先写**主轴**：做什么 → 按什么顺序 → 在哪分叉；第一步见 §2.2 | 满血 SKILL.md |
| ④ 溢出外迁 | 协议表、错误码、示例集、长清单 → 写进 `references/<topic>.md`，正文留指针 | references 文件 + 正文指针 |
| ⑤ 过校验 | 跑 `validate_skill.py`，error 清零、warn 逐条确认 | 校验报告 |
| ⑥ 跑评测 | 有客观可验证的输出才跑：测试用例 → 人工/脚本评分 → 反馈迭代 | 评测报告 |

**先做 ② 再做 ③。** 骨架自带占位与行数约束；先写满再瘦身是逆操作，成本高得多。
**⑥ 是可选的。** 主观输出（写作风格、审美）跑量化评测意义不大，直接和用户对齐即可。

---

## §2 核心逻辑

### 2.1 渐进披露：三级加载

| 层级 | 内容 | 何时进上下文 |
|---|---|---|
| 元数据 | `name` + `description` | 永远在（也是唯一的触发依据） |
| SKILL.md 正文 | 骨架 / 逻辑 / 循环 | 技能被触发时**全量**进 |
| references / scripts | 细节文档 / 固化程序 | 按需读 / 直接执行 |

正文是每次调用都要付钱的部分，所以它有行数上限（本仓 ≤ 150 行）。
细节属于 `references/`，**但抽走内容必须在原处留指针**——藏起来的知识等于丢掉的知识。

### 2.2 第一屏 = 主轴（最容易写歪的地方）

第一屏只回答三件事：**这技能替 agent 做什么 / 按什么顺序做 / 在哪里分叉**。
读 15 行还答不上来，就重写这一屏 —— 不是加小标题，也不是补一段"为什么重要"。

- 主轴是**一条可执行路径**：步骤序列 / 决策表 / 命令链。不是术语表、目录结构树、价值论述。
- **概念与原则挂到它管辖的那一步**里（"Step 3 提炼铁律：每条都要能被机器判定"），
  不要另开「三大原则」「核心概念」章节排在前面 —— 规则脱离步骤单独成节，读者不知道它何时生效。
  这是形式化最典型的样子：看着有结构，读完不知道先干什么。
- 自检：把前 15 行给一个没听过这技能的人，他能说出"先做什么、什么时候换路"吗？

反例：开头「§1 三大铁律」+「§2 术语」，「怎么用」到第 40 行才出现。
正例：开头就是"做 X = 一条命令；做 Y = 换个参数；三种失败的岔路见下"。

### 2.3 正文放什么、不放什么

| 内容 | 去处 | 判据 |
|---|---|---|
| 主干步骤、判断依据、退出条件 | SKILL.md | 每次调用都要用到 |
| 参数表、协议细节、错误码、示例集、实战踩坑 | `references/` | 只在特定分支才需要 |
| 长清单（模型名、字段名、映射表） | `references/` | 能被程序读到就不该占正文 |
| 需要重复执行的程序 | `scripts/` | 只要会出现「第二次写同样的代码」 |

**一句话判据**：正文只写**判断**，references 写**知识**，scripts 写**执行**。

**密度三规**——150 行是天花板不是目标，正文写到 30–60 行就该停笔：

- **步骤每步一行**：一行说清「做什么 + 怎么算完成」；命令、参数、工具名不进步骤，集中在「脚本」段。
- **判断条目 ≤ 2 行**：结论一句 + 理由（或指针）一句；写满三行说明内容该外迁 references。
- **同一判断全文只写一次**：流程写动作、逻辑写判断、退出条件只写判据清单；同一条规则出现第二遍就是注水，删掉。

### 2.4 什么该固化成脚本

重复出现 / 有固定 schema / 顺序可机械检查 ⇒ 写成脚本，别让模型每次现编。
技术栈与 I/O 契约（Node 默认、Python 标准库、uv 按需；stdout 单行 JSON）见 `references/structure.md` §5。

**CLI 产品分叉**：脚本主体达到 CLI 产品级（≥3 子命令 / 有运营面如 status/config/doctor / 管持久状态，任一命中），
在运行时协议之上再按 [cli-product.md](references/cli-product.md) 的产品工艺设计；单命令无状态脚本不触发，不要过度设计。

**单一权威与依赖方向**（§1 立边界时必查，防仓库退化成技能堆积）：同一领域能力只允许一个权威实现；
粒度不同可并存（如标题级导航 vs 块级语义召回），同粒度必收敛。新建能力前四问——
① 与既有技能同粒度重叠？② 依赖方向单向（上层编排可调下层，下层不得反向依赖上层存在）？
③ 能否用子命令/enable 开关扩展现有技能而非新建？④ 工艺类内容是否属于某个既有技能的子流程？
机械对账（owns/requires 登记唯一、提及即声明、硬依赖无环）由仓库门禁强制，不靠自觉。

**入口收敛与角色边界**（单一权威的跨工件层延伸：一个 bot/工作流由「多技能 + soul/规格文件 + 数据目录 +
文档真源」组成时，入口路径与 standing facts 归谁维护——实践里路径散落在 soul、对话和各处文档里，改一处要追多处）：
① **归属唯一**——工作流对外的入口路径、端口、standing facts 由一个专属技能的 references 统一维护；
同一条路径出现在第二处（soul、对话外文档、其他技能正文）即判注水；
② **角色边界**——收敛 ≠ 复制、≠ 物理搬运：技能持方法与指针，不吞数据、不复制其他真源的正文；
数据留数据目录、口径留原真源文档，各守其位，冲突时以原真源为准；
③ **规格零路径**——soul/人格/规格文件只引用技能名，不带文件系统路径；§1① 立边界加一问：
「这个工作流的入口归谁维护？」两条歧路分别被 ①② 挡下：把路径表复制进 soul（同一事实两处维护，
拆东墙补西墙）、把工作目录物理搬进技能目录（角色越界，弄断既有引用）。机械对账可挂仓库门禁既有的
owns/requires 先例：ops-map 指针的目标存在性；规格文件含文件系统路径即 warn。

### 2.5 description 决定生死

技能会不会被用，只看 `description`。它必须同时写清「**做什么**」和「**什么时候用**」，
并把用户的真实说法（触发词）写进去。描述模糊，技能就永远不会被触发——写得多漂亮都没用。

---

## §3 核心循环

**改技能**：按 §1 六步走，撞到 error / 正文超长就回到 ② ③ 重写那一屏，别在超长正文上打补丁。
退出条件：校验 error 为 0、正文 ≤ 150 行、无占位与 TODO。

**改效果**（评测）：

```
写测试用例 → 跑（有技能 / 无基线）→ 评分 → 人看结果 → 改技能 → 再跑
```

反馈为空 = 这次没问题；有反馈 = 下一轮的输入。
**先看 transcript 再看输出**——多数问题出在过程里，光看最终产物看不出来。
连续两轮没有实质进展就停下来，把选择权交回用户，别无限循环。

---

## §4 脚本

全部在 `scripts/`，只依赖标准库（PyYAML 有则用、无则退化到内置解析器）。

| 脚本 | 用途 |
|---|---|
| `scripts/skill_schema.py` | skill 定义的固有 schema：frontmatter 解析、章节切分、引用扫描、校验规则 |
| `scripts/validate_skill.py` | 全量校验（行数、frontmatter、引用完整性、代码外泄、末尾反馈入口） |
| `scripts/scaffold_skill.py` | 生成三段式技能骨架（`--source <url>` 指定反馈来源，默认中性占位——issue #39） |
| `scripts/split_skill.py` | SKILL.md 超长时自动抽到 `references/`，原处留引用 |
| `scripts/quick_validate.py` | 单技能快速校验（薄封装） |
| `scripts/package_skill.py` | 打包成可分发的 `.skill` |
| `scripts/vendor-tool.mjs` | 第三方技能包的 vendor 供应链（清单驱动、零依赖）：`init`/`generate`/`verify`/`check`/`update`，见 [vendor-integration.md](references/vendor-integration.md) |
| `scripts/aggregate_benchmark.py` | 聚合评测结果为 benchmark.json / benchmark.md |
| `scripts/generate_report.py` | 生成评测 HTML 报告 |
| `scripts/run_eval.py` | 触发率评测（依赖 `claude` CLI） |
| `scripts/run_loop.py` | description 优化循环（依赖 `claude` CLI） |
| `scripts/improve_description.py` | description 改写（依赖 `claude` CLI） |
| `scripts/utils.py` | 公共解析工具（内部模块） |

```bash
# 仓库门禁：校验全部技能，并检查每个 SKILL.md 末尾的反馈入口
python .agents/skills/skill-creator-v2/scripts/validate_skill.py --all --root .
node .agents/skills/skill-creator-v2/evals/run-evals.mjs

# 生成骨架（--runtime node|python|uv；--source 指定反馈来源,本仓技能传 kit issues/new 过仓扫）
python .agents/skills/skill-creator-v2/scripts/scaffold_skill.py skills new-skill --description "一句话说明" --source https://github.com/monsterbude123/holy-agents-kits/issues/new

# 超长时自动拆分
python .agents/skills/skill-creator-v2/scripts/split_skill.py skills/new-skill --max-lines 150
```

> **`claude` CLI 不可用时**（本机默认如此）：`run_eval.py` / `run_loop.py` / `improve_description.py`
> 跑不起来，改用「人工跑用例 + 自己判分」的降级路径，见 `references/environments.md`。

---

## §5 参考文件

**写技能前先读** [structure.md](references/structure.md)（布局 / frontmatter / 命名 / §5 运行时协议）；
**校验报错查** [quality-gates.md](references/quality-gates.md)（每项错误的含义与修法）。

写：[creating-skills.md](references/creating-skills.md)。测：[evaluating.md](references/evaluating.md)、
[schemas.md](references/schemas.md)、[benchmark-schemas.md](references/benchmark-schemas.md)。
改：[improving.md](references/improving.md)、[description-optimization.md](references/description-optimization.md)。审：[review-protocol.md](references/review-protocol.md)（三层评审、失败形状分级、检查项须挂历史案例）。
**给已有技能加能力**（不是新建）：[extending-skills.md](references/extending-skills.md) —— 动手前先把「被它影响的不变式」列出来逐条核对，
并把每条变成机器能判的检查；技能里已记过的坑不要在新能力里重犯。
**技能要装别人的第三方技能包**（我们不维护的上游）：[vendor-integration.md](references/vendor-integration.md) —— 目录规范、清单契约、只读铁律、薄壳约定、九项门禁（V1–V9）。
**本机跑通的技能要搬进本仓**（母本化）：[hosting-into-repo.md](references/hosting-into-repo.md) —— 去本机化三类、登记五处、门禁分家、装机 sha256 核对、装完重跑端到端。
宿主差异：[environments.md](references/environments.md)。CLI 产品工艺（§2.4 分叉命中时读）：[cli-product.md](references/cli-product.md)；Windows 专用坑（转义/编码/tar/MSYS 参数）：[windows-cli-pitfalls.md](references/windows-cli-pitfalls.md)。发版三通道走 `kit-release`。边界：本技能管「怎么造技能」的工艺，agent 配置层规则（AGENTS.md 铁律 / skill Constraints / 门禁）的归宿与治理归 `vibe-coding-standards`，从会话历史蒸馏技能包走 `session-distiller`。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
