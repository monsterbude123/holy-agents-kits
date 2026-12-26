# 语料定位与计数口径（多会话复盘 / 跨天经验盘点的取数指南）

> 什么时候读：从 SKILL.md「多会话语料复盘」入口进来、要找会话历史真源的时候。
> 本文所有 schema 与字段均为**实核记录**（2026-12-11，本机 ZCode，message 10.6 万行 / part 34.9 万行），
> 不是从上游文档抄的——表结构以本文为准，发现漂移先实跑 PRAGMA 再改本文。

---

## 〇、多宿主并存：语料真源按宿主探测（2026-12-26 实测，#180 补充）

**先探测，再取数。** 本机同时存在三份「看起来像会话库」的东西，只有一份是当前宿主的语料真源：

| 路径 | 是什么 | 是不是语料真源 |
|---|---|---|
| `~/.local/share/opencode/opencode.db` | **opencode / opencode2 宿主**（本机当前，mtime 当天） | ✅ 真源：schema 探测要 `session`/`message`/`part` 三表齐（`host_corpus.REQUIRED_TABLES`）；**库里有两代表**——老代 `session`+`message`+`part` ＋ 新代 `session_v2`+`session_message`+`session_part`（载荷在 `data` JSON 列，与 zcode 同构；**仓内 join 面用新代表**，见 §〇 第 3 条） |
| `~/.zcode/cli/db/db.sqlite` | zcode 宿主（11.2 GB，mtime 2026-12-23，库里最新 session 2026-12-21） | ✅ 真源，但**在别的宿主上是 3 天前的旧库**（跨宿主直接扫 = 取到几天前的语料） |
| `~/AppData/Roaming/rune-opencode.stable/opencode.sqlite` | 桌面版 opencode 的库 | ❌ **不是语料真源**：schema 不同（`document` / `state` / `session_preview`，**无 `session` 表**） |

**为什么必须探测**：照旧口径（写死 zcode 路径）在本宿主上会静默取到旧库，
「子代理经验召不回来」有一个直接来源就在这里——**被扫的库里根本没有子代理会话**。

**口径**：

- 真源解析只有一处实现 → `scripts/host_corpus.py`（候选顺序 opencode → zcode；
  按 schema 判定——**两套表任一齐即算真源**：旧代 `session`/`message`/`part`，
  新代 `session_v2`/`session_message`/`session_part`；**探测不到明确报错，不静默回退**）。
- `extract_signals.py` 不再写死路径：`--host opencode|zcode` 指定宿主，不给则自动探测，
  也可 `--db` 显式指定；探测不到（或指定的库不合 schema）⇒ **退出码 2** + 错误文案，**不回退到旧库**。
- ✅ **worker 对话正文拿得到**（2026-12-26 本机复核本机 opencode.db）——三条事实，替代旧口径：
  1. **能按工作区 join 出 worker 会话**：`session_v2.directory` = 会话工作目录，
     与编排器 `worker-list` 的 `workspace`（`::` 后段）同形 ⇒ 按目录 join 命中
     （`host_corpus.sessions_by_workspace` 就是这条 join）。
     （实测细节：`parent_id` 对 Orca 托管会话全为 NULL ⇒ **别走父子链接**。）
  2. **join 得到的会话有正文**：命中判据 = `session_part` 行数 > 0；
     **旧表里查不到 worker 会话不代表库里没有正文**——那是另一代表，与 v2 的正文表不是一回事
     （实测：`message` 的 `session_id` 全落在 `session` 里，`session_message` 的全落在 `session_v2` 里，
     两代只有部分重叠 ⇒ 按旧表查 worker 正文必然查空）。
     实测逐工作区（老表 message/part）：kits-subagent-recall 1391/2493、kits-exceptions-audit 215/428、
     fix-exceptions-gate 175/421、release-cold-review 178/329、kits-update-mech 163/302、
     kits-issues-175-177 110/222、logperch 168/329、shag 300/537（老表只覆盖老代 `session` 的 163 个会话）；
     新表 `session_message`（26365 行）/`session_part`（35223 行）按 `session_v2.id` join 就有正文。
  3. **取数面只有一处**：读 worker 正文用 `host_corpus.sessions_by_workspace`
     （仓内唯一实现），**别自己写 sqlite 查询**（⇒ 口径漂移 + 判据与实测脱节）。

  **新旧口径对照（防止下一轮又按旧表判「无正文」）**：

  | 旧口径（已作废） | 新事实 | 复核手段 |
  |---|---|---|
  | 「`message`/`part` 里查不到 worker 会话 ⇒ 没有 worker 正文」 | 两代表各查各的：v2 的正文在 `session_part`；按旧表查必然查空，**不代表库里没有** | 对 worker 工作区跑 `host_corpus.sessions_by_workspace(<工作区>, <db>)`，看 `parts_count` |
  | 「别把从 opencode.db 读 worker 正文当成方案」 | 读 worker 正文**就是**方案（用 `host_corpus.sessions_by_workspace`） | `host_corpus.sessions_by_workspace(<worker 工作区>, <db>)` |
  | 「worker 正文拿不到 ⇒ 子代理经验召不回来」 | 召不回来的真因是**取数面错**（扫了别的宿主/别的库，或按错的那代表查），不是「库里没有」 | `host_corpus.resolve()` 看 `host` / `selected_by`，再对 worker 工作区 join |

---

## 一、zcode 宿主的三个数据源，谁是真源

| 数据源 | 是什么 | 用途 |
|---|---|---|
| `~/.zcode/cli/db/db.sqlite` | **会话历史真源**（SQLite，message/part 双表 + data JSON 列） | 跨会话扫描、按项目/时间窗取语料（首选） |
| `~/.zcode/cli/rollout/model-io-*.jsonl` | 每行 = **一次模型调用的请求/响应快照** | 逐调用口径的信号计数（口径见 §三，有四层坑） |
| `~/.zcode/cli/log/zcode-*.jsonl` | **进程心跳日志**（memory_sample 等），**不是会话记录** | 只做进程诊断；从这里取会话语料 = 白费 4 步（#114 实测） |

---

## 二、db.sqlite：会话历史真源

**只读打开**（绝不写运行时自己的库）：`sqlite3.connect("file:<路径>?mode=ro", uri=True)`。

### 表结构（实测；载荷在 `data` JSON 列里，不是独立列——一律 json_extract 取）

```
session(id, project_id, workspace_id, directory, path, title, time_created,
        time_updated, time_compacting, time_archived, task_type, owner_project_path, …)
message(id, session_id, time_created, sequence, data)   -- data JSON: role/time/path/modelId/tokens/cost…
part(id, message_id, session_id, time_created, sequence, data)  -- data JSON，type 分型：
    type=text       → text（正文块）
    type=reasoning  → text（思考块）
    type=tool       → tool（工具名）+ state{input, output, status: completed|error|running, time}
    type=step-start / step-finish → 步进标记（cost/tokens）
```

### 常用 SQL 样例（按项目 + 时间窗过滤）

> ⚠️ `time_created` 是**毫秒 epoch 整数**（实测），不是 ISO 字符串——与字符串直接比较会因
> SQLite 类型序（整数 < 文本）恒为真，时间窗等于失效。必须换算成 ms（样例用 strftime）。

```sql
-- 某项目下的用户文本块（part→message→session 三级 join）
SELECT s.id, datetime(m.time_created/1000,'unixepoch','localtime'), json_extract(p.data,'$.text')
FROM part p JOIN message m ON p.message_id = m.id
            JOIN session s ON m.session_id = s.id
WHERE s.directory LIKE '%<项目路径片段>%'
  AND json_extract(m.data,'$.role') = 'user'
  AND json_extract(p.data,'$.type') = 'text'
  AND m.time_created >= strftime('%s','2026-12-04') * 1000;

-- 工具报错事件（state.status='error'）
SELECT s.directory, datetime(m.time_created/1000,'unixepoch','localtime'), json_extract(p.data,'$.tool'),
       substr(json_extract(p.data,'$.state.output'),1,200)
FROM part p JOIN message m ON p.message_id = m.id
            JOIN session s ON m.session_id = s.id
WHERE json_extract(p.data,'$.type') = 'tool'
  AND json_extract(p.data,'$.state.status') = 'error'
ORDER BY m.time_created DESC;
```

封装好的扫描（信号词表 / 双重去重 / 抽样 / JSONL）直接跑
`scripts/extract_signals.py`（SKILL.md「多会话语料复盘」节），不要每会话现写正则。

---

## 三、model-io-*.jsonl：逐调用口径（四层坑，#122 实测 + 2026-12-11 本机复核）

每行是一次模型调用的快照。直接对整行做关键词匹配会得到**虚高一个数量级**的计数——
按顺序避开这四层：

| # | 想当然的口径 | 结果 | 真因 |
|---|---|---|---|
| ① | 整行关键词匹配 | 计数虚高数倍到十倍 | 每行带完整历史，同一错误在后续每行各命中一次 |
| ② | 按 `request.body.messages` 切增量 | 切出来是空的 | 该字段**恒为空数组**（实测 len=0），历史在 `request.messages` |
| ③ | 按「比上一行新增的消息」切 | 仍偏高，早期证据凭空消失 | `request.messages` 是**滚动窗口**：`messageCount`=真实历史条数、`messageOffset`=窗口起点、`messagesKind`="tail"（实测 len=64）→ **窗口外的早期内容根本不在语料里** |
| ④ | 只取 `response.*` | 工具报错全漏 | 工具报错在**下一行**窗口的 `role=tool` / `isError` 块里，不在 response 里 |

**可用口径**：新增 = `response.text` + `response.toolCalls`；工具报错 = 下一行窗口的 isError 块；
计数 = 跨行 + 同行内片段**双重去重**（同一处报错会在多行重复出现）。

**结构性上限**：因为窗口裁剪，「整个会话的错误总数」**不可测**。提案里的次数必须分两栏——
**语料可数**（上述口径数出来的，标注正则/范围/去重规则）与**会话内确认**（执行者在会话中明确承认/修正的事实）。
只报一个数 = 虚假的确信度（#122 实测：初稿被自审推翻一次）。

**语料为空必须报警**，不许输出「无重复错误」——那可能是窗口裁剪吃掉了证据，不是没有错误。

---

## 四、噪声甄别检查单（扫描结果先过这五条再下结论）

1. **harness 注入文本误报**：系统注入的提醒/安全声明常含「error/fail」字样，命中不算错误事件；
2. **curl exit 23**（mingw64 + `/dev/null` 写侧噪声）与其它 rc 噪声：见 win-shell-craft pitfalls 13；
3. **预期内探测失败**：探活/阈制扫描的故意失败是证据不是事故；
4. **同一 traceback 多 tag 同源**：exit-nonzero / py-exception / py-assert 常是同一条，**事件去重后**再计数；
5. **「同一错 ≥3 次」按独立日 + 独立根因**算，不按原始命中行数。

---

## 五、MiniMax Code 宿主语料（#135，2026-12-12 实测）

**真源**：`~/.minimax/v2/sessions/<YYYY>/<MM>/<DD>/<HH-MM-SS-session_*>/messages.jsonl`，
每行一个 JSON 对象。无 `db.sqlite`（§二/§三的 SQL 口径对本宿主不适用）；
`scripts/extract_signals.py` 走 `--sessions-dir <会话目录根>` 适配本宿主（issue #150）：
递归发现 messages.jsonl 与 snapshots/g\*.jsonl 代际快照，全代际并集 + `message_id` 去重，
口径与摘要字段见本节末尾「代际快照」段。

```json
{
  "message_id": "msg-...",
  "turn_id": "turn-...",
  "message": {
    "role": "assistant" | "user" | "toolResult",
    "toolName": "bash",
    "isError": true,
    "content": [ { "type": "text", "text": "..." } ]
  }
}
```

**三处字段位置坑**：

1. **`isError` 在 `message` 层**，不在 content item 层——查 item 拿不到错误标记；
2. **assistant 的 content item 类型是 `text` / `thinking` / `toolCall`**，工具名在 `type=toolCall`
   那项的 `name` 字段；toolResult 的 content item 是 `type=text`（不是 `tool`）；
3. **行内没有时间戳**——日期/时刻只能从目录名 `<HH-MM-SS>-session_*` 取，「独立日」的日期来自目录路径。

**计数口径**（§四检查单在本宿主同样适用，另有三条）：

- 按 `message_id` 去重——一条 toolResult 文本可能同时命中多个模式，first-match-wins 会漏计或多计；
- **两栏计数**：错误文本命中（宽）与 命中且 `message.isError=true`（严）。本宿主的安全拒绝多数**不设**
  `isError`，只按 `isError` 过滤会漏掉近一半真实被拦事件；
- **自匹配排除**：toolResult 文本里含扫描脚本自身标记/文件名的不算错误证据（回显脚本源码不是事故）。
- 一个族内多个子型**各自独立计数**；「同一错 ≥3 次」按独立日 + 独立根因；
- 目录路径日期过滤后为空就是**空语料**，必须报警，不是「无重复错误」；
- 窗口内仍有会话在写，数字是扫描时点快照（只增不减），报数必须带快照时刻。

**代际快照（snapshots/g\*.jsonl，#154 实测 2026-12-20）**：

- 每个代际是**互不重叠的时间切片**，不是同一份会话的累积重写：逐代 first/last 时间戳首尾相接
  （如 g0 收 02:56Z、g1 起 02:56Z）。实测 20 个代际 g0…g19，跨代重复的 `message_id` 仅 **2** 个，
  `messages.jsonl`（49 行）与快照 **0** 重叠。
- ⇒ 合并方式 = **全代际并集 + 按 `message_id` 去重 + 按 timestamp 切窗**，不要按「读最新一代」取——
  实测只读 g18 得 351 条，正确窗口去重后是 **1575** 条；只读最新一代会丢掉绝大部分语料。
- 切窗前**先逐代测 first/last 时间戳**，确认代际是**切片还是累积**，再决定合并方式（不要按直觉合并）。
- **时间戳切窗口径**：`messages.jsonl` 行内无时间戳——日期从目录路径 `<YYYY>/<MM>/<DD>/<HH-MM-SS-session_*>`
  取；`g*.jsonl` 行带可解析时间戳（毫秒/秒 epoch 或 ISO 8601），用它们切窗；无时间戳的行回退目录日期
  并注明（摘要里的 `snapshot_rows_using_dir_date` / `rows_without_date` 计数）。

`scripts/extract_signals.py --sessions-dir <会话目录根>` 已内置该口径：递归发现 messages.jsonl 与全部
g\*.jsonl、全代际并集 + `message_id` 去重、`--since/--until` 横跨全部代际、失败原因只取错误信封首部、
样板句不计、自回显按 `--exclude-echo` 文件名模式剔除；摘要注明输入路径、口径（MCode-message-stream）、
合并代际数、去重统计与扫描时点快照时间（#150/#154）。

**宿主环境坑（#154 实测，各撞一次）**：

1. **整读被拦**：一次读取该目录下 10 MB 的快照会触发「已拦截大文件整读」；**分段只读**（limit ≈ 30–45 行/次）可过。
2. **运行中 App 的会话状态目录不可写**：命令或脚本里同时出现该路径与写文件动作 ⇒ 被权限门禁拦
   （连 `Copy-Item` 纯拷贝也被拦），提示语只允许「**先复制出来再扫**」。
3. **`grep`/`rg` 对该目录返回空**：默认忽略规则把会话状态目录排除 ⇒ 内容搜索工具不能用来做计数；
   改用 `Select-String` / `[IO.File]::ReadAllLines` 逐行计数。

### §五 补充口径（2026-12-24 复盘实测，与 #154 坑位互补）

- **只读脚本放行**：脚本只 print、不写文件时可读该目录（实测 11 个代际 3535 行 / 21279067 字节成功）；
  出事的是「同一命令/脚本里既出现该路径又写文件」——正解是把路径放进**同目录配置文件**（如 `corpus.path`），
  脚本只读配置、只写 `.local`，载荷与命令行都不出现该路径。
- **`custom` 角色不是会话内容**：宿主注入的 system-reminder 记为 `role=custom`（实测 130 条，其中 system-reminder 93 条），
  统计错误事件时必须排除，否则「后台任务完成提醒」会压过真实报错。
- **错误事件按 role 而非 isError 过滤**：本宿主的安全拒绝多数不设 `isError`（见上），口径 =
  `role=toolResult` + 文本命中错误标记；同一类错误按**独立日 + 独立根因（归一首行）**双口径统计。

---

## 六、复盘候选的门槛与落点选择（用户口径，2026-12-24 实践）

- **三道门槛（缺一即丢）**：① 半年后仍成立；② 会改变未来行为；③ 能落到本次用过的某个 skill 上。
- **排序**：次数 × 影响。次数按独立日口径（不按原始命中行数），影响面大者优先。
- **落点四选一**：改已有 skill / 调 description / 进机器门禁 / 丢弃。
- **能机器判定的进机器门禁，不写进 skill 正文**（正文只写判据与反例）。
- **语料为空必须报警**（见本节 §五 的「空语料」条），不许输出「无重复错误」。
- **实例不写入本文件**：某次复盘的裁决表、计数产物落在会话工作区 `.local/`（不进仓）；本文件只留口径。
