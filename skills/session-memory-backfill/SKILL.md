---
name: session-memory-backfill
description: 把已结束的历史会话提炼成长期记忆条目：按准入规则筛选、分层落点（项目/Agent/用户）、写入记忆库并回读校验。用户说提炼历史会话记忆、回填记忆、给历史会话定提炼规则、把以前的经验记进记忆库时用。注意：要的是「沉淀成记忆条目」用本技能；要的是「沉淀成技能包」用 session-distiller。
owns: [session-memory-backfill]
requires-skills: []
requires-optional: [session-distiller]
---

# session-memory-backfill

历史会话里的经验默认不会被记住。这个技能把「哪些值得记、记到哪一层、怎么写进去」变成一条固定流程。

## 第一屏：怎么做（主轴）

- **查已有记忆** = `run.py inventory` → 列出记忆库现状与覆盖的会话；完成判据：知道哪些会话已被运行时捕获
- **提炼某个会话** = `session_messages` 读原文 → 按 Step 2 准入规则挑候选 → 写入前先给用户看候选清单
- **写入** = `run.py write` 筛查并输出待写入清单 → 逐条调 `memories_add_ad_hoc_note` 工具落盘；完成判据：`memories_search` 能检索到新条目
- **失败岔路**：运行时已自动捕获过该会话 → 不重复提炼，改做质量校正（见 Step 4）

## 步骤

1. **盘点** —— 用 `run.py inventory` 确认哪些会话已有记忆、哪些没有；完成判据：拿到待处理会话清单
2. **提炼** —— 读会话原文，按 Step 2 的准入规则逐条判断；完成判据：每条候选都带「类型 + 证据 + 适用范围」
3. **定层** —— 按 Step 3 的三问决定落到项目记忆 / Agent 记忆 / 用户记忆；完成判据：每条候选只有一个落点
4. **写入并校验** —— 用户确认候选清单后，逐条调 `memories_add_ad_hoc_note` 工具落盘，再回读校验；完成判据：`memories_search` 能检索到新条目
5. **质量校正（仅当运行时已捕获过该会话）** —— 不新增条目，改为核对已有条目是否失真：过时结论改写、缺失的判定条件补上、过宽的表述收紧；完成判据：该会话的高价值经验都能在记忆里搜到且表述与当前事实一致（流程见 `references/admission-rules.md` §五）

## 判断依据（挂在步骤上）

- **Step 1 的前提** —— 运行时在开启记忆功能后会自动捕获一部分历史会话（本机 41 个 mavis 会话里自动捕获了 6 个），并归并出 `MEMORY.md` 与 `memory_summary.md`；自动捕获是默认行为，不等于「历史会话都被记住了」，剩下的要靠本技能补
- **Step 2 的准入规则** —— 四问全过才留：① 下次还会遇到吗 ② 有证据吗（用户原话/实测/报错） ③ 换个项目还成立吗 ④ 能压成一句可执行判断吗；任一为否就丢弃
- **Step 2 的排除清单** —— 一次性任务状态、临时日志、过期实现细节、密钥、仓库里能查到的代码结构 → 这些不入记忆（与官方记忆边界一致）
- **Step 3 的落点三问** —— 只在本项目成立 → 项目 `AGENTS.md`（直接编辑文件）；换项目仍成立但只对本次 Agent 私有 → Agent 记忆；换个用户结论会变 → 用户记忆；后两者都走 `memories_add_ad_hoc_note` 写入。三问都答不出就留在会话内，不写
- **Step 4 的重复防护** —— 写入前用 `memories_search` 查关键词；命中已有条目就改写而非新增（追加不去重）
- **Step 4 的隐私红线** —— 记忆里不写密钥、令牌、密码、验证码；本机绝对路径只在必要时保留一个可定位的关键路径
- **Step 4 的写入方式** —— 必须走 `memories_add_ad_hoc_note` 工具落盘；直接往 `memories/` 目录写文件不会被运行时登记，归并任务认不出，条目永远进不了 `MEMORY.md`
- **Step 4 的工具不可用时** —— 若当前上下文调不到 `memories_add_ad_hoc_note`（工具列表里没有它），不要退而直接写 `memories/` 目录；改为把候选清单交给用户，或在设置 → 个性化 → 记忆摘要 → 管理 里让 Agent 整理（见 `references/storage-layout.md`）

## 循环与退出

```
读会话 → 抽候选 → 定层 → (用户确认) → 写入 → 回读校验 → (漏了) 回到抽候选
```

**退出条件**：候选清单已被用户确认或否决，且每条落点条目都能用 `memories_search` 检索到。

**不要用 `MEMORY.md` 判定写入成功**：归并任务有冷却期，冷却期内 `MEMORY.md` 不更新，
搜不到是正常状态；且归并会改写条目正文，按原文取词会假阴性。
确认归并情况用 `run.py verify --note-id <note-id>`（按 note id 查，不受改写影响）。

## §4 脚本

**直接执行下面的命令，不要先读脚本源码；命令报错或输出不符合预期时才读源码，
参数不确定先跑 `--help`，不要靠读源码猜参数。**

脚本位于本技能安装目录的 `scripts/` 下。

```bash
python "$HOME/.agents/skills/session-memory-backfill/scripts/run.py" inventory
```

候选清单走 JSONL（一行一个 JSON 对象），不是 markdown。首次使用先建候选文件
（`drafts/` 里只有模板 `entries.example.jsonl`，候选 `entries.jsonl` 不存在，脚本会报「候选文件不存在」）：

```bash
python "$HOME/.agents/skills/session-memory-backfill/scripts/run.py" write --file "$HOME/.agents/skills/session-memory-backfill/drafts/entries.jsonl"
```

子命令：`inventory`（盘点记忆库与覆盖情况）、`write`（筛查候选并输出待写入清单）、
`verify`（回读校验，`--note-id` 按 note id 查、`--keyword` 按关键词查）。
脚本入口：`scripts/run.py`。运行时：Python 标准库，零依赖；stdout 单行 JSON（强制 UTF-8，Windows cp1252/gbk 控制台直跑不崩），日志走 stderr，退出码 0/1。

## §5 参考文件

- `references/admission-rules.md` —— 提炼记忆的完整准入规则、排除清单、条目写法；写候选条目前读它
- `references/storage-layout.md` —— 记忆库落盘位置、层级与官方开关；排查「记忆没生效」时读它

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
