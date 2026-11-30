# Vibe Coding 核心组件编写原则 · v3.0.0（规则归宿版）

> 2026-11-29 大修：Rule 层退役，规则收敛为**四归宿**；文档门禁改为容忍模型（判定线 = 基准 × 1.5，全 warn 不阻断，AGENTS.md 容忍线 300）；
> 地图纪律收紧（完整递归目录树禁内联）；门禁定位改为正交执行层（不入裁决链）。
> 上一版 v2.5.0 的 Rules 章节由 §二（归宿）+ §三（退役）接替。

**适用场景**：项目级 AI 代理（多智能体编排、代码生成、自动化脚本系统）的 AGENTS.md、技能、子代理设计与规则治理。
**核心理念**：规则四归宿、按需加载、**地图内联（防迷路）** + **规范指针（防击穿）**、可验证的进门禁。

## 〇、证据基线（为什么这么定）

| 结论 | 数字 | 来源 |
| --- | --- | --- |
| AGENTS.md 已是跨工具标准 | 23+ 工具原生支持、6 万+ 开源项目；Claude Code v2.1.277 起原生读取 | agents.md 官网 / code.claude.com（2026-11 查证） |
| 长度最佳带 | 最好的 40–100 行；质量目标 <150 行 | betterclaw 《AGENTS.md 最佳实践》（2026） |
| 官方目标线 | Claude Code：target under 200 lines/file | code.claude.com 文档 |
| 共识硬顶 | 通用共识 <300 行 | philschmid.de 《Writing good AGENTS.md》 |
| 失效/截断区 | Codex 默认 32KiB 截断；Cursor 单规则 <500 行 | 工具官方默认值 |
| 指令预算 | 前沿模型可靠遵循约 150–200 条指令，agent 框架已占约 50 条 | ETH Zurich 2025《Evaluating AGENTS.md》 |
| 冗余规则的代价 | 非必要要求增加 14–22% 推理 token | 同上（philschmid 转述） |
| 写明命令的价值 | 被提及的工具使用率高出约 160 倍 | 同上 |
| 冲突指令的后果 | 两条指令矛盾时模型「可能随意选一条」 | Claude Code 官方文档 |
| 自动生成的 AGENTS.md | /init 类自动生成反而降低约 3% 成功率 | 同上 |

**推论**：always-on 预算（AGENTS.md）是稀缺资源，只留给跨领域铁律；领域规则进按需加载的 skill；硬规则进机器门禁。这就是四归宿的由来。

---

## 一、AGENTS.md 编写原则（项目地图 + 少数铁律）

### 1.1 定位与结构

AGENTS.md 是项目级长效 System Prompt，放仓库根、进 git，与具体工具无关（一份文件服务所有 agent）。它的轻量化决定整个多智能体系统的响应速度和智商下限。

| 模块 | 作用 | 关键要点 |
| --- | --- | --- |
| **项目地图** | 防迷路的内联信息 | 见 §1.3 地图纪律 |
| **Non-negotiables** | 通用项目铁律（≤5 条） | 冲突时仅低于用户直接指令；准入线见 §二 |
| **Goal-driven execution** | 目标驱动 | 模糊需求转化为可验证的成功标准 |
| **Surgical changes** | 修改范围控制 | 只动必须改的，不做「顺路优化」 |
| **Tool use & Failure** | 工具与失败回退 | 运行代码 > 猜测代码；连续失败 2 次必须停止并上报 |
| **Communication style** | 沟通风格 | 直接简洁；有歧义就问，小事直接做 |
| **Session hygiene** | 会话管理 | 上下文是稀缺资源，探索用子代理，不污染主对话 |
| **规范指针** | 细节外链 | 详细规范 → references/ 或独立文档，正文留一行指针 |

### 1.2 体积阶梯与容忍线

```
参考值   80 行     ← 项目起点，写不完说明混入了规范
理想带   40–150 行 ← 社区实测最佳区间（betterclaw 2026）
官方目标 200 行    ← Claude Code 官方 target，也是门禁基准值；>200 属写作纪律，须书面理由
容忍线   300 行    ← 基准 × 容忍指数 1.5（standards.json doc_gate），warn 不阻断
失效区   500+ 行   ← Codex 32KiB 截断 / Cursor 单规则 500 上限附近，必然失效
```

**门禁模型（standards.json v2.1）**：文档长度一律 **warn 级**——判定线 = 基准 × 1.5，线内沉默，超线提示拆分交人裁决。
理由：硬阻断会让「正当的小幅超限」也红门禁，红的门禁会被习惯性绕过（与 legislation-protocol 的预算处置条款同一逻辑）。
各组件容忍线：AGENTS.md 300 / SKILL.md 225 / Subagent 300 / references 450。

**关键**：上限必须可达成——定上限前先量存量行数分布，拍一个「大多数文件都超」的数等于没约束（详见 [legislation-protocol.md](legislation-protocol.md) §一）。

### 1.3 地图纪律（防机械指针化）

> 核心洞察：agent 不知道项目长什么样就会迷路，迷路后的盲搜消耗远大于多内联 30 行。但「地图」不等于「清单」。

| 类型 | 判定口诀 | 策略 | 示例 |
|------|---------|------|------|
| **🗺️ 地图** | 「不知道这个会迷路吗？」→ 是 | **内联** | 入口文件路径、模块边界与依赖方向、架构「为什么」、非显而易见命令（uv 而非 pip）、设计决策（≤3条）、一级目录 + 一句话职责（≤12 行） |
| **📋 规范** | 「不知道这个会迷路吗？」→ 否 | **指针** | API 详细文档、鉴权完整实现、长代码（>10 行）、配置项完整列表、部署手册、历史决策记录 |

**地图的边界（v3 收紧）**：
- ✅ 一级目录 + 每个模块一句话职责——这是地图
- ❌ 完整递归目录树、依赖清单——`ls` 和 package.json 拿得到，内联了也不助导航（ETH Zurich 研究证实目录列表无助于导航），一行都不写
- ❌ linter/formatter/hook 已强制的内容——AGENTS.md is guidance, not enforcement；要强制的做 pre-commit hook / 门禁

**正例**：架构拓扑「为什么」内联 → agent 一眼看清模块关系；`npm run dev` / `uv run pytest` 内联 → 不用猜命令（写明的工具使用率 ×160）。
**反例**：42 行递归目录树内联 → 是清单不是地图，占预算无收益；把 linter 已管的缩进写成铁律 → 与机器强制重复，改了两边漂移。

### 1.4 该放 / 不该放（写 AGENTS.md 时的分流顺序）

| 放（按序） | 行数带 | 不放 → 去处 |
| --- | --- | --- |
| 构建与测试命令（含跑单个测试） | 5–10 | 仓库里本来能读到的（目录、依赖）→ 不写 |
| 技术栈 | 2–3 | 多步骤流程（发布清单、迁移 runbook）→ skill |
| linter 管不到的风格（一个示例胜过描述） | 5–15 | 工具连接 → MCP 配置，正文只写何时用 |
| 架构约束（模块边界、import 方向） | 5–10 | linter/hook 已强制的 → 配置 linter |
| Boundaries（绝不碰什么、什么先问） | 5–10 | 个人偏好 → 全局层（~/.agents 等） |
| Git 约定（commit 格式、分支命名） | 3–5 | 秘密与内部 URL → 哪都不放 |

### 1.5 冲突裁决与门禁正交

- prose 裁决链：**用户指令 > AGENTS.md > skill / subagent prompt**。用户指令覆盖 AGENTS.md 时必须告知冲突点并征求确认，严禁静默违反。
- **门禁不进裁决链**：门禁是执行层，运行时不可被任何 prose 指令解除；要改门禁 = 改代码 = 人批准的变更。

---

## 二、规则四归宿与准入（立法核心）

| 规则类型 | 归宿 | 生效机制 | 准入线 | 退出线 |
| --- | --- | --- | --- | --- |
| 通用项目铁律（≤5） | AGENTS.md Non-negotiables | always-on | 安全/不可逆类可直接立；事故驱动类同一错犯**两次**才升入（一次可能只是任务本身） | 模型升级后没这条也能做对 → 删 |
| 领域铁律 | 所属 skill 的 Constraints 节 | skill 触发时 | 同一错犯**一次**即入（按需加载便宜） | 领域消失随 skill 删 |
| 流程/工艺 | skill 主体 + references/ | skill 触发时 | 有明确步骤与验收 | 过时步骤定期修剪 |
| 机器可验证硬规则 | 门禁脚本 / hooks | 机器强制 | 立法时即判定（判据 → [gate-authoring.md](gate-authoring.md)） | EXCEPTIONS.md 登记豁免 |

**归宿判定三问**（逐条过）：
1. 违反它，agent 行为会变吗？不会 = 描述，不是规则（口径裁定表 → [legislation-protocol.md](legislation-protocol.md) §二）。
2. 它的违反能被机器发现吗？能 = 至少「候选下沉： 可」，优先进门禁。
3. 它只在某个领域生效吗？是 = 归该 skill 的 Constraints，不占 always-on 预算。

**配套三制度**：
- **单一归宿**：一条规则只有一个权威位置，其余出现一律是指针；复制 = 改一处漏三处。
- **出处制**：每条规则带「出处: 用户指令 / 经验账本编号 / 经批准的审计处置 / 存量-未溯源」；查不到来源本身就是合法出处，禁止编造。出处制的价值在半年后：`存量-未溯源` = 天然的删除候选。
- **预算与骨架化**：prose 总量只减不增；超限必须骨架化（细节下沉 references/ + 原位留一行指针，规则一条不丢）。

---

## 三、Rule 层退役（v3.0.0 起生效）

旧体系的独立 Rule 层（rules/*.mdc、.cursorrules、CLAUDE.md 规则堆）**退役**：Rule 作为「层」不再存在，但每条旧规则按 §二归宿判定表分流到四归宿之一。skill 是按需加载的，扛不住 always-on 铁律；linter 能管的 prose 是重复治理。完整迁移步骤、.mdc frontmatter 特有内容的处置（alwaysApply / globs / Manual 的对应物）、判定表 → [rule-retirement.md](rule-retirement.md)。

规则本体的编写工艺（决策树四路、异常表、MUST/NEVER 成对、零概念重叠）继续有效，适用于 AGENTS.md 铁律、skill Constraints 与门禁口径的编写 → [rule-craft.md](rule-craft.md)。

---

## 四、Skills 编写原则（专业手册 + 领域铁律的家）

### 4.1 结构与体积纪律

* **体积上限 150 行**（正文计；唯一标准 `scripts/gates/standards.json`）。超出必须提取 references/。
* **内容约束**：只放核心铁律和骨架流程；细节通过文件引用让 agent 按需读取。
* **description 是承重墙**：领域铁律只在 skill 被触发时生效，触发靠 description——穷举触发场景与关键词（参考 rules-layer 治理技能时代的 description 写法：场景词 + 同义词 + 反义词域），缺触发 = 铁律失效。

标准目录：

```text
skill-name/
├── SKILL.md          # 核心骨架与入口（上限 150 行正文）
├── references/       # 深度参考资料（按需查阅；单文件 ≤300 行）
├── templates/        # 模板文件
└── scripts/          # 可执行辅助脚本
```

### 4.2 SKILL.md 标准格式

```yaml
---
name: react-component-generator
description: 严格根据骨架生成 React 组件；用于创建组件、生成组件、修改已有组件时。
---
```

* **Prerequisites**：缺失依赖立即报错并给指引，不盲目执行。
* **Core Workflow**：每步一句话，细节走路径引用。
* **Constraints（领域铁律的归宿）**：MUST/NEVER 成对（写法工艺 → [rule-craft.md](rule-craft.md)）。
* **Quality Checklist**：执行完毕的自检清单。

可选增强段（示例比描述管用 10 倍）：

| 可选段 | 价值 | 适用场景 |
|--------|------|---------|
| **Quick Start** | 最小可用示例 | 有模板/脚本的技能 |
| **Examples** | 输入/输出配对 | 输入输出模式固定的技能 |
| **Troubleshooting** | 常见错误与修复 | 容易踩坑的技能（超行数先移 references/errors.md） |

### 4.3 跨技能依赖

有跨技能引用必须声明 `requires` 并在加载时做依赖检查；禁止发现依赖缺失后自行降级 → [skill-dependency-check.md](skill-dependency-check.md)。技能内嵌脚本的路径搜索链 → [skill-script-paths.md](skill-script-paths.md)。

---

## 五、Subagents 编写原则（外包团队）

* **体积上限 200 行**；**内联禁令**：严禁把 references/templates 已有内容内联进 agent 文件。
* **组成**：核心铁律（≤10）+ 骨架工作流 + 输入/输出骨架 + 异常速查表 + 参考链接区。
* **通信协议**：输出必须为结构化 JSON Lines 或 Markdown 表格，严禁大段散文；必须声明 `timeout`。
* **降级与回退**：超时或连续失败 2 次 → 终止并返回 `status: partial`，交主代理决策。

### 标准三件套（分工防撞车）

| 角色 | 职责 | 禁止 |
|------|------|------|
| **Explorer** | 只读扫描，产出待处理清单 [{file, reason}] | 修改文件、下结论 |
| **Worker** | 按文件集分工执行修改 | 跨文件集操作、自审 |
| **Reviewer** | 对抗性验证 Worker 的输出 | 修改文件、放水 |

---

## 六、跨组件治理与质量度量

### 6.1 规则生效决策树

prose 裁决：**用户即时指令 > AGENTS.md（宪法） > Subagent 自身 Prompt > Skills（手册）**。
门禁正交：机器强制，运行时不可被 prose 解除；改门禁 = 人批准的变更。
立法流程（盘点 → 立法 → 模板化 → 下沉 → 复核 → 记账）→ SKILL.md §6 + [legislation-protocol.md](legislation-protocol.md)；复核纪律（三向语义保真、不采信执行方自检）→ [verification.md](verification.md)。

### 6.2 Reference 目录索引规范

项目根维护轻量 `REFERENCES_INDEX.md`，或采用极度语义化文件命名，确保 agent 仅凭文件名即可精准抓取上下文，不在 references/ 里盲搜。

### 6.3 文档自维护脚本

仓库根配置 `validate_vibe_docs.sh`（本技能 scripts/ 自带），挂 CI 或 Git Hooks：

1. 校验 AGENTS.md / SKILL.md / subagents/*.md 行数（容忍线读自 `scripts/gates/standards.json` doc_gate：AGENTS.md 300 / SKILL.md 225 / Subagent 300 / references 450，均为 warn 不阻断）。
2. 检测非法内联 >10 行代码块（地图型内容豁免）。
3. 子代理必须声明 `timeout`；缺地图元素的 AGENTS.md 警告（地图关键词：技术栈 / 启动命令 / 入口 / 模块 / 架构）。

### 6.4 Context Engineering 5 Pillar 联动

> 来源：GitHub Copilot context handling（2026-06）：中等 prompt + 优秀 context 几乎总赢过优秀 prompt + 贫 context。

| Pillar | v3 覆盖点 |
|--------|-----------|
| 1. 项目结构 | AGENTS.md 地图（§1.3）+ references 索引（§6.2） |
| 2. 代码风格 | linter 管的进配置；管不了的 4 行约定进 AGENTS.md |
| 3. 领域知识 | 领域铁律 + 术语表归对应 skill；AGENTS.md 不堆 |
| 4. 相关代码示例 | 每个 MUST/NEVER 至少配 1 组 good/bad 对比（[rule-craft.md](rule-craft.md)） |
| 5. 反馈循环 | 出错补规则的准入线见 §二；门禁棘轮见 [gate-authoring.md](gate-authoring.md) |

---

## 七、变更记录

- **v3.0.0（2026-11-29）**：Rule 层退役 → 四归宿；文档门禁改为容忍模型（判定线 = 基准 × 1.5，全 warn 不阻断，AGENTS.md 容忍线 300）；地图纪律收紧（完整递归目录树禁内联、linter 管的禁写）；门禁定位改为正交执行层；治理工艺（立法/下沉/复核）自 rules-layer-governance 技能并入本技能；rules-layer-governance 技能除名。
- **v2.5.0 及更早**：分层治理（AGENTS.md/Rules/Skills/Subagents 四组件）、5 Pillar 增量——Rules 相关内容由 §二/§三接替，其余保留。
