---
name: git-conflict-craft
description: git merge/rebase 卡在冲突时的通用解算流程：溯源双方变更集意图（提交信息/PR/issue）→ 逐文件一次读全双方变更 diff → 以文件为单位一次解完全部冲突 hunk（保留双方意图，不兼容按本次合并的目标选边并记录取舍，不发明新行为，禁 --abort）→ 跑项目自动检查修复合并破坏（typecheck→tests→format）→ 暂存提交/续 rebase 收尾。冲突 marker 只标文本碰撞，语义碰撞藏在自动合并成功的区域——逐文件通读双方变更才看得见；另查迁移/版本号撞号、甄别环境假失败、回扫失真引用。触发词：合并冲突、解冲突、冲突文件、UU、both modified、unmerged paths、rebase 卡住、MERGING、REBASE、conflict、迁移撞号、版本号冲突。
license: MIT
owns: [git-conflict-resolution]
requires-skills: []
requires-optional: [git-selective-branch-sync]
---

# Git Conflict Craft — merge/rebase 冲突解算

一条主原则：**先理解、再解算、最后验证**。动手前每个冲突都要能答出「两边为什么改」；
不解意图就解冲突，等于掷硬币。完成态不是「冲突 marker 清零」，而是「仓库自己的自动检查全绿」。

**边界**：只处理进行中的 git merge/rebase 冲突；分支策略、提交规范、发布流程不在职责内。
**选择性搬运**（两个分支差距大、用户点名部分内容不同步）走 git-selective-branch-sync——那边是
台账驱动的块级三方取舍（允许「两边都不要」），不是本技能「保留双方意图」的二相语义；
解冲突的组织方式（一次读全双方变更、以文件为单位）两边同源，取舍依据各归各。

## 粒度模型

- **理解的单位 = 双方变更集**：提交信息/PR/issue 回答「为什么改」。
- **读的单位 = 文件级双方 diff，一次读全**：merge 态 `git diff <merge-base>...HEAD -- <file>` 与
  `git diff <merge-base>...MERGE_HEAD -- <file>`；rebase 态没有 MERGE_HEAD（报
  `fatal: bad revision`），对侧换成正在重放的那个提交：`git show REBASE_HEAD -- <file>`
  （单提交变更集），我方一侧仍是 `git diff <merge-base>...HEAD -- <file>`。双方全文（`git show`）是兜底：
  变更 diff 读不出结构关系（整段重排/函数搬家）时才拉。
- **改的单位 = 文件**：一个文件的全部冲突 hunk 一次解完；hunk 间有耦合（此处定义、彼处使用）整文件一起定。
- **hunk 只是核对项**：解算时当清单用，收尾自检每个 marker 都必须有着落。

## 五步主流程

1. **看清现状** —— 当前是 merge 还是 rebase？先对规模心里有数再动手。`git status` 的 UU 列表
   按定义**只含真冲突文件**，自动合并成功的文件一个都不在里面——而那里恰是风险区。
   - **动手前盘点工作区归属（多会话/多 agent 并行同仓时）**：`git status` 里的未提交改动/未跟踪目录
     未必是你的——别的会话的 WIP 混在同一个工作树里，**非本次任务路径的改动一律视为他人所有**。`git add` 是**整文件级**的：文件里别人的
     未提交内容会一起吞进你的提交（add 前先 `git diff <file>` 确认整文件归属；混有他人 WIP 时
     人工场景可用 `git add -p` 只挑自己的 hunk，自动化场景不动它、等主人落库）。而 `git commit`
     提交的是**整个暂存区**——别人此前 stage 过的内容会搭你的车：动手前 `git diff --cached --stat`
     查暂存区，非己方的 staged 内容用 `git restore --staged <file>` 退出暂存（只动索引，不碰工作区）。
     `rebase
     --autostash` 会把别人的 WIP 卷进你的 rebase，pop 冲突会留下 UU 坏文件态（如 JSON 带冲突
     标记，能卡死后续所有门禁）；此时 WIP 已完整在 stash（git 明示 changes safe in stash），
     **只有这种场景**才可 `git checkout HEAD -- <涉及文件>` 还原工作区交还主人；**别的场景**
     他人 WIP 躺在工作区时 NEVER checkout——那会真丢。（实测 →
     [real-cases.md](references/real-cases.md) 案例五；主人侧收尾 → 案例六）
   - 合并前预演（需 git ≥ 2.38）：`git merge-tree --write-tree --name-only HEAD <other>`
     **只给冲突清单**——干净自动合并的文件在输出里零痕迹（git 2.48.1 实测：两侧改同文件相邻不同行时
     带/不带 `--name-only` 都只输出树 OID），别指望它拿「自动合并成功」面。
   - 风险区（真冲突 + 自动合并成功的两侧都改过的文件）一律用 **comm -12 交集法**求：
     预演态 `comm -12 <(git diff --name-only <base>...HEAD | sort) <(git diff --name-only <base>...<other> | sort)`；
     已在合并中把 `<other>` 换成 `MERGE_HEAD`。后续第 3 步逐文件核对就按这份清单走。

2. **溯源双方，一次读全** —— 先读提交信息/PR/issue 弄清双方各自的变更集意图；
   再逐文件一次读全双方变更 diff。到这一步，双方「为什么改」与「怎么改的」都已到手，
   不再逐 hunk 二次溯源。
   **撞号检查**：凡是「按编号记账」的机制（数据库迁移、schema/协议/API 版本、任务序号），
   检查两侧是否各自新增了同一个编号——git 层面不冲突（两处不同位置的文本），运行期会静默错乱。
   撞号处置：保留**已发布**一侧的编号链，分支侧迁移到新号，并为已按旧号记账的库补**账本改写**
   （代码里的迁移函数，不是让用户手工改库）+ 一条锁住改写行为的回归测试。

3. **逐文件解算** —— 以文件为单位一次解完它的全部冲突 hunk，把双方意图落到该文件的最终形态。
   能保留双方意图就保留；确实不兼容时，选符合**本次合并声明的目标**的一边，并把取舍记录下来。
   总是解算到底，**NEVER** `--abort`。
   **不发明新行为**分层口径：解算冲突本身不发明新行为；为**已存在的状态**补齐兼容处理
   （账本改写、字段别名、旧数据回填）不算发明。
   **语义碰撞判定（对第 1 步风险清单逐文件做）**：两侧 hunk 落在**同一个函数** = 双方动了同一
   逻辑单元，该函数的合并结果必须完整读一遍——
   ```bash
   git diff <base>...HEAD       -- <file> | grep -E '^@@'   # 两侧 hunk 头（git 自带所在函数）
   git diff <base>...MERGE_HEAD -- <file> | grep -E '^@@'   # rebase 态：本行对侧换 git show REBASE_HEAD -- <file>
   ```
   读的时候重点核对**注释、文档字符串、常量名、日志文案是否还在描述它旁边的取值**：
   两侧改的是相邻不同行时 git 逐行互不重叠就自动合并，「A 侧的注释 + B 侧的取值」会静默共存
   而自相矛盾（实测案例见 [real-cases.md](references/real-cases.md)）。这个信号偏保守
   （同一函数里两侧改不同地方也会命中），宁可多读。每解完一个文件，通读它的解算 diff。
   **「取对方侧 = 删我方整块」类冲突（rename/move 型）：删块前先三态盘点**——同一冲突块里常混着
   「该删的已搬迁定义」与「该留的未搬迁新增」（git 按行切块、不按逻辑分组）：块内逐符号标
   **删（已被新位置承接）/ 留（未搬迁的己方新增）/ 搬（需移植到新位置）**三态；「留/搬」先落位
   （搬的去新位置）再删旧块；删后对「留/搬」清单逐符号 `git grep`，每个符号 ≥1 命中（不是全局计数——
   合法符号可多处出现，全局计数会误判未完成）且编译过才算解完。
   「先验证」必须参与删除边界的制定——验证完仍按冲突标记位置盲删（如 sed 按行号删段）等于没验证
   （实测：删前验证过符号在 102/115/118 行，随后 `sed '18,230d'` 恰好覆盖它们，编译期才暴露 → 案例七）。
   **diff3 共享片段劈文件**：两侧以同一段结尾（或同段出现在两侧）时，git 会把两侧各自的最后一块劈成
   「上半 + 共享片段 + 下半」两个 hunk——按侧二选一必丢内容；解法：读双方原始版本
   （`git show HEAD:<f>` / `git show MERGE_HEAD:<f>`，rebase 态对侧换 REBASE_HEAD）定位劈点，
   按侧完整重排（每侧 = 上半 + 片段 + 下半）；共享片段在结果中出现**两次**是正确形态，不是重复错误。
   **自动合并的数据文件（JSON locale 等）出问题时不拿中间 dump 当恢复源**（路径错位/过期内容会引入
   二次污染）：用 `git merge-file -p ours base theirs` 从三个 git 对象确定性重建；修分歧的判定基准是
   **merge-base 不是对侧**——己方值 ≡ base ⇒ 己方没动过、对侧改动胜；己方值 ≠ base ⇒ 己方刻意改过，
   保留并确认对侧新值是否也要并入。
   **批量解完后的语义断言**——逐文件解完冲突、`git diff --check` 冲突标记归零 ≠ 解完：marker 清零
   只证明文本碰撞解了，不证明合并后的形态对。每个被解文件做一次语义断言：有测试/校验的，解完即跑；
   没有的，至少做一次针对性形态复核（正例 + 反例各一）才算解完（实测 →
   [real-cases.md](references/real-cases.md) 案例八）。

4. **跑项目自动检查** —— 先摸清项目有哪些自动检查，按典型顺序跑：typecheck → tests → format；
   修掉合并弄坏的东西。冲突解完 ≠ 合并解完，检查绿了才算。
   **先甄别环境假失败**：本地检出 CRLF、宿主缺 CGO、测试运行器自身崩溃（如 Windows 上段错误）
   会让**与合并无关**的代码以校验失败/panic/段错误的形式报错——照字面去改就是改坏本来正确的代码。
   确证手段：同一内容在 git blob 里算得对、在工作区算得对不上 = 换行符假失败
   （`git show HEAD:<path> | sha256sum` vs `sha256sum <path>`）；处置是换 LF 检出/换环境重跑，不改代码。
   **回头扫失真引用**：改过编号/文案后，`git grep -n "<旧编号或旧文案>"` 全仓扫一遍——
   被合并改动影响的旧文档段落常常**不在冲突文件列表里**（只有一侧改过），git 不会提醒。

5. **收尾** —— 全部暂存并提交（merge）；rebase 则 `git rebase --continue` 续跑，
   直到所有提交重放完毕，不把半截状态留给人。
   **手写行溯源（`git show <merge> --cc`）**：combined diff 只显示与**两个亲代都不同**的行——
   这些行就是解算时手写的，每行都要能回答「为什么合并器要人写这一行」；来源说明是后续改动
   （如账本改写）避免误覆盖的依据（实测 → [real-cases.md](references/real-cases.md) 案例九）。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
