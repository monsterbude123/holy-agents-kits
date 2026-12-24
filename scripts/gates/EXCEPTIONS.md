# 门禁例外登记

唯一登记处。任何门禁要豁免，都写在这里 —— 规则文件里不许另写「本条豁免」。

## 三种形式（互不触发）

| 形式 | 含义 | 效果 |
| --- | --- | --- |
| `gate-<编号或标识>` | **整门 SKIP** | 该门禁整体跳过、exit 0 |
| `except-<编号或标识>: <token>` | **单 token 例外** | 只有这一个路径 token 不被判死引用；该门禁其余判定照常 |
| `migrated-subtree: <路径> -> <目标>` | **子树迁移登记**（目前仅 gate-rename-sync 消费） | 该路径下的文件曾整树外迁出仓；窗口内该路径之下文件的 removed token 不再作为删除候选；旧路径残留检查不豁免 |

- **整门 SKIP**：行首是 `gate-`（`gate-1`、`gate-dead-refs` …），后面跟非数字字符或行尾。
  判据：`^gate-<编号或标识>([^0-9]|$)`。
- **单 token 例外**：行首是 `except-`，`:` 之后是**精确的 token 字符串**
  （全等匹配，不做 glob、不做前缀匹配）。用来登记「本来就不是仓内文件」的路径引用。
- **子树迁移登记**：行首是 `migrated-subtree:`，格式 `<仓根相对路径> -> <目标仓 URL 或说明>`。
  判据：真包含（`路径 + "/"` 边界，同串前缀的兄弟目录不误伤）。只影响「登记路径之下的被删
  文件」的窗口候选，不外溢到其他文件与其他窗口；登记是永久性出处记录（写明目标仓），不是
  限时豁免。不合形的行不算登记（fail-closed：宁可报红不静默放行）。推荐用法与实测出处见
  gate-rename-sync 节。
- **`gate-` 不会豁免单个 token；`except-` 也不会让整门跳过** ——
  整门 SKIP 只认 `gate-` 前缀，写 `except-` 不会被当成整门跳过（否则这道门从落地起就静默关闭了）。

## 登记

### check-dead-refs（`skills/vibe-coding-standards/templates/check-dead-refs.sh`）

# `.agents/.env` 是本机运行时凭据文件，由使用者创建、不入库 —— 它不是死引用
except-dead-refs: .agents/.env

### gate-rename-sync（`scripts/gates/rename-sync.mjs`）

# 历史合法引用面（review-reports/、CHANGELOG、.tasks/、vendor/，裁决 C1 条件 b）为
# **扫描面白名单**而非 token 豁免，内置在 rename-sync.mjs 的 EXCLUDE 正则（头注 §3）——
# except- 只认全等 token，此处不登记假 token；旧名 token 级豁免仍用 except-rename-sync: <token>。

# 子树迁移登记（2026-12-22 增，rename-sync.mjs 头注 §5）——「整子树外迁」场景专用：
# 提交把整个子树迁出仓时，removed 行里的通用代码词表（existsSync、readFile、node_modules
# 等高频词）在其余技能里正常存活，旧口径会把「词表还在别处」当成「引用没清」——实测删
# 132 文件的子树产出 3206 候选 / 258 个有命中 / 4106 处残留命中，而旧路径残留为 0
# （出处：fork-boundary-split 分支的 outfit-demo 外迁）。
# 语义：登记路径之下文件的 removed 行不再作为删除候选；旧路径（D/R）残留检查仍强制——
# 迁移必须留下指针。排除范围严格限定「登记路径之下的被删文件」，不外溢到其他文件或其他窗口。
# 推荐用法：登记条目与子树删除放同一个 commit——pre-commit 扫上一笔提交窗口、提交后/CI
# 复扫最新一笔，同 commit 使两个窗口都自洽通过（rebase 重放与合并后首个提交同理）。
# 格式：migrated-subtree: <仓根相对路径> -> <目标仓 URL 或说明>（路径不含空格；# 开头行是注记不登记）
# 示例（假设，非真实登记）：# migrated-subtree: <仓内路径> -> https://github.com/<org>/<repo>

# 2026-12-22 fork 边界收口配套（issues #155–#158，分支 fork-boundary-split）：b50d050 从
# fy-newapi-cli 正文与 references 移除 fork 私有段落（outfit-demo 相关命令面、fork 仓路径）
# 时，被删行里出现的网关 API 字段名 / OAuth 配置键 / 环境变量名构成「只减不增」候选。
# 它们的残留在 fy-new-api-app-framework 的契约文档（api-contract / billing /
# admin-dashboard / supabase / local-acceptance / playbook）与 scripts/bootstrap.* 里
# 均为独立在用语汇——不是对已删内容的引用，删除即破坏框架文档与脚本本身。
# 按 a94e000（except-rename-sync: CRITERIA）先例逐 token 登记（门禁阻断文案给出的出路）。
except-rename-sync: ai_model_whitelist
except-rename-sync: app_admins
except-rename-sync: app_quota
except-rename-sync: app_used_quota
except-rename-sync: price_amount
except-rename-sync: quota_amount
except-rename-sync: trade_no
except-rename-sync: redirect_uri
except-rename-sync: redirect_uris
except-rename-sync: public_client
except-rename-sync: NEXT_PUBLIC_GATEWAY_BASE_URL
except-rename-sync: supabase_project_ref
# usage_error：fy-newapi-cli 自身的退出码分类（exit 3），commands.md「token create flags」
# 节是活文档；b50d050 删除的是同文件的重复段落行，非引用已删内容（同批误报，逐 token 登记）。
except-rename-sync: usage_error
# 子树迁移登记（按 #173 推荐用法——登记条目与子树删除同 commit）：outfit-demo 参考实现
# 子树（133 文件）外迁至本仓 git 历史档案；档案 commit 与恢复命令见
# skills/fy-new-api-app-framework/references/web/outfit-demo/README.md 指针；不建 tag、不建新 ref。
migrated-subtree: skills/fy-new-api-app-framework/references/web/outfit-demo -> 外迁至本仓 git 历史档案
# client_id / NEXT_PUBLIC_GATEWAY_：migrated-subtree 排除只覆盖登记路径之下的文件；本迁移
# 提交改写的非子树文档（路由表行、.env 设置行的 NEXT_PUBLIC_GATEWAY_* 通配写法）removed 行
# 仍带出这两个词表碰撞。残留在 bootstrap.sh / bootstrap.ps1 / admin-dashboard / identity 与
# 本文件登记行——均为独立在用语汇或登记行自身，非对已删内容的引用；逐 token 登记（门禁出路）。
except-rename-sync: client_id
except-rename-sync: NEXT_PUBLIC_GATEWAY_

# pyramid-orchestration M-7 双源收敛（2026-12-22，窗口 9fa5573..b5ee495 误报裁决）：
# task_append / session_send 是宿主工具名，规则本体从 SKILL.md 收敛到
# references/role-reuse.md 唯一落点后，role-reuse.md §5/§7 的 4 处命中是**现行机制
# 说明**而非改名旧名残留。按本文件协议登记单 token 豁免（全等匹配，不扩大扫描面）。
except-rename-sync: task_append
except-rename-sync: session_send

# 2026-12-22 issue #151 配套改名豁免：jev-usage 批量核验驱动的旧常量 CRITERIA 在内核同构
# 重构中拆分为 RELATION_CRITERIA / SUBJECT_CRITERIA（jev-usage 内裸 token 零残留，改名完整）。
# rename-sync 残留扫描为子串匹配，新常量自身与 jev-bench.py 既有的 REL_CRITERIA（独立标识符，
# 非本次改名产物、票面范围外）全部构成误报——按门禁阻断文案给出的协议登记 token 豁免。
except-rename-sync: CRITERIA

# session_：会话命名的通用前缀（目录模式 `<HH-MM-SS-session_*>`、`session_id` / `session_expired` 等）。
# 2026-12-24：改写 session-distiller 的语料口径文档时删掉了含 `<会话>-session_*` 的路径示例行，
# 该 token 在其余技能与仓库内备份目录里是独立在用的词，不是对已删内容的引用（同 CRITERIA 先例）。
except-rename-sync: session_

# message_id：会话库 schema 字段名（`part(id, message_id, session_id, …)`），kit 内 ZCode 口径段、
# jev-local-stack 等技能与仓库内备份目录里都是独立在用的字段名，不是对已删内容的引用。
except-rename-sync: message_id

### 机器路径族的豁免走行内标记（不登记在本文件）

`check-doc-hygiene.sh`（human-docs）与 `validate_skill.py` 的 forbid_windows_paths 共用
**行内豁免标记** `<!-- doc-hygiene:allow -->`：打在命中行行尾，该行整行豁免——
教学示例、「字面量即证据」的行专用。与上面两种形式互不通用：机器路径族的豁免随行走
（行号登记会随编辑漂移，标记不会），死引用族的豁免登记在本文件。
