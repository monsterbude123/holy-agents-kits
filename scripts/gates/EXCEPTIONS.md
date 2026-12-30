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

## 本表的写法约定（gate-exceptions-fresh 判据）

每条登记的**正上方必须紧邻一段注释**（连续的 `#` 行），含三段，缺一段即报红：

- `登记原因：` —— 为什么登记（含历史出处：commit / issue 号）。
- `命中情况：命中文件 N / 命中处数 M；性质 A|B|C：…` —— 实测命中口径与命中处的性质。
- `出处：<file>:<line>`（可列多处）—— 命中的代表性位置。

命中处的**性质**三分类（判的是命中处的语义，不是 token 长得像什么）：

- **A 引用已删内容** —— 命中处是对已删/已改名内容的引用；豁免在掩盖真·死引用。
  ⇒ 清掉该引用后**删掉这条登记**（登记随即 0 命中）。
- **B 独立在用的词** —— 命中处是该 token 自身在用的词汇（网关 API 字段名、OAuth 配置键、
  环境变量名、宿主工具名、schema 字段名、通用前缀）；删了会破坏内容，豁免承重
  ⇒ **登记该留**。
- **C 混合** —— 同一 token 同时有 A 与 B 命中 ⇒ 人工拆分后再定（本表不得留 C）。

匹配口径与各自消费方一致，不自造匹配方式：

| 形式 | 消费方 | 匹配口径 | 扫描面 |
| --- | --- | --- | --- |
| `except-rename-sync: <token>` | `scripts/gates/rename-sync.mjs` | **子串**匹配（`text.indexOf`） | 仓内已入库文件（`git ls-files`），排除 `node_modules` `.git` `.tasks` `.zwork` `.zcode` `.v2c` `dist` `vendor` `review-reports` 与 `CHANGELOG*` `package-lock.json` |
| `except-dead-refs: <token>` | `skills/vibe-coding-standards/templates/check-dead-refs.sh` | **token 全等** | `scripts/gates/standards.json` 的 `dead_refs.link_globs` / `tick_globs` 样本集 |
| `migrated-subtree: <路径> -> <目标>` | `scripts/gates/rename-sync.mjs` | **真包含**（`路径 + "/"`） | 仓内已入库文件（`git ls-files`） |

失效与漂移的判定（机器可判定，`node scripts/gates/exceptions-fresh.mjs`）：

- **0 命中 ⇒ 登记失效**（豁免再也压不住任何残留）⇒ 删该行；历史出处留在 git 历史里，
  本表不留失效条目的档。
- **登记声称的命中数 > 实测 ⇒ 报红**（登记滞后于实况，声称数是硬上限）；实测 > 登记声称
  ⇒ 只打印提示、不报红（无关改动不该让每条登记都红）。
- 本表**自身不计命中**（登记行必然含 token，计进去则「是否失效」恒为假）。
- 迁移登记的成立前提 = 迁移内容确实已不在仓内 **且** 迁移留下了指针文件（迁移必须留指针）。

## 登记

### check-dead-refs（`skills/vibe-coding-standards/templates/check-dead-refs.sh`）

# 登记原因：`.agents/.env` 是本机运行时凭据文件，由使用者创建、不入库 —— 它不是死引用。
# AGENTS.md 的规则正文两处提到它；若不登记，check-dead-refs.sh 会把它判成死引用
# （实测：在临时仓里去掉本行 → 该脚本报 `死引用 AGENTS.md:5` 与 `死引用 AGENTS.md:6`；
#  加回本行 → 这两条消失，豁免承重成立）。
# 命中情况：命中文件 1 / 命中处数 2；性质 B：AGENTS.md 两处引用的是「本机生成、不入库的凭据路径」，
# 属外来约定，不是对已删内容的引用 —— 豁免承重，登记该留。
# 出处：AGENTS.md:5、AGENTS.md:6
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

# 2026-12-22 fork 边界收口配套（issues #155–#158，分支 fork-boundary-split，登记 commit 62b4231）：
# b50d050 从 fy-newapi-cli 正文与 references 移除 fork 私有段落（outfit-demo 相关命令面、
# fork 仓路径）时，被删行里出现的网关 API 字段名 / OAuth 配置键 / 环境变量名构成「只减不增」
# 候选。它们的残留在 fy-new-api-app-framework 的契约文档（api-contract / billing /
# admin-dashboard / supabase / local-acceptance / playbook）与 scripts/bootstrap.* 里
# 均为独立在用语汇——不是对已删内容的引用，删除即破坏框架文档与脚本本身。
# 按 a94e000（except-rename-sync: CRITERIA）先例逐 token 登记（门禁阻断文案给出的出路）。
# 下面 13 条的共同出处即本段；逐条的登记原因、实测命中与代表性出处见各条。

# 登记原因：网关 API 字段名（App 级模型白名单），b50d050 被删行带出的「只减不增」候选；
# 残留处是在独立讲这个字段的活文档（配置示例 + SKILL.md 字段说明），删掉即破坏文档。
# 命中情况：命中文件 2 / 命中处数 2；性质 B：playbook 的赋值示例与 SKILL.md 的字段说明独立在用。
# 出处：skills/fy-new-api-app-framework/references/playbook.md:185、skills/fy-new-api-app-framework/SKILL.md:154
except-rename-sync: ai_model_whitelist

# 登记原因：网关 API 的表名（App 管理员表），b50d050 被删行带出的「只减不增」候选；
# 残留在框架文档与 bootstrap 脚本里是在讲这张表的建法与用法，不是对已删内容的引用。
# 命中情况：命中文件 8 / 命中处数 18；性质 B：契约文档 + bootstrap 脚本独立在用这张表名。
# 出处：skills/fy-new-api-app-framework/references/standards/admin-dashboard.md:69、skills/fy-new-api-app-framework/references/standards/admin-dashboard.md:98、skills/fy-new-api-app-framework/scripts/bootstrap.ps1:270
except-rename-sync: app_admins

# 登记原因：网关 API 字段名（App 额度池），b50d050 被删行带出的「只减不增」候选；
# 残留在额度口径文档里是在讲「额度记在 App 池上」这件事，删掉即破坏契约文档。
# 命中情况：命中文件 6 / 命中处数 26；性质 B：billing.md 的额度口径表与 api-contract 的字段表独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/billing.md:14、skills/fy-new-api-app-framework/references/standards/api-contract.md:244
except-rename-sync: app_quota

# 登记原因：网关 API 字段名（App 已用额度），b50d050 被删行带出的「只减不增」候选；
# 残留在计费口径文档里是在讲「按 App 池扣额」，删掉即破坏计费口径。
# 命中情况：命中文件 4 / 命中处数 9；性质 B：billing.md 的 scope 表与 api-contract 的字段表独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/billing.md:32、skills/fy-new-api-app-framework/references/standards/api-contract.md:244
except-rename-sync: app_used_quota

# 登记原因：网关 API 字段名（商品价格额），b50d050 被删行带出的「只减不增」候选；
# 残留在商品/计费文档里是在讲商品响应体结构，删掉即破坏契约文档。
# 命中情况：命中文件 4 / 命中处数 6；性质 B：billing.md 的商品字段表与 api-contract 的响应体表独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/billing.md:247、skills/fy-new-api-app-framework/references/standards/api-contract.md:247
except-rename-sync: price_amount

# 登记原因：网关 API 字段名（额度额），b50d050 被删行带出的「只减不增」候选；
# 残留在商品/计费文档里是与 price_amount 同行的额度字段，删掉即破坏契约文档。
# 命中情况：命中文件 4 / 命中处数 9；性质 B：billing.md 的商品字段表与 api-contract 的响应体表独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/billing.md:247、skills/fy-new-api-app-framework/references/standards/api-contract.md:247
except-rename-sync: quota_amount

# 登记原因：网关 API 字段名（订单号），b50d050 被删行带出的「只减不增」候选；
# 残留在订单/充值文档里是在讲订单号字段与轮询口径，删掉即破坏契约文档。
# 命中情况：命中文件 2 / 命中处数 6；性质 B：billing.md 的充值/订单口径与 api-contract 的订单接口表独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/billing.md:226、skills/fy-new-api-app-framework/references/standards/api-contract.md:272
except-rename-sync: trade_no

# 登记原因：OAuth 配置键（单个回调地址），b50d050 被删行带出的「只减不增」候选；
# 残留在身份/验收文档里是在讲回调地址登记与校验口径，删掉即破坏文档。
# 命中情况：命中文件 5 / 命中处数 17；性质 B：identity.md 的 OAuth 应用配置样例独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/identity.md:41、skills/fy-new-api-app-framework/references/standards/local-acceptance.md:40
except-rename-sync: redirect_uri

# 登记原因：OAuth 配置键（回调地址数组），b50d050 被删行带出的「只减不增」候选；
# 残留在身份/验收文档里是在讲「追加而不是覆盖」的注册方式，删掉即破坏文档。
# 命中情况：命中文件 2 / 命中处数 9；性质 B：identity.md 的 OAuth 应用配置样例独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/identity.md:41、skills/fy-new-api-app-framework/references/standards/local-acceptance.md:40
except-rename-sync: redirect_uris

# 登记原因：OAuth 配置键（public client 标记），b50d050 被删行带出的「只减不增」候选；
# 残留在身份文档与 bootstrap 脚本里是在讲「网关 OAuth 应用必须是 public client」，删掉即破坏脚本。
# 命中情况：命中文件 5 / 命中处数 10；性质 B：identity.md 的配置样例与 bootstrap 脚本的选应用条件独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/identity.md:44、skills/fy-new-api-app-framework/scripts/bootstrap.sh:128
except-rename-sync: public_client

# 登记原因：环境变量名（浏览器可见的网关地址），b50d050 被删行带出的「只减不增」候选；
# 残留在 identity 文档与 bootstrap 脚本里是在讲「public 模式下用 NEXT_PUBLIC_ 前缀」，删掉即破坏脚本。
# 命中情况：命中文件 4 / 命中处数 7；性质 B：bootstrap 脚本的 .env 写入与 identity.md 的取址示例独立在用。
# 出处：skills/fy-new-api-app-framework/scripts/bootstrap.ps1:92、skills/fy-new-api-app-framework/references/standards/identity.md:286
except-rename-sync: NEXT_PUBLIC_GATEWAY_BASE_URL

# 登记原因：OAuth 字段名（Supabase 项目引用），b50d050 被删行带出的「只减不增」候选；
# 残留在身份文档与 bootstrap 脚本里是在讲「按 project_ref 复用 public client」，删掉即破坏脚本。
# 命中情况：命中文件 3 / 命中处数 20；性质 B：bootstrap 脚本的候选筛选与 identity.md 的复用口径独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/identity.md:57、skills/fy-new-api-app-framework/scripts/bootstrap.sh:138
except-rename-sync: supabase_project_ref

# 登记原因：fy-newapi-cli 自身的退出码分类（exit 3），b50d050 删除的是同文件的重复段落行，
# 非引用已删内容（同批误报，逐 token 登记）。
# 命中情况：命中文件 1 / 命中处数 1；性质 B：commands.md 的「token create flags」节是活文档，在独立讲退出码分类。
# 出处：skills/fy-newapi-cli/references/commands.md:36
except-rename-sync: usage_error

# 登记原因：migrated-subtree 的排除只覆盖登记路径之下的文件；本迁移提交改写的非子树文档
# （路由表行、.env 设置行的 NEXT_PUBLIC_GATEWAY_* 通配写法）removed 行仍带出这两个词表碰撞。
# 残留在 bootstrap.sh / bootstrap.ps1 / admin-dashboard / identity 与本文件登记行——均为独立在用
# 词汇或登记行自身，非对已删内容的引用；逐 token 登记（门禁出路）。
# 命中情况：命中文件 10 / 命中处数 107；性质 B：OAuth client_id 是网关与 Supabase 的现行字段名，文档与脚本独立在用。
# 出处：skills/fy-new-api-app-framework/references/standards/identity.md:24、skills/fy-new-api-app-framework/references/standards/supabase.md:40、skills/fy-new-api-app-framework/scripts/bootstrap.sh:50
except-rename-sync: client_id

# 登记原因：同 client_id 条——migrated-subtree 的排除只覆盖登记路径之下的文件，非子树文档
# 的 removed 行仍带出 NEXT_PUBLIC_GATEWAY_* 的通配写法碰撞。
# 命中情况：命中文件 4 / 命中处数 16；性质 B：public 前缀的三个变体（BASE_URL / CLIENT_ID / _）在脚本与文档里独立在用。
# 出处：skills/fy-new-api-app-framework/scripts/bootstrap.ps1:90、skills/fy-new-api-app-framework/scripts/bootstrap.sh:165、skills/fy-new-api-app-framework/references/standards/identity.md:286
except-rename-sync: NEXT_PUBLIC_GATEWAY_

# 登记原因：子树迁移登记（按 #173 推荐用法——登记条目与子树删除同 commit）：outfit-demo 参考实现
# 子树（133 文件）外迁至本仓 git 历史档案；档案 commit 与恢复命令见
# skills/fy-new-api-app-framework/references/web/outfit-demo/README.md 指针；不建 tag、不建新 ref。
# 命中情况：指针文件 1 / 迁移内容文件 0；性质 B：指针文件是迁移的活记录（迁移必须留指针），
# 迁移内容确实已不在仓内——不是残留引用，登记该留。
# 出处：skills/fy-new-api-app-framework/references/web/outfit-demo/README.md:6
migrated-subtree: skills/fy-new-api-app-framework/references/web/outfit-demo -> 外迁至本仓 git 历史档案

# pyramid-orchestration M-7 双源收敛（2026-12-22，窗口 9fa5573..b5ee495 误报裁决）：
# task_append / session_send 是宿主工具名，规则本体从 SKILL.md 收敛到
# references/role-reuse.md 唯一落点后，role-reuse.md §5/§7 的 4 处命中是**现行机制
# 说明**而非改名旧名残留。按本文件协议登记单 token 豁免（全等匹配，不扩大扫描面）。
# 登记原因：宿主工具名（往既有子代理会话追加内容），M-7 双源收敛后 role-reuse.md 的
# 机制说明在独立讲这个工具，不是改名旧名残留。
# 命中情况：命中文件 1 / 命中处数 2；性质 B：role-reuse.md 的「续用已有子代理会话」机制表独立在用。
# 出处：skills/pyramid-orchestration/references/role-reuse.md:85
except-rename-sync: task_append

# 登记原因：宿主工具名（跨会话投递），M-7 双源收敛后 role-reuse.md 的机制说明在独立讲这个工具，
# 不是改名旧名残留。
# 命中情况：命中文件 1 / 命中处数 2；性质 B：role-reuse.md 的「跨会话投递」机制表独立在用。
# 出处：skills/pyramid-orchestration/references/role-reuse.md:86
except-rename-sync: session_send

# 2026-12-22 issue #151 配套改名豁免：jev-usage 批量核验驱动的旧常量 CRITERIA 在内核同构
# 重构中拆分为 RELATION_CRITERIA / SUBJECT_CRITERIA（jev-usage 内裸 token 零残留，改名完整）。
# rename-sync 残留扫描为子串匹配，新常量自身与 jev-bench.py 既有的 REL_CRITERIA（独立标识符，
# 非本次改名产物、票面范围外）全部构成误报——按门禁阻断文案给出的协议登记 token 豁免。
# 登记原因：旧常量 CRITERIA 已拆成 RELATION_CRITERIA / SUBJECT_CRITERIA（改名完整、裸 token 零残留），
# 残留扫描是子串匹配 ⇒ 新常量自身与 jev-bench.py 既有的 REL_CRITERIA 全部误报。
# 命中情况：命中文件 3 / 命中处数 10；性质 B：三处命中都是 *_CRITERIA 常量名的独立在用。
# 出处：skills/jev-usage/scripts/jev-verify-batch.mjs:31、skills/jev-local-stack/scripts/jev-bench.py:460
except-rename-sync: CRITERIA

# session_：会话命名的通用前缀（目录模式 `<HH-MM-SS-session_*>`、`session_id` / `session_expired` 等）。
# 2026-12-24：改写 session-distiller 的语料口径文档时删掉了含 `<会话>-session_*` 的路径示例行，
# 该 token 在其余技能与仓库内备份目录里是独立在用的词，不是对已删内容的引用（同 CRITERIA 先例）。
# 登记原因：会话命名的通用前缀（2026-12-24 改写 session-distiller 语料口径文档时删掉了含
# `<会话>-session_*` 的路径示例行 ⇒ 剩余命中都是别处的独立在用）。
# 命中情况：命中文件 17 / 命中处数 316；性质 B：session_id / session_* 路径模式在 session-distiller、
# session-memory-backfill、pyramid-orchestration 与框架文档里各自独立在用。
# 出处：skills/session-distiller/references/corpus-locating.md:28、skills/session-memory-backfill/references/storage-layout.md:14
except-rename-sync: session_

# message_id：会话库 schema 字段名（`part(id, message_id, session_id, …)`），kit 内 ZCode 口径段、
# jev-local-stack 等技能与仓库内备份目录里都是独立在用的字段名，不是对已删内容的引用。
# 登记原因：会话库 schema 字段名（`part(id, message_id, session_id, …)`），独立在用的字段名，
# 不是对已删内容的引用。
# 命中情况：命中文件 3 / 命中处数 35；性质 B：corpus-locating.md 的 schema 样例与 extract_signals.py 的建表语句独立在用。
# 出处：skills/session-distiller/references/corpus-locating.md:29、skills/session-distiller/scripts/extract_signals.py:404
except-rename-sync: message_id

# parent_id：宿主会话库 schema 列名（`session.parent_id` / `session_v2.parent_id`），
# session-distiller 的语料定位与召回机制正文/脚本里在讲「按父子链接找子代理」这条现成路径时
# 独立在用，不是被改掉内容的残留。
# 登记原因：3c90506 窗口删掉了含 `session.parent_id` 的一行文档 ⇒ 残留扫描把该 token 提成删除候选；
# 残留扫描是子串匹配 ⇒ 现网在用的新写法（同一个真实列名）也被算成旧名残留（假红），
# 该次提交被迫 --no-verify 绕过。按门禁协议登记 token 豁免（性质 B：独立在用的 schema 字段名）。
# 命中情况：命中文件 4 / 命中处数 8；性质 B：corpus-locating.md、subagent-recall.md、host_corpus.py
# 与 subagent-recall.test.mjs 四处各自独立在用宿主会话库的真实列名 parent_id。
# 出处：skills/session-distiller/references/corpus-locating.md:33、skills/session-distiller/references/subagent-recall.md:40、skills/session-distiller/references/subagent-recall.md:44、skills/session-distiller/scripts/host_corpus.py:21、skills/session-distiller/scripts/host_corpus.py:22、skills/session-distiller/scripts/host_corpus.py:297、skills/session-distiller/scripts/test/subagent-recall.test.mjs:116
except-rename-sync: parent_id

### 机器路径族的豁免走行内标记（不登记在本文件）

`check-doc-hygiene.sh`（human-docs）与 `validate_skill.py` 的 forbid_windows_paths 共用
**行内豁免标记** `<!-- doc-hygiene:allow -->`：打在命中行行尾，该行整行豁免——
教学示例、「字面量即证据」的行专用。与上面两种形式互不通用：机器路径族的豁免随行走
（行号登记会随编辑漂移，标记不会），死引用族的豁免登记在本文件。
