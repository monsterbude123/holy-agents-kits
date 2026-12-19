# 踩坑记录

> 沉淀实战中遇到的坑与解法。每条格式：现象 / 根因 / 解法 / 预防。
> 单文件 ≤ 200 行，超出拆分到 `pitfalls-<topic>.md`。

> 当前为骨架，随实战积累追加。

## 模板

### [编号] 标题

- **日期**：YYYY-MM-DD
- **现象**：观察到的错误 / 异常行为
- **根因**：根本原因（可复述）
- **解法**：实际生效的处理
- **预防**：下次如何避免

---

<!-- 实战记录从下方开始追加 -->

### [001] LS 不显示隐藏 .git 目录，聚合内子项目被误判为非 git

- **日期**：2026-08-13
- **现象**：用 LS 扫描 `repos/ai-skills-sets/`，看到 18+ 子目录，认为是"本地资源聚合"。但 `git -C dir config --get remote.origin.url` 测试时发现全是真 git 仓库。
- **根因**：LS 工具默认不输出 `.git` 这类隐藏目录（`Get-ChildItem` 不带 `-Force` 也一样）。子目录本身存在但 `.git` 是隐藏的。
- **解法**：
  ```powershell
  Get-ChildItem -Path "repos" -Directory -Recurse -Force |
    Where-Object { Test-Path (Join-Path $_.FullName ".git") }
  ```
  递归 + Force 扫描 + 直接测试 `.git` 存在。
- **预防**：扫描未知目录结构时，永远用 `-Recurse -Force` + `Test-Path .git` 探测，不用 LS 默认行为。

### [002] pnpm v11 因 esbuild build script 未 approve 永远 exit 1

- **日期**：2026-08-13
- **现象**：`pnpm sync:manifest` 永远 exit 1，提示 `Ignored build scripts: esbuild@0.28.2`。即使 `pnpm install` 成功，下一次 script 跑又失败。
- **根因**：pnpm v11 默认禁止 native dependency 的 postinstall 脚本（安全策略）。每次 `pnpm` 跑命令都先 `runDepsStatusCheck` → 触发 install → 因 build script 未 approve 而 exit 1。
- **解法**：在 `pnpm-workspace.yaml` 显式 allow（不是 `package.json#pnpm`）：
  ```yaml
  packages: []
  allowBuilds:
    esbuild: true
  verifyDepsBeforeRun: false
  ```
  `allowBuilds.<pkg>: true` 才是 v11 approve 机制（v10 用的 `onlyBuiltDependencies` 已被 v11 改名为 `allowBuilds`）。
- **预防**：使用 pnpm v11+ 时，配置文件一律放 `pnpm-workspace.yaml` 而非 `package.json#pnpm`（后者已废弃）。任何含 native dep 的项目（esbuild / node-sass / sharp 等）首次 install 后必须配置 allowBuilds。

### [003] PowerShell 字符串插值显示 `System.Collections.Hashtable.new`

- **日期**：2026-08-13
- **现象**：在 `foreach ($m in $map) { "OK | $old -> $m.new" }` 中输出，`$m.new` 显示为 `System.Collections.Hashtable.new`。
- **根因**：PowerShell 字符串插值 `$obj.prop` 在某些上下文下会把 `$obj` 当作变量名解析为 `$m`（hashtable 本身）然后加字面量 `.new`。
- **解法**：用 `$($m.new)` 强制表达式插值，或用子表达式 `${m}.new`。
- **预防**：字符串内引用对象属性时永远用 `$($obj.prop)`，避免歧义。这是显示问题不是数据问题，操作仍正确（用 `Get-ChildItem` 二次确认即可）。

### [004] 拉取遇 ff-only 失败：本地分叉

- **日期**：2026-08-13
- **现象**：`update-all` 中 `anymouschina/TapCanvas` 报 `fatal: Not possible to fast-forward, aborting.`。
- **根因**：本地 HEAD 领先 origin/main（可能本地有未推 commit，或 origin main 已被 reset/rebase 推到更前）。ff-only 策略不会自动 merge 或 rebase，强推更不允许。
- **解法**：用户决策——
  1. `git reset --hard origin/main` 追远程（推荐，项目用，仓库内无本地修改）
  2. 保留分叉，手动 rebase
  3. 重新 clone
- **预防**：update 流程设计时**绝不**自动 reset。报告 + 等用户决策。reset 完成后**必须**再跑一次 `update <repo>` 让 manifest 对齐（reset 直接改 HEAD，manifest 不知道）。

### [005] 增量索引 mtime 不更新，sync-docs 后 build-index --incremental 跳过所有文件

- **日期**：2026-08-13
- **现象**：跑 `pnpm sync:docs` 重新覆盖了 121 个文档（多数是 `cp` 覆盖），但 `build-index.py --incremental` 报 `无变更文件，跳过`。
- **根因**：`cp` 覆盖保留原文件 mtime（特别是 GNU `cp` 不带 `--update` 时 Windows `Copy-Item` 也是）。`--incremental` 仅基于 mtime+size 判断。
- **解法**：
  1. 强制全量：`build-index.py`（无 `--incremental`）
  2. 用 `--detect-changes`（基于 git diff，对 `repos/` 适用，但 docs/ 镜像不在 git 里所以可能检测不到）
  3. 摸 `docs/` 文件 mtime 让其反映新内容（sync-docs 用 `cp -u` 或写时显式 `utimes`）
- **预防**：未来 sync-docs 实现可考虑 `fs.copyFileSync` 后用 `fs.utimesSync` 强制更新 mtime，让增量索引生效。或在 update-all 流程里直接强制全量索引。

### [006] pnpm 命令在子目录跑通，移到项目根后用户复现 [ERR_PNPM_NO_PKG_MANIFEST]

- **日期**：2026-08-13
- **现象**：开发时把 `package.json` / `pnpm-workspace.yaml` / `node_modules/` 放在 `scripts/` 子目录，从 `scripts/` 跑 pnpm 完全正常。但用户从项目根执行 `pnpm sync:docs` 报 `[ERR_PNPM_NO_PKG_MANIFEST] No package.json found`。
- **根因**：pnpm 命令必须在含 `package.json` 的目录执行（向上查找 workspace root）。子目录放包虽然开发方便，但用户视角的「主工作目录」是项目根。**我没在用户视角测试**，是设计盲点。
- **解法**：
  1. `package.json` / `pnpm-workspace.yaml` 必须放**项目根**
  2. CLI 源码目录若与 npm `scripts` 概念冲突 → 改名隔离（零构建后已迁入技能目录 `scripts/`）
  3. scripts 配置统一用相对路径指向 CLI 入口
  4. 工具链专属的检查命令单独配置（迁移前的类型检查命令已随 TS 工具链下线）
- **预防**：交付 CLI 工具前，**必须在最终用户的工作目录**（项目根）实跑一次所有命令，而不是只在子目录验证。开发期方便 ≠ 用户期方便。

### [007] commander 12 async action 不 await 会提前退出

> 历史条目：零构建迁移后 CLI 已不用 commander，改用原生 argv + 顶层 await；留档备查。

- **日期**：2026-08-13
- **现象**：`update.ts` 改 async 后，从 `tsx bin/cli.ts` 跑出来只剩 pnpm 自身的输出（`Already up to date`），没有任何 update 阶段日志。
- **根因**：`commander@12.1.0` 的 `program.parse()` **不 await async action**，parse 同步返回后 Node 事件循环空 → process 退出。
- **解法**：用 `await program.parseAsync(process.argv)` 替代 `program.parse()`。文件必须 ESM（`type: module`）且顶层 await 兼容（tsconfig module=NodeNext + target=ES2022）。
- **预防**：任何注册 async action 的 commander 入口都用 parseAsync。typecheck 时检查顶层是否 await。

### [008] tsx + ESM 顶层 await 必须配 NodeNext + ES2022

> 历史条目：零构建迁移后已无 TS/tsx 工具链；原生 `.mjs` 直接支持顶层 await。留档备查。

- **日期**：2026-08-13
- **现象**：把 `await program.parseAsync(argv)` 放顶层后，typecheck 报 `Module 'fs' not found` 或运行报 `Cannot use import statement outside a module`。
- **根因**：`tsx` 默认用 CJS 解析顶层 await 不兼容。需 `tsconfig.json`：
  ```json
  "module": "NodeNext",
  "moduleResolution": "NodeNext",
  "target": "ES2022"
  ```
  且 `package.json` 必须 `"type": "module"`。
- **解法**：`tsconfig.json` 三件套 + `package.json#type: module` + 文件用 `.mts` 或裸 `.ts` + ESM import 路径必须带 `.js` 后缀（即使源是 .ts）。
- **预防**：初始化 TS ESM 项目时，三件套一次配齐。导入路径一律 `.js` 习惯（即使 IDE 会自动加 `.ts` 也别依赖）。

### [009] fetch 进度条刷屏（每个仓库几十行 [remote: Counting objects: x%]）

- **日期**：2026-08-13
- **现象**：`git fetch --progress` 默认把 git 进度条当 stderr 推流，38 个仓 × 多行 = 用户屏被刷爆。
- **根因**：git 自身进度条（`remote: Enumerating objects: 12%`、`Receiving objects:`、`Resolving deltas:`）走 stderr，按行进来。
- **解法**：在 `gitStream` 的 onLine 回调里过滤：
  ```typescript
  function isProgressBar(line: string): boolean {
    return /^[\s]*[\w-]+:.*\d+\%/.test(line)      // remote: Enumerating: 12%
      || /^\s*Receiving objects:/.test(line)
      || /^\s*Resolving deltas:/.test(line);
  }
  ```
  进度条 `return`（静默），错误透出。
- **预防**：所有长过程 git 命令的流式回调，第一道关就是「isProgressBar 过滤」。

### [010] Edit 多文件替换可能残留旧代码（search/replace old_str 未覆盖全部匹配）

- **日期**：2026-08-13
- **现象**：本会话用 `SearchReplace` 多次「删除旧注释行」，每次都正常返回 "file changed"，但下一次 `Read` 时发现残留了两份重复行（第 81-82 行同时有「未来扩展占位（按需实现...）」+「未来扩展占位」）。
- **根因**：search/replace 的 `old_str` 只匹配一次。如果代码里已经存在同一段文字两次（重复），只删一次会留另一份。
- **解法**：
  1. 替换后立即 `Read` 整文件验证
  2. 复杂改动直接 `Write` 整文件（已知完整内容时）
  3. 重复出现的清理用循环：先 `Read` → 写正则删全部匹配 → 写回
- **预防**：search/replace 改完必 `Read` 验证。宁可多一次 `Read` 也不要留垃圾代码。

### [011] git 没有本地 fork 概念，"fork 一个本地路径"靠直接复制 .git

- **日期**：2026-08-13
- **现象**：用户说「先 clone 到 repos，然后干净复制到我指定路径」时，第一反应查 `git fork --local` 是否存在。`git help -a` 中没有 `fork` 子命令，也没有 `local` 子命令。`git worktree` 是同仓库多分支检出，不是 fork。
- **根因**：git 设计上「fork」是托管平台（GitHub / GitLab）概念，不是 git 自身概念。本地想要「同一仓库的多份独立副本」，最直接的方式就是直接复制 `.git` 目录（因为 `.git` 是仓库的完整状态机）。
- **解法**：
  1. 直接用 `robocopy` / `Copy-Item -Recurse` 复制整个 `repos/<owner>__<repo>` 到目标绝对路径（含 `.git`）。
  2. 复制后 `git -C <target> rev-parse HEAD` 验证 sha 一致。
  3. 排除 `.git/objects/pack` 里的临时 `tmp_*.pack`（如有），避免复制中文件被锁。
- **预防**：用户提到「fork」「本地复制」「镜像到某路径」时，**不要**尝试找 `git fork` 命令，直接走「复制 .git 目录」路线，并在执行前向用户确认「目标存在则报错停手（不覆盖）」。详见 [workflows-sync-to.md](./workflows-sync-to.md)。

### [012] 聚合目录 verify-docs 假阳性：query 串与索引 path 子串不匹配

- **日期**：2026-08-13（记录于 2026-11-27 归档）
- **现象**：`verify-docs` 报大量 missing（历史记录 27/39），但这些仓库的文档确实已进 `docs/.docmap/docmap.db`，索引本身没坏。
- **根因**：旧实现对每个收录仓跑 `query-index.py --grab <owner__repo>`，靠**子串**匹配索引里的 path。顶层仓库 path 形如 `owner__repo/README.md`，子串能命中；聚合目录（`ai-app/` / `ai-prompt/` / `ai-skills-sets/`）path 形如 `ai-app/owner__repo/README.md`，查询串与被匹配字段的**层级结构不一致** → 判定 missing → false positive。
- **影响范围**：仅聚合目录下的仓库（group ≠ ''）；顶层仓库不受影响。
- **临时规避**：用 `--lookup` 替代 `--grab`，或在 query 串里带 group 前缀（如 `ai-app/owner__repo`）。
- **根治方向**：改用 `--lookup` 作主查询路径；`verify-docs` 已改为 SQLite 直查 `files.path`（`scripts/lib/verifyIndex.mjs`），按 `group/owner__repo` 精确匹配，聚合目录假阳性已消除。**手工 `--grab` 仍受此坑影响**。
- **预防**：凡「按名字匹配另一个系统里的记录」，先确认匹配键与被匹配字段的层级结构一致；子串匹配跨层级目录必出假阳性/假阴性。

### [013] 批量重命名 PowerShell 一次性脚本（已完成，留作复用参考）

- **日期**：2026-08-13
- **性质**：一次性操作（把 `repos/` 下裸目录名批量改名为 `<owner>__<repo>`），已完成，不属于常规命令清单，故从 [commands.md](./commands.md) 下沉至此。
- **场景**：仓库已 clone 但目录名未按双下划线规范命名，需批量重命名。
- **脚本**：
  ```powershell
  $map = @(
    @{dir="deer-flow"; new="bytedance__deer-flow"},
    @{dir="free-claude-code"; new="Alishahryar1__free-claude-code"}
    # ...
  )
  foreach ($m in $map) {
    $old = Join-Path $env:GITHUB_KNOWLEDGE_HELPER_SPACE "repos/$($m.dir)"
    if (Test-Path $old) { Rename-Item $old $($m.new) }
  }
  ```
- **注意**：PowerShell 字符串插值 `$m.new` 会显示为 `System.Collections.Hashtable.new`（仅显示问题，实际是 hashtable 字段值）。用 `$($m.new)` 强制表达式插值，或用 `Get-ChildItem` 二次确认操作结果。详见 [pitfalls §003](#003-powershell-字符串插值显示-systemcollectionshashtablenew)。

### [014] 技能克隆目录即镜像目录：在里面干活会污染 manifest 状态

- **日期**：2026-12-06
- **现象**：在 `repos/<owner>/<repo>`（技能自己的镜像目录）里检出特性分支提交后跑 `update`，manifest 的 `current_commit` 记成了特性分支的提交，`default_branch` 却还是 `main` —— 自相矛盾；query / freshness 从此把本地分支当「上游状态」。
- **根因**：克隆目录与镜像目录是同一份工作树；update 全程没有「HEAD 是否在远端默认分支」的守卫，特性分支提交被当成仓库当前状态回写。
- **解法**：手工复位：`git -C <克隆目录> checkout main` 后重跑 `update <owner>/<repo>`，manifest 回到上游真实状态。
- **预防**：要在收录仓里改代码，先镜像出去再动工（做法见 [pitfalls §011](#011-git-没有本地-fork-概念fork-一个本地路径靠直接复制-git)），干完复位；update 现已内置守卫 —— HEAD 不在远端默认分支时记远端默认分支的 sha 并告警，见 [commands.md](./commands.md)。

### [015] node 派生 git 报 spawn EPERM：PATH 上的 git 是宿主受保护目录版本

- **日期**：2026-12-17
- **现象**：add / add-batch 克隆阶段报 `clone failed (exit -1, exitReason=spawn-failed, code=-1)`，stderr 含 `spawn failed: spawn EPERM`；同一 git 在 bash 里直接跑却正常。
- **根因**：PATH 上第一个 `git` 是 agent 宿主自带版本，位于 WindowsApps MSIX 受保护目录，OS 拒绝 node 的 CreateProcess 派生（bash 自身执行不受此限）。不是仓库或网络问题。
- **解法**：派生前把标准版 Git for Windows 前置到 PATH：`export PATH="/c/Program Files/Git/cmd:$PATH"`，并设 `MSYS2_ARG_CONV_EXCL='*'` 防参数被转路径；之后 node 派生 git 正常。
- **预防**：遇 spawn EPERM 先 `which git` 确认命中的是哪个版本；任何派生 git 的 runner/包装脚本在脚本头部自带 PATH 前置，不依赖调用会话的环境。

### [016] 浅克隆（depth=1）下本地文件历史查询只返回 HEAD

- **日期**：2026-12-17
- **现象**：`git log --oneline -- <file>` 只返回 1 条提交，看起来像「该文件很久没动过」；实际是 `--depth 1` 浅克隆（本技能慢网降级 / 大仓策略，见 rules.md §4.5/§4.8），本地对象库只有 1 个 commit 的历史。
- **根因**：浅克隆按 depth 截断历史，`git log` / `git blame` / 历史 diff 只能看到 depth 内的对象。探测：`git rev-list --count HEAD` 等于 1，或 `.git/shallow` 文件存在。
- **解法**：改走 API 查上游默认分支历史：`gh api "repos/<owner>/<repo>/commits?path=<file>&per_page=10"` —— 返回默认分支上真实触碰该文件的提交，不受本地 depth 影响。输出时标注数据来源（「本地为浅克隆，代码活跃度经上游 API 核实」）。
- **预防**：任何历史类查询（log / blame / 历史 diff）前先 `git rev-list --count HEAD` 探 depth；等于 1 直接改 gh API，绝不把「只有一条提交」当成「文件稳定」的结论。

### [017] 并行收录进程同写一份 manifest：互踩登记的风险

- **日期**：2026-12-18
- **现象**：同一晚两个收录任务并行（一个后台 runner 批量收第三方生态仓，另一个 agent 收用户自己的仓），manifest 79 → 141 条。事后核对双方写入均存活、无重复、计数吻合（79+23+39=141）——但这是时序错开的运气，不是机制保证。
- **根因**：`add.mjs` 每仓一次 read-modify-write（开头 readManifest → 结尾 writeManifest），进程间无互斥。两进程交错时，后写方会用自己读到的旧快照覆盖文件，先前写入的新条目丢失（即使写盘本身是原子的也救不回旧读）。
- **解法**（事后核验三口径）：① manifest 的 `repo_count` 字段与实际 `full_name` 条数一致；② `grep -o '"full_name"[^"]*"[^"]*"' manifest.json | sort | uniq -d` 无重复；③ 各任务方的预期清单逐条 grep 在案。发现缺条让对应任务方重跑 add / add-batch（已收录跳过、缺失补收，天然断点续跑）。
- **预防**：同一 SPACE 的收录任务跨 agent/会话不要并行，串行排程（一次只有一个收录 runner 在跑）；发现并行已发生时，收口必须做上面三口径核对并把计数核对结果报给使用者。

### [018] Windows 大小写重复文件：永远消不掉的「本地变更」（结构性幻影）

- **日期**：2026-12-19
- **现象**：某仓镜像常驻一条 ` M <file>`；`git checkout -- .`、`git stash`、`reset --hard` 都清不掉；
  stash 后同一路径以**另一种大小写**重新出现；`git pull --ff-only` 反复报
  "Please commit your changes or stash them" 并 Aborting，HEAD 追不上 origin。
- **根因**：仓库树里存在两个仅大小写不同的条目（如 `migrateRepodata.php` 与 `migraterepodata.php`，
  blob 不同）——GitHub（大小写敏感）合法共存；Windows 文件系统大小写不敏感
  （`core.ignorecase=true`），磁盘只能落一个文件，git 永远把落不下的那条报成 modified。
  **定性判据**：`git ls-tree origin/<branch> -- <dir>`——远端树同样有两条大小写条目 →
  仓库自带缺陷（结构性），不是本地污染；仅本地有 → 才是可还原的脏。
- **解法**：`git fetch` + `git reset --hard origin/<branch>` 把提交级对齐（HEAD == origin，
  已达可行最强一致）；残留的那条 ` M` 是结构性幻影，**接受并记录**，不再投入还原
  （checkout/stash/sparse-checkout 均无法根除）。向用户报告口径：「该仓在 Windows 上的最强一致」。
- **预防**：遇「还原不掉的本地变更」先做远端树对比定性（结构性 vs 污染）再决定投入；
  自动化同步中以「HEAD == origin 但仍脏」为结构性判据，只记录不硬 reset
  （每日同步配方见 SKILL.md §1.2 第 4 步）。

