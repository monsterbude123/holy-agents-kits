---
name: vibe-coding-standards
description: Vibe Coding 宪法与规则治理 —— 规则四归宿（通用铁律→AGENTS.md Non-negotiables / 领域铁律→skill 的 Constraints 节 / 流程工艺→skill 主体 / 机器可验证→门禁脚本）、AGENTS.md 项目地图纪律与体积阶梯（参考 80 / 容忍线 300）、SKILL.md 基准 150、Subagent 基准 200、文档门禁容忍模型（超线 warn 不阻断）、防上下文击穿、规则立法与出处制、单一归宿、预算瘦身、门禁下沉（ratchet / EXCEPTIONS）、死引用扫描、存量 Rule 文件退役迁移。用于编写AGENTS.md、写规则、编写skill、写子代理、规则治理、规则层、立法、预算瘦身、规则下沉、门禁脚本、ratchet、EXCEPTIONS 登记、死引用扫描、AGENTS.md 瘦身、上下文瘦身、项目地图、地图内联、防机械指针化、vibe coding、体积红线、防上下文击穿、Rule 退役。
owns: [rule-governance]
requires-skills: []
requires-optional: [skill-creator-v2, session-distiller, doc-map-manager, win-shell-craft]
---
# Vibe Coding 宪法（规则归宿 · 体积阶梯 · 规则治理）

> 一句话：规则只有四个归宿；「Rule 文件」作为独立层已退役，存量按 §7 判定表分流。
> 详细规范与证据基线 → [references/VibeCodingStandards.md](references/VibeCodingStandards.md)

## §1 规则四归宿（先判归宿，再动笔）

| 规则类型 | 归宿 | 生效机制 | 准入线 |
| --- | --- | --- | --- |
| 通用项目铁律（≤5 条） | AGENTS.md 的 Non-negotiables | always-on，每次会话 | 安全/不可逆类可直接立；事故驱动类同一错犯两次才升入 |
| 领域铁律 | 所属 skill 的 Constraints 节 | skill 触发时 | 同一错犯一次即入；description 触发词质量是承重墙 |
| 流程/工艺 | skill 主体 + references/ | skill 触发时 | 细节下沉 references/，正文只留骨架 |
| 机器可验证硬规则 | 门禁脚本 / hooks | 机器强制 | 立法时即判定，判据 → [references/gate-authoring.md](references/gate-authoring.md) |

三条治理铁律：

1. **单一归宿**：一条规则只有一个权威位置，其余出现一律是指针。
2. **裁决链**：用户指令 > AGENTS.md > skill / subagent。门禁不进裁决链——它是执行层，运行时不可被 prose 指令解除；改门禁 = 人批准的变更。
3. **出处制**：每条规则带「出处: 用户指令 / 经验账本编号 / 存量-未溯源」，查不到来源本身就是合法出处，禁止编造。

### §1.1 地图 vs 规范（防机械指针化）

判定口诀：「agent 不知道这个会迷路吗？」→ 是 = 🗺️ 内联，否 = 📋 指针。

- 地图（内联）：入口文件、模块边界、架构「为什么」、非显而易见的命令、一级目录 + 一句话职责（≤12 行）
- 规范（指针）：API 细节、长代码（>10 行）、完整清单、历史决策记录
- `ls` / package.json 能拿到的（完整递归目录树、依赖列表）**禁内联**；linter/hook 已强制的**禁写**——AGENTS.md is guidance, not enforcement

### §1.2 体积阶梯与容忍线（唯一标准：`scripts/gates/standards.json`）

| 组件 | 基准阶梯 | 机器容忍线（基准 × 1.5，warn） |
| --- | --- | --- |
| AGENTS.md | 参考 80 ｜ 理想带 40–150 ｜ 官方目标 200 | 300 |
| SKILL.md / Subagent / references | 150 / 200 / 300 | 225 / 300 / 450 |

门禁模型：**线内沉默，超线 warn 不阻断**——文档长度不做硬门禁，太离谱的被检测出来交人裁决。
超基准（未超容忍线）属写作纪律：骨架化——细节下沉 references/ + 原位留一行指针，规则一条不丢（≠ 删内容）。

## §2 AGENTS.md 编写原则（项目地图 + 少数铁律）

```
结构: 项目地图(内联) + Non-negotiables(≤5) + Goal-driven + Surgical changes
      + Tool/Failure + Communication + Session hygiene + 规范指针
地图: 技术栈 / 入口文件 / 模块边界 / 架构「为什么」 / 启动命令 / 设计决策(≤3条)
自检: 每行经得起「不知道就会迷路」拷问？>200 行须有书面理由，300 容忍线（warn 不阻断）
分流: 多步骤流程→skill；工具连接→MCP 配置；个人偏好→全局层；可脚本验证→门禁
冲突: 用户指令 > AGENTS.md，冲突必须告知并征求确认，严禁静默违反
```

## §3 Skills 编写原则（专业手册 + 领域铁律的家）

```
体积: 上限 150 行（正文计），超出必须提取 references/
骨架: YAML frontmatter → Prerequisites → Core Workflow → Constraints → Quality Checklist
      Constraints 节 = 领域铁律的归宿（MUST/NEVER 成对，写法 → references/rule-craft.md）
触发词: description 是领域铁律生效的承重墙——穷举触发场景与关键词，缺触发 = 铁律失效
目录: SKILL.md + references/ + templates/ + scripts/
依赖: 跨技能引用必须声明 requires 并做依赖检查 → references/skill-dependency-check.md
脚本路径解析 → references/skill-script-paths.md
```

## §4 Subagents 编写原则（外包团队）

```
体积: 上限 200 行；严禁把 references/templates 已有内容内联进 agent 文件
组成: 核心铁律(≤10) + 骨架工作流 + I/O 骨架 + 异常速查 + 参考链接
通信: 结构化 JSON Lines 或 Markdown 表格，严禁大段散文；必须声明 timeout
降级: 超时或连续失败 2 次 → status: partial → 主代理决策
三件套: Explorer 只读扫描 / Worker 按文件集编辑 / Reviewer 对抗验证
        铁律: Explorer 不修改，Worker 不自审，Reviewer 不修改不放水
```

## §5 门禁下沉工艺（把 prose 规则变成机器抓手）

```
判据: 违反它 agent 行为会不会变？计数型/存在性/配对型可下沉；语义判断/权衡取舍不硬凑
形态: 判定型（存量干净，current==0）与 ratchet 型（存量有债，current≤BASELINE，只减不增）
豁免: 唯一登记处 scripts/gates/EXCEPTIONS.md（gate- 整门跳过 / except- 单 token）
自测: 构造最小违规样例→断言 exit!=0→撤销→断言 exit==0，样例用完即删
脚本骨架、跨语言写作坑与「声明 ⊇ 实现」机器校验 → references/gate-authoring.md
```

## §6 治理流程（存量规则文件的立法与瘦身，6 步）

| 步 | 动作 | 卡点 |
| --- | --- | --- |
| 1 | 盘点：列全规则文件 + 行数基线 | 冻结基线，之后只对比不重估 |
| 2 | 立法：预算 / 出处制 / 单一归宿 + 提议权 | 须人批准后才生效，agent 不得自定 |
| 3 | 模板化：套「规则一句话 ｜ 出处 ｜ 候选下沉」 | 只改格式，禁增删语义 |
| 4 | 下沉：可脚本验证的 → scripts/gates/ | 删正文留一行指针，编号不动 |
| 5 | 复核：三向语义保真 + 门禁回归 + 死引用 | 不采信执行方自检 |
| 6 | 记账：踩坑写账本，方法沉淀回本技能 | 记了要闭环 |

细则 → [references/legislation-protocol.md](references/legislation-protocol.md)（三要素立法 + 口径裁定表）、[references/verification.md](references/verification.md)（三向校验器 + 复核纪律）。

## §7 Rule 文件退役迁移（存量 rules/*.mdc、.cursorrules 等）

| 旧 Rule 内容 | 去向 |
| --- | --- |
| 机器可验证（计数/存在/配对） | 门禁脚本，prose 删除留指针 |
| 跨领域 always-on 铁律（两次事故以上） | AGENTS.md Non-negotiables（≤5，挤不进就合并或降级到 skill） |
| 领域内规范 | 对应 skill 的 Constraints 节 |
| linter/formatter 能管的 | 配置 linter，不写 prose |
| 纯参考示例 | references/ + 指针 |

迁移步骤、.mdc frontmatter 特有内容归档、完整判定细则 → [references/rule-retirement.md](references/rule-retirement.md)。

## §8 执行流程与自检

1. 判断对象类型（AGENTS.md / Skill / Subagent / 存量 Rule → §7 分流）
2. 逐条问「agent 不知道会迷路吗 / 违反它行为会变吗」→ 定归宿（§1 表）
3. 按对应骨架生成，细节全部指针化
4. 自检：归宿唯一？地图齐全（拿着文件能找到所有入口）？无 >10 行内联规范代码块？行数在 §1.2 阶梯内？每条规则带出处？

## Examples

```
新规则「PR 合并前必须跑 npm test」：机器可验证 → 门禁脚本，AGENTS.md 不写
新规则「API 层不写业务逻辑」：领域内 → 该后端 skill 的 Constraints 节
新规则「绝不 force push 主分支」：跨领域 + 不可逆 → AGENTS.md Non-negotiables
```

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
