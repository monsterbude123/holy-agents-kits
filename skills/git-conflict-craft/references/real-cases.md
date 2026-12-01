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
