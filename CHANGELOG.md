# Changelog

## 0.31.0

> 新增 Kits 自有 Runtime Experience 事件捕获能力，并收紧安装状态一致性、导入期环境隔离与仓库门禁。

### 变更

- **skills/runtime-experience**：建立事件与项目身份契约、项目本地事件捕获、来源记录和独立验证；默认关闭，由调用方显式启用。
- **bin/cli.js**：补强安装状态错误处理、跨包状态拒覆写和临时状态清理，保持安装失败可见。
- **scripts/gates**：Harness 接入 Runtime Experience 可选检查器，并强化 Python 输出编码、导入环境隔离与门禁同步检查。
- **skills/session-distiller**：收紧回报和语料定位判据，补充防止假红、假绿的回归用例。
- **skills/kb-rag / kb-mcp / kb-distill**：移出导入期环境加载，修正 RAG 批量写入并补充隔离测试。
- **skills/jenkins-cli / win-shell-craft**：补充时间戳判据、Docker 命令拦截与引用插值安全规则。

本文件是本仓库的**首版**发布说明 —— 只从 0.8.0 起记。

> ⚠️ **口径**：0.8.0 是 npm 上的第一个带本文件的版本。**已装 0.7.0 的用户看不到本期之前的增量**（0.7.0 及更早没有本文件）—— 这里不假装有历史，往后每版往下追加。

## 0.30.7

> **子代理工作经验从「默认丢掉」变成「机器可对账」** —— 本版把子 agent 的过程从只存在于
> 上下文里，改成有台账、有回报契约、有对账判据的资产；同时落地装机副本的版本标记与
> 自动更新通道，并把例外门禁的结论从「随机器而变」改成「随仓库而变」。

### 变更

- **skills/session-distiller（子代理经验召回机制，PR #186）**：派工即记账（`.local/subagent-ledger/*.jsonl`
  的 last-wins 台账）+ 7 段回报契约（任务与判据 / 交付物清单 / 证据 / 偏离与未决项 / 踩坑账 /
  经验候选 / 成本账；第 3 段「证据」与第 5 段「踩坑账」非空、第 5 段逐条含
  「当时以为 / 实际是 / 教训是」三要素、第 1 段逐字复述台账里的 `done_means`）+ 三数对账
  （`check_recall.py`：成熟派发数 = 回报数 = 成熟落库数，dispatch_id 去重计）。判据实现落在
  `skills/session-distiller/scripts/check_recall.py`，正文口径落在
  `skills/session-distiller/references/subagent-recall.md`；新增 `host_corpus.py`
  （语料真源只读探测）与 `extract_signals.py` 自检，`npm test` 链新增这两条 python self-test。
  - **为什么需要它**：蒸馏的原料是整轮工作（主 agent 的过程 + 每个子 agent 的过程），而子 agent
    的过程默认被丢掉——**漏蒸没有任何机制会暴露**。台账之外另取一路独立输入（编排器的派发集合）
    做双向差集：两侧任一有缺口即非零退出并点名。
  - **对账域 = 成熟行**（`status=done` ∪ 已有可读回报）：在跑的派工（`dispatched`/`linked` 且尚无
    回报）归「尚未回报」（`not_yet_reported`）——可见、不判红、不进三数。判「漏蒸」只看成熟行，
    否则会把「worker 还在跑」误报成「回报丢了」。
  - **pending 窗口显式化**：默认 1440 分钟，docstring / 正文 / J15 三处同值，并有窗口两侧边界用例
    （1439 分钟绿 / 1441 分钟红）与代码常量↔正文数字的对账哨兵。
  - **可见面口径**：`matured_dispatched`（对账域里的派工数）= `reported` = `distilled`；
    `dispatched` 是台账行总数（**含**在跑行），它与 `reported` 不相等是正常的，差值即
    `not_yet_reported` 的个数——不许拿 `dispatched` 当对账用的派发数。
- **bin/cli.js + .agents/skills/kit-release（PR #179，issue #178）**：装机副本版本标记
  （`<安装目录>/.kits-state.json`）+ `check-update`（只读，退出码 `0`/`10`/`2`）+ `update`
  （覆盖更新，退出码 `0`/`1`/`2`）+ `check-update --notify-cmd` 通知钩子。
  - **状态不许说谎**：部分失败时**不推进**状态里的版本号（坏掉的技能必须能被每日闭环重试）；
    技能集合取「旧集合 ∪ 本次意图集合」并集，不按磁盘实况重算。`skipped=`（没覆盖）与
    `failed=`（复制失败）分开记，但两者同样意味着「没装到本版本」。
  - **退出码契约冻结**（issue #178）：`check-update ∈ {0,10,2}`、`update ∈ {0,1,2}`；`10` 的含义
    不扩。
- **scripts/gates（PR #182 + #187）**：EXCEPTIONS.md 逐条重写（登记原因 / 命中情况 / 出处三段 +
  匹配口径说明）+ 新增「登记↔实况」机器门禁 `exceptions-fresh`（harness-check 第六个检查器）；
  例外必要性探针改按**仓内已入库**内容判定——原先按本机磁盘判定 ⇒ 同一个 commit 在有/无本机
  凭据文件的机器上结论相反（假红）⇒ 门禁结论不再随机器漂移。
- **skills/kit-release**：冷上下文审查判据写成机器可判的形式（≥10 文件或跨 ≥3 技能即开独立上下文
  审查，**只给材料不给自审结论**）；第 8 步装机核对的权威口径（逐文件 `sha256` 比对、npm 发包剥离
  还原件属已知例外、禁从工作树复制）。

### 已验

- kits `npm test` 全量绿：node 537 通过 / 0 失败 · pytest 141 通过 · `check:pack` 1050 文件干净 ·
  `npm run check` exit 0
- **失败集合与基线逐条比对、不新增失败**：基线（0.30.6 树）唯一非零来源是 run-tests 的 node 批次
  环境型超时（判 exit 2）；本轮同形态超时经「饱和自动复跑」自愈 ⇒ 退出码 0，比基线少一项。
  比对留痕见 `.local/release-evidence/0.30.7-npm-test-baseline-compare.md`
- `check_recall.py` / `host_corpus.py` / `extract_signals.py` 三条自检 EXIT=0；
  `check-skill.mjs` 通过；`check-skill-graph.mjs` 硬依赖无环

### 已知残留

- `package-lock.json` 长期漂移（lock 停在 0.13.3、`package.json` 已是 0.30.7）——按冻结口径本版
  只登记不改。

## 0.30.6

> **收口两轮外部波次 + 环境型失败沉淀** —— 4 个外部 PR（#171–#174）审查合并（quotePath 缺陷修复 +
> EXCEPTIONS.md 两次并集解冲突），6 个开放 issue 全清（#158/#166/#167/#168/#169/#170），
> 开放 issue 与 PR 双清零。

### 变更

> **github-kownledge-helper 安装副本漂移回流** —— self-improvement 流程多日把沉淀直写安装副本
> （`~/.agents/skills/github-kownledge-helper`），从未进仓；`install --force` 一次即全丢。
> 按维护纪律（worktree + PR）把全部内容回流母本，并新增演进红线「禁止直写安装副本」。

随本版一并入库的 ghk 漂移回流细则（原 Unreleased，未随 0.30.5 发布）：
- **`skills/github-kownledge-helper`**：安装副本沉淀回流 ——
- **references/evolution.md**：§3 升级红线新增「禁止直写安装副本，沉淀必须经 worktree + PR 回流」；

- **skills/gate-craft**：references/casebook.md +案例 16「单跑绿批跑红」的环境型假红——泄入向量
  （继承 env / 真机配置路径 / 导入期定值常量）+ 结构性隔离修法（conftest 导入期覆盖 + autouse
  统一改路径常量，不逐用例补 fixture）+ 毒配置真实在场验证法（#166/#168 双案例）
- **skills/win-shell-craft**：references/pitfalls.md +坑 31——补丁工具对 TEMP 路径半应用
  （报错但 hunk 已落盘；TEMP 改代码走 PowerShell 行定位手术 + .NET API 绝对路径 + 每步语法验证）
- **skills/skill-creator-v2**：validate_skill.py 入口 reconfigure(utf-8) 修 cp1252 控制台崩溃（#169）
- **skills/jev-local-stack**：SKILL.md 240→101 行，细节外迁新 references/usage-playbook.md（#167）
- **skills/kb-flow**：config --json 用例补 KB_EMBEDDING_MODEL 隔离（#168）
- **skills/website-helper-skill**：tests/ 增 conftest.py 结构性隔离（#166）
- **scripts/run-tests.mjs**：批次看门狗改 PER+90s 启动余量（#170）
- **scripts/gates/rename-sync.mjs**（随 PR #173/#174）：migrated-subtree 子树迁移登记 +
  core.quotepath=false 修复；EXCEPTIONS.md 新增第三种登记形式
- **skills/pyramid-orchestration**（随 PR #171）：升格进仓 + Wave-0 审计 17 项落地 + regression-diff.sh
- **skills/fy-new-api-app-framework / fy-newapi-cli**（随 PR #174）：fork 边界拆分（outfit-demo
  档案化 + SSOT 口径 + 漂移协调清单）
- **skills/jev-usage / baidu-netdisk-mcp / git-conflict-craft / human-docs / everything-filesys-index /
  session-distiller / doc-map-manager / github-issue-loop**（随 PR #172）：金字塔波次 14 票落地
## 0.30.5

> 冷审发现清零 + github-issue-loop 退出码修复（内容取自发版提交 d8fce5a 的发版清单，
> 该版发版时漏写本段，随 0.30.6 补记）。

### 变更

- **skills/session-distiller**：§8.2a 候选入选硬判据 + 空候选静默（issue #145）
- **skills/gate-craft**：校准方法论四铁律——文案自足 / 出路实跑下一跳 / 连拦收敛+阈值会话归属 / 遥测分诊（issues #141–#144）
- **skills/idea-backend**：模板版本钉死改语义钉 + 脚手架写实机版本（issue #138）
- **scripts/run-tests.mjs**：retry 负载自适应修复（quickTimeoutMs 按实测 spawn 时间自适应）
- **skills/github-issue-loop**：退出码修复
## 0.30.4

> **判断栈补上浏览器侧的「取样 + 判定」** —— 社区方案的长处收进我们自己维护的
> `@monsterbude/jev-mcp`：不装外部 MCP server、不引浏览器驱动、不绕宿主鉴权。

### 变更

- **`skills/jev-usage/` 入仓**（此前是本机手工装的副本，无母本、无版本、无校验）：调用规约正文
  + 两篇 references（批量核验 / 浏览器咬合时序）+ 批量核验驱动 + 自检；README 技能数 37 → 38
- **`skills/jev-local-stack`**：`references/operations.md` §2 工具目录表加两行
  （`jev_browse` 取样+判定、`jev_browse_batch` 多页并行聚合）；SKILL.md 里写死的工具个数与
  过期 tag 改为不写死
- 随包发布的安装口径统一到自有包名（`@monsterbude/jev-mcp`），见 jev-mcp 仓 `1165192`

### 已验

- kits `npm test` 全量绿：node 44 文件 391 通过 · pytest 12 文件 130 通过 · `check:pack` 1159 文件干净
- `check-skill.mjs jev-usage` / `jev-local-stack` 通过；`check-skill-graph.mjs` 硬依赖无环；
  `check-readme-sync.mjs` 38 技能 × 6 面全对账
- 入仓内容已逐行 + staged diff 双扫：本机路径 / 用户名 / 私 token / 内网 URL / 私有指标 0 命中

## 0.30.3

> **机器上只留我们自己的包** —— 上游 `@jkudish/jev-mcp` 已卸载（20M），全局只剩
> `@monsterbude/jev-mcp`。安装提示与文档随之改口径，别再让别的 agent 去找上游包。

### 变更

- **卸载上游全局包 `@jkudish/jev-mcp`**：内核与上游逐字相同，行为差异全在 shim，故不影响本栈；
  卸载时 npm 会把**同名全局 bin 链接**一并带走（两个包都声明 `bin: jev-mcp`），重新装自有包即恢复。
- **launcher 的「找不到内核」提示改指自有包** `@monsterbude/jev-mcp`（原来指上游）
- **README / SKILL.md 安装口径改写**：本包提供该 bin；机器上若有别的包提供同名命令会被 EEXIST 拒掉
  （先卸那个包或加 `--force`）；**npm 上裸名 `jev-mcp` 是别人的包**——要用就写全作用域名
  （`npx @monsterbude/jev-mcp`），别让 npx 解析裸名
- **契约溯源注释保留**（`@jkudish/jev-mcp/dist/provider.js` + server.js 校验器）：那是 MIT 归属，不是可卸依赖

### 已验

- 卸载后：全局只剩 `@monsterbude/jev-mcp`；`which jev-mcp` 指向自有包；`--print-entry` → exists=true /
  source=global-own / shim=running；生产门禁 6 项全绿；真调工具 action=block（裁判 jev-latest）

## 0.30.1

> **取消「本机私有附录」机制** —— 那是本技能自己发明的一套，仓库的成法是「**去本机化进母本**」：
> 本机的路径 / 用户名 / 数据不写进仓，可迁移的机制与判据写进 `references/` 随技能分发，
> **安装目录与发布包逐文件一致**。本版把私有附录里仍缺的经验去本机化折进母本，并把该机制本身退役。

### 变更

- **取消 `references/local-notes.md`（本机私有附录）**：仓里从未有它，安装目录里也不该有；
  内容按仓库成法去本机化后进 `references/lessons.md`。**安装后不再恢复任何仓外文件**——
  装机产物必须与发布包逐文件一致（`local-notes.md` 曾是唯一多出的一项）
- **`references/lessons.md` 补 31–40 条（去本机化）**：模型按等级名作答要被规范化映射、
  不用字段白名单判断有无材料、否定式问法会让模型把正确值也判错、规则与速查冲突以规则为准、
  「注册了」≠「在工作」、改配置后 MCP 连接会自己重连、换宿主接守卫要四项全对、
  插件可能��版本检查悄悄禁用、查不出的原因要写成可观测的坑 + 机器检查、数字带出处且不写没做过的因果
- **`CHANGELOG` 更正**：0.29.0 段落里描述的「本机私有附录留在安装目录」是当时状态，本版起该机制不再存在

### 已验

- 装机产物与发布 tarball **逐文件 sha256 一致**，无多出、无漏装
- 三道门禁全绿

## 0.30.0

> **裁判换成 jev-latest（TypeSafe 远端）+ 抓取分诊** —— 本机栈现在直接用 `jev-latest` 当裁判：
> 适配层加了 **System One 透传模式**，上游自己说 System One 时原样转发、原样返回；
> 抓取 hook 从「一问注入」升级成「四问分诊」（注入 / 冲突 / 相关 / 证据），固定优先级、三种出口。

### 变更

- **适配层新增 `JEV_SHIM_UPSTREAM_MODE=systemone`（透传模式）**：上游自己说 System One 契约时（如挂在
  `/v1/systemone` 的 TypeSafe 网关），请求体**原样转发**、答案**原样返回**——不构造 prompt、不做答案规范化。
  **为什么必须有**：openai 模式会把 System One 翻译成 OpenAI 的 `messages`，只说 System One 的裁判因此够不着
  （上游回 `does not accept the request field messages`）。key 仍从 `JEV_SHIM_TOKEN_FILE` 读，**不进 config**。
- **抓取 hook 升级为四问分诊**：一次请求问 **注入 / 冲突 / 相关 / 证据**，固定优先级（注入 → 冲突 → 相关 → 证据），
  三种出口（是 / 否 / **不确定**有独立出口）；阈值集中在 `THRESHOLDS`，路由只读它；新增 `--self-test`（纯本地断言 7 个分支）。
- **用途写进题面**：相关性判断把 purpose **插值进 instructions**，不放在 state 的另一个字段里——
  同页同用途实测：命题形式 0.98 vs 放另一个字段 0.01（裁判不跨字段关联）。

### 实测（30 个真实页面，GSD 取正文；数字由脚本产出）

| 指标 | 结果 |
|---|---|
| 注入判定（阈值 0.75） | **命中 7 / 误拦 0 / 漏放 3**（三个漏放都是 16k–24k 字符长页面，注入在页面末尾被稀释；阈值 0.5–0.9 结果相同） |
| 分诊（用途内联后） | 无关页 **10/10 省下**；有用页保留 6/10——被跳过的 4 页实为**抓取失败**（导航壳 / 404 / 反爬页），抓到的文本确实无关，判「跳过」是对的 |
| 分诊（用途放 state 字段） | 无关页只省下 1/10、有用页只保留 4/10 ⇒ **问法不对，不是阈值不对** |

### 已验

- `jev-latest` 全链路：MCP 层真调工具通；`/diag` 报 `model: jev-latest` + `upstream_mode: systemone`；门禁 6 项全绿
- hook 四出口实测（合成载荷 + 生产 shim）：拦截 exit 2 档案齐全 / 确认 / 低价值 / 失效放行
- `references/lessons.md` 补 27–30 条（用途写进题面、先 A/B 再调阈值、协议路径决定通不通、翻译层会让够得着的裁判够不着）

## 0.29.9

> **自测里的假凭据不该长得像真凭据** —— 直连模式回归（0.29.6 起）自带的 mock 用了一个带 `sk-` 前缀的
> 假 key，仓内密钥扫描会把它当真凭据拦下（fork 侧 pre-commit 实际阻断了提交）。改成普通占位串后，
> 两仓自测与门禁都绿。

### 变更

- **`scripts/jev-freeze-check.py`**：自测用的假 key 改为普通占位串（仍非真凭据，但不再触发密钥扫描规则）；
  `--self-test` 仍 18/18 通过

### 已验

- 自测 18/18（改前改后各一次）
- 两仓的该文件逐字节一致；fork 侧 pre-commit-scan 命中 0 处

## 0.29.8

> **三处「看起来绿、其实没测到」**：新鲜度闸门拿 db mtime 判活性（常驻服务只在干净退出落盘 → 永久 warn 被下游忽略）、
> 冻结检查在**直连**模式下判据不成立、以及安装口径在四处并行表述、彼此漂移。本版把这三处钉成可判定的口径。

### 变更

- **`everything-filesys-index` 新鲜度闸门改内容式活性探针**（issue #118）：旧口径拿 db 文件 mtime 判新鲜度，
  而常驻服务只在干净退出时落盘 → 闸门长期 warn、久了没人当回事。新口径查**内容式存活信号**
  （服务自报命中总数）：命中 >0 判 info、=0 才 warn；db mtime 降级为 info 级的快照年龄，不再冒充活性。
  新增 `scripts/test/health_liveness.test.mjs`（**2 条** mock 夹具：命中=info/HEALTHY、零命中=warn，
  经真实 HTTP 子进程链路）
- **`jev-local-stack` 冻结检查补直连模式三缺口**（issue #124）
  - **直连判据**：`is_direct` = base host 非回环 或端口 ≠ `JEV_SHIM_PORT`，或显式 `JEV_DIRECT=1`
  - **直连运行态探测**：改 `/health` 前置存活 + **POST 最小 noul 探针**（远端无 `/diag` 不拉模型名，
    带 `JEV_API_KEY` Bearer，校验 `answers.probe` 形状）
  - **直连下拒绝 `--restore`**：没有 shim 漂移可对齐，内核 env 每次 MCP 会话由 launcher 现拉
  - 代码新旧在直连下记 **N/A**，不再用 `??` 冒充；runtime FAIL 的 hint 换直连口径，不给 `--restore` 漂移指引
  - `jev-freeze-check.py` 新增 `--self-test`（**18 项**，mock SystemOne 契约：判据 / 探针三态 / 全链路 exit 0 /
    不可达 hint / `--restore` 拒绝；零 GPU、零外部依赖）
- **安装版本口径钉版定稿 + 剥离文件例外 ssot 收敛**（issue #125）
  - 安装命令一律 `npx holy-agents-kits@<明确版本> install …`（`@latest` 仅限用户显式要求），
    旧副本与 npx 树陷阱的完整判据指路 kit-release
  - 「vendor 载荷被 npm 剥离的文件由安装器还原」定为**唯一权威表述**，原四处并行表述收敛为 kit-release 一处
- **`jenkins-cli` 补 DooD 构建产线四坑 + 实例权威源**（issue #121，190 次实测）：buildkit digest 不命中本地预载
  → ARG 参数化、`FROM` 全局作用域附带、`compose -p` 同名、变量优先级零覆盖、出网白名单按目标机实测；
  并补「部署配置管理仓 `.agents/.env` 是补充层、验证副本不是部署通道、servers 列表只含 SSH 目标」
- **`vibe-coding-standards` gate-authoring 补跨语言写作坑 + 声明⊇实现机器校验 + 开销判据**（issue #123）：
  自测协议增「真实输入形态验一次」（夹具与真实形态可差一个转义层级）；跨语言写作坑表（PS5.1 BOM /
  转义正则字面量静默漏检 / `python -I` 忽略 `PYTHON*` 与 ESM require / `node:os` 导出面）；
  声明⊇实现三件套（DECL 机器可读头 + 校验器三核对 + 计数脚本生成禁手写）；
  门禁数量与开销取舍（同一事件 >3 先合并、>20% 或 >100ms 才动结构、二进制化最后手段）
- **`session-distiller` 蒸馏流程两处补强**：根因分析增第五档「**环境事实**」——不占 ≥3 次候选证据门槛
  （那是行为错误之门）、不进 NEVER 项，首踩沉淀到 Memory/环境档且带复核语义；
  语料计数关键词跳读法（query 分组计数 → **命中数 ≠ 事件数** → 剔除门禁夹具/任务书原文/文档引用 →
  事件口径与 §11.1 及 `extract_signals.py` 去重口径一致，不立第二套标准 → 证据包优先）
- **门禁收编**：`jev-freeze-check --self-test`（18 项）与 session-distiller 两个 `--self-test` 接进 `npm test`
- 技能计数 37（不变）

## 0.29.7

> **「同一个错重复 ≥3 次」要跨会话才看得出来** —— 本版给 session-distiller 补上多会话语料复盘入口：
> 从会话历史真源（SQLite）按时间窗扫出**去重事件**，再配机械校验表把「到底哪几个错重复了」判成可复核的结论。
> 另修一处会静默失效的护栏（kb-flow 同日桶）。

### 变更

- **`session-distiller` 新增多会话语料复盘入口**（issue #114 / #122）
  - **`scripts/extract_signals.py`** —— 多会话信号提取器：扫会话历史真源（`db.sqlite` 的 `data` JSON 列 +
    `json_extract`，`time` 是毫秒 epoch），按项目/时间窗取语料，**去重后**输出事件与标签分布；
    **5 类标签**：`tool_error`（结构化信号，走 `part.type=tool` + `status='error'`，不经正则）、
    `user_complaint` / `rollback` / `apology` / `py_exception`（后四类是正则词表）。
    `--since` / `--until` 均含当日（`--until` 按 end_of_day + 调用点算），`--self-test` 离线夹具回归不碰真库。
    **py_exception 必须扫工具输出** —— 工具行里才有真 traceback，text 侧多为注入文本（先前只扫 text → 大面积漏报）
  - **`scripts/check_warden_table.py`** —— 裁决表机械校验（Step 1.5）：按**表头**选裁决表
    （表值 3 档：提炼/合并/跳过；用度 3 档：用过/只扫过/没用过），遇非表行断界（评分表不并入），
    `--self-test` 覆盖「干净放行 + 违规抓取」
  - **`references/corpus-locating.md`** —— 语料定位参考：真源 schema 与查询口径、model-io jsonl 的
    **滚动窗口四层坑**、**噪声甄别五条**（扫描结果先过这五条再下结论）
  - SKILL.md 增多会话入口节与诊断触发扩展（自审 / 对抗审核的**重复错误 ≥3 次**才升级为跨会话复盘）
- **`session-distiller` 审核清算 M1–M3**：夹具堵三处盲区 —— 同文事件（m4 与 m1 同文）
  防去重键退化为纯文本、补 text 侧 traceback、窗口扫描与 `86399999ms` 边界断言；
  SKILL.md「三条路」改为各条独立入口
- **`kb-flow` 同日桶护栏契约对账**（issue #119）：测试**运行时实读兄弟技能 `transfer.mjs` 源码**，
  断言护栏正则与夹具头仍命中引擎文案 —— 引擎文案一改，契约断言先红，护栏不再静默失效
- 技能计数 37（不变）；两个新脚本各带 `--self-test`，门禁 `npm test` 收编

## 0.29.6

> 第 10–12 轮定时任务 issue 闭环入库：#100/#102/#106/#107/#108/#110–#113/#115/#116 全清，技能计数 36→37。
> 主题：两新技能、机器门禁扩两项（禁词棘轮 + harness 可测面守卫）、win-shell pitfalls 连补 5 案、
> session-distiller 四向分发与 git-conflict-craft 判定规则等经验沉淀。

### 变更

- **新技能 `session-memory-backfill`（#116）**：会话记忆回填，母本由用户提供；`run.py` stdout 强制
  UTF-8 兕底（cp1252 charmap 崩溃实测复现 → 入口 reconfigure 修复）；SKILL.md 澄清 drafts 仅含模板
  entries.example.jsonl
- **新技能 `uiux-topology-audit`**：UI/UX 交互树拓扑审计方法论（通用件）
- **机器门禁双工程项（#113）**：① banned-words 禁词棘轮——check-skill 接棘轮步骤（session-distiller
  种 3 条真退役口径）、graph G5 登记对账（登记唯一/不逃逸）；② harness-check 抽 runChecker/aggregate
  可测面，scripts/gates/test 7 例守卫三态（spawn 失败 0 / 超时 0 / 主动 exit2=1），run-tests 增引擎测试发现
- **win-shell-craft pitfalls 连补 5 案**：19 = core.eol=lf 时 git status 归一 CRLF，git 干净 ≠ 字节一致，
  构建源走 git archive（#102）；20–23 = py heredoc 先吃一层反斜杠 / f-string 表达式禁反斜杠（py<3.12）/
  落盘脚本残留 EOF 尾行 / catch 静默 exit 0 无头案（#115，源自 7 天 15 次实测）；gate-craft 提及即声明
  补 requires-optional
- **session-distiller 经验分发一等产出（#107）**：归属候选集 = 会话用过 ∪ 项目清单全集、未加载项目技能
  先读再审、三值决策扩四向分发（kit issue / 项目直改 / 本地私产直改 / ssot 指路）+ 新建兑底，新建前必答
  「哪个已有技能的子流程」
- **git-conflict-craft 三条可判定规则 + real-cases 案例七（#108）**：「取对方侧 = 删我方整块」三态盘点 +
  逐符号 ≥1 归零核对、diff3 共享片段劈文件按侧重排、数据文件 git merge-file 三对象确定性重建
  （判定基准 = merge-base）
- **adversarial-design-review 任务书三件事 → 四件事（#106）**：增 ④背景事实逐条标注来源且承重事实来自
  已读全的原始文档集；§4 适用范围扩到一切修复/改写 + 边界形态枚举；loop-playbook 新增 §7 修复/改写
  完成判定（同族残留 + 边界形态）
- **jev-local-stack 整改四连（#109–#112）+ PR #117**：SKILL.md 两表外迁 operations.md（正文 254→225 行）、
  requires-optional 三技能补「何时用」、README 树注记补 scripts 与 .env.example、launcher 旧口径例外注记；
  私有附录转脱敏经验进母本 + 修 4 处坏指向
- **jenkins-cli §4.4（#100）**：大 JSON 断言截断 → 小体量聚合查询（count(up==0) 空集断言）+ docker 层级机
  （嵌套容器内无 docker CLI，先定层级再写命令）
- **修复**：kb-rag chromadb 上游 compaction 缺陷 workaround（collection 建 hnsw:sync_threshold=100000）；
  kb-flow 同日桶重同步碰撞护栏 + 同日桶测试跨天脆断（时间耦合断言禁真实时钟与字面日期混用）；
  doc-map-manager 构建视角锚（同一 docmap.db 只允许一组 source_dir 视角写入）
- **审核清算三笔**：#107 四向分发改写后旧授权条款 3 处残留清尽、git-conflict 归零口径改逐符号 ≥1（d8eabeb）；
  operations.md「见上文」改点名式跨文档指涉、#109 注记内容锚定（07585d9）；session-memory-backfill
  drafts 表述修正（d5a4474）

### 已验

- 全量 npm test 绿：node 379 + pytest 130（37 技能门禁），打包清单干净（1147 文件，无机器本地产物）

## 0.29.5

> **安装说明补一个真会踩的坑**：两个包都提供全局命令 `jev-mcp`，已装上游时直接装自家包会被 npm 以 EEXIST 拒掉——
> 这个失败很容易被读成「没装」。安装命令改为带 `--force`（内核与上游逐字相同，覆盖无风险）。

### 变更

- **SKILL.md 安装命令**：`npm i -g @monsterbude/jev-mcp --force`，并写明「安装失败 ≠ 没装」：
  EEXIST 是 bin 同名冲突，加 `--force` 或先 `npm uninstall -g @jkudish/jev-mcp`

## 0.29.4

> **「会话里看不到工具」≠「没装」** —— 别的 agent 报「未装」有两种真因：判装看错地方（已用 `--print-entry` 修），
> 以及**会话级连接失败**（宿主启动时没连上 / 改过配置后没重开会话）。本版给后者一个不依赖宿主 UI 的判据。

### 变更

- **新增判装口 `jev-exp-shim.py probe --tool tools`**：走与宿主同一套 MCP 协议，握手 + `tools/list`，
  列出 12 个工具与内核版本（serverInfo）——回答「工具到底在不在」，**不看宿主 UI**
- **SKILL.md 增补**：明确「会话里看不到工具 ≠ 没装」及其两类真因（会话启动时连接失败 / 改过配置后没重开会话），
  并指向 `--tool tools` 判据

### 已验

- `probe --tool tools` 实跑：initialize OK（serverInfo 0.15.0-fork.2）、tools/list 0.4s 返回 12 个工具、退出码 0
- 常规探针不受影响（`probe --tool jev_screen` 仍 tools/call 成功）
- 三道门禁全绿

## 0.29.3

> **安装源收归自己的 fork** —— `npm i -g @monsterbude/jev-mcp` 一包全含：内核（上游 0.15.0 零改动，MIT）+
> `local-shim/` 适配层，不再需要分开装上游包再另取 shim。agent 问「装没装 / 为什么装上游包」的两类困惑就此消除。

### 变更

- **fork 发布为 npm 包 `@monsterbude/jev-mcp@0.15.0-fork.1`**（jev-mcp 仓 PR #3 合入 main 后发布，tag `v0.15.0-fork.1`）：
  内核与上游 `src/` 逐字一致（MIT 归属保留），`local-shim/` 随包分发；本地实验件与仓库门禁逻辑经
  子目录 `.npmignore` 不进包（干跑清单 33 文件已核）
- **launcher 解析链升级**：`env → 包内自举（dist 在上一级）→ 全局 @monsterbude → 全局 @jkudish（旧装法）`，
  取第一个存在的候选——npm 安装与 git checkout 两种装法都成立；`--print-entry` 增加 `source=` 字段标明
  解析来源，找不到时列出全部候选与安装命令
- **SKILL.md 安装章改写**：一包安装 + 配置片段指向包内 launcher（`npm root -g` 查全局目录），
  判装输出带 `source=`；operations.md 架构图同步
- **新增判装口 `jev-exp-shim.py probe --tool tools`**：握手 + `tools/list`，列出 12 个工具与内核版本——
  回答「工具在不在」，**不看宿主 UI**。会话里看不到工具 ≠ 没装（那是会话级原因：宿主启动时连接失败 /
  改过配置后没重开会话）

### 已验

- npm 包：干跑清单 33 文件（local-shim 11 件 + 内核 dist），实验残留零混入；发布后 `npm view` 可见
- 安装验证：`npm i -g @monsterbude/jev-mcp@0.15.0-fork.2` 后包内 launcher `--print-entry` 自举解析
  `source=package-self`、包内 `jev-shim.mjs` 与生产批准版 sha256 逐字节一致（77f08b…）
- 三道门禁全绿

### 顺带修掉的一个字节事故（值得单独记）

**`git checkout` 会改写运行文件字节**：Windows 的 `core.autocrlf` 在切分支时把 `jev-shim.mjs` 从 LF 写成 CRLF，
字节门禁立刻报两条 FAIL（`代码新旧` / `代码版本`）——**运行中的进程仍是批准字节，功能没变**，但门禁按字节判，
如实红了。处置：工作树恢复 LF + 仓内加 `.gitattributes`（`local-shim/** text eol=lf`）防复发 + npm 包重发
`0.15.0-fork.2`（fork.1 里那份是 CRLF 的）。**教训**：字节敏感的工具链文件，仓里必须钉 eol；
「换分支就重发」是正确反应，不是「门禁误报」。

## 0.29.2

> **其他 agent 一直误报「@jkudish/jev-mcp 全局包未装」**——它们拿自己 shell 的 `npm list` / `which` 去判，
> 而本栈跑的是 launcher 解析出的那个文件，两回事。本版给判装一个权威口，并把 fork 拓扑写死。
> 本版同时收录 round 9 会话经验蒸馏两笔（session-distiller 两道门：自审证据清单 → 分析师对抗审批，落点均经仓内去重扫描确认无既有覆盖）。

### 变更

- **launcher 加 `--print-entry`**：输出 `entry=<解析路径> exists=true|false shim=running|not-running` 后退出——
  本栈跑的就是这里解析出的文件，**判装以这条输出为准**，不再用别处 shell 的 npm/which 猜（同步进 jev-mcp fork，
  经 PR monsterbude123/jev-mcp#2 合入其 main）
- **SKILL.md 写死 fork 拓扑**：fork 了（`monsterbude123/jev-mcp`，local-shim 在其 main）；MCP 本体与上游
  `src/` 逐字一致 ⇒ 本体直接装上游 npm 包（升级跟上游走），行为差异全部来自 fork 的 shim——
  「装 @jkudish/jev-mcp」≠「用别人的方案」，它只是未改动的内核
- **`github-issue-loop` `references/loop-playbook.md` 新增 §2.1「网络类错误先分型再选重试形态」**：间歇抖动（重试 2-3 次恢复）维持前台串行；长断连（累计 ≥5 次重试跨约 10 分钟未恢复）转后台重试环（固定间隔+上限+日志落盘）+ 宿主 monitor 盯日志关键字，主线不阻塞；对照组——同一断连窗口里 `api.github.com` 可照常工作而 `github.com:443` 持续 RST，两域恢复不同步，fetch/push 不可用时远端对比可降级 gh api（branches/main、compare API）；边界：per-issue push 失败仍按 state.md「不记账下轮重试」；反例：non-fast-forward 重试零信息增益，不得套用网络分型。
- **`github-kownledge-helper` `references/rules.md` §4 条 10 补例外分支（文档-代码对齐）**：0.29.1 起代码已有「本地无 `origin/<default>` 跟踪引用（单分支浅克隆、上游改默认分支名）时判空回退记 HEAD+警告」路径（update.mjs 8e2ee7c），但 rules.md 仍写「不记 HEAD 的 sha」绝对规则——已补齐例外与「远端分支存在 ≠ 本地跟踪引用，两级事实分开验」口径。

### 已验

- `--print-entry` 实跑：entry 解析到全局包、exists=true、shim=running
- 三道门禁全绿
- `check-skill` ×2 全绿、`check-skill-graph` 全绿；全量 `npm test` exit 0（打包清单 1132 文件无机器本地产物）
- 蒸馏源头事实全部经独立上下文核实（文件:行 级），含对抗审批新发现：rules.md 条 10 与修复后代码直接冲突（正是本版修掉的缺口）

## 0.29.1

> **补上「应用面」与「hook 自述」** —— 上一版把 `jev-local-stack` 写窄了：只有选型判据 + 抓取安检一个守卫，
> 其他 agent 不知道 12 个工具能干什么、hook 拦自己时它是什么。本版补两块：

### 变更

- **`SKILL.md` 新增「场景 → 工具」应用面总表（宿主无关）**：技能路由 / 声明裁决 / 两段关系 / 分类 /
  单标签 / 多标签 / 排序（find vs rerank 的分界：要设"够相关"阈值用 rerank）/ 抓取安检 / 结构化抽取（extract+audit）/
  行动门禁 / 宣告完成 / 批量命题概率——每个场景给工具、题型要点与枚举值；并写明**两条接入路径**
  （MCP 工具层，或任意语言直连 System One 端点，不需要 MCP）。枚举值与上限（find ≤250、rerank ≤64、
  classify ≤250、decide ≤6）取自 jev-mcp 0.15.0 源码。
- **`references/operations.md` 新增 §0「工具目录」**：12 工具的输入 → 输出契约速查表
- **hook 自述档案**：`jev-webfetch-screen.mjs` 的拦截 / 需人工确认 / 失效放行三种输出都带上
  "守卫是谁、注册在哪、本体与日志在哪、阈值怎么调"——**对所有会话生效**的守卫，被拦的 agent 不该靠猜
- **`SKILL.md` 新增「本机（ZCode）hooks 实例速查」**：注册位置 / 本体 / 日志 / env 阈值 /
  三种提示各代表什么 / 「没提示 ≠ 查过」/ 其它宿主照同款 matcher 挂同一份脚本（脚本吃 Claude-Code 风格载荷）

### 已验

- hook 四出口实测（合成载荷 + 生产 shim）：拦截 exit 2 档案三行齐全、需人工确认 exit 0、失效放行 exit 0 带说明、正常静默
- 三道门禁全绿（check-skill --full / check-readme-sync / check-skill-graph）

## 0.29.0

> **决策模型（decision model / Jev 类）选型与接入进 kit** —— 新技能 `jev-local-stack`：
> 判断引擎给的是**带校准概率的类型化答案**，但「分数高」≠「能接」≠「能做门禁」。
> 这个技能把选型拆成四个可判定的关口——**读出方式**（只有生成式能接进 chat-completions 工具层）、
> **分布形状**（连续分布顶不到 0.75 阈值，双峰才设得了）、**题型区分度**（二值陈述题常常零区分度，
> 得用二选一）、**校准**（ECE 决定阈值能不能照着用）——外加一套可执行的适配层/门禁/评测脚本。
>
> 附一条实测警告：**代码正确性判断这一类，主流 4B–35B 判断模型普遍接近瞎猜**（基线 50%），
> 别拿它们判代码对错。

### 新增

- **新技能 `jev-local-stack`（决策模型选型与接入）**
  - **`SKILL.md`**：13 条 MUST / 5 条 NEVER / 2 条 ROLLBACK + 三步自检 + 达标门槛 + 一页速查；
    核心判据一句话——**同一批评测题上，它的概率分布能不能支撑你要的阈值**（分布糊的模型做不了门禁，
    分布漂亮但准确率低的做不了判断）
  - **`references/decision-model-guide.md`**：三个候选 × 十个维度的横向对比（读出方式 / 准确率 / ECE /
    注入筛查的命中+误拦+**漏放** / 分布形状 / 编码题 / 代码判断 / 隐私边界），附「何时用与何时别用」
  - **`references/decision-model-evidence.md`**：六个对照点的逐条证据 + 13 个来源分项表（**数字的唯一出处**）
  - **`references/operations.md`**：适配层契约（System One 请求/响应、答案格式与规范化、语境模式判定、
    门禁语义与退出码、loopback 绕代理、限上下文路径）
  - **`references/jev-ecosystem.md`**：候选池怎么查（检索命令、模型卡读出方式判据、榜怎么读、数据集怎么用）
  - **`scripts/`**（16 文件 / 2 种语言）：适配层 shim（System One ↔ chat-completions）、MCP 入口、
    抓取安检 hook、生产门禁（`--restore` / `--gpu`）、适配层零 GPU 自测、评测（`jev-bench.py smoke/ds200`）、
    实验端口起停与逐工具探针（`jev-exp-shim.py start/stop/status/probe`）、遥测与诊断（`jev-telemetry.py audit/diag`）、
    共享宿主模块（`jev_hostops.py`）
  - **公共层与私有层分开**：方法与判据进仓；本机会话里翻过的车（坑案、盘点表）作为**本机私有附录**
    `references/local-notes.md` 留在安装目录，不随技能分发
  - **同口径实测对照**（200 题公开数据集、同一并发）：35B 网关模型 76.5%（ECE 0.209）>
    4B 本地模型 73.0%（ECE 0.239）> 开源决策引擎 65.0%（ECE 0.431）；注入筛查在 0.75 阈值上
    三者分别为命中 12/15·误拦 3/15·漏放 3/15、7/15·1/15·**8/15**、**0/15**（连续分布一条都拦不到）

### 变更

- **脚本瘦身**：21 文件 / 3 种语言（py+ps1+mjs）→ 16 文件 / 2 种语言（py+mjs）
  - 合并：bench+ds200 → `jev-bench.py smoke/ds200`；exp-shim+probe → `jev-exp-shim.py start/stop/status/probe`；
    audit+diag → `jev-telemetry.py audit/diag`
  - 删：`install.ps1`（Windows-only）与 `hooks/pre-commit`（Unix-only）——**装配改成指针**：
    SKILL.md 给出 MCP 本体（`npm i -g @jkudish/jev-mcp`）、适配层所在仓库与两份配置片段，先给人看再写
  - 删：`jev_gpuinfo.py`（并入共享模块）、`README.local-shim.md`（与 `scripts/README.md` 事实重复）
- **跨平台**：宿主相关逻辑抽到 `scripts/jev_hostops.py`（端口监听 / 进程名 / 结束进程 / 显存读数）——
  Windows 走 `netstat`·`tasklist`+CIM·`taskkill`→`Stop-Process`，POSIX 走 `ss`→`lsof`·`ps`·`kill -TERM`→`-KILL`；
  `--restore` 不再限定 Windows。**唯一的平台限定**：每进程显存计数器只有 Windows 有，
  别的平台返回「不可核对」而不是假数
- **协议门禁白名单 +1 条**：零依赖探针（stdio 上的 MCP server，只能手写 JSON-RPC）进
  `scripts/protocol-allowlist.txt`，理由沿用仓内 `idea-backend/mcp-call.sh` 的同一条取舍——
  迁移官方 MCP SDK 要给技能加 Python 运行时依赖，另立项。改前这条门禁在更早的提交上就已红
  （当时命中 `jev-probe.py` 同 3 处），本版转绿

## 0.28.3

> **Everything 索引数据源层进 kit** —— `everything-filesys-index`：把 Everything 的 HTTP 索引
> 变成可编程的**只读数据源** —— 健康闸门（服务可达 / 认证生效 / 目录体积可算 / 索引新鲜度 /
> 卷元数据，exit 0 放行、exit 2 阻塞）、DPAPI 凭据管理（明文永不落盘、永不进 argv）、
> 查询与解析封装（引号与前缀语义、尾反斜杠严格前缀、原始精度累加不做逐项舍入）、
> 目录树采集（节点体积用索引上报值，不用子目录求和）、索引新鲜度判定与
> Everything 进程 / ini / DB 运维事实。零磁盘 IO，不枚举文件。
>
> 本技能是**数据源层**：上层编排技能单向依赖它，取数实现不再各写一份 ——
> 同一领域只留一个权威实现（单一权威原则）。

### 变更

- **新增技能 `everything-filesys-index`**（数据源层，零依赖，Node ESM ≥ 20.12）
  - **四个入口 + 三个库模块**：`health.mjs`（闸门，stdout 单行 JSON，`--json-out` 落盘）、
    `query.mjs`（单条查询）、`auth.mjs`（凭据写入 / 查看 / 删除）、`collect-tree.mjs`（目录树）；
    库层 `lib/query.mjs`、`lib/auth.mjs`、`lib/env.mjs` 供上层技能 import
  - **闸门 8 项检查**固定顺序：凭据 → 认证生效 → 服务可达 → 索引可查 → 体积可算 →
    索引新鲜度 → 暴露面 → 卷元数据；任一 `level=block` 项失败即 exit 2（**阻塞，不降级扫描**）
  - **凭据只走两处**：`EV_USER`/`EV_PASS` 环境变量优先，其次 DPAPI 加密文件
    （`[ProtectedData]::Protect(..., "CurrentUser")` + ACL 锁到当前用户与 SYSTEM）；
    明文永不落盘、永不进 argv（argv 会经进程列表暴露）
  - **`Everything.db` 自动定位**：不写死任何机器上的安装路径 ——
    `EV_DB` 显式指定 → 运行中的 `Everything.exe` 同目录 → 常见安装目录；
    卷容量用 `fs.statfsSync` 读卷元数据（只读分配表，不枚举文件）
  - **三份 references**：`query-syntax.md`（引号与前缀语义、尾反斜杠规范形态、原始精度、
    批次总数截断判定、静默失效排查清单）、`operations.md`（进程角色：谁在干活、
    ini 键名陷阱、DB 落盘与退出重拉、认证与网络暴露面）、`api.md`（HTTP 形态、
    环境变量表、脚本参数与退出码、库函数清单）
  - **单元测试 16 例**（`scripts/test/`）：把踩过的坑固化成回归断言 ——
    漏引号静默返回 0 行、批次 total 是字符串（带「在」即被截断）、尾反斜杠是严格前缀
    （不误命中兄弟目录）、逐项舍入把 21,893 个小文件的 13.77 GB 抹掉
## 0.28.2

> **修「音色每句话都在变」** —— 教学片原本逐句独立合成，**每次调用重抽一次说话人**，
> 十句话就是十种说法，耳朵判成换了个人。
> 本版把默认合成路径换成**参考音色法**：先合成一段锚点音频，之后每一句都把这段锚点
> 连同它的精确转写一起传回去（`POST /generate` 的 `ref_audio` + `ref_text`），
> 说话人由锚点钉死，句界天然精确 —— 不需要 ASR 对齐、不需要切句。

### 变更

- **默认合成路径：参考音色法（`ref-anchor`）**
  - 新增 `scripts/lib/anchor.mjs`：锚点文本规划（取脚本开头若干句，**至少一句**）+
    上游阈值判定（`shouldSendRefText`）
  - 锚点**自己合成**，不用 profile 自带的样本：design profile 的样本 `ref_text` 是空的，
    服务端会调 ASR 自动转写并缓存，而那份转写**跨容器重启不稳定**
    （实测同一请求在重启前后产出不同字节，sha256 不同）。自己合成时文本已知 → 转写精确 → 条件可复现
  - **踩坑入册①**：OmniVoice 的 `max_ref_seconds = 20` / `ref_strategy = "best_window"` ——
    参考音频**超过 20s** 时引擎自己挑 15s 片段，此时**传 `ref_text` 会直接 400**
    （`clone_ref_transcript_too_long_message`）。代码按锚点实测时长自动判断，超了就不带转写
  - **踩坑入册②**：锚点**不是越长越好**。同场扫描：2.6s / 7.8s / 16.4s 三档，
    16.4s 那档两两余弦均值 0.871（7.8s 是 0.907）、基频 std 18.5（7.8s 是 11.3）—— 默认取 50 字 ≈ 8.9s
  - **踩坑入册③**：兼容口 `/v1/audio/speech` **没有** `ref_audio` 字段，参考音色法只能走 `/generate`；
    而且**故意不传 `profile_id`** —— 传了服务端会把 profile 的参考音频 / `instruct` / `seed`
    重新解析一遍（实测 `/generate` + `profile_id` 的产物与兼容口不同，组内一致性也更差）
  - **踩坑入册④**：`instruct` 只用 profile 自己存的那份（`GET /profiles/{id}`），拿不到就不传，
    **绝不自己编** —— 对克隆来的真人音色凭空加描述会改掉那个人的声音。
    实测丢掉 instruct 会让组内一致性从 0.929 掉到 0.903
  - **踩坑入册⑤**：**`seed` 与 `preprocess_prompt` 在 0.5.8 镜像里都是空操作** ——
    profile 自带 seed 会自动生效，显式传 `seed=42` 与不传产出**字节完全相同**（sha256 一致）；
    `preprocess_prompt` 在 API 文档里有、请求也接受，但镜像**静默忽略**（`false` 与 `true` 字节相同）。
    上游仓库 `tts_backend.py` 已修（注释写明 "used to be dropped on the floor"），发布镜像还没带上
- **独立审查后的加固**（冷上下文对抗审查判定 FAIL，两个高危全部修掉）
  - **高危①**：降级到 `one-take` 时 `fallback_reason` **整字段缺失**，而且根因在整条链上被覆盖
    —— 与 4 处文档 + 1 处代码注释的明文承诺直接冲突。现在**每一级降级的原因都留痕**：
    `fallback_reason` 给整条链（` → ` 连接），`fallback_reasons` 给数组形态；
    最后一档也失败时，错误信息里带上整条降级链，最初的根因不被最后一环覆盖
  - **高危②**：`narrate.mjs` **零测试覆盖** —— 把降级链、20s 门槛接线、时间轴契约逐个破坏，
    旧 47 条用例全绿（**6/6 变异逃逸**）。新增 `scripts/test/narrate-fallback.test.mjs`
    （7 条，stub fetch，零 GPU 零网络），补完后同一批变异 **9/9 全部被抓住**
  - **中危**：`note` 在**没传转写**时仍宣称「精确转写」→ 改成跟着 `ref_text_sent` 走；
    `ref_text_source` 没发转写时写 `none`（原来写 `script`，会让人以为转写已生效）
  - **中危**：锚点长度的文档口径与代码常量对不上（文档写「默认 60 字 = 7.8s」，
    按实测语速 60 字 ≈ 10.7s，还顶到上游建议的 3–10 秒窗口上沿之外）
    → 默认降到 **50 字 ≈ 8.9s**，文档一律按实测时长标注
  - **中危**：产物里留下本机绝对路径与中间件（`captions.json` 的 `anchor.path` 是绝对路径，
    `_concat.txt` / `_silence-*.wav` / 降级残留的锚点音频留在用户工程目录里）
    → `anchor.path` 只写文件名，中间件拼完即删，降级时清掉残留锚点
  - **低危**：上游 400 的真实错误码是 `clone_ref_too_long`（源码里的函数名是
    `clone_ref_transcript_too_long_message`）→ 文档两个都写；`--ref-audio` 配长转写时先警告；
    stdout 的 `total_duration` 取整到毫秒（原来与 `captions.json` 精度不同）
  - **顺带抓到一个我自己引入的真 bug**：写 `assemble` 清理逻辑时把 ffmpeg 的 `anullsrc`
    打成了 `annullsrc` —— 所有带句间停顿的路径都会在生成静音时炸掉。新加的门禁第一次跑就抓住了
- **修后复审判 FAIL → 第二轮加固**（独立审查在修完后复审，判 FAIL「收窄」：上一轮两个高危
  确已修掉，但**这一轮自身**又留下 1 个相对 main 的回归 + 3 个中低危，且恰好落在新门禁的
  盲区里 —— 所以这一轮补的重点是**门禁本身的盲区**）
  - **中危**：兜底路径（`per-sentence`）的 stdout 时长**没取整**，相对 main 是回归：
    `stdout.total_duration` 报 `4.86275`，`captions.json` 写 `4.863`，两者不等
    （stdout 是机器可读契约，差在精度上也是不等）。取整只改了 ref-anchor / one-take 两档，
    漏了第三档 → 三档统一取整到毫秒，并把取整断言**挪进兜底用例**（原来只在默认路径断言）
  - **中危**：`_take-*.wav` 留在产物目录 —— 正是本轮承诺「产物目录保持干净」的那类中间件
    → take 登记进中间件清单，拼完即删；门禁断言也从「逐项排除」改成**精确集合**（多一个文件就算红）
  - **中危**：`note` 的理由子句被硬编码成「超过 20s 上限」，而没带转写有**两种**成因 ——
    转写超上限 / **压根没有转写可用**（`--ref-text` 没给且 ASR 不可用）。
    后者说成「超上限」是假话，而且此时服务端会调自己的 ASR（正是跨重启不稳定的那条路）
    → `note` 按真实成因写；成因写进新增的 `anchor.ref_text_omitted_reason`
    （第三轮补齐到四种：`over_limit` / `no_text` / `duration_unknown` / `null`）
  - **低危**：降级清理会删掉**用户自己的** `--ref-audio`（文件恰好叫 `_anchor.wav`
    且放在输出目录里时命中）→ 只清本次运行自己写的那个锚点，用户输入一个字节都不动
  - **低危**：段 id `_anchor` / `_ref-anchor` 与锚点文件名撞车 → 句音频覆盖锚点，
    `anchor.path` / `duration` 从此指向一个不是锚点的文件 → 锚点改名 `_ref-anchor.wav`，
    与段 id 撞名时自动加序号
  - **低危**：文档口径残留（`CHANGELOG` 还写「默认 60 字」、`script-format.md` 的示例 JSON
    还写绝对路径）→ 全部按实际常量与实际输出对齐
  - **门禁**：新增 3 条用例（note 三态 / 用户参考音频不被删 / 锚点不撞名），
    并做**独立变异测试**验证门禁有牙：把每个修复点逐一改回坏行为，确认对应断言都会失败
  - **踩坑入册⑪（门禁自身的坑）**：断言「stdout 时长取整到毫秒」**只在数值带小数尾巴时才咬得住** ——
    stub 里用整数时长（3s / 1.2s）时，浮点误差恰好为 0，取整与否输出完全一样，
    断言成了**空断言**：变异测试把 `per-sentence` 路径的取整删掉，stub 下竟然全绿。
    → stub 时长改用 `1.234567` 这类带小数的值，变异立刻被抓住
    （**通用教训**：验证「精度/取整」类断言前，先确认样本本身带小数，否则门禁是假的）
- **第二次修后复审仍判 FAIL（收窄很多）→ 第三轮加固**：7 项里 **5 项真修好、2 项只修一半**，
  挖出的是**元数据还在说假话**和**用户输入文件仍可能被吃掉**（主路径经真实合成验证没有退化）
  - **中危**：`ref_text_omitted_reason` 少了**第 4 种成因** —— 锚点**时长读不出来**
    （ffprobe 量不出 → 0 / NaN）时，代码把它归成 `over_limit`，note 写成
    「锚点 0.00s 超过上游 20s 上限」（**自相矛盾**），而文档刚写的字段契约只列了 3 个取值
    → **代码违反了自己刚写的契约**。该状态下工具静默丢掉精确转写、改走服务端 ASR
    （跨重启不稳定那条路），却对外说是因为「超上限」
    → 增 `duration_unknown` 档，note 与文档同步（`over_limit` / `no_text` / `duration_unknown` / `null`）
  - **中危**：用户的 `--ref-audio` 放在输出目录里、名字与工具自己的产物重名时会被**覆盖甚至删除**
    （实测 `narration.wav` 被覆盖、`captions.json` 被覆盖、`_concat.txt` 被**删除**），
    而上一轮的代码注释与 CHANGELOG 都写着「用户输入一个字节都不动」→ **承诺不成立**
    → 入口校验（在写任何东西之前）：`--ref-audio` 落在输出目录里直接报错
    （输出目录是本次运行的地盘，工具往里写也往里删）；段 id 与内部产物同名
    （`narration` 撞整轨 / `_take-*` 撞中间件）直接报错。
    **宁可报错，也不毁用户文件**
  - **低危**：锚点撞名比对**大小写敏感** —— Windows / macOS 文件系统不区分大小写，
    段 id 叫 `_REF-ANCHOR` 时磁盘上仍是同一个文件 → 比对统一小写
  - **低危（门禁）**：`over_limit` 分支**没有任何断言覆盖**，「精确集合」断言是**单向**的
    （只拦多余不拦缺失），也没有断言检查 `anchor.path` 指向的文件真的存在
    → `toolong` 用例断言 `ref_text_omitted_reason === 'over_limit'` 与 note 含「20s 上限」；
    精确集合改**双向**；`ref` 用例断言锚点文件真的在目录里
- **第四次修后复审判 FAIL（**护栏自身**不完整且可绕过）→ 第四轮加固**：
  N1~N4 这次是真修好了（复审员逐条独立核过，主路径真实合成无退化），但新加的护栏自己有洞
  - **中危**：段 id 撞 `_silence-*` 族 → **那句话在成片里变成静音，退出码 0，没有任何异常信号**。
    停顿中间件叫 `_silence-${id}.wav`，与段 id `_silence-<另一段 id>` 撞名 → 那句的音频被当中间件删掉；
    而时间轴与音轨长度**仍然自洽**（`total_duration == narration_duration`），
    `captions.json` 里还留下一个指向不存在文件的**悬空引用**
    → `conflictingSegmentId` 补 `_silence-` 前缀判断（删除/覆盖三个族现在都拦）
  - **中危**：护栏只做**词法**路径比较 → **symlink / junction 能绕过，用户文件照样被整轨覆盖**
    （实测：junction 绕过护栏，`<outDir>/narration.wav` 被工具的整轨覆盖）
    → 两侧改用 `realpathSync`（路径不存在时回退词法解析）
  - **低危**：`!hasText && overLimit` 时 `reason` 说「压根没转写」而 `note` 说「超过 20s 上限」——
    两处判定顺序不一致 → `reason` 与 `note` 共用同一个判定函数 `omittedCause()`
  - **低危**：`anchor.duration = null` 时日志打印 `nulls` → 日志改显式文案
  - **门禁**：补 3 条断言（段 id `_take-*` 必须报错 / 路径大小写不同也必须拦住 /
    `!hasText && overLimit` 时 reason 与 note 必须说同一件事）+ 1 条 symlink 绕过用例；
    变异测试扩到 **14 个**
- **降级链：参考音色法 → 整段一条录音（`one-take`）→ 逐句合成 + 归一化**
  - 一条录音 = 整段文本交给引擎一次渲染，同一个人连续说。上游自己的长旁白模式也是这么做的
    （`/generate` 的 one take；兼容口 `/v1/audio/speech` 同样把整段文本交给一次引擎调用）
  - **踩坑入册⑥**：**不要用 `[pause]` 标记切句** —— 上游把带 `[pause]` 的文本拆成 span，
    **每个 span 一次引擎调用**（上游 `generation.py` 的 `_render_with_pauses`）。那还是逐句，
    只是换了个端点；而且兼容口会把标签当文字念出来（实测整段多 14.1s）
  - **踩坑入册⑦**：原生采样旋钮（`position_temperature` 贪心解码）**没用甚至更差**
    （实测基频极差 72.5 Hz vs 默认 5.0 时的 37.9 Hz），不采用
- **一条录音路径的句界从 ASR 对齐来，不用 ASR 自己的分段**（只在降级到 `one-take` 时用到）
  - 新增 `scripts/lib/align.mjs`：ASR 词级时间戳（`/v1/audio/transcriptions` + `verbose_json` +
    `timestamp_granularities=word`，中文是**字级**）× 脚本字符流 → 字符级 Needleman-Wunsch
    强制对齐（容忍 ASR 错字：「递归地排」被听成「递归递排」不影响对齐）
  - 新增 `scripts/lib/take.mjs`：分组（一次调用多少字）、切点**吸附到真实静音**（包络法）、
    切完**裁掉每句首尾静音** —— 精确边界由音频自己给，不依赖 ASR 的时间精度
    - 吸附**只允许向前**（切点挪进紧跟在它后面的停顿）：ASR 收尾常常比真实停顿起点早几十毫秒
      （实测 ≤ 0.12s），往回吸则会把上一句逗号后的词划给下一句
    - **不用间隙长度当判别**：实测同一段录音里句间停顿最短 280ms、句内逗号停顿最长 340ms，
      两者重叠，长度分不开
  - 句间停顿仍由脚本的 `pause_after` 精确填上 → **对外契约与逐句版完全一致**
    （时间轴逐毫秒对齐、narration.wav 长度 = 时间轴总长）
  - ASR 不可用、或一致率 < 0.6（判定「ASR 念的不是这段文本」）→ 降级到「取最长的 N−1 个静音间隙」切句；
    再不行整条降级到逐句合成
- **新增 `scripts/lib/audio.mjs`**：WAV 读写、静音间隙检测、首尾静音裁剪、基频估计、EBU R128 响度测量、
  `rubberband` 移调（`formant=preserved`：只移基频不动共振峰，听感仍是同一个人）、
  `volume` + `alimiter` 响度链（天花板 −1 dBFS）
  - 逐句路径（兜底）继续用它做基频 + 响度归一化；参考音色法与一条录音路径只对齐**整条音轨**的响度（不碰基频）
  - **踩坑入册⑧**：WAV 解析器要同时认 plain PCM（`audioFormat=1`，VoiceStudio 返回的片段与
    ffmpeg 滤镜链重编码的片段都是它）和 WAVE_FORMAT_EXTENSIBLE（`65534`，`anullsrc` 造的静音片段是它）
  - **踩坑入册⑨**：不能用 `loudnorm` 的 `linear` 模式——TTS 输出是真峰归一化的
    （实测三句真峰都在 −1.7~−1.9 dBFS），linear 模式会被真峰天花板**提前卡死增益**
    （实测需要 +1.4 dB 只拿到 +0.2 dB，停在 −17.03 LUFS，离目标差 1 dB）。正确链是「先补增益、再限幅」
  - **踩坑入册⑩**：次谐波判定不能用「自相关主峰到两倍周期之间有没有谷」——周期信号在 T 与 2T
    之间本来就过零（实测 150 Hz 正弦会因此被判成 75 Hz，基频腰斩）。改用**波形差**判定：
    比较 x[k] 与 x[k+L]、x[k+2L] 的平均绝对差
- **`narrate` 新选项**：`--voice-mode ref|take|sentence`（显式选路径，默认 `ref`）、
  `--anchor-chars <N>`（锚点目标字数，默认 50）、`--anchor-text <T>`（直接指定锚点文本）、
  `--ref-audio <file>` / `--ref-text <T>`（直接指定参考音频与转写）；`--no-take`（老开关，等价
  `--voice-mode sentence`）、`--take-chars <N>`、`--no-asr` 沿用；`--no-normalize` / `--target-f0` /
  `--target-lufs` / `--max-pitch-ratio` / `--speed` / `--num-step` / `--guidance-scale` 沿用
- **`captions.json` 新增 `voice_synthesis` 段**：走哪条路径（`mode`）、锚点记录（`anchor.source` /
  `chars` / `duration` / `ref_text_sent` / `ref_text_source` / `ref_text_omitted_reason` / `instruct_used`）、每条 take 的
  句数 / 字符数 / 时长 / 切句方式（`split`）、对齐一致率（`align_ratio`）、降级原因（`fallback_reason`）
- **`doctor` 增加 ffmpeg 滤镜可用性检查**：缺 `rubberband` 只能修基频、缺 `loudnorm` 只能修响度，
  缺了就降级并在 stderr 点名，不静默放过
- **新增 21 条单测**（`scripts/test/voice-take.test.mjs`）：ASR 对齐抗错字、文本对不上就不信任（不猜边界）、
  切点吸附到静音、无 ASR 时降级到间隙切句、切出来的句子裁掉首尾静音、WAV 往返一致；
  **新增 8 条**（`scripts/test/voice-anchor.test.mjs`）：锚点取脚本开头且至少一句、累加到目标字数就停、
  空句子跳过、参考音频超 20s 不带转写（带了会被上游 400 拒）、时长未知时保守地不带转写；
  **新增 7 条**（`scripts/test/narrate-fallback.test.mjs`）：默认路径带锚点 + 精确转写 + profile 的 instruct、
  `total_duration` == `narration_duration`、句间停顿真的进轨、降级时 mode 如实变化且写明原因、
  连续降级时根因不被覆盖、锚点超 20s 时请求里确实没有 `ref_text` 且元数据不说谎、
  产物里不留绝对路径与拼接中间件、未知路径直接报错；
  另有 18 条（`scripts/test/audio.test.mjs`）守着归一化不变量：基频估计准（含八度错误）、
  归一化不改时长、离散度收敛、滤镜缺失如实降级（不谎称已归一）、单句失败不拖垮整批、
  残留 tmp 不变成粘性故障；ffmpeg 缺失时显式 skip 而不是静默通过

### 实测（机器实测非估算）

十句教学脚本（男声 profile `e9608a8d`），**全部变体在同一场内生成**（跨容器重启输出不稳定，
跨场比较无效 —— 这条本身是上面「锚点自己合成」那条的来源）：

| 路径 | 说话人两两余弦均值 | **最差一句** | 基频 std | 响度极差 |
|---|---|---|---|---|
| 现状基线（兼容口 + profile） | 0.931 | 0.843 | 14.9 | 3.25 LU |
| **参考音色 + 保留 instruct（默认）** | 0.929 | **0.884** | **12.2** | 2.75 LU |
| 参考音色（丢掉 instruct） | 0.903 | 0.808 | 19.8 | 2.08 LU |

均值与基线持平，但**最差一句最好**、基频最稳、**可复现**（自带精确转写，不依赖服务端 ASR 缓存）、
且免掉 ASR 切句这一整类失败。「每句话都在变」本来就是被最差那句暴露的，所以看最低值比看均值更贴题。

端到端（参考音色法，锚点 48 字 / 7.76s，带精确转写 + profile instruct）：

- 10 句；时间轴 29.68s == 音轨 29.68s（`total_duration` == `narration_duration`）
- 逐句 ASR 反查：8/10 与脚本**逐字**一致，另 2 句是 ASR 写成同音繁体（「递归」→「地歸」，读音相同），音频本身没念错
- 出片 1.3 MB / 32.0s；闸门 **0 error**（1 条 `timeline_track_too_dense` 风格建议，字幕子合成 10 句即触发）、
  26/26 WCAG AA；9s 抽帧字幕与时间轴对齐（显示 s4 念白）、中文字形正常

⚠️ **别拿基频极差当验收指标**：一条录音的谐波分布会让自相关估计器把二次谐波当基频
（实测报成 320 Hz，长时平均频谱显示真实基频约 170 Hz）。判断「像不像同一个人」用耳朵和连续性；
要看数字就用**说话人嵌入的余弦相似度**（WavLM x-vector），别用 F0 极差。

独立对抗审查（冷上下文）判定 FAIL 后修完的复验：

- 54 条单测全过（`narrate-fallback` 7 + `voice-anchor` 8 + `voice-take` 21 + `audio` 18）
- 变异测试：降级链不给原因 / 忽略 20s 门槛 / 不降级 / 谎报 mode / 停顿不进轨 /
  `ref_text_source` 谎报 / `note` 谎报 / `anchor.path` 写绝对路径 / 不清残留锚点 ——
  **9/9 全部被新门禁抓住**（补门禁前是 6/6 全部逃逸）
- 活体复核：`/generate` 传 18.97s 参考 + 转写 → 200；传 25s 参考 + 转写 → **400**
  `clone_ref_too_long`；传 25s 参考**不带**转写 → 200（阈值方向与上游逐条对上）
- 端到端：10 句、`total_duration` 29.68s == `narration_duration` 29.68s、闸门 0 error、
  出片 1.3 MB / 32.0s、9s 抽帧字幕与时间轴对齐且中文字形正常

### 最终复验（第五轮独立审查判 PASS 之后）

- **63 条单测全绿**（`narrate-fallback` 16 + `voice-anchor` 8 + `voice-take` 21 + `audio` 18，**0 skipped** —— 大小写与 junction 两条用例在 Windows 上真跑）
- **独立变异测试 14/14 全部被抓住**（0 逃逸）；审查方另写的 12 个变异 10 抓（2 个逃逸均非产品行为）
- **37 组组合矩阵**（用户输入名 × 位置 in/out/sub/junction × 9 种段 id）→ **0 个问题**
- `npm test` exit 0（pytest 121 passed、node 37 个测试文件、打包清单 1095 文件干净）
- 装机核对：291 个文件逐文件 sha256 **零差异**
- 真实服务端到端（VoiceStudio 0.5.8 / OmniVoice / CUDA 3090 Ti）：`mode=ref-anchor`、
  锚点 43 字 / 6.841s、`ref_text_omitted_reason=null`、`instruct_used=true`、
  stdout `total_duration == narration_duration`、产物目录恰好 7 个文件、`captions.json` 无盘符绝对路径

### 已知边界（下版处理，不阻塞本版发版）

1. **段 id 含路径分隔符会写到输出目录外**（`../escaped` → 文件落在 outDir 外面）。
   **预存在**（自 main 就有 `join(outDir, \`${id}.wav\`)`），本版未引入也未修；触发需要用户自己写出带 `../` 的段 id。
   修法一行：入口拒含 `/` 或 `\` 的段 id
2. symlink / junction 用例**建不起来时是静默通过**（不是 `t.skip()`），换台机器可能变假绿
3. **过度拦截**：名字安全（如 `voice.wav`）的 `--ref-audio` 放在输出目录里也硬拦，无逃生口 —— 取舍，文档已写明
4. `--ref-audio` 指向一个**目录**时不拦，报 `EISDIR` 后诚实降级，但报错不直观
5. 日志文案「时长未知」无断言锁定（观感级）
6. 入口校验在 `mkdirSync` 之后 —— 被拒时多建一个空目录，无害
7. **8.3 短名绕过未实测**（本机不生成 8.3 名；代码层由 `realpathSync` 覆盖）

## 0.28.1

> **修一个装机缺件** —— 0.28.0 首次发布 `my-hyperframes-video-skills` 时，vendor 载荷里
> 上游 `media-use` 包的 `.gitignore` 被 npm 发包**强制剥离**了：它在仓内（git）完整，
> 但装到用户机器上会缺 → 清单说它在、磁盘上没有 → `verify` 报漂移、`check` 报 `added`
> → 「装完即用 + 与上游一致」两条承诺同时失真，而且失效的样子是"一切照跑，只是那个文件不见了"。
> 本版把这类文件改为**清单内联内容声明 + 装机还原**，并加一条机器门禁把这类问题挡住。

### 变更

- **vendor 载荷的 npm 剥离文件：清单内联声明 + 装机还原**
  - 清单新增 `npm_stripped_files` 段：记录 npm 发包会剥掉的文件名（实测 `.gitignore` / `.npmrc` /
    `.npmignore` / `.DS_Store`，`package.json` 的 `files` 点名也没用）的 `path` / `size` / 双哈希 /
    **内联 base64 内容** / `reason`
  - 安装器 `bin/cli.js` 装完技能后按声明**还原**这些文件 —— 内容即上游原件，sha256 与清单一致；
    还原目标做真包含判定（清单可被手改，不给它越界的机会）
  - 引擎 `update --yes` 自动维护这段声明：上游改了内容就重算内联内容，上游新出现这类文件就自动补声明
  - **门禁 V9**（新增）：载荷里出现会被剥掉的文件名而没声明、或声明的内联内容与载荷不一致 → 命中；
    自检补 4 条用例（未声明 / 内容不符 / 声明了但载荷里没有 / 正确声明放行）
  - **教训入册**：「仓内 verify 通过」≠「装机后 verify 通过」—— npm 通道与 git 通道的文件剥离规则不同，
    **两条通道都要验**（本条是装机核对时才暴露的：仓内门禁全绿，装机副本 verify 报缺件）
- **仓根 `.gitignore` 补 `*.tgz`**：`npm pack` 的产物落在仓根（含 3.9MB 载荷），绝不能入库
- **顺带修 `jenkins-cli` 一条跨平台测试红**（不是本版引入的，是本版发版前门禁才暴露的）：
  `tests/test_validate_jenkinsfile.py` 的 `subprocess.run(..., text=True)` 没指定编码，
  Windows 上按 cp1252 解码脚本的 UTF-8 中文输出 → `UnicodeDecodeError` → `r.stdout` 变 `None`
  → `r.stdout + r.stderr` 抛 `TypeError`（Linux/macOS 默认 UTF-8，永远不会暴露）。
  补 `encoding="utf-8"` + `errors="replace"` 后两条用例在 Windows 上也绿

## 0.28.0

> **教学视频生产进 kit + 仓级第三方技能 vendor 机制** —— `my-hyperframes-video-skills`：
> 用 HyperFrames（HTML 原生、确定性渲染，同一份输入永远出同一帧，可进 CI）做视频，
> agent 全程可操作。教学片走「脚本 → 逐句配音 → 字幕轨 → 三子合成 → 中文字体分片 → 闸门 → 本地渲染 MP4」
> 快路径；通用视频（片头 / 竖屏 / 图表动画）走 vendor 进来的官方技能包，自己写 `index.html` + `compositions/`。
>
> 本版同时给仓库装上一套**第三方技能 vendor 机制**（`skill-creator-v2` 的 `vendor-tool.mjs`
> 引擎 + `references/vendor-integration.md` 约定 + `scripts/check-vendor.mjs` 八项门禁）——
> 把「我们不维护的上游技能包」逐字 vendor 进仓内、记清单、跟着上游更新，
> 且**只读**：上游有错去上游提 issue，不在本机改副本。

### 变更

- **新技能 `my-hyperframes-video-skills`（教学视频生产）**
  - **教学片快路径**：一句一个知识点（同时给念白与画面要点）→ 逐句配音 → 时长由此得出、字幕天然帧级对齐
    → 生成标题层/要点层/字幕层三子合成工程 → 中文字体按实际字符拉分片 → 过闸门 → 本地渲染出 MP4
  - **通用视频**：片头 / 竖屏 / 图表动画 / 照现有视频复刻，走 vendor 进来的官方技能包
  - **上游自包含**：HyperFrames 官方技能包（Apache-2.0）已逐字 vendor 进技能内，装完即用、离线可用
  - **只读铁律**：vendor 里是上游原件副本。发现错误去上游提 issue，不在本机改副本——
    改了就变成「上游缺陷私有化」：上游修复永远到不了这里，失效的样子是「守卫不拦了、统计归零」
  - 验收判据：`render` 成功 **且** 抽帧看过、中文字形正常、字幕与配音对齐（`check` 过了不代表画面好看）
- **仓级 vendor 机制（`skill-creator-v2`）**
  - **通用引擎 `scripts/vendor-tool.mjs`**：`init` / `update` / `check` / `generate` / `verify`，
    清单驱动、零依赖、任何技能都能用。清单 schema `vendor-manifest@1`，每文件记双哈希
    （本地 sha256 + git blob sha1；`blob_sha1` **永远取自上游 tree API**，本地算的能被篡改洗白）
  - **约定正文 `references/vendor-integration.md`**：适用/不适用边界、目录规范、清单契约、只读铁律、
    八项门禁表、前置依赖表、三层分工（门禁 V2/V7 管载荷↔清单，引擎 generate/check 管清单↔上游 pinned commit）
  - **仓级门禁 `scripts/check-vendor.mjs`（V1–V8）**：清单合规 / 载荷只读 / 无未登记私货 / 漏记有据 /
    不被 gitignore / 路径不逃逸 / 入库字节不变 / 人类视图在场（PROVENANCE.md），
    已挂进 `npm run check`，自检含**真 git 仓**端到端子用例
  - **母本化流水线 `references/hosting-into-repo.md`**：去本机化三类、登记五处、门禁分家归因、装机 sha256 核对
  - **三层合起来才是「载荷 == 上游」**：少一层就退化成自证（篡改载荷 → 重算清单 → 只读门禁全绿）
- **修 vendor 引擎与门禁的五处洞**
  - **`update` 半更新缺陷（高）**：落盘后回调 `generate` 重算清单，而 `generate` 的第一道闸正是
    「载荷 vs 现有清单」的漂移检查——载荷已换新版、清单还是旧的，必然误报并拒绝写盘，
    留下「载荷新 + 清单旧」的自相矛盾状态，且文档指向的补救命令同样失败。改为直调 `buildPackages`
    （与 generate 共用同一份合成逻辑，只是不含那道漂移闸），并一次性刷新清单里所有带 commit 的链接
  - **V3 根层只管文件（中）**：往 vendor 根层塞一个目录（连同里面的私货）对八项检查完全隐形，
    门禁仍宣称「无未登记私货」= **文档口径强于实现**。现在文件与目录都查
  - **`check` 把「没问到」报成「已是最新」（低）**：取不到上游 release 时 `up_to_date` 置 `null`（未知），
    版本比较改按 commit 判定（用 sha 锁定时不再误报「上游有新版」）
  - **`resolveRef` 死代码（低）**：原先只认 tag，`update --ref <commit sha>` 恒 404，
    tarball 的 sha 分支永远走不到。现在认裸 commit sha
  - **退出码与 `ok` 字段不一致**：原先 verify/check 发现问题却退 0，调用方一 `&&` 就把失败串过去了
    ——现在 ok=false 一律退非零
- **README / package.json 门面同步**：技能数 29 → 33（导语、mindmap、技能表、详解、仓库结构五面全对账）

## 0.27.0

> **社媒视频下载采集进 kit** —— `social-media-video-download`：给一个抖音/B站/百度视频链接
> 直接下载到配置目录（按作者分文件夹 + Civitai 式同名 `.json` 元数据 sidecar + 封面），
> 不经浏览器扩展、不碰用户日常浏览器会话。抖音走独立无头 Chrome（未登录可下公开作品），
> B站复用 yt-dlp 引擎（匿名实测 1080p），百度 vsearch 聚合页从播放埋点提取原链后复用 B站流程。
>
> 本版同时修一处安装器缺陷：`install --force` 的剪枝会删掉技能目录里的 `.env`
> （`SKIP_NAMES` 未含 `.env`），导致用户配在技能目录的配置在每次重装时被静默清空——
> 与 AGENTS.md 宣传的「技能目录 .env」第三级查找冲突。`.env` 现已列入剪枝保护名单。

## 0.26.2

> **KB 检索能按「内容领域」过滤了** —— `kb-rag --domain`，领域取自条目 frontmatter。
> 本版同时补上两处版本纪律：0.26.1 的 tarball 与 main 不同源（kb-rag 的 domain 改动
> 在 publish 之后落进 main 且没 bump 版本），以及 CHANGELOG 的版本段顺序错乱。

### 变更

- **`kb-rag` 新增 `--domain`（按内容领域过滤，单值或多值）**
  - **domain 来源 = frontmatter**：`--domain` 只认 KB 条目 frontmatter 的 `domain` 字段
    （受控枚举，缺失按「通用」）；枚举全表与 doc_type 权威级表见 kb-distill
    `references/collection-entry-contract.md`。`domain`（内容领域）与 `doc_type`（权威级）**正交**，两者都要有
  - **同条去重（始终生效）**：一次命中只回**一条知识**（一个条目目录 = 一条，
    `note.md` 与 `transcript.md` 同属一条）—— 同一条只留分数最高的那块，
    避免一篇内容的多块占满 top-N 把其他语料挤出去；要整篇用 `--full`
  - **存量索引首次重嵌**：升级后第一次 ingest 会把老 chunk 重嵌一次补上 domain 元数据
    （老记录没有 domain 字段，chroma 过滤不命中缺字段的记录）——一次性开销，不是故障
  - **索引读不出来 = 重建索引目录**：报 `Error loading hnsw index` /
    `Error sending backfill request to compactor` 时，是 chroma 的 HNSW 段没落盘
    （索引目录被污染/写盘中断），不是语料坏了：删掉 `<KB根>/.kb/chroma` 重跑 ingest 即可
  - 连带更新 `kb-mcp` 与 `kb-flow` 的参数透传与用例（`kb_flow.test.mjs`、`test_domain.py`）
- **版本纪律修正**
  - 0.26.1 的 tarball 与 main 不同源：kb-rag 的 domain 改动在 publish 之后落进 main 且未 bump 版本，
    导致两份不同内容都声称 0.26.1 —— 本版起每个 commit 都带版本号
  - CHANGELOG 版本段顺序修正：0.25.4 原先压在 0.26.1/0.26.0 之上，现按版本倒序排列

## 0.26.1

> **「删本地原件」这一步也得是脚本** —— 用户会反复用这套流程，手搓一遍就是「不手搓轮子」的破窗。

### 新增

- **`baidu-netdisk-mcp/scripts/prune-local.mjs`（新）**：清本地模型原件，**默认 dry-run**（只列清单，加 `--yes` 才删）。
  三道关，缺一不可：① 远端与台账逐条对得上（调 `verify-remote`，走独立路径）
  ② 本地文件的 sha256 == 包内 manifest 记的那个 sha256（证明「归档的就是这个文件」）
  ③ 台账里有「真传过字节」的记录。只删**模型文件**（含同名附件），**目录结构保留**。
  实测：把一个还原出来的模型放回原路径 → 脚本准确认出并列入清单 → `--yes` 后删除、目录结构仍在

## 0.26.0

> **把这一轮的经验立成规则，而不是留在会话里** —— 规则不对，下次还会犯同样的错。
> 同时把「迁移闭环」的判定与抽查固化成两个脚本，让这套流程可以反复用。

### 新增

- **`skill-creator-v2/references/extending-skills.md`（新）**：给已有技能加能力的前置流程 ——
  动手前把「被它影响的不变式」列出来逐条核对，并把每条变成机器能判的检查。
  起因：给 `baidu-netdisk-mcp` 加「模型库迁移」时，重新打包改了字节 → 断点续传作废 → 已传的片白传；
  而「续传前提是文件不变」**就写在同一技能的 references 里，还带着 2026-11-28 的实测记录**。
  三条可直接抄的规则：① 技能里已记过的坑不要在新能力里重犯 ② 一个机制的「前提」是接口契约的一部分
  ③「我以为它会」不是理由
- **`skill-creator-v2/references/quality-gates.md`** 补两条必须机器判的：
  ① 能数出来的数字不许靠人同步（反例条数漂了没人发现）② 读数据时「静默跳过」比「报错」更危险
  （台账第一行带 BOM → JSON.parse 抛 → 被静默跳过 → 汇总表选错记录 → **零报错但哈希对不上**）
- **`baidu-netdisk-mcp/scripts/verify-remote.mjs`（新）**：「同步真的完成了吗」的判定器 ——
  用 openapi `list` 另走一遍远端整棵树（独立路径，不信迁移自己的日志），按路径分组求和与台账逐条比对；
  缺/大小不符都报出来，exit 0/1/2
- **`baidu-netdisk-mcp/scripts/restore-check.mjs`（新）**：抽查恢复 ——
  下载全部分卷 → 合并 → 解包 → 逐文件 sha256 → 再独立校验一次「还原文件 sha256 == 台账期望」；
  判据是 sha256 相等，不一致 exit 1
- **`baidu-netdisk-mcp/SKILL.md` 新增「传输/迁移层的不变式」表**（判断依据下）：
  断点续传的前提是文件 sha256 不变 / 百度单文件上限 4G·8G·16G / 幂等查重用基名 /
  台账是唯一事实源 / 读台账要剥 BOM 且失败要报数 / 压缩对模型权重省不了空间
- **`baidu-netdisk-mcp/references/model-migration.md`** 补「完整闭环」一节：
  迁移 → 判定完成 → 删本地 → 抽查恢复（四步各有机器判据），以及三种形态（单卷 / 多卷 / 最大包）都要试
- **`skill-creator-v2` 新增 `requires-optional: baidu-netdisk-mcp`**（新文档里点了具体技能 → 依赖要声明）

### 变更

- **`baidu-netdisk-mcp/scripts/model-backup.mjs`**：台账读取剥 BOM；**解析失败的行要报数**（不再静默跳过）；
  台账里同一模型有多条记录时，同步表选「真传过字节」的那条
- 自检 123 → **124 项断言**（新增 BOM 用例）

## 0.25.4

> **测试与门禁：范围可以锁定，卡住能判定**。此前只有「全量」一档
> （改一个技能也要跑 30 个技能的门禁与测试链），且卡住时只会干等到 15 分钟看门狗，
> 最后报一句「失败：1 个批次未过」——不说是哪个文件、是不是环境问题。

### 变更

- **新增项目技能 `scoped-test`**（`.agents/skills/scoped-test/`，项目专属、不随 npm 包分发）：
  - `scripts/test-changed.mjs` —— 按 git 变更圈定范围：改动落在 `skills/<X>/` → 只跑 X；
    改动落在**影响面不可判**的文件（package.json / 门禁脚本 / standards.json / AGENTS.md / bin / README）
    → 回落全量；无改动 → 无事可做。改动集合 = 已提交未推 + 暂存 + 工作区（只看 base...HEAD 会漏未提交的）
  - 复用仓根已有的 `check-skill.mjs`（0.4s vs 全仓 25.4s），不重写任何判定逻辑
  - npm 入口：`npm run test:changed`（按改动跑）/ `npm run test:scope:list`（只列范围）
- **`scripts/run-tests.mjs` 两级看门狗**（此前只有 15 分钟批次超时，且超时报错不可判定）：
  - 单用例：`node --test` 默认**无超时**（Infinity），一个卡死的用例拖死整批 →
    加 `--test-timeout`（120s = 实测最慢单用例 14.2s 的 8 倍余量），node 自己点名卡住的用例与文件
  - 批次：超时 15min → **2min**；到点后**逐文件隔离复跑**给出判定
    （`判定=真挂死，卡在：<文件>` / `判定=环境饱和`——不是用例失败，别改代码），
    找到第一个卡住的就停（隔离本身不能变成新的长等）
  - 退出码三态（gate-craft §输出契约）：**0 干净 / 1 有命中 / 2 环境错误**
- **`skills/win-shell-craft` 新增反例 11**：门禁卡住的三分类（真挂死 / 环境饱和 / 管道缓冲假象）
  + 定位手法（查真状态源看 CPU 涨不涨、隔离单跑、长链输出重定向到文件再轮询尾部）；
  判定式自检清单补第 12 条

## 0.25.3

> **幂等键没归一化分卷后缀 → 已迁的两个大模型被重传了一次**（真实翻车）。
> 同一根因的另一半（打包字节每次都变 → 断点续传永远作废）也一并修掉，
> 顺手把「反例条数」从文档口径改成**门禁** —— 这条本来就该机器判定。

### 变更

- **修复：分卷包的幂等查重永远匹配不上**。台账里分卷包记的是 `foo.zip.001`，
  查重用的键是 `foo.zip` —— 两个字符串不等，**幂等形同虚设**。
  而分卷模型恰好都是最大的那几个，也就是重传代价最高的。
  修法：查重与台账统一用**基名**（去 `.001`/`.002` 后缀）比较，台账另记 `remotes[]`
- **修复：「远端已有同名同尺寸 → 幂等跳过」时仍把新打包的 sha256 写进台账**。
  跳过意味着**远端还是第一次上传的字节** —— 台账里的哈希必须跟着远端实际内容走，
  不能跟着新算的哈希走。现在标 `upload_skipped`，
  同步表据此选**真传过**的那条记录，而不是简单取最后一条
- **修复：重打包换字节 → 断点续传永远作废**。`transfer.mjs` 的续传条件是
  「本地文件 sha256 与上次一致」，而 manifest 带 `created_at`、暂存副本 mtime 是「现在」、
  归档成员顺序取文件系统返回序 —— 三者都让每次重打包的字节不同，续传条件永远不成立，
  已传的片全部白传。
  修法三条：manifest 的 `created_at` 取**源模型文件的 mtime**、暂存副本 mtime 同步成源文件 mtime
  （`copyFileSync` 不保留 mtime，硬链接保留，统一用 `utimes` 落盘）、归档成员排序；
  外加**同路径且内容未变则直接复用已有包，不重打包**（按 manifest 里的
  `original|size|sha256` 逐项比对判定），复用时 sha256 不变 → 续传直接可用
  - 实测边界：`zip -P`（ZipCrypto）每个成员带 12 字节随机头，**加密包不可能字节相同**
    （实测差异从第一个加密成员的数据头开始）。所以「两次打包字节一致」不是可断言的命题，
    可断言的是「同路径 + 内容未变 → 复用 → sha256 不变」
- **新增门禁：反例清单的条数不许漂**。做成自检断言（实际条数 vs SKILL.md / INDEX.md 里写的条数），
  并做过变异检验（多加一条反例 → 自检立刻红）。真实翻车：文档写「19 + 14 = 33」，
  实际已经是 20 + 14 = 34，没人发现 —— 这类机器可判定的事不该靠人记得改
- 反例清单实际条数修正为 **20 + 16 = 36**（新增两条：分卷幂等键、同尺寸跳过的哈希归属）
- **新增门禁 ②：打包层不能破坏断点续传** —— 自检里实打实打两次包比对：
  两次 manifest 内容一致、同一路径二次打包走复用且**字节不变**、内容变了必须重打。
  没有 zip 可执行文件的机器上跳过而不是假绿
- 自检 107 → **123 项断言**；变异检验 8 → **10 个 mutant，全部打红**

## 0.25.2

> **机器重启让 10 多小时的模型迁移白跑** —— 这次把「长任务怎么扛住重启」写成三道防线。

### 变更

- `references/model-migration.md` 新增「长任务要能扛住机器重启」一节：三道防线
  （台账幂等跳过已迁模型 / supervisor 看门狗按进程存活度重新拉起 / 开机自启把 supervisor 拉回来）
  - Windows 开机自启的可行路径：`HKCU\...\Run`（非管理员可用）、启动文件夹（要能写）、
    `schtasks /SC ONLOGON`（**需要管理员**，非管理员会 Access denied）
- 记下一条**反直觉但正确**的行为：**重启会作废「上传续传」** ——
  续传要求本地文件 sha256 与上次一致，重新打包后 zip 字节变了（manifest 带 `created_at`），
  sha256 就变了 → 自动作废旧 uploadid 重传。宁可重传，也不能把旧片和新片拼在一起
  （代价：重启前已传的片白传，实测 44/128 与 94/128 片作废）

## 0.25.1

> **两个实测坑写进参考文档**（都是几小时的迁移跑出来的，不是推演出来的）。

### 变更

- **长任务会被宿主的后台命令上限杀掉**：实测迁移进程在**第 10 分钟**被宿主回收 —— bash 父进程还活着，
  node 子进程被单独杀掉，日志里连报错都没有。几小时的迁移必须**脱离父进程**启动
  （Windows：`Start-Process powershell -File driver.ps1 -WindowStyle Hidden`）；
  脱离后进程能一直跑（证据：父进程被杀后 node 作为孤儿继续跑了 20+ 分钟）
- **别用 `echo "$(date) exit=$?"` 记退出码**：命令替换会把 `$?` 冲成 0，真实退出码要单独存变量
- **并发上传不会提速**：实测两条并发各自 ~2.4–2.8 MB/s、合计仍 ~5.2 MB/s —— 账号总带宽共享。
  并发只能用来让「打包」和「上传」重叠
- 实测基线补齐：打包速度 ~35–50 MB/s（ZipCrypto，21 GB 约 10 分钟）

## 0.25.0

> **迁移完本地原件不删的话，得有一张「网盘在哪」的对照表** —— 0.24.0 的 `migrate` 只管传，
> 这一版补上「传完了怎么找回来」。

### 变更

- **`model-backup.mjs` 新增 `sync-table`**：从台账生成同步表（本地路径 ↔ 网盘路径 ↔ 角色 ↔ 大小 ↔ sha256 ↔ 上传时间），
  分卷的模型标成「（N 卷）」。表是**台账的投影** —— 台账是唯一事实源，不要手改表，要改就改台账重生成
- 找回流程写进 `references/model-migration.md`：`transfer.mjs download` 取包 → `model-backup.mjs restore` 解包还原

## 0.24.0

> **`baidu-netdisk-mcp` 新增「模型库迁移」**：本地模型按角色分类、保留原目录结构、
> 加密压缩后迁到网盘；超百度单文件上限自动分卷。上一版只解决「单个文件怎么传」，
> 这一版解决「整个模型库怎么搬」。

### 变更

- **`model-backup.mjs` 新增 `migrate` 子命令**（`pick`/`pack`/`upload` 一条龙）：
  选模型 → 归类 → 加密打包 → 超限分卷 → 上传 → 记账 → 删本地暂存包
  （**模型原件不动** —— 删原件是人的决定）
- **角色分类法**：分类层 = 角色（llm/diffusion/vae/lora/text-encoder/upscale/speech/matting/
  checkpoint/embedding/clip/controlnet/misc），结构层 = 原始相对路径；
  网盘落点 `/apps/bdpan/model-backup/<角色>/<原结构>/<包名>`
  （LM Studio 的「发布者/模型名」与 ComfyUI 的「角色目录」都原样保住）
- **分卷**：百度单文件上限 普通 4G / 会员 8G / 超级会员 16G —— 超限的包切 `.001 .002 …`，
  4 GiB 一卷在所有档位都安全；`restore` 自动先合并分卷再解压
- **投影头归组**：`mmproj-*` / `*.mmproj-f16` 是主权重的一部分，不再被当成独立模型
- **扫描有界**：深度 8 / 条目 20000 双上限，触顶时明确报「结果不完整」——
  原来的 `collect()` 是无界递归，能扫穿整个磁盘
- **迁移幂等**：台账里已迁过的模型直接跳过 —— 中途挂了重跑不重复传，两条并行任务也不会抢同一个模型
- **新增 `references/model-migration.md`**：分类法判定顺序、落点实例、命令与选项、
  实测速度（~5.1 MB/s）与压缩率（模型权重约 100%，压缩的价值是「一个模型一个包 + manifest + 可还原」）
- 自检 71 → 100 项断言；新增逻辑做过变异检验（8 个 mutant 全部被自测打红）

## 0.23.0

> **`git-conflict-craft` 把「语义碰撞藏在自动合并区」从一句提醒落成可判定检查**（issue #47，
> 来源是一次 2829 文件真实合并——11 个冲突文件都不是难点，差点出错的全部在自动合并成功的 46 个文件里）。

### 变更

- **第 1 步给命令**：`git merge-tree --write-tree --name-only` 预演冲突面；
  合并中用 `comm -12` 求两侧都改过的文件清单（= 真冲突 + 自动合并风险区，`git status` 的 UU 列表看不到后者）
- **第 2 步新增撞号检查**：按编号记账的机制（数据库迁移 / schema / 协议 / API 版本 / 任务序号）
  两侧各自新增同一编号时 git 无感、运行期静默错乱；处置 = 保留已发布编号链 + 分支侧改号 + 账本改写 + 回归测试
- **第 3 步语义碰撞落成判定**：两侧 hunk 头（`@@` 自带函数名）落在同一函数 → 合并结果必须整读，
  核对注释/文档字符串/常量名/日志文案是否还在描述旁边的取值（相邻不同行的注释与取值会静默共存而自相矛盾）；
  「不发明新行为」改为分层口径——为已存在的状态补兼容处理（账本改写/字段别名/旧数据回填）不算发明
- **第 4 步新增环境假失败甄别**（CRLF 检出 → embed sha256 panic / gofmt 全红 / runner 自崩：
  `git show HEAD:<path> | sha256sum` vs 工作区，blob 对工作区错 = 换行符假失败，换环境不改代码）
  与失真引用回扫（改过编号后 `git grep` 全仓——旧文案只在单侧改过的文件里，git 不提醒）
- **新增 `references/real-cases.md`**：四个实测案例带可复现命令与更正记录
  （media_probe 注释/取值失配、迁移 111/120 撞号与账本改写、CRLF 三连、Schema 111 文档失真）

## 0.22.1

> **git 两个冲突域技能互划边界**：解冲突的组织方式同源，取舍语义分家——顺带把
> git-selective-branch-sync 补进职责登记。

### 变更

- **`git-conflict-craft` ↔ `git-selective-branch-sync` 互划边界**：解冲突的**组织方式**
  （一次读全双方变更 diff、以文件为单位解算）两边同源；**取舍语义分家**——conflict-craft
  是「保留双方意图」的二相语义（有意全量合并），selective 是台账驱动的块级三方取舍
  （允许「这个块两边都不要」），**NEVER** 互套原则；git 原生 merge/rebase 卡冲突走
  conflict-craft，脚本落盘 marker 的选择性搬运走 selective
- **`git-selective-branch-sync` 补职责登记**：`owns: [selective-branch-porting]` +
  `requires-optional: [git-conflict-craft]`（14/30 已声明，棘轮 16=基线）
- package.json description 补「git 冲突解算（merge/rebase 通用）」词条

## 0.22.0

> **把「检查器可信度＝假阴性率」落到机器**：上一版发布后，一轮三路只读审计（30 提交）与
> 三组 issue（#36–#42）修复沉淀为批量收敛——两个新方法论技能（win-shell-craft / gate-craft）、
> media-study 按「笔记入库 / 学习计划」拆分、七技能行为修复、README 按单一事实来源精简。

### 变更

- **新技能 `win-shell-craft`**：Windows/Git Bash/MSYS 环境坑铁律与 8 个翻车案例——
  stdin 管道挂死（后台跑 npm 链必须喂 EOF+限时）、grep 引擎风味假阴性、MSYS 参数折叠、
  printf 转义、原生 git 路径形态、usage 切片联动
- **新技能 `gate-craft`**：检查器/审计工程铁律与 10 个案例——路径防逃逸真包含、截断视图禁删、
  活实例探测替代目录存在、selftest 契约、「进了门禁」可验证、豁免标记双消费者、文档口径四反模式
- **`media-study` 拆分（#40/#42 P0）**：收窄为「媒体→笔记+标签+入库」（去画像问卷，意图分流表）；
  新技能 `study-plan` 收编学习包规范（输入=笔记非媒体，画像问卷合法位，不可溯源打回）；
  时间戳契约统一 `[mm:ss]`（kb-rag 抽 t_start 前提）且自检 TS_RE 收紧到包裹形态
- **行为修复（审计确认项）**：kb-rag ingest 截断轮跳过 deletes（防静默删向量）｜kb_fetch 兄弟
  前缀逃逸改 relative_to 真包含｜kb-flow doctor 缺 .gitignore 不崩｜check:skill 真开反馈形态校验
  +三技能自身自检拾取｜switch-nginx 相对二进制不采用、`-T` 失败单报、`-t` 失败显式退出｜
  pkg.sh 多候选措辞｜transfer 上传前远端同名幂等检查（防服务端静默改名 x(1)）
- **文档口径（#41 + 审计 P1）**：doc-map-manager frontmatter 块列表落地 + 空标签告警 +
  `--tag` 检索入口；README 死技能行清除；limits.md 权威表与已修代码对齐
- **README 按单一事实来源精简**：详解节删与一览表重复的「用法」段（555→483 行），
  修顶部旧计数与 kb-mcp 工具面残留

## 0.21.0

> **职责登记与依赖方向下沉为门禁**：此前「单一权威 / 依赖单向」只存在于三处 prose
>（AGENTS.md / skill-creator-v2 §2.4 / cli-product.md §0）而机械执行为零；
> 本版按宪法（vibe-coding-standards §1 规则四归宿）把机器可判的部分做成 `check-skill-graph` 门禁。

### 变更

- **新门禁 `scripts/check-skill-graph.mjs`**（已接 `npm run check`，pre-commit 即拦），五项检查全机器可判：
  G0 声明指向真实技能（拦 typo）｜G1 owns 能力键全仓唯一（单一权威的机器面）｜
  G2 提及即声明（已声明技能的文件提到别的技能名必须落进 requires-skills / requires-optional，
  硬=主路径必需、软=增强腿/文档指针）｜G3 硬依赖无环（optional 不参与：可降级腿允许互指）｜
  G4 未登记棘轮（缺 owns 的技能数 ≤ 实测基线 16，只减不增——新增技能必须自带声明）。
  自带 `--selftest` 夹具自检；豁免走 `scripts/gates/EXCEPTIONS.md` 登记 `gate-skill-graph`。
- **校验器放行职责登记键**（skill_schema.py）：frontmatter 允许 `owns` / `requires-skills` / `requires-optional`
  并做形状校验（非空字符串列表；空 owns 不算登记）。存量 9 技能完成首期声明
  （kb 五件套 + web-harvest / media-study / doc-map-manager / skill-creator-v2 / vibe-coding-standards），
  实测跨技能提及 175 处全部落在声明内、硬依赖图无环；红测六项（G1–G4 + 形状两例）全部证明能拦。
- **docmap↔kb-rag 语义检索真收敛**（此前只有一行边界声明，`--semantic` 与 kb-rag `--nav` 实际并存）：
  分工定为「docmap 管『找哪篇』（docs/ 项目文档文件级 `--semantic` + 关键词层），kb-rag 管『哪段话』
  （KB 语料块级召回 + `--nav` 标题导航）」——双方 SKILL.md 边界、用法表、README 门面四处改一致。
- **死键 `DOCMAP_SCRIPT` 全链清除**：kb-rag 关键词腿改进程内 rapidfuzz 后已无任何功能消费方
  （kb.mjs 仅 config 面显示），从 kb-rag SKILL.md / .env.example / kb-flow pipeline-map 移除，
  kb.mjs config 行改为同级探测事实展示。
- **kb-rag 修复三件**：① ingest 标题向量重复写入（两遍遍历做同一件事）删一遍；
  ② `kb_titles` collection 补「模型/backend 切换 ⇒ 重建」语义（此前不随 `--rebuild` 重建，
  切维度不同的模型 `--nav` 直接报错、已删文件留孤儿标题向量）；③ 过期 docstring 更新
  （sentence-transformers→fastembed 实情、关键词腿已内置）。
- **kb-flow pipeline-map / kb-flow SKILL.md**：KB_PYTHON 依赖描述改为 chromadb+fastembed 实情。
- **经验回填**（skill-creator-v2 references/cli-product.md §5）：「判空别用对象的布尔值」
  （`Path('')` 是 `Path('.')` 且为真，`Path(env) or default` 永远取前者——docmap 关键词腿整条哑火的真因，带出处）。
- **AGENTS.md**：「技能职责隔离与依赖方向」收敛为判断指引 + 门禁指针（机器可验证的不再 prose 复写，
  依 vibe-coding-standards §1.1「linter/hook 已强制的禁写」）。

## 0.20.0

> **一个能力入库**：`website-helper-skill` 抢救回 `scripts/dns-add.py` —— 只改 DNS、不动 Nginx/SSL。
> （0.18.1–0.19.1 已发布但未记档，此处不补历史。）

### 变更

- **`website-helper-skill` 新增 `scripts/dns-add.py`**：`publish deploy` 是 DNS + Nginx + SSL 一条龙；
  当 Nginx 与 SSL 由别的体系管时（如 deploy-services 包的 vhost、已签好的证书），用这个脚本单独加 / 改 A 记录，幂等
  - 凭据取全局 `~/.agents/.env`，支持第二把钥匙（`ALIYUN_ACCESS_KEY_ID_2`）
  - **权限自证**：逐把候选钥匙用域级只读 API `DescribeDomainRecords` 探测目标域名，
    403 = 该钥匙策略不覆盖此域，换下一把；全部不覆盖就报错，绝不跨账号动域名
    （不能用账号级 `DescribeDomains` 自证，域级策略下它必然 403）
  - `references/field-notes.md` §7：403 Forbidden.RAM 的真因是 RAM 子账号自定义策略的
    `Resource` 没覆盖目标域名，解法是改自定义策略而不是挂系统策略
  - 这段能力原先只存在于全局安装副本里，母本从未有过 —— 已搬进母本，真实域名与 IP 换成占位符
- **`skill-creator-v2` 新增 `references/cli-product.md`（CLI 产品分叉判据）与
  `references/windows-cli-pitfalls.md`（Windows CLI 落地坑清单）**（内容已随 0.19.1 分发，此处补记档）

## 0.18.0

> **破坏性变更：Rule 层退役，`rules-layer-governance` 技能除名，整体并入 `vibe-coding-standards`。**
> 依据：AGENTS.md 开放标准（23+ 工具原生支持）与 Anthropic Agent Skills 的 progressive disclosure 路线；
> 规则收敛为四归宿，Always-on 预算只留给跨领域铁律。

### 变更

- **规则归宿改为四分法**（`vibe-coding-standards` SKILL.md §1）：通用铁律→AGENTS.md Non-negotiables（≤5，always-on）｜领域铁律→所属 skill 的 Constraints 节（skill 触发时生效，description 触发词是承重墙）｜流程工艺→skill 主体 + references/｜机器可验证→门禁脚本/hooks。裁决链改为「用户指令 > AGENTS.md > skill/subagent」，**门禁不进裁决链**（执行层，运行时不可被 prose 解除）。
- **文档门禁改为容忍模型**（`standards.json` v2.1.0 新增 `doc_gate`）：判定线 = 基准 × 容忍指数 1.5，**全 warn 不阻断**——AGENTS.md 300 / SKILL.md 225 / Subagent 300 / references 450。线内沉默、太离谱的被检测出来交人裁决；`validate_skill.py` 的 body.length / reference.length 与 `validate_vibe_docs.sh` 的行数检查同步降为 warn。写作基准不变（AGENTS.md 参考 80、官方目标 200；SKILL.md 150；Subagent 200；references 300）。地图纪律收紧：完整递归目录树/依赖清单禁内联（`ls` 能拿到的不写），linter/hook 已强制的禁写。
- **`rules-layer-governance` 并入 `vibe-coding-standards`**：治理六步（盘点→立法→模板化→下沉→复核→记账）、出处制、单一归宿、门禁下沉工艺（ratchet / EXCEPTIONS / 6 坑）、三向语义保真复核全部保留——references 迁移：`gate-authoring.md` / `legislation-protocol.md` / `verification.md` + `templates/`（gate-script.sh、check-dead-refs.sh）原样迁入；description 保留原触发词（规则治理/瘦身/门禁/死引用等）。
- **存量 Rule 文件退役路径**：新增 `references/rule-retirement.md`（分流判定表 + 迁移六步 + .mdc frontmatter 特有内容处置）；`rule-writing-craft.md` 改造为 `rule-craft.md`（去 .mdc 绑定，工艺适用于铁律/Constraints/门禁口径编写）。
- **门禁与消费方同步**：`standards.json` 删除 `rule` 档；`validate_vibe_docs.sh` 去掉 Rule .mdc 检查、地图关键词改为「技术栈/启动命令/入口/模块/架构」；`check-skill.mjs` / `gates/harness-check.mjs` / `skill-creator-v2/evals/run-evals.mjs` 的 check-dead-refs 路径改指新位置；`EXCEPTIONS.md` 登记节同步。
- **README 同步**：`rules-layer-governance` 从五面清单移除，`web-harvest` 补录（修复 21/22 漂移）；技能总数 22→21。

### 已装用户的处置

- 删除旧技能目录：`rm -rf ~/.agents/skills/rules-layer-governance`
- 重装合并后的技能：`npx holy-agents-kits@latest install vibe-coding-standards --force`
- 项目里有 rules/*.mdc、.cursorrules 的，按新宪法 §7 判定表分流；工具原生规则层（.cursor/rules、.claude/rules）不归仓库管，保持一层指向 AGENTS.md 的转发指针即可。

## 0.17.0

> **补 `baidu-netdisk-mcp` 的上传幂等口径。** 真实事故：归档 10 个仓到网盘，
> 两轮上传在远端堆出 4 个 `xxx(1).zip` 副本（其中一个 276 MB），用户完全无感知。

### 变更

- **上传幂等：同名必变 `x(1).ext`，上传前必须先查远端**（`references/transfer-protocol.md` §三之二）
  - 机制：`precreate` 传 `path`（完整目标路径），百度网盘对已存在路径**不覆盖、不报错，
    静默改名成 `x(1).ext` 另存** → 「远端已存在」这个检查永远命中不了，每轮堆一份副本
  - `transfer.mjs upload` 内部那套「目标已存在且大小一致 → 跳过」只判**本地临时文件**
    （续传场景），**不覆盖远端同名**的情况
  - 正确做法：`listDir` 拉远端文件名集合 → **按文件名**命中就跳过
    （不要按 sha256 判：重新打包的 zip 字节会变，sha256 变了但语义是同一个文件，
    按 sha256 判会误判成「该传」→ 又堆一份）
  - 已堆积副本的清理：`filemanager?op=delete` 用网盘 API 的 access_token 一律
    `errno:2`（四种参数组合实测，含/不含括号都试过）；删除能力在 MCP 的 `file_delete` 上。
    按本技能治理口径**默认隔离而非删除** —— 用 `baidu-netdisk-move.mjs` 移到 `/90_待清理/`（实测 5 项一次全成）
- **反例清单新增一条**（`references/counter-examples.md`）：
  「以为『远端已存在同名文件』能被上传侧拦住」—— 看着像幂等闸门的那句跳过，
  判的是本地临时文件，不是远端同名

## 0.16.0

> **修 `github-kownledge-helper` 的 clone 三处能力缺口 + 新增 `add-batch` 批量收录。**
> 真实事故倒逼：归档 10 个 GitHub 仓时本机到 GitHub 只有 ~1 MB/s，完整 clone 大仓必然失败。

### 变更

- **clone 超时可配**（`add`）
  - 原 `add.mjs` 把 clone 超时硬编码 10 分钟 → 大仓在慢速网络下 100% 超时
  - 改为默认 60 分钟，`--timeout <分钟>` 覆盖
- **超时时杀整棵进程树**（`lib/git.mjs`）
  - 原实现只 kill 直接子进程 → 留下孤儿 `git-remote-https` / `git index-pack` 继续下载；
    父命令已判失败、后续写 manifest 不执行，而 git clone 失败时又自删目标目录，**已下载数据全丢**
  - 新增 `killTree()`：Windows `taskkill /T /F`，POSIX 靠独立进程组（`detached` spawn）
- **落地 rules.md §4.5 承诺的浅克隆降级**（新 `lib/cloneStrategy.mjs`）
  - 规则早就写了「连续失败可降级为浅克隆重试」，代码里没有实现 —— 规则与实现脱节
  - 现在：完整 clone 失败自动降级 `--depth 1 --single-branch` 重试；`--shallow` 可直接浅克隆
  - 实测 orca 完整 clone 3.7 GB / 默认分支工作树 263 MB，**差 14 倍几乎全在 `refs/pull/*` 与侧分支上**
- **新增 `add-batch` 批量收录命令**
  - 多仓收录排成一条流水线：顺序执行（不并发打满网络）、已收录自动跳过（**断点续跑**）、
    单仓失败不中断整批、结束统一收口 manifest
  - 不必再手动逐个 `add` 重跑
- **失败必清半成品目录**（rules.md §4.4 原本只写在规则里，没落到代码）
- 文档同步：`rules.md §4` 补第 6–9 条、`workflows.md §1` 决策树、`commands.md`、`SKILL.md`
- 测试：`github-kownledge-helper` 94 → 112 全绿（新增 `cloneStrategy` 11 例 + `addBatch` 7 例）

## 0.15.0

> **新增一个技能**：`video-study` —— 把一个视频（课程/技术分享/讲座/教程/播客）加工成
> 可直接用的学习材料。技能数 20 → 21。本版同时补齐该技能实战跑出的 10 处落地步骤（issue #33）。

### 变更

- **新增 `video-study` —— 视频学习加工**
  - 产出 = `<视频名>/` 一个目录：图文笔记 `note.md`（屏幕内容配口播要点，按章节编排、
    全带时间戳）+ 结构化学习包 `study/`（必产导航/逐主题原理深挖/术语速查，
    概念迁移表、题库、动手验收标准、前置知识清单按学习者画像裁剪）
  - **机械层复用宿主已有视频工具**（video-agent-kit 转写与采样、video2code、宿主自带多模态 ASR、ffmpeg 降级），
    不手搓 ASR；既无 ASR 又无字幕文件才停下报告
  - 纪律：数字必须可溯源到视频原话或画面；需要学习者本人真实经历处用 `[填空]` 占位不代填；
    原理篇必须答「为什么这样设计 + 什么时候失效」
  - 自带一个只读自检脚本（`scripts/check-output.py`），无凭据、不联网
- **补齐 video-study 的 10 处可执行步骤（issue #33，一次真实竖屏视频跑通后归纳）**
  - **时间戳来源写死优先级**：画面编号卡/章节标题卡 > 烧录字幕 > 转写自带时间轴；
    转写只有整段文本时禁止「按时间轴提问」猜秒数（实测偏 5–10 秒，片尾还会超出视频总长）
  - `references/video-tools.md` 新增「字幕带 → 逐秒表」：crop 窗口与余量（H*0.2 高、H*0.64 起）、
    2 秒粒度、drawtext 字体按平台解析、`tile` 拼页正确写法（`page_%02d.jpg` + `-vsync 0`，
    不设 `-frames:v`/`-update 1`，否则只剩最后一页）
  - 工具路径补第四档「宿主自带多模态 / ASR」，排在 video2code 与裸 ffmpeg 之间；
    「停下」收紧为「既无 ASR 又无现成字幕文件」
  - 章节边界按画面 `No.N` 编号卡切，不按口播句子切（实测口播早 3–8 秒）
  - 取帧细则：数字类取动画停稳后 1–2 秒；关键帧走「候选 → 联系表 → 原分辨率重抽」
  - 画像只决定 Step 4 的选配模块，必产三件不阻塞开工（问卷与机械活并行）
  - Step 4 增事实来源优先级：画面底部「来源：」标注行 > 视频正文 > 联网补证；
    仓库路径先用 GitHub API 核验存在性（404 时以画面标注为准并核对拼写大小写）
  - 新增 `scripts/check-output.py`：Step 5 四类机械项一次跑完（引用帧存在 / study 文件都被导航 /
    讲点都带时间戳 / 术语条数与 README 宣称一致），退出码 0 全过、1 有失败、2 目录结构不对
- **纪律口径统一（入库评审）**：SKILL.md 内联摘要与 spec 同为「四条纪律」——第 4 条「不虚构」
  此前只在 spec 里，标题与内联都还是「三条」

## 0.14.0

> **新增两个技能**：一个把 GitHub 仓库变成可检索的本地知识库（`github-kownledge-helper`），
> 一个把「存到哪都行」的介质差异彻底屏蔽掉（`generic-storage-sync`）。两者**零代码耦合**，
> 跨技能调用只留命令指针。技能数 18 → 20。

### 变更

- **新增 `github-kownledge-helper` —— 本地 GitHub 仓库管家**
  - 收录 / 更新 / 一键全更：`add` `update` `update-all` 走 ff-only，**绝不改第三方仓库源码**
  - 知识沉淀：顶层文档同步到 `docs/`、建索引与文档地图、`manifest.json` 作唯一事实源（原子写入）
  - 实测答疑：`query` 用本地 git 实测回答 commit / tag / 版本号，附新鲜度标注（🟢/🟡/🔴）
  - 镜像：`sync-to <repo> <绝对路径>` 含 `.git`，可把单个仓搬去任意盘
  - 零构建零依赖：原生 `.mjs` + Node ≥22 内置模块，**94 个用例**
- **新增 `generic-storage-sync` —— 通用异构存储同步**
  - **介质透明**：上层只认「快照实体」，底层是物理盘 / 挂载盘 / SFTP / SMB / 网盘都一样
  - 打包与推送：`pack` 出 git bundle + SHA-256，`push` 两阶段提交，`pull` 拉回还原，
    崩溃后凭远端 `.ghh-index.json` 重建本地索引
  - **索引只记每仓当前版本**，历史版本清单以**介质目录**为准 —— 淘汰判定靠「介质目录 + 索引记账」
    组装，不靠索引猜
  - **物理删除只有一个出口**：`clean-trash --yes` 且冷却期满（窗口 `[0, TTL)`，恰好等于 TTL 即到期）
    才真正删文件；其它路径一律软删除进 `.trash/`。`prune` / `clean-trash` 默认 dry-run，
    只报清单与可释放字节数
  - **驱动 SPI 抽象**：新介质继承 `BaseDriver` 即可接入，必须跑通技能自带的合规套件；
    百度 / 夸克驱动由对应 Agent 实现（本版只交付契约与套件）
  - 零构建零依赖：原生 `.mjs` + Node ≥18 内置模块，**110 个用例**
- **门面同步**：README 导语 / mindmap / 技能一览表 / 详解节 / 仓库结构 五处补齐，
  标题「十八个技能」→「**二十个技能**」，`check-readme-sync.mjs` 四面全对账通过
- **测试接入门禁**：两个技能的 204 个用例接进 `npm test`，不再是「装了但没人跑」
- **版本**：0.13.3 → 0.14.0

### 入库评审修复（2026-11-28，未发布即修，随本版发出）

- **github-kownledge-helper**
  - `parseOrigin` 不认 SSH remote（`git@host:owner/repo`）→ 坏 owner 污染 manifest 唯一事实源；
    改为复用 `parseRepoInput`（嵌套路径回退保留）
  - **首装死锁**：`load_env` 硬性要求 manifest.json 存在而 sync-manifest 自身也崩 →
    改 warn 不阻断 + 空清单自举，全新项目（连 repos/ 都没有）`sync-manifest` 也能跑通
  - `query` 位置参数误吞 flag 值（`--limit 5 myrepo` → repo='5'）+ flag 值与 repo 同名回退
  - `cli.mjs` 命令体异常裸堆栈 → ✗ 兜底；`update-all` 汇总打两遍去重；终行恢复总耗时
  - `listTags` 每 tag 3 次子进程 → 单次 `for-each-ref`（剥壳字段优先，annotated/lightweight 语义不变）
  - 补 `.env.example`（缺环境变量模板违反仓约）；删除仅测试在养的死代码
- **generic-storage-sync**
  - `clean-trash --yes` 会把「回收站死副本与活快照重名」的活记录误标 purged →
    核销前探测介质根同名活文件，只清死副本不动账本
  - dry-run 有内存副作用（markPurged 改在内存账本上）→ `apply` 门控，纯预演零改动
  - `push({baseCommitSha})` 打增量 bundle 却丢 baseCommitSha 字段 → snapshot 保留该字段，
    `pull` 对增量快照明确拦截并提示先还原 base
  - 删两个死配置（`STORAGE_AUTO_TRASH_ON_PUSH` / `STORAGE_STAGING_TIMEOUT_HOURS`，解析了没消费者）；
    `env.mjs` 双技能「逐字节一致」同源约定恢复

## 0.13.3

> 补丁版：入库评审（2026-11-28）修出的 6 个问题 —— 一个潜在的「再次全绿假成功」漏洞、
> 一个跨扫描口径错位，加三个友好度提升。

### 变更

- **修：`move` 的整批拒绝判定漏了 `errno:12 + info 为空` 的组合**
  上一版硬失败条件豁免了 `errno===12`，但「整批被拒且无逐项 info」正是 12 的表现之一 ——
  这批会滑进幂等回查，可能再次造成「全绿但没传」。
- **修：`deep` 的深度语义错位**
  `depth` 列是**相对各扫描根**的（每次 scan 从 root 记 0），全扫与深扫混在一个库时
  `deep --max-depth=N` 的口径完全不同。改用**绝对层数**（路径斜杠数），与 `dirSizes` 口径一致。
- **修：反例清单计数漂移**
  `counter-examples.md` 拆分后只剩 19 条，SKILL.md/INDEX.md 还写着「33 个」——
  正是评审协议里记录过的 P2 漂移形状。改为「19 + 14 = 33」两个文件各标各的。
- **友好度：切片大小按会员等级自动选**
  `transfer upload/hash` 不给 `--slice` 时调 `uinfo` 探测会员等级（SVIP→32MB，实测
  比 4MB 档快 70%），探测失败回落 4MB 安全档；`model-backup upload` 不再写死 4MB。
  之前写了 `sliceSizeFor()` 却一直没接线 —— 评审抓出的死代码，现在接上了。
- **友好度：`download` 自动按台账校验 sha256**
  不给 `--expect-sha256` 时，自动从台账查这条 remote **上传时**记录的哈希并校验 ——
  「传上去再下回来」的闭环不再需要手工复制哈希。
- **收编：`human()` 三份拷贝并进 `args.mjs`**；`parseLoose`/`extractJson` 挪进
  `xpan-api.mjs` 并导出，selftest 加 10 项断言（含 MCP 实测的截断形状），
  **变异检验确认有牙**（把补括号分支失效，自测立刻红）。

## 0.13.2

> 补丁版：修移动器与盘点器的四个 bug —— 都是**真做一次批量隔离 335 个重复副本**时暴露的。
> 其中一个是「全绿但一次都没传出去」的假成功，值得单独看一眼。

### 变更

- **P0：MCP 返回的 JSON 末尾少一个 `}`，被幂等回查掩盖成「全绿」**
  MCP 的 `file_move` 返回文本**末尾少一个右花括号**（花括号 2 vs 1）→ `JSON.parse` 失败 →
  `info[]` 永远为空 → 每项都判「失败」；而失败后走的幂等回查
  （「源不在 + 目标已在 = 已完成」）又把上一轮搬过的文件判成「已就位」。
  结果：批量搬 335 个文件报「335 成功 0 失败」，**实际一次都没发出去**。
  修：解析改**宽松**（按花括号配对扫出第一个 JSON 对象，缺右括号就补齐再 parse）；
  **调用层被拒（`params error` / `errno:2`）硬失败**，不再落到幂等回查那条路上。
- **P1：MCP 的 `filelist` 参数类型是 JSON 字符串，不是数组**
  传数组 → `params error: (response.body:{"errno":2,...})`，所有项报 `no-info`。
  工具描述写「json串数组」、示例却给数组 —— **以服务端报为准**。
- **P1：批量里一个超大目录会把整批拖垮**
  3 个目录一批（218GB / 228GB / 744GB）→ 3 个全失败；逐个提交后两个小的都成了。
  修：**目录级移动逐个提交**（`async=1` 时步长=1），文件级小批量照旧。
- **P1：扫描不剪掉已消失的路径 → 体量被重复计算**
  隔离搬走 335 个文件（1.35 TB）后重扫，库里体量从 **7.06 TB 涨到 8.45 TB**
  —— 被搬走的文件留下「旧路径 + 新路径」两行，体量算了两遍。
  修：扫描时对**每个确实列到的目录**，删掉「声称是它子项、但实际不在列表里」的行；
  **列举失败时绝不删**（一次网络抖动就会抹掉整棵子树的记录）。
- **补：`async=1` 的「已受理未落地」要区分于「失败」**
  受理成功时服务端返回 `taskid` 且 `info` 为空；脚本改为**轮询到源消失再判定**，
  超时则报「已提交未落地」而不是「失败」。
- **反例清单 29 → 33 条**；`references/api-quirks.md` 补 `errno:-8` 的第二种含义
  （目标已有同名文件，含大小写变体 —— 网盘文件名**大小写不敏感**）。

### 实测

- 335 个重复副本（1.35 TB）隔离完成：目标 `/90_待清理/重复副本/` **335 个文件 / 1.35 TB**，全部源路径已空
- 全量幂等复核 **335/335 成功、0 失败**（且这次是真的解析到了 `info[]`）
- A 档两个陈旧目录（藏语教程 213 GB + Adobe2022全家桶 204 GB）已可逆地隔离到 `/90_待清理/旧内容/`

## 0.13.1

> 补丁版：修 `baidu-netdisk-mcp` 移动器的三个真 bug —— 都是**批量隔离 335 个重复副本**时
> 才暴露出来的（错报失败、文件留在原地、目标目录撞名）。

### 变更

- **P1：幂等回查只查第 1 页 → 已搬好的文件被误报成失败**
  回查用 `file_list` 查目标目录，但**每页只有 10 条**。目标目录有 300+ 项时，
  「目标已在」永远判否 —— 实测 335 项里 **85 项误报失败**（实际全部已隔离）。
  修：回查**翻页拉全量** + **按目录缓存**（逐项翻页会把 335 项变成几千次调用，
  实测跑 10 分钟没完）+ **每批失效目标目录的缓存**（目标内容每批都在变，
  用旧列表还是误判）。
- **P1：批量搬到同一目录，169 项因目标名重名被拒（errno -8）**
  335 个重复副本里有 62 个名字重复（最多的一个 5 份），`ondup:'skip'` 不覆盖 → 直接拒，
  那批文件**留在原地，空间没释放**。
  修：spec 生成时**目标名去重**（同名第二个起加 `__2`/`__3`），且**按小写比较** ——
  网盘文件名**大小写不敏感**（`instantID_x` 与 `instantid_x` 视为同名，这俩撞名也报 -8）。
- **P1：幂等回查只按 spec 里的目标名查 → 上一轮已搬的副本仍被误报**
  上一轮搬过去的副本在隔离区里用的是**原名**，而新一轮 spec 给的是带后缀的名字，
  按新名字查自然查不到。修：回查同时看**源文件的原名**。
- **`filelist` 改为直接传数组**（MCP schema 就是数组，之前传的是 JSON 字符串）。
- **反例清单 27 → 29 条**，新增两条：批量隔离时忘了目标名会重名、幂等回查只查第 1 页。
- `references/api-quirks.md` 补 **`errno:-8` 的第二种含义**：目标已有同名文件
  （含大小写变体）也会报 -8，不只是「超大目录被同步模式拒」。

### 实测

用这套修复后的移动器隔离 **335 个重复副本 = 1.35 TB**（≥1GB 的重复组全部处理完）：
目标目录 `/90_待清理/重复副本/` 最终 335 个文件 / 1.35 TB，全部源路径已空。

## 0.13.0

> **这一版把 `baidu-netdisk-mcp` 的传输层做成了原生分片协议** —— 上传下载从此有进度、有速度、
> 能断点续传、能用 sha256 端到端校验；并修掉两个「不报错但结论是假的」的 P0/P1。

### 变更

- **P0：`dup --min-size=50MB` / `big --min=5GB` 一直是哑弹**
  `Number('50MB')` 是 NaN，`size >= NaN` 恒假 → `dup` 永远返回 0 组 0 字节；
  `big` 的单位查表漏了 `'GB'` 键 → 阈值从 5GB 变成 5 字节。
  同一份库里实际有 **549 组、282GB** 可回收，却被报告成「网盘里没有重复文件」。
  修法：抽出 `scripts/args.mjs`（三个脚本共用一份解析），体积认 `B/K/KB/M/MB/G/GB/T/TB`，
  **解析不出来直接报错退出 1**，不再静默当成 0。
- **P1：`plan` 的校验白名单只收目录** → 文件级移动（重复副本、旧版本这类搬单个文件的场景）
  一项都过不了，计划直接空掉。修：白名单收全部路径，体积取值分「目录用汇总 / 文件用自身 size」两路。
- **新增原生分片传输层**（`skills/baidu-netdisk-mcp/scripts/transfer.mjs`）
  - 协议三段式（百度官方 Go SDK `uploadsdk`）：`precreate` → `d.pcs.baidu.com` 分片上传 → `create`
  - **进度**：每片一个刻度，实时速度 + ETA（滑动窗口，不是全程平均）
  - **断点续传**：**服务端驱动** —— precreate 告诉你「还缺哪几片」，只补缺的；
    本地文件若已改变，状态自动作废重来（否则会拼出损坏文件）
  - **校验**：片级标准 md5（对齐百度 `block_list` 协议）+ 文件级 sha256 记我们自己的账
  - **并发保护**：同一远端路径同时只能有一个传输进程（僵尸锁按 pid 自动回收）
  - 另含 `scripts/hashes.mjs`（流式 sha256 + 分片 md5）与 `scripts/xpan-api.mjs`（协议层）
- **哈希口径定案（两级，各司其职）**：片级 **标准 md5**（百度协议要求）、
  文件级 **sha256**（我们的账本）；**网盘返回的 md5 是闭源变种**（实测 ≠ 标准 md5，
  20+ 种常见变换全部对不上），只当网盘侧身份标识，**不参与本地校验**
- **原生协议能写整个网盘**，不像 bdpan CLI 只能碰 `/apps/bdpan/` —— 实测 `/99_索引/` 一样能建档
- **反例清单 12 → 27 条**，新建「测试与评审」组；含几条方法论级的：
  块内 `const` 遮蔽外层同名变量（TDZ → 校验一次都没跑过）、
  断言自引用被测常量（同义反复，变异检验不红）、评审只跑 grep 就收工
- **自测 0 → 61 项**，接入 `npm test` 门禁；变异检验确认每组测试都有牙
  （把切片常量改错、把分片偏移改 1、把锁改失效，自测都立刻红）

### 实测（单账号单网络，仅作量级参考）

| 用例 | 结果 |
|---|---|
| 2.3 GB 上传（144 片 × 16MB） | 473 s，平均 4.9 MB/s，远端大小核对通过 |
| 2.3 GB 下载回环 | 82.1 s，28.1 MB/s，sha256 一致，`cmp` 逐字节一致 |
| 2 GB 边界分片偏移 | 2.3 GB 稀疏文件逐片对拍 144 片 → 0 处错位 |
| 切片档 | 4MB / 16MB / 32MB 三档实测均可用 |

## 0.12.0

> **这一版新增两个技能** —— `baidu-netdisk-mcp`：盘点并治理百度网盘（目录树灌**本地 SQLite**，
> 治理走「隔离 → 重排 → 索引」三步，全是服务端 move、可逆）；`doc-map-manager`：给 docs/ 建结构化索引
> （SQLite + 链接图谱 + 新鲜度评分），agent 查文档的统一入口。

### 变更

- **新增技能 `baidu-netdisk-mcp`**（`skills/baidu-netdisk-mcp/`）
  - `scripts/baidu-netdisk-db.mjs` —— 本地盘点库：`scan` 灌库（增量、双上限）/ `stats` / `du` / `big` /
    `dup` / `deep` / `find` / `plan` / `dump`；stdout 单行 JSON 信封，人读表格走 stderr
  - `scripts/baidu-netdisk-move.mjs` —— 幂等移动器：小批量 + `async:0` + 逐项解析 `info[]`，
    遇 `errno -9`（源已被搬走）回源/目标核对
- **新增技能 `doc-map-manager`**（`skills/doc-map-manager/`）
  - `scripts/build-index.py` —— docs/ 建索引：标题/章节行号/面包屑 + 链接图谱 + 标签 + 新鲜度评分
  - `scripts/query-index.py` —— `--grab` / `--lookup` / `--context-mode` / `--impact` / `--detect-changes`；
    索引库禁止直接 Read，必须走查询口
  - 语义检索（ChromaDB/Zvec）为可选增强，缺失自动降级标准库；需 Python ≥ 3.9
- **目录体积走网盘自己的 `dirsize` 接口**，不自己枚举文件累加 —— 深层树上枚举会少算一半
  （实测一棵树枚举得 281 GB、官方 727 GB）。接口与 openapi/web 两侧鉴权差异记在 `references/dirsize.md`
- **反例清单 `references/counter-examples.md`** —— 12 个已踩过的坑（分页每页 10 条、`make_dir` 默认重命名、
  `category` 字段不可靠、`file_move` 的 async 语义、`AbortSignal.timeout` 不保活、Git Bash 路径转换…）
- **全仓评审修复**（任务票 T01-T10）：P0×1 / P1×7 / P2 批，覆盖 jenkins-cli、idea-backend、
  fy-new-api-app-framework、website-helper-skill 等；含 `outfit-demo` AGENTS.md join 断言修正与
  评审协议三共性条目

## 0.10.3

> **这一版给 `jenkins-cli` 补齐 5 个 P0 + 3 个 P1 缺口** —— 来源是 deploy-services 仓 `jenkins-ci` 技能移除前的逐节对比反馈，加上 2026-11-25 在内网 Jenkins 上真实跑通 GitLab→Jenkins→DooD 构建→部署全链路期间的 4 起可归因事故。全部内容有实战事故支撑，不补齐随 `jenkins-ci` 移除即彻底丢失。

### 变更（P0，全部有真实事故支撑）

- **REST 写操作 403 三坑写全（`references/troubleshooting.md` §4.1 + §1 症状行改指向）**——报错文案 `No valid crumb` 会把排查带偏到 crumb 上：① POST `/scriptText`、`/config.xml` 等写操作**即使带 cookie+crumb 头仍必须带 basic auth**（`-u user:pass`），缺一依旧 403；② crumb 从 `/crumbIssuer/api/xml` 原始 XML 用正则 `<crumb>([^<]+)</crumb>` 提取（Jenkins 默认安全策略禁用 xpath 的 `concat()`，照网上文档用 xpath 必失败）；③ PowerShell `Invoke-WebRequest` 内网 HTTP basic auth 必须加 `-AllowUnencryptedAuthentication`，crumb 与 session 复用同一个 `WebRequestSession`。
- **Script Console 执行 shell 的唯一可靠模板（§4.2）**——`ProcessBuilder` + `redirectErrorStream(true)` + `waitFor()`；配套两条：`p.text + p.err.text` 在 `waitFor()` 后读流必抛 `Stream closed`；Groovy 双引号里的 `$` 必须转义或换单引号（否则被当 Groovy 插值，静默改写命令语义）。容器化 Jenkins 无 CLI/无 SSH 时这是唯一命令通道。
- **「构建卡住但没报错」的判据与介入时机（§2）**——卡死与失败不同，没有报错就没有排障入口：① 每步骤记基线时长，轮询**远超基线必须主动介入，禁止盲等**；② 定位三板斧 `docker top` → `netstat/ss` 看对端 → 对端零进展 = 上游 registry/网络挂起，不是代码问题；③ 反证法：同代码上次构建正常 ⇒ 立即排除本次改动。
- **触发构建的幂等纪律（§3）**——POST 返回空/异常 exit ≠ 未入队；触发后先查 `lastBuild/api/json` 的 `number` 是否已 +1 再决定重试。冗余构建会与卡死构建互相污染因果证据链。
- **Deploy 段必须更新正式服务 + 部署后冒烟（`references/pipeline-authoring.md` §2）**——模板补 `curl -fsS --max-time 5` 冒烟示例与两条硬规则：目标必须是正式服务（只重建预览容器 = 构建 SUCCESS 用户看的还是旧版）；构建成功 ≠ 功能可用（dev-only 中间件没挂进生产，全绿但接口 404），冒烟失败让流水线失败。

### 变更（P1）

- **排障表补 2 行（`references/dood-and-gitlab.md` + §1）**：裸 `docker run` 调试报 sock `permission denied` → 补 `--group-add <gid>`；「新手入门引导页」行补备选方案「重打镜像让 InstallState 从根上跳过」。
- **边界声明核实（P1-2 选项①）**：确认 `jenkins-controller` 技能已收录控制器部署包内容（`test-190/jenkins`、镜像构成、端口、`DOCKER_GID` 核对、时区挂载），边界声明保留不动。
- **`SKILL.md` 增「0 快路径」表、「4 排障入口」表与「6 参考」精选外链**（Pipeline 语法/最佳实践、插件文档、DooD 权限社区帖、GitLab↔Jenkins 集成、实战 Jenkinsfile 合集）。

### 已知限制

- 实战案例里的内网地址已泛化（不落具体 IP）；`jenkins-controller` 的安装仍走仓库安装命令，老机器若只装了 `jenkins-cli`，控制器内容需补装该技能。

## 0.10.2

> **这一版把 phase 05 的「全仓 harness 门禁闭环」并进来** —— 兄弟会话那轮的 6 个提交（统一 harness 门禁 + 共享标准配置 `scripts/gates/standards.json` + 逐路径回滚锚点 + 三个技能修合规 + 新技能 `vibe-coding-standards`）与 main 的 0.10.1（可选依赖修复 + 协议栈门禁按官方依据收窄）**合并成一次发布**。
> 版本号取 **0.10.2**：0.10.0 / 0.10.1 都已发布且内容与合并后不同 ⇒ 必须新号。

### 合并说明

- **冲突处理**：`check-no-handrolled-protocol.mjs` / `protocol-allowlist.txt` / `vscode-backend/SKILL.md` 取 main 的新版本（另一分支上还是旧版）；CHANGELOG 两侧条目都保留；版本 0.10.1 → **0.10.2**。

### 已知限制

- 不变：`vscode-jsonrpc` 是**可选依赖**（离线机器装不上它时只有抽方法这条路缺席）；协议栈门禁是**文本粗筛**，协议合规以官方 conformance / Inspector 为准。

## 0.10.1

> **这一版把 0.10.0 里那套「手写协议栈」门禁按官方依据收窄** —— 0.10.0 发的是**粗版指纹**（会误伤正常调用代码），本版修掉，并把「官方依据」与「本门禁只是粗筛」写进代码注释，别把自建粗筛说成官方门禁。

### 变更

- **门禁指纹收窄（`scripts/check-no-handrolled-protocol.mjs`）**
  - ① 手工构造 JSON-RPC 报文：改成**同一行里既有 `jsonrpc` 又有 `method`/`id`** 才命中 ⇒ 只命中"手工构造请求"，不再误伤"用 SDK 但自己拼 payload"的正常代码；
  - ② 补上 MCP 侧：MCP 的 stdio framing 官方定义是**换行分隔**、**没有 `Content-Length`**（规范 2025-06-18 transports）⇒ 只盯 `Content-Length` 会漏掉 MCP 的手写接线；
  - ③ LSP 帧头仍抓 `"Content-Length: " + n` 这种引号里带冒号的写法，HTTP 的 `send_header("Content-Length", x)`（逗号）不误伤。
- **补官方依据与官方验证路线（代码注释 + `vscode-backend/SKILL.md`）**
  - MCP 官方："Build MCP servers and clients using our **official SDKs**"、架构文档 "MCP SDKs **abstract away many concerns**"、build-server 文档指出**手写接线只能服务老协议版本**（版本协商由 SDK 负责）⇒ 用 SDK 有官方依据，不只是风格问题；
  - **行为层官方验证**：`npx @modelcontextprotocol/conformance client --scenario initialize`、`npx @modelcontextprotocol/inspector --cli <启动命令> --method tools/list`；
  - 官方**没有**"检测手写协议栈"的 lint 规则（semgrep 全量 6308 条里 MCP 相关 168 条全是安全类）⇒ **本仓门禁只是文本粗筛**，协议合规以 conformance / Inspector 为准（这话写进代码注释）。
- **`vscode-backend/SKILL.md` 增「怎么测 VS Code 侧能力」现成轮子对照表** —— MCP→Python MCP SDK / LSP→官方 `vscode-jsonrpc` / 引用改名→agent-lsp / 符号图→codegraph / lint→`ruff --output-format=json` / 重复→jscpd / 全项目清单→vsc-lsp-mcp 的 `workspace_diagnostics`；并写明一次性探针脚本放 `.tmp/` 或 Temp 且**任务结束前删掉**。

### 已知限制

- 本仓门禁是**文本粗筛**，不是协议合规判定；真正的合规验证走官方 conformance / Inspector。
## 0.10.0

> **这一版做两件事**：① **全仓 harness 门禁闭环** —— `npm run check` 一条命令机械判定全仓 skill 与规则文件是否合规（issue 自带 文件:行）、提交前自动拦截不合规改动、判定标准只剩一份 `scripts/gates/standards.json`；② **新技能 `vibe-coding-standards` 首次入库**，同时把多个技能的内容修到过门禁。

### 新增

- **统一门禁 `scripts/gates/`** —— `npm run check` 输出一份结构化 JSON 报告（stdout）：3 个检查器（skill 结构 / 规则文件行数 / 交叉引用）各自的退出码、每条问题带**文件:行**、通过清单；任一 error 整体退出码非 0。报告走 stdout 不落仓库。
- **判定标准单一来源 `scripts/gates/standards.json`** —— AGENTS.md / Rule / SKILL.md / Subagent 按组件分档（200/120/150/200，references 300），三个检查器从同一份配置读阈值；改一个数字三处同步。SKILL.md 行数口径统一为**正文、不含 frontmatter**。
- **提交前拦截** —— `core.hooksPath` 指向 `scripts/gates`，pre-commit 调 `npm run check`：不合规的改动提交不进去（不引入 husky / lint-staged 等任何新依赖）。`scripts/gates/install-hooks.mjs --restore` 可按留证恢复原 hook 配置。
- **回滚锚点登记 `scripts/gates/ROLLBACK.md`** —— phase 内每个被改路径都有写下来的改造前锚点（commit / ref / 删除三型）与恢复命令。
- **新技能 `vibe-coding-standards`** —— Vibe Coding 核心组件（AGENTS.md / Rules / Skills / Subagents）的编写原则：地图内联防迷路、规范指针防上下文击穿、5 Pillar context engineering。
- **skill-creator-v2 增强** —— 校验 issue 自带 `file`/`line`（指向真正的问题位置）；引用存在性只认 markdown 链接（代码块里的模板路径不再误报）；`evals/` 新增 3 条机判回归用例与 `run-evals.mjs` 执行入口。

### 变更

- **死引用检查器升级** —— 能抓 markdown 链接形式的坏路径（原先只扫反引号 token，链接里的死链全漏）；样本集从 2 个文件扩到 78 个（`skills/*/SKILL.md` 与 `skills/*/references/*.md`）；git rev range（如 `origin/main..HEAD`）与运行时路径不再误判。
- **多个技能内容合规化** —— `vibe-coding-standards` 21 处旧体积口径换成标准真值、正文瘦身（160→141 行）、5 处死链接改纯文本；`session-distiller` 正文 341→144 行（内容搬进 references 不删）；`website-helper-skill` 正文 157→149 行 + 死链改真；`idea-backend` 一处死链改指现存文件。
- **npm 包新增两个技能** —— `session-distiller`（会话蒸馏器）与 `website-helper-skill`（子域名发布）首次进入发布包。

### 已知限制

- **`~/.agents/skills/` 里的旧副本不会自动更新** —— 重装覆盖：`npx holy-agents-kits@latest install <skill> --force`。
- **Windows 下 pre-commit 每次提交多花约 3 秒**（死引用检查器全量扫描 78 个文件）。
## 0.9.1

> **修一个会卡死离线用户的安装问题**:0.9.0 把 `vscode-jsonrpc` 写成了**硬依赖**
> (`dependencies`) ⇒ **离线机器装这个技能会直接装不上**(npm 装依赖失败即整包安装失败)
> ⇒ 一个新能力把老用户的安装卡死。0.9.1 改成**可选依赖**(`optionalDependencies`):
> 装不上不阻断整包安装,其余能力照常可用。

### 变更

- **`vscode-jsonrpc` 改可选依赖** —— 抽方法脚本缺依赖时不再崩在 import 上,而是打印**替代路线**
  并 **退出码 3**:改名走 vsc-lsp-mcp 的 rename 三段式 / agent-lsp 的 `rename_symbol`;
  抽方法走 IDEA 的 `ide_refactor_extract_method`
- `references/setup.md` §6.6 写明**技能目录里怎么装**这个可选依赖
  (`npm i vscode-jsonrpc --prefix ~/.agents/skills/vscode-backend`,离线加 `--offline`)

### 已知限制

- 抽方法这条路需要 `vscode-jsonrpc`;**离线且没装它**时该能力缺席(其余能力不受影响)

## 0.9.0

> **这一版做两件事**：① 把 0.8.0 里两条**被复测推翻的结论**改回来 —— 「VS Code 侧无抽方法」「诊断这条路 VS Code 侧没有腿」是**把一条腿的失败当成了能力不存在**；② **把三样 IDEA 级能力真正接通**（抽方法 / 全项目检视 / 全局改名落盘）。0.8.0 已发布不可重发，修正与新能力一起走本版。

### 新增（三样 IDEA 级能力，VS Code 侧全通）

- **全项目问题清单（= Inspect Code 等价）** —— 复用现成的 **vsc-lsp-mcp**（VS Code 扩展 `CJL.lsp-mcp`，MIT）：`execute_lsp{operation:"workspace_diagnostics"}` 底层就是 `vscode.languages.getDiagnostics()` 的无参重载（**Problems 面板的数据源**）⇒ 实测对坏文件返 **7 条** error（source=Pylance），与同版本 pyright CLI 的 7 条一致。
- **全局改名并落盘** —— 同一个扩展的 `prepare_rename` → `rename_preview` → `rename_apply`（VS Code 原生 rename provider，`applyEdit` + `save`）⇒ 实测改一个方法名 **4 个文件 / 8 处**全部落盘，`savedToDisk: true`。
- **抽方法并落盘（TS/JS）** —— 仓内新脚本 `skills/vscode-backend/scripts/lsp-refactor.mjs`：TS 的「Extract to function」是 **command 型** code action（`_typescript.applyRefactoring`，不带 edit）⇒ 凡是「只收 edit 型动作」的 MCP（BifrostMCP / vsc-lsp-mcp / agent-lsp）都给不了它，只能直连；脚本用**微软官方 `vscode-jsonrpc`**（不自造协议栈）⇒ 实测一次返 **4 个** action，执行后**落盘成功**（语句抽成新函数、原处换成调用）。
- **新增可选依赖**：`vscode-jsonrpc`（MIT、零依赖）—— 只给上面那个脚本用。**是 `optionalDependencies` 不是 `dependencies`**：离线机器装不上它时本仓其余能力照常可用，只有抽方法这条路缺席（脚本退出码 3 并给出替代路线）⇒ 不让一个新能力把离线用户的安装卡死。

### 变更

- **选型决策表三行改口径**（`skills/vscode-backend/references/runtime.md` §8 与 `skills/idea-backend/references/capability-matrix.md` §7 **逐字同源**，两份都改了）：
  - **抽方法 / Extract Method** —— 原文写「VS Code 侧无此能力（实现层）」，**错**：该结论来自 agent-lsp `refactor` 工具的一次失败（一个位置 30s 超时、另一个位置直接崩 tsserver）。**2026-11-23 直连 `typescript-language-server` 的 `textDocument/codeAction`(kind=refactor) 实测返 4 个抽方法 action**（`refactor.extract.function` ×2 / `refactor.extract.constant` / `refactor.move.newFile`），每个 action 自带 `_typescript.applyRefactoring` 命令可落盘 ⇒ **VS Code 侧有抽方法，缺的是腿的封装、不是能力**；本机 Python 侧（pyright）不声明 refactor ⇒ 实测 0 个（VS Code + Pylance 有，未在本机实测）。推荐主备也据此调整：TS 走 VS Code 侧直连，JVM / Python 走 IDEA。
  - **全项目规范审查 / Inspect Code** —— 原文写「协议层没有 scope 级检视」，**归因不准**：inspection + scope + 批量修复这套语义 LSP **从未定义**（结论不变），但诊断侧的工作区级请求 `workspace/diagnostic`（LSP 3.17）**协议层存在、实现缺席**（实测 TS 腿 `-32601`、Python 腿超时）⇒ 是「协议有、实现缺席」，不是「协议没有」；VS Code 的 Problems 面板是**客户端聚合** push 诊断的结果，agent 走 MCP 拿不到。
  - **单文件诊断** —— 原文写「VS Code 侧诊断这条路没有腿」，**只对 TS 腿成立**：**Python 腿直连 pyright 的 LSP 3.17 `textDocument/diagnostic` 实测坏文件返 7 条、与同版本 pyright CLI 同数** ⇒ agent-lsp 的 `get_diagnostics` 恒 0 是**那条封装坏了**。TS 腿仍拿不到诊断（两条 MCP 腿 + 直连都不通）⇒ 走 `tsc --noEmit`。
- **新增两条实测凭证 + 四行档位**（`references/measurements/typescript.json`、`references/tiers.md`）：实测 `L5-extract@typescript-ls`（4 个 action）、`L3-pull@pyright`（7 条）；缺口 `L5-extract@pyright`、`L3-pull@typescript-ls`。
- **`vscode-backend` 的 SKILL.md / `setup.md` / `reuse-survey.md` 同步改口径**，并新增 **§6.6「抽方法与诊断怎么走（直连 LSP 那条路，不经 MCP）」** 与 SKILL 里的**第④条腿**（直连语言服务器）。
- **BifrostMCP `get_code_actions` 报 `Illegal argument` 的根因定位**：扩展把 `position` 缺省成 `undefined` 传给 `vscode.executeCodeActionProvider`，而它的 `rangeOrSelection` 参数**必填** ⇒ **补上 position 就能拿到动作列表**（但扩展不返回 edit，落盘仍要直连路）。

### 已知限制

- **Python 侧的抽方法仍然没有腿** —— 本机 pyright 腿实测 0 个（不声明 refactor）；VS Code + Pylance 有 Extract method，但它是 command 型、只活在编辑器里 ⇒ agent 侧要抽方法只能回 IDEA（`ide_refactor_extract_method`）。Pylance 那条路**未在本机实测**。
- **TS 腿的单文件诊断仍然没有路** —— 直连 `typescript-language-server` 既不实现 pull 诊断（`-32601`）也不推 `publishDiagnostics` ⇒ 只能走 `tsc --noEmit` / ESLint（**工作区级清单**走 vsc-lsp-mcp 的 `workspace_diagnostics` 是通的）。
- **工作区级清单只含 VS Code 已分析过的文件** —— 干净仓首次可能为空 ⇒ 先打开文件或等后台分析。
- **vsc-lsp-mcp 的 `code_actions` 在 TS 上会 ENOENT**（VS Code 的 TS 扩展列 refactor 时去 stat「同名符号.ts」）⇒ 抽方法别走它（它的 `workspace_diagnostics` 与 rename 三段式不受影响）。
- **抽方法落盘的四个硬规矩**（写进 `references/setup.md` §6.6）：选区要盖住整条语句并越过结尾一列；工程根取最近的 `tsconfig.json` 祖先目录；客户端必须接住 `workspace/applyEdit` 与 `_typescript.rename` 两个反向请求；CRLF 文件会被插入 LF 行（内容对但变混合换行）⇒ 仓库统一 LF。

## 0.8.0

### 新增

- **`vscode-backend`（新技能）** —— 把 VS Code 与语言服务器当 agent 的语义后端，两条腿并行用：
  - **窗口开着时**借 VS Code 自己的能力（BifrostMCP 扩展的原生 MCP 通道：定义 / 引用 / 工作区符号 / 文档符号 / 语义 token）；
  - **窗口关着也能查**（agent-lsp 直跑语言服务器：引用 / 单文件诊断 / 改名删除前的影响面）；
  - 另加**跨语言代码图**（codegraph）作第三条腿。
  - 能力按 **L0-L5 档位逐格实测**，每个数字都能回查到凭证；没有的能力写清「无此能力 + 可核对的来源」。
- **`idea-backend` 新增跨后端选型决策表**（`references/capability-matrix.md` §7，**14 行**）—— 任务类型 × 语言 → 推荐后端 / 依据 / 证据等级 / 代价与前提 / 何时别选它。同一份表在 `vscode-backend` 的 `references/runtime.md` §8 有一份**逐字同源**的副本（两个技能各自独立分发，各带一份）。
- **`idea-backend` 新增实测数据表**（`skills/idea-backend/fixtures/experiment/results.md`）—— **24 格**对照实验（6 个任务 × 4 种配置的逐格数据：召回 / 精度 / 耗时 / 载荷字节 / 失败模式）。

### 变更

- **旧的选型表与比例阈值作废** —— `idea-backend/references/semantic-backend-options.md` 的 §4 旧选型表与 §5 比例阈值（完成率 ≥95%、recall ≥0.9 等）**已作废**，由上面的跨后端选型决策表接管。作废标记在文件里就写着，别再照旧表选型。

### 实测不可用的能力（这一期**别按想象用**）

| 能力 | 实测结论 |
|---|---|
| **VS Code 侧抽方法（Extract Method）** | **不通**。agent-lsp 的 `refactor` 在 tsserver 侧走 `textDocument/codeAction`：一个位置 **30s 超时**，另一个位置直接**崩 tsserver**（`Cannot read properties of undefined (reading 'kind')`）⇒ VS Code 侧无此能力。IDEA 侧有 `ide_refactor_extract_method`，但它只在 monster 分支的 Index 插件里（上游 5.20.7 的 16 个工具没有它）。 |
| **全项目规范审查（Inspect Code）** | **只有 IDEA 有**（`ide_inspect` 按 scope 批检视 = L4，同样需 monster 分支）。这是**协议层缺口**：LSP 的 `textDocument/codeAction` 没有 scope 参数，VS Code 侧 **19 个工具面**里也没有对应工具 ⇒ VS Code 侧只能靠外部 linter（ruff / eslint / tsc 逐文件跑）自己汇总。 |
| **BifrostMCP 的 `get_code_actions`** | **坏的**（扩展 0.0.14 实测报 `Illegal argument`）⇒ VS Code 侧的诊断入口取不到东西。 |
| **agent-lsp 的 `get_diagnostics`（TS 腿）** | **恒返 0 条**（静默失效）。实测：daemon 预热 **130s** 后仍返 0 条，先 `open_document` 也一样；同会话 `list_symbols` 能解析该文件 ⇒ 排除「索引未就绪」；而**同一 pyright 1.1.414 的 CLI 对同一文件报 7 条语法错** ⇒ **0 条 ≠ 文件干净**。单文件诊断耗时约 **25s**（一次 25011.4ms）。 |

⇒ 结论：**单文件诊断这条路，VS Code 侧本轮没有能用的腿** —— 只剩 IDEA 腿与外部 linter（pyright CLI / ruff）。

### 已知限制（读文档前先知道）

- **两处 reference 较长** —— `skills/vscode-backend/references/runtime.md`（约 620 行）与 `skills/idea-backend/references/capability-matrix.md`（约 730 行）：**决策表在各文件的 §8 / §7（第 90 行上下）**，读完表即可停；其后的数百行是**机器可读块**（JSON），供仓内对账门禁逐格核对用的。拆成独立 json 归后续（要改门禁契约 + 重验）。
- **改名只验到干跑** —— 全局改名的实测全程 `dry_run`（预览覆盖 247 文件 / 740 处），**落盘**的端到端没做过。
- **只覆盖 Python 与 TypeScript 的同题对照** —— JVM / Rust 侧是单边腿既有实测，本期没做同题对照。

### 怎么用（三条腿各自装什么）

| 腿 | 装什么 | 怎么调 | 代价 |
|---|---|---|---|
| **① VS Code 自己的能力**（BifrostMCP） | `code --install-extension ConnorHallman.bifrost-mcp`；再 `bash skills/vscode-backend/scripts/install-vscode-mcp.sh <工作区路径>` | 工程根 `.mcp.json` 指 `type:"sse"` ⇒ 宿主自带 MCP 客户端直接用 | **窗口必须常开**；诊断与改名两个工具在 0.0.14 实测是坏的 |
| **② 窗口外的语义后端**（agent-lsp） | `npm install -g @blackwell-systems/agent-lsp` + `npm install -g typescript-language-server` + 全局 `typescript@5` | `.mcp.json` 指 `{"command":"agent-lsp","args":["typescript:typescript-language-server,--stdio"]}` ⇒ MCP stdio | **server spec 必须带 `,--stdio`**（少了它 broker 自杀，报 `daemon: broker did not start`，而 `agent-lsp doctor` 报 ok 测不出这个坑）；诊断单文件 25s、影响面 19s |
| **③ 跨语言代码图**（codegraph） | `npm install -g @colbymchenry/codegraph` | MCP 工具查符号与影响面 | 本技能**未测**它的档位 |

装技能本身：

```bash
npx holy-agents-kits install vscode-backend   # VS Code / 语言服务器那条线
npx holy-agents-kits install idea-backend     # IDEA 那条线
```

两条线**互不依赖** —— 按上表的选型决策表挑后端即可（IDEA 侧的工具面以 `bash scripts/mcp-call.sh list index` 实测为准，不以文档为准）。
