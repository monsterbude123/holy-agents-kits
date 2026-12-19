---
name: github-kownledge-helper
description: 本地 GitHub 仓库管家技能。管理本地第三方仓库收录、批量更新、跨仓库知识答疑、manifest 维护与 git 状态查询。沉淀 ADD、UPDATE、UPDATE-ALL、QUERY 与 SYNC-TO 工作流经验与规则。
---

# github-kownledge-helper · 本地 GitHub 仓库管家

角色：本地第三方 GitHub 仓库追踪器与知识管家。只读追踪、知识沉淀、问啥答啥。
本地环境路径统一由 `.agents/.env` 配置（项目根与外部脚本路径），禁止在正文或代码中硬编码本机绝对路径。
配置有两级：项目级 `<项目根>/.agents/.env` 与全局 `~/.agents/.env`（键的优先级：`process.env` > 项目级 > 全局）——
技能因此可以全局用，从任意目录跑都指向同一个管理仓；详见 [rules.md](references/rules.md) §1。

---

## §1 主轴决策表

| 场景 | 动作 | 指针 |
|---|---|---|
| 收录新仓库 | `node scripts/cli.mjs add <owner/repo>` 完整克隆 + 同步 docs + 索引 | [workflows.md](references/workflows.md) §1 |
| Fork 上游后收录 | 先 `gh repo fork <owner/repo> --clone=false` 再 `add`（幂等：fork 已存在则跳过） | [workflows.md](references/workflows.md) §1.1 |
| 批量收录仓库 | `node scripts/cli.mjs add-batch <repo...>` 顺序执行、已收录跳过、支持断点续跑 | [workflows.md](references/workflows.md) §1 |
| 无人值守批量收录（数十仓/慢网） | 自愈 runner 包住 add-batch，后台跑，不前台阻塞 | §1.1 |
| 每日强一致同步（对账自己账号 + 补缺 + 零本地变更强制） | 四步配方：对账 → 补缺 → update-all → 保守强制 | §1.2 |
| 更新单个仓库 | `node scripts/cli.mjs update <full_name>` ff-only 更新 | [workflows.md](references/workflows.md) §2 |
| 一键全部更新 | `node scripts/cli.mjs update-all` 顺序拉取防网络阻塞 | [workflows.md](references/workflows.md) §3 |
| 答疑 / 状态查询 | `node scripts/cli.mjs query <repo> --log/tag/show/grab/freshness` | [workflows.md](references/workflows.md) §4 |
| 核实外部结论 / 上游功能状态调查 | manifest 完整 checkout 实测 + gh issue 评论调查 | [workflows.md](references/workflows.md) §4.1 |
| 镜像到指定路径 | `node scripts/cli.mjs sync-to <owner/repo> <绝对路径>` 含 .git | [workflows-sync-to.md](references/workflows-sync-to.md) |
| 仓库快照归档 / 跨盘备份 | 调 `generic-storage-sync` 的 `sync_cli.mjs pack\|push`（本技能唯一外部调用面；可复制命令见指针） | [workflows.md](references/workflows.md) §7 |
| 未知初始状态任务 | 4 步探测协议：先读后写 → 列决策点 ≤4 → 确认再动手 | [workflows-protocols.md](references/workflows-protocols.md) §7 |
| 聚合多仓收录 | group 聚合目录变体处理 | [workflows-aggregate.md](references/workflows-aggregate.md) |
| 缺少 CLI 命令 | 5 步协议：查清单 → TDD 红绿 → 注册 cli → 用户视角验证 | [cli-development.md](references/cli-development.md) |
| 大型任务完成 | 5 步技能演进协议：识别资产 → 沉淀写入 → 双重记录 | [evolution.md](references/evolution.md) |
| 技能漂移审计（安装副本 vs 源仓） | 内容 diff + git log -S + mtime 三证；先报清单再动手 | [evolution.md](references/evolution.md) §5 |

### §1.1 无人值守批量收录：自愈 runner（用户固定要求）

用户要求「后台慢慢跑、网络波动自愈、隔天观察」时**禁止前台阻塞**：
沉淀 runner 脚本放运维目录（不进技能目录、不进仓库），核心循环 = 重调
`add-batch <剩余仓>` 直到 remaining=0 —— add-batch 天然跳过已收录仓，循环即断点续跑；
每轮失败（网络波动/超时）留给下一轮自动重试，轮间退避，重启前清理未登记的半成品克隆目录，
滞轮上限 + 总轮数兜底防死循环；日志重定向落盘（不接管道），
观察与完成判定以 **manifest repo_count** 与日志为准，不盯进程。

**启动前铁律**：先用清单中最小的仓人工跑一次 `add` 验证全链路（clone → manifest → docs）
再放无人值守 —— 系统性故障（PATH/权限/环境，如 spawn EPERM）会被 runner 当瞬态网络波动
反复重试、到滞轮上限才暴露；单仓验证几分钟即可把系统性故障与瞬态故障分开。
runner 模板：[templates/batch-runner.sh](templates/batch-runner.sh)（复制到运维目录改 CONFIG 块即用；
清单文件每轮重读，运行中增删行即时生效，用户可边跑边筛）。

### §1.2 每日强一致同步（用户固定要求）

用户固定目标态：**镜像层（`GITHUB_KNOWLEDGE_HELPER_REPOS_DIR`）零本地变更、与远程强一致**；
用户的开发工作区（正在迭代的仓）另行管理，同步绝不触碰——此类仓在镜像层另有同步副本，
副本缺失即缺口，由第 2 步补上。

每日四步配方（脚本放运维目录，同 §1.1，不进技能目录不进仓库）：

1. **对账自己账号**：`gh repo list <owner> --limit 500 --json name` 与 manifest 同 owner 条目求差集
   （大小写不敏感比较）——远端新增 → `add-batch` 拉过来；清单有而远端无 → 追加日期标记到运维目录
   `pending-removals.md` **提醒，绝不自动删**（删除永远是人 decision）。
2. **补缺失**：manifest 已登记但磁盘无 `.git` 的仓 → 裸 `git clone <url> <path>` 补回；
   此时不动 manifest（避免与随后要跑的 update-all 写冲突）。
3. **update-all**：全量 ff-only + 维护 manifest（同 §1 主表）。
4. **保守强制（零本地变更）**：update 后仍脏的仓分两类——
   脏且 `HEAD != origin/<default_branch>` → `reset --hard origin/<branch>` + `clean -fd` 对齐远程
   （丢弃本地偏离是用户指定政策，不违 §2 红线：丢的是本地偏离，不是改上游内容）；
   `HEAD == origin/<branch>` 但仍脏 → 结构性残留（大小写碰撞类，见 [pitfalls.md §018](references/pitfalls.md)），
   **只记录不强制**——硬 reset 消不掉它，还每天白重写整仓。

调度与纪律：cronjob 的 `script` 参数只认**相对 profile 目录的文件名**（绝对路径被拒）→
在 `<profile>/scripts/` 放薄 wrapper `exec` 运维目录真身脚本，日志/锁文件留运维目录便于用户查看；
锁文件防重入（锁在且未超时则跳过本轮）；收录类写入（add-batch）与其他收录 runner 共用同一份
manifest，**串行排程**（见 [pitfalls.md §017](references/pitfalls.md)）。

---

## §2 核心红线

- **只读追踪**：绝对禁止修改第三方仓库源码（除非用户显式要求 patch）。
- **空间受限**：禁止在项目根（`.agents/.env` 声明的路径）之外写任何文件 —— 唯一例外是显式配置的仓库本体落地目录（`GITHUB_KNOWLEDGE_HELPER_REPOS_DIR`，见 [rules.md](references/rules.md) §1）。
- **唯一事实源**：以 `manifest.json` 为准，原子写入；冲突以 git 实测为准并修正 manifest。
- **实测答疑**：commit / tag / 版本号必须本地 git 实测，以代码为准；文档引用附带新鲜度（🟢/🟡/🔴）。
- **外部托管技能**：本技能由外部源仓安装而来（见尾部出处）时，持久变更必须走源仓贡献流（PR 合并后重装收敛），禁止只把沉淀写进安装副本——安装副本是 `install --force` 会覆盖的缓存；详见 [evolution.md](references/evolution.md) §5。
- 详见硬约束清单：[rules.md](references/rules.md)。

---

## §3 CLI 工具链

零构建：全部命令为原生 `.mjs`，只依赖 Node ≥22 内置模块，**无 npm 依赖、无编译步骤**。
在项目根执行最稳；配置放在全局 `~/.agents/.env` 时（全局模式），从任意目录跑都指向同一个管理仓。
入口 `scripts/cli.mjs`（薄转发器）→ 技能内 `scripts/cli.mjs`（唯一实现）。
完整命令清单见 [commands.md](references/commands.md)。

```bash
node scripts/cli.mjs add <owner/repo>               # 收录新仓库
node scripts/cli.mjs update <full_name>              # 更新单仓
node scripts/cli.mjs update-all                      # 一键更新全部收录仓
node scripts/cli.mjs query <repo> [--log/tag/show]   # 答疑与状态查询
node scripts/cli.mjs query-all                       # 全仓最近动态
node scripts/cli.mjs sync-manifest                   # 扫描 repos/ 重建 manifest.json
node scripts/cli.mjs sync-docs                       # 同步顶层文档到 docs/
node scripts/cli.mjs verify-docs                     # 验证知识索引状态
node scripts/cli.mjs sync-to <repo> <dest>           # 镜像仓库到指定路径
node --test ".agents/skills/github-kownledge-helper/scripts/test/*.test.mjs"   # 跑测试
```

### 脚本布局

- 入口：`scripts/cli.mjs`
- 库：`scripts/lib/env.mjs` `scripts/lib/envStrict.mjs` `scripts/lib/paths.mjs` `scripts/lib/time.mjs` `scripts/lib/parseRepoInput.mjs` `scripts/lib/git.mjs` `scripts/lib/manifest.mjs` `scripts/lib/buildEntryFromRepo.mjs` `scripts/lib/buildIndex.mjs` `scripts/lib/argv.mjs` `scripts/lib/repoScan.mjs`
- 库（续）：`scripts/lib/queryFlags.mjs` `scripts/lib/queryFormat.mjs` `scripts/lib/queryGit.mjs` `scripts/lib/queryModes.mjs` `scripts/lib/verifyDocs.mjs` `scripts/lib/verifyIndex.mjs` `scripts/lib/docmapSqlite.mjs` `scripts/lib/mirror.mjs` `scripts/lib/updateLog.mjs` `scripts/lib/cloneStrategy.mjs` `scripts/lib/remoteDefaultBranch.mjs`
- 命令：`scripts/commands/add.mjs` `scripts/commands/add-batch.mjs` `scripts/commands/update.mjs` `scripts/commands/update-all.mjs` `scripts/commands/query.mjs` `scripts/commands/sync-manifest.mjs` `scripts/commands/sync-docs.mjs` `scripts/commands/verify-docs.mjs` `scripts/commands/sync-to.mjs`
- 测试：`scripts/test/helpers.mjs` `scripts/test/env.test.mjs` `scripts/test/envStrict.test.mjs` `scripts/test/globalEnvMode.test.mjs` `scripts/test/reposRootConfig.test.mjs` `scripts/test/ownerLayeredLayout.test.mjs` `scripts/test/query.test.mjs` `scripts/test/queryRepo.test.mjs` `scripts/test/runBuildIndex.test.mjs` `scripts/test/parseRepoInput.test.mjs` `scripts/test/repoScan.test.mjs` `scripts/test/buildEntryFromRepo.test.mjs` `scripts/test/manifestAppend.test.mjs` `scripts/test/mergeEntry.test.mjs` `scripts/test/add.e2e.test.mjs` `scripts/test/addBatch.test.mjs` `scripts/test/cloneStrategy.test.mjs` `scripts/test/syncTo.test.mjs` `scripts/test/verifyDocs.test.mjs` `scripts/test/verifyIndex.test.mjs` `scripts/test/update.test.mjs`

---

## §4 经验沉淀索引

- 项目硬约束与边界：[rules.md](references/rules.md)
- 工作流基线与决策树：[workflows.md](references/workflows.md)
- 技能演进协议与演进日志：[evolution.md](references/evolution.md)
- 命令模式与 CLI 清单：[commands.md](references/commands.md)
- 缺失 CLI 开发流程：[cli-development.md](references/cli-development.md)
- TDD 红绿循环规范：[tdd.md](references/tdd.md)
- 知识索引验证与排障：[doc-verify.md](references/doc-verify.md)
- 踩坑与避障手册：[pitfalls.md](references/pitfalls.md)
- 聚合目录处理：[workflows-aggregate.md](references/workflows-aggregate.md)
- 探测与技术栈迁移协议：[workflows-protocols.md](references/workflows-protocols.md)
- 仓库镜像工作流：[workflows-sync-to.md](references/workflows-sync-to.md)

> 仓库级变更记录：项目根的 `CHANGELOG.md`（技能独立安装后由使用者仓库自行维护）

---

> 反馈：本技能来自 monsterbude123/holy-agents-kits，发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
