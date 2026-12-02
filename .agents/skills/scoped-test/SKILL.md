---
name: scoped-test
description: 把测试与门禁的运行范围锁定到你这次改动：按 git 变更自动圈定受影响技能并只跑它们（改一个技能跑一个，不是每次都跑全仓 30 个技能的测试链）；门禁/长链卡住时给出可判定的失败原因（真挂死 / 环境饱和 / 管道缓冲假象）而不是干等。触发词：按需测试、只跑相关的、锁定范围、别跑全量、测试卡住、门禁卡住、npm test 太慢、测试挂死、改了哪些要测。
license: MIT
---

# Scoped Test — 按改动范围跑测试

一条主原则：**跑的范围 = 这次改动的范围**。改一个技能就跑一个技能；
「跑全量」是提交/发版前的一次动作，不是开发期的默认动作。

**边界**：只管「跑什么」与「卡住时怎么判」；写测试用例走 skill-creator-v2，
发版前的全量闸走 kit-release，本技能不替代它们。

## 三层能力（都在本仓里，按需取用）

| 层 | 入口 | 什么时候用 |
|---|---|---|
| 单技能 | `node .agents/skills/scoped-test/scripts/test-changed.mjs pick <技能名>`（等价于仓根的 `check-skill.mjs <技能名>`） | 已知改了哪个技能（**默认从这层开始**，0.4s vs 全仓 25.4s） |
| 按改动圈定 | `node .agents/skills/scoped-test/scripts/test-changed.mjs run` | 不知道改了哪些技能，或一次改了多个（自动圈定 + 逐个跑） |
| 全量 | `npm test` | 提交/发版前；改动影响面不可判时脚本会自动回落全量 |

`test-changed.mjs` 的用法：

```bash
node .agents/skills/scoped-test/scripts/test-changed.mjs run             # 按改动圈定并跑
node .agents/skills/scoped-test/scripts/test-changed.mjs run --staged    # 只看暂存区
node .agents/skills/scoped-test/scripts/test-changed.mjs run --base HEAD~3
node .agents/skills/scoped-test/scripts/test-changed.mjs list            # 只列范围，不跑
node .agents/skills/scoped-test/scripts/test-changed.mjs pick <技能...>   # 手动指定
```

## 范围怎么定（判定表）

| 改动落在 | 范围 | 依据 |
|---|---|---|
| `skills/<X>/…` | 只跑 X | 技能之间靠「文件在哪个技能目录」划分，路径即边界 |
| `package.json` / `scripts/`（门禁脚本）/ `standards.json` / `AGENTS.md` / `bin/` / `README.md` | **影响面不可判 → 回落全量** | 这些是判定口径本身：口径变了，任何技能的旧结论都要重算 |
| `.github/`、`LICENSE` 等 | 不影响技能测试 → 无事可做 | |
| 没有任何改动 | 无事可做，exit 0 | 不跑全量，也不报错 |

改动的集合 = **已提交未推 + 暂存 + 工作区未暂存** 三部分并集 —— 只看 `origin/main...HEAD`
会漏掉未提交的改动，而那正是开发期最常见的一种。

## 卡住时怎么判（别干等）

门禁或长链卡住，先分三类，**别一律当失败**：

| 现象 | 判定 | 处置 |
|---|---|---|
| node 报 `test timed out after Nms` 并点名文件 | **真挂死** | 修那个文件的用例 |
| 整批卡住、CPU 不涨（20 秒只涨零点几秒）、隔离单跑却能过 | **环境饱和** | 并发大 I/O（另一个传输任务）占满了盘 → **别改代码**，等它跑完 |
| 「什么都没输出」 | **管道缓冲假象** | `cmd \| grep` 会攥着缓冲到 EOF 才吐 → 长链输出**直接重定向到文件**，再轮询读尾部 |

机器判定已经接进仓根的 `run-tests.mjs`：单用例超时由 `node --test --test-timeout`
兜底（node 自己点名卡住的用例与文件），批次超时（2 分钟）后**逐文件隔离复跑**给出
`判定=真挂死，卡在：<文件>` 或 `判定=环境饱和`，退出码三态（0 干净 / 1 有命中 / 2 环境错误）。

## 规矩

- **先查已有入口再跑全量**：`check-skill.mjs` 与 `test-changed.mjs` 都在仓里，
  跑全量前先问「这次改动能不能按范围跑」。实测：单技能 0.4s vs 全仓 25.4s。
- **全量的位置是提交/发版前**，不是每次改完文件就上。
- 跨技能的检查（死引用 / 文档底线 / vibe 行数）**按需入口跑不了**（判定口径由全仓 glob 驱动），
  改技能可能影响别处时用 `check-skill.mjs <技能> --full` 或 `npm test`。
- 长链一律「后台 + 输出重定向到文件 + 轮询读尾部」，不要用管道接 grep。

案例与判据出处 → [references/lessons.md](references/lessons.md)。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
