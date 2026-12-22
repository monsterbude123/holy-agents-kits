# 实测案例库 —— 每条都对应五步里的一个可判定检查

以下案例来自一次真实合并：两个分叉分别 86 / 48 个提交，合并进来 2829 个文件，`git merge` 报 11 个冲突文件。
**真正花时间、差点出错的全部在 git 自动合并成功的 46 个文件里**——11 个冲突文件反而都不是难点。

## 案例一：注释与取值相邻不同行，自动合并后自相矛盾（→ 第 3 步语义碰撞判定）

`backend/internal/app/media_probe.go`，按 merge-base 重算两侧**净**改动：

- **HEAD 侧**：只加一行注释
  `+ // 显式选择子节中的旋转字段，避免只选择列表容器时丢失显示矩阵信息。`
- **main 侧**：只改相邻两行里的取值
  `- "-show_entries", "stream=width,height:stream_side_data=rotation:..."`
  `+ "-show_entries", "stream=width,height:stream_side_data_list:..."`

注释和取值相邻不同行 → git 逐行看互不重叠 → **自动合并不报冲突**。合并结果 =
「main 的取值 + HEAD 的注释」，而那句注释描述的恰是另一种做法，产物自相矛盾。
同一失真还出现在文档 `docs/content/docs/progress/pending-test.mdx`（写的仍是旧取值）。

**判定的机理边界**：git 只在文本碰撞时标冲突；「对同一行做互为反向的修改」是另一类真实风险
（git 静默取一边），但别把它与本案例混为一谈——本案例两侧都没改对方的行，是相邻行的语义失配。
按 merge-base 重算双方净改动，而不是拿两侧 diff 求交集（当次按后者算返回空集，差点写成错误结论）。

同法扫出、核对无误无需改动的另外两处（信号偏保守的证据）：
`cloud_agent_runtime_scheduler.go`（两侧分别设置不同字段，合并全保住了）、
`cloud_agent_pi_bridge.go`（两侧改同一函数的两个远端位置）。

## 案例二：迁移撞号——git 无感，运行期起不来库（→ 第 2 步撞号检查）

`backend/internal/database/migrations.go`：HEAD 的 `CurrentSchemaVersion` 是 111，main 是 119；
真正的问题在迁移计划表——**两侧各自新增了版本号 111 的迁移**（HEAD `admin_assistant`，
main `redeem_batch_limits_and_capability_pools`）。git 层面完全无感。

运行期后果：迁移账本按 `version` 记账并校验 `name + checksum`，同一版本号上有两份互斥记录。
已按 111 记过 `admin_assistant` 的库，遇到 v111 = 兑换码迁移的账本时
`validateMigrationRecord` 报「数据库迁移 111 名称不一致」直接失败，本地库起不来。

**当次处置顺序**（供参考）：
1. 保留已发布一侧的编号链（main 的 111–119 已在生产跑过，不能动）；
2. 分支侧迁移到新号（`admin_assistant` → 120）;
3. 为已按旧号记账的库加**账本改写**（`normalizeAdminAssistantMigration` 把 111 记录改写成 120），
   不是让用户手工改库；
4. 补一条锁住改写行为的回归测试。

## 案例三：环境假失败——与合并无关的代码报错（→ 第 4 步甄别）

- **CRLF 检出 → embed 内容 sha256 校验 panic**：Windows 工作区是 CRLF，容器里 embed 进去的
  许可证文本是 CRLF，`catalog.go` 按记录的 sha256 校验失败直接 panic。
  确证：`git show HEAD:<path> | sha256sum` == 记录值，而 `sha256sum <path>` != 记录值
  → 换行符假失败。处置：容器里重新 LF 检出（`git clone --no-hardlinks <repo> /work && cd /work && git checkout <sha>`）再跑，不改代码。
- **`gofmt -l` 把整个仓库报成未格式化**：同为 CRLF 检出——本地输出不能当判据，
  先转 LF 再跑，或以 CI 为准。
- **Bun 在 Windows 上跑全量测试段错误崩溃**：runner 自己崩了，不是用例失败，同属这一类。

## 案例四：改号后失真的引用不在冲突列表里（→ 第 4 步回扫）

迁移从 111 挪到 120 后，`docs/content/docs/backend/backend-database.mdx`、`code-map.mdx`、
`admin-assistant.mdx` 里写的「Schema 111」全部失真——这三个文件**只有一侧改过**，
不在冲突文件列表里，git 不会提醒。靠 `git grep -n "Schema 111"` 全仓回扫找到。

## 案例五：共享工作区里别人的 WIP——add 整文件吞入 + autostash 卷入（→ 第 1 步盘点）

2026-12-01，两个 agent 会话并行开发同一仓库（一方做 issue 闭环，另一方在写新技能）：

- **add 吞 WIP**：闭环会话 `git add skills/x/SKILL.md` 提交时，把另一方留在该文件里的
  3 行未提交 frontmatter 修复一并带进了提交——add 是整文件级操作，文件里任何人的未提交
  内容都会入库；结果侥幸正确（那 3 行本是该修的），但提交信息没披露附带改动，审计
  要靠 diff 对账才发现。
- **autostash 卷入**：闭环会话 `git rebase origin/main --autostash` 把另一方未提交的
  README/package.json/SKILL.md 三处 WIP 自动卷入，pop 冲突后工作区留下 UU 态的
  package.json（文件里是冲突标记，JSON 已损坏，能卡死后续所有 npm 门禁）。
- **处置**：确认 git 明示「changes safe in stash」后，`git checkout HEAD -- <涉及文件>`
  把三处还原给 HEAD，完整 WIP 留在 stash@{0}（autostash 冲突时不会丢）交还主人——交接以
  `git stash show --stat` 清单为准并**显式告知主人**（净树后主人无从知晓 WIP 被动了家）；
  未跟踪目录动不了，留在原地。
- **staged 搭车**：数小时后另一方把 WIP 重新应用到工作区并 stage（README 等三文件出现在
  暂存区第一列）；闭环会话 add 自己的 4 个文件后 commit，`git show --stat` 发现提交里多出
  README（+16）与另一技能的 SKILL.md（+3 行登记修复）——**commit 提交的是整个暂存区**，不是
  「你 add 的那些文件」；README 还注册了未跟踪的新技能目录，门禁立刻报「权威表 31、实际
  30」，提交内部不一致。
  处置：`git reset --mixed HEAD~1`（提交未推送，重置不损任何人内容），
  `git diff --cached --stat` 确认暂存区归零后只 add 自己的文件重提。
- **教训**：多会话并行时动手前 `git status` 先分归属；别人的 WIP 不 add、不改、不删、
  非 autostash 场景不 checkout；autostash 不是无害开关——它替你替别人做了暂存决定；
  commit 前必须看暂存区——add 什么不重要，暂存区里有什么才决定提交里有什么。

## 案例六：autostash 冲突的主人侧收尾——分侧取舍、核对落树、再 drop（→ 第 1 步盘点）

2026-12-02，案例五交接出去的 WIP 主人回来落库：`git stash pop` → README 自动合并、
SKILL.md 干净套用、package.json UU 冲突（冲突标记残留，JSON 损坏，npm 门禁全卡）。
前提见案例五：冲突 pop 不丢 stash（git 明示 "The stash entry is kept in case you need
it again."），stash@{0} 仍是唯一回退点。

- **分文件口径，逐 hunk 判事实源**：未冲突文件（README / SKILL.md）保留 auto 合并结果，只做抽查核对；
  冲突文件（package.json）则 `git checkout HEAD -- package.json` 清冲突回远端基线——这一步会把
  auto 已并好的区一并冲掉，auto 结果不保留——再按事实源重放增量：版本号行取 HEAD 侧（版本是发布节奏
  的事实源，远端已随 release 提交推进，stash 里基于旧基线的版本号是过期事实）；description/keywords
  的内容追加取 stash 侧（主人自己的语义增量，实录两处都被重放）。重放少量增量比手工合并整条长字符串稳；
  改完 `node -e "JSON.parse(require('fs').readFileSync('package.json','utf8'))"` 验合法性。
- **drop 的前提是逐文件核对落树**：README 关键行用 grep 对账，package.json 用 JSON 解析，再跑
  check-skill / check-skill-graph / check-readme-sync 三道门禁；全部确认后才 `git stash drop`。
  核对不过就不 drop——stash 还在，重查；跳过核对直接 drop = 烧掉唯一回退点。
- **教训**：pop 冲突不是重放失败，是「双方各有真话」；逐 hunk 问「这个值的事实源在哪边」，
  只对**冲突文件**手工取舍，未冲突文件信 auto 但要核对；核对全部落树之前，stash 是命，不能丢。

## 案例七：40 冲突 fork↔upstream 合并的三个返工点（→ 第 3 步三条规则）

一次 fork↔upstream 合并 40 个冲突（2026-12-07），三个返工点都是流程没写死导致的：

1. **「取对方侧 = 删我方整块」盲删**：pkg/jsplugin/routing.go 的冲突块 = fork 侧 ~210 行已搬迁类型
   定义（应删）+ fork 新增的 openai_audio 协议注册（必须保留搬去 pluginkit）。删前验证过
   `ProtocolOpenAIAudio` 位于 102/115/118 行，随后仍按冲突标记位置 `sed '18,230d'`——区间恰好覆盖
   这批行，注册被一并删除，编译期才暴露。根因：「先验证」没有约束「后删除」，验证结果未参与删除
   边界的制定。→ 三态盘点（删/留/搬）+ 删后 `git grep` 归零核对，见第 3 步。
2. **diff3 共享片段劈文件**：测试文件两侧各自以同一 4 行片段结尾（`put spy`+`user setup`），git
   把两侧各自的最后一个测试函数劈成「hunk1 上半 + 共享片段 + hunk2 下半」——按侧二选一必丢内容；
   读双方原始版本定位劈点后按侧完整重排（共享片段出现两次是正确形态）。
3. **数据文件分歧拿中间 dump 当恢复源**：JSON locale 值被污染后，拿中间 dump 修会二次污染
   （路径错位/过期内容）；`git merge-file -p ours base theirs` 从三个 git 对象直接重建，判定基准
   用 merge-base 不用对侧（己方 ≡ base ⇒ 对侧胜；己方 ≠ base ⇒ 己方刻意改过）。

## 案例八：批量解完 ≠ 解完——被解文件逐个语义断言（→ 第 3 步批量解完后的语义断言）

来源：2026-12-19/20 大分支合并会话。批量解完冲突、`git diff --check` 冲突标记归零后，
两类被解文件仍各要一次语义断言才算解完：

- **没有测试 → 针对性形态复核**：`web/build/resilient-preload.ts`——本地宽松正则版是 fork
  严格字面量版的**匹配超集**，用真实 Vite 8.1.5 的 source 形态与 Bun 序列化形态两种形态
  复核（正例 + 反例各一）后才敢选边。
- **有测试 → 解完即跑**：同批 `backend/internal/database/migrations.go` 的迁移号冲突，
  解完后靠 `go test ./internal/database/ -run TestForkHistory` 语义断言确认。

**教训**：marker 归零只证明文本碰撞解了；合并后的形态对不对，要断言过才算。

## 案例九：合并提交里手写行的来源——`git show <merge> --cc` 逐行说明（→ 第 5 步收尾）

同一会话（2026-12-19/20）：合并提交 `639a0b5c3` 的 `backend/internal/database/migrations.go`
有两行被 `--cc` 标 `++`（与两个亲代都不同 = 解算时手写）：`CurrentSchemaVersion = 134`
与 `v134`。

`--cc`（combined diff）只显示与**两个亲代都不同**的行——这些行是解冲突时手写的，每行都要
能回答「为什么合并器要人写这一行」。后续账本改写工作全靠这两行的来源说明避免误覆盖：
没有来源说明，后人分不清「合并时手写」与「后续改动引入」。
