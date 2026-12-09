# 记忆库落盘布局与开关

本机实测（MiniMax Code Desktop，region: cn，2026-12-01 核实）。用于排查
「记忆没生效」「我写的条目去哪了」「哪些会话已经被自动捕获」。

## 一、存储位置

数据目录：`%USERPROFILE%\.minimax\`（运行时 `activeDataDir`）

| 路径 | 内容 |
|---|---|
| `memories/scopes/global/MEMORY.md` | **记忆索引**，按项目/全局偏好分节；运行时归并产物 |
| `memories/scopes/global/memory_summary.md` | 记忆摘要（首行 `v2`），带 `[搜:…]` 回溯锚点 |
| `memories/scopes/global/sessions/<session_id>.md` | 单会话的原始捕获，含 frontmatter 与「原始记忆」正文 |
| `memories/scopes/global/extensions/ad_hoc/notes/note-<sha>.md` | 用户显式请求写入的记忆条目 |
| `memory/user.md` | 用户档案（昵称/职业/自定义段落），由「个性化」维护 |

会话原始历史另存于 `v2/sessions/<年>/<月>/<日>/<时间戳>-session_<base64>/`，
`local_runtime_sessions.history_relative_dir` 字段指向该相对路径。

### 运行时内部状态（SQLite，只读排查用）

`v2/sqlite/runtime-state.sqlite`：

| 表 | 用途 |
|---|---|
| `local_runtime_v2_memory_session_states` | 每个会话的记忆捕获状态：`content`、`capture_contract_id`、`exclusion_reason` |
| `local_runtime_v2_memory_scopes` | 作用域与归并状态：`scope_key`、`consolidated_digest`、`governance_revision` |
| `local_runtime_v2_memory_execution_tasks` | 捕获/归并任务：`stage`（capture/consolidation）、`operation`、`status` |
| `local_runtime_v2_memory_capture_attempts` | 捕获重试记录（`attempts`、`last_reason`） |

`capture_contract_id` 形如 `capture-v3-input-v6:<sha256>` —— 捕获契约的版本哈希。
契约变了说明运行时换了提炼模板，旧条目不会自动重写。

`exclusion_reason` 非空表示该会话被排除（如无长期价值）——此时别再手工提炼它。

## 二、官方开关

设置 → 个性化 → 记忆区域：

| 选项 | 作用 |
|---|---|
| 记忆 | 允许使用已保存的记忆 |
| 主动记忆 | 允许 Agent 主动识别并保存值得长期保留的内容 |

配置落盘在 `%USERPROFILE%\.minimax\config.yaml`：

```yaml
memory:
  enabled: false        # v1 旧开关，v2 路径以 v2.enabled 为准
  v2_enabled: true
  v2:
    enabled: true
    writeEnabled: true
    recallEnabled: true
```

单次会话设置：输入框敲 `/memory`，可分别控制「使用记忆」（参考已有记忆，开始后不可改）
与「生成记忆」（让本次聊天参与以后的记忆生成）。

## 三、捕获是怎么发生的

1. 会话结束或推进时，运行时按 `capture_contract_id` 对会话生成候选条目
2. 状态写入 `local_runtime_v2_memory_session_states`（含 `content` 与 `exclusion_reason`）
3. 落盘 `memories/scopes/global/sessions/<session_id>.md`
4. `consolidation` 任务把多条会话记忆归并成 `MEMORY.md` 与 `memory_summary.md`

实测归并任务从 `stage=consolidation, operation=rebuild, source_ref=global` 开始，
终态 `published`。归并完成后 `MEMORY.md` 会重排——**直接手改 `MEMORY.md` 有被覆盖的风险**，
改动应落到来源（会话记忆文件、ad-hoc note、项目 `AGENTS.md`）。

## 四、读取与写入入口

- `memories_search` —— 按关键词搜记忆，返回路径与行号
- `memories_read` —— 按路径读记忆文件
- `memories_add_ad_hoc_note` —— **唯一的程序化写入入口**（落 `extensions/ad_hoc/notes/` 并登记进运行时数据库）
- 设置 → 个性化 → 记忆摘要 → 管理 —— 直接编辑摘要，或「在会话中创建」交给 Agent 整理

### 写入的坑（实测）

**直接往 `memories/` 目录写文件，条目永远进不了 `MEMORY.md`。**
运行时归并任务靠数据库里的登记（`local_runtime_v2_memory_session_states`）识别待归并内容，
裸文件不在登记里就被忽略。实测：脚本写入的 note 文件存在、但 `MEMORY.md` 检索不到；
同样内容经 `memories_add_ad_hoc_note` 写入后立刻出现在数据库里（`capture_contract_id=ad-hoc-note`）。

正确顺序：工具写入 → 等归并任务（`stage=consolidation`）跑完 → `MEMORY.md` 更新 → `memories_search` 命中。

### 归并有冷却期

写入后归并任务不是立刻跑。`local_runtime_v2_memory_execution_tasks` 里会出现多条
`stage=consolidation, operation=rebuild, source_ref=global` 记录，多数状态是 `cooldown`——
这是冷却窗口内的空转，不是失败。真正成功的那条状态是 `published`。

冷却期内写入的条目**能被 `memories_search` 搜到**（note 文件与 `memory_summary.md`
都会先更新），只是 `MEMORY.md` 的完整归并要等冷却结束。所以「写完搜不到就重写」是错的，
重复写会造成同义条目堆积——先查 `memories_search` 再决定要不要补写。

### 两个文件的更新时序不同

实测（2026-12-01，本机写入 7 条 ad-hoc 后）：

| 文件 | 写入后是否立即更新 | 检索入口 |
|---|---|---|
| `extensions/ad_hoc/notes/note-*.md` | 立即 | `memories_search` 命中 |
| `memory_summary.md` | 立即（6444 → 8023 字节） | `memories_search` 命中 |
| `MEMORY.md`（完整索引） | **等归并任务跑完才更新** | 冷却期内搜不到 |

所以校验要分两层：`memories_search` 命中 = 写入成功；`MEMORY.md` 命中 = 归并完成。
写完立刻用 `verify --keyword` 查 `MEMORY.md` 得到 0 命中是正常状态，不是写入失败。

实测归并冷却比预期长：写入后 20 分钟，`MEMORY.md` 的 mtime 仍停在最后一次 published 的时刻
（`local_runtime_v2_memory_scopes.last_consolidated_at_ms` = 11:19:23），
期间 `memory_summary.md` 已更新（11:28:32）、10 条归并任务全是 `cooldown`（毫秒内返回）。
**冷却期可能超过二十分钟**，不要因为 `MEMORY.md` 没更新就去重写——重复写会造成同义条目堆积。

冷却期里 `MEMORY.md` 仍保留上一次归并的完整内容（不会被清空），所以已归并的老条目照常能搜到；
搜不到只说明「这条还没归并」，不代表「写失败了」。

### 归并会改写条目正文

归并不是原样搬运：note 正文里的措辞可能被改写（实测 `note-f89be88` 的
「…技能加速配方（本机工具细节，」在 `MEMORY.md` 里变成了
「…加速配方（本机工具细节，不进仓库）」）。

后果：`verify --keyword <原文片段>` 可能假阴性。
`MEMORY.md` 的「来源: note-<id>」这行保留完整 note id，**按 note id 查才稳**——
所以 `verify` 提供 `--note-id`。

## 五、排查「记忆没生效」

| 现象 | 先查什么 |
|---|---|
| 新会话看不到旧记忆 | `config.yaml` 的 `v2.recallEnabled` 是否为 true；会话是否开了「使用记忆」 |
| 记了但搜不到 | 条目是否在 `MEMORY.md`（索引）而非只在 `sessions/` 原始文件里；跑一次 `run.py verify` |
| 写了又被覆盖 | 直接改了 `MEMORY.md`；应改来源文件或用 `memories_add_ad_hoc_note` |
| 同一会话被反复捕获 | `capture_contract_id` 是否变更（换模板会重算）；`governance_revision` 是否变化 |
| 条目一直是旧内容 | 归并任务是否卡住：查 `local_runtime_v2_memory_execution_tasks` 里 `stage=consolidation` 的 `status` 与 `reason` |
