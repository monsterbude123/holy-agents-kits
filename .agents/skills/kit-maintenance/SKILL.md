---
name: kit-maintenance
description: "holy-agents-kits 仓库的日常维护：issue 闭环轮次链的本仓参数（检测→幂等解决→审核基线）、.tasks/agent-loop 状态目录唯一事实源、本机 exec 环境前置（gh 补 APPDATA、GHH_BASH、npm test 饱和复跑、python 隔离模式、push 断连转后台环）、校验入口与改动纪律、未发版时全局临时同步。触发词：维护、闭环轮、基线、记账、状态目录、环境前置、同步全局、check-skill、npm test、审核报告。"
owns: [kit-maintenance]
requires-skills: []
requires-optional: [github-issue-loop, kit-release, session-distiller, ponytail-review, skill-creator-v2]
---

# kit-maintenance · 本仓库的日常维护

定位一句话：**通用闭环协议在 github-issue-loop，发版在 kit-release；本技能只管「在本仓把这两件事做对」的
仓库专属事实**——路径、状态文件、环境前置、校验入口、改动纪律。与两者冲突时以那两个为准，本技能是本仓参数层。

## 一、轮次链（三步，全程幂等）

| 步 | 动作 | 本仓参数 / 判据 |
|---|---|---|
| 1 检测 | github-issue-loop 的 `check-new-issues.mjs`，带 `--state-dir .tasks/agent-loop` | stdout `res n` / `res 0`；**exit 非 0 = 本轮终止**（如实报告，不记账、不推进基线） |
| 2 解决 | 复现→定位→修→回归用例→同层校验（`check-skill.mjs <名>`，仓库根）→npm test 全量→commit（提交信息引 issue 编号）→push→gh issue close→`--mark-done <编号>` | **close 前必须 push 成功**；某 issue 修不动或 push 失败：该 issue 停止后续动作、不记账（下轮重试），写明现状继续下一个 |
| 3 审核 | 读 last-reviewed-commit.txt → `git log <该id>..HEAD --oneline` 有输出才审 → ponytail-review 子代理 → 报告 → 覆写基线 | 自产 Must/Should 当轮修；外来产物 Must/Should 当轮开 issue（正文带来源报告+最小修法+不修后果）；Nice 留报告 |

每轮结束：把当前 HEAD 完整 commit id **覆写** `.tasks/agent-loop/last-reviewed-commit.txt`（无新提交不动）。

## 二、状态目录 `.tasks/agent-loop/`（gitignore 不入库，唯一事实源）

- `issues-state.json`：processed 编号列表 = 记账唯一事实源（查写走脚本子命令，**禁全读**）
- `pending-issues.json`（检测明细）、`last-reviewed-commit.txt`（审核基线）
- `review-reports/<日期>-<HEAD短hash>.md`（审核报告）、`next-round-priority.md`（轮间交接）
- `distill/`（蒸馏工件：证据包 / 候选 / 对抗裁决 / 提案）、后台日志 `push-*.log`

## 三、本机环境前置（怪癖事实；**具体路径/机器名不入库**，值见本机 Memory/环境档）

- 调 gh 前先补 `$env:APPDATA`——exec 环境裁剪该变量，缺了 gh 误报「未登录」。
- npm test 全量先设 `GHH_BASH` 指向本机 Git bash：缺省兜底会命中 system32 的 WSL bash 桩，
  三个 .sh 检查器 SKIP exit 2（issues 全空的假红）。
- npm test 首轮 exit 2「环境错误（1 个批次超时）」= 环境饱和（run-tests 自判）→ **不改代码直接复跑**。
- bundled python 是隔离模式：脚本目录不进 sys.path、忽略 `PYTHON*` 环境变量——脚本内兄弟模块导入
  要显式 `sys.path.insert` 兜底（jev-freeze-check.py 已带，新脚本照抄）。
- `bash` 裸名可能命中坏的 WSL 桩（服务报错）——shell 校验显式用本机 Git bash 全路径。
- 控制台输出 ≠ 磁盘原文：edit/替换锚点一律取 read 工具的磁盘原文（CRLF 行尾/缩进偏移/JSON 双转义）。
- push 443 断连常态：前台连败即转后台重试环（固定间隔+上限+日志落盘）+ monitor 盯 PUSH OK/PUSH FAILED
  （详案 → github-issue-loop `references/loop-playbook.md` §2.1）。

## 四、校验入口（改哪层跑哪层）

| 场景 | 命令 |
|---|---|
| 改 skills/ 下一个技能 | `check-skill.mjs <名>`（仓库根；规范校验 + 该技能自检；死引用等跨技能检查加 --full） |
| 改 .agents/skills/ 项目技能 | `validate_skill.py .agents/skills/<名>`（skill-creator-v2 的脚本目录下），error=0 才算完成 |
| 提交前 | npm test 全量（harness + graph + 各技能测试 + 打包清单；饱和复跑口径见上） |
| 职责登记 / 提及即声明 | `check-skill-graph.mjs`（仓库根；owns/requires 登记、未登记棘轮只减不增） |

## 五、改动纪律（本仓踩过的坑，按「次数 × 影响」排序）

1. **引用面同步**：改检查名 / 命令 / 口径后，全仓 grep 旧名（含 \*.md）必须清零——已踩四起：
   检查改名后 7 处文档旧口径（审核 Must 打回）、`--until` 改定义没改调用点、DECL 声明两种形态、
   npm_stripped_files 例外四处重复。机器门禁已落地：rename-sync 门禁脚本（仓根 scripts/gates/ 目录，
   接 harness-check 第五检查器；目录面白名单内置在 rename-sync.mjs 的 EXCLUDE 正则，token 级豁免才登记在同目录 EXCEPTIONS.md 的 gate-rename-sync 节）。
2. **SSOT**：同一口径只一处权威表述，其余指路（AGENTS.md ↔ kit-release 安装口径已收敛成此形态）。
3. **计数禁手写**：技能数 / 检查项数由脚本算出（check-readme-sync 把关），文档引用生成段。
4. **本地定制经验不落仓库**：提交前扫 diff，含本机路径、机器名、私有 token 即阻断——环境值走 Memory。

## 六、全局临时同步（非发版口径，临时态）

未发版但要让本机 agent 立即用上最新改动：`robocopy skills\ → ~/.agents/skills\ /E`
（**不带 /PURGE**——不清除外来文件，保护全局侧 .env / config.json），再抽 2-4 个改动文件
比哈希（工作树 vs 全局）。这是临时态：下次按 registry 安装（kit-release 第 8 步，钉明确版本）
会整体覆盖，不视为漂移。

## 指路

- 发版 / npm publish / npx 缓存 / 覆盖安装 → **kit-release**
- 装机副本版本标记 / 更新检测 / 覆盖更新（`check-update` / `update` / `.kits-state.json`）→ **kit-release** §更新检测与自动更新
- 通用 issue 闭环协议、状态 schema、loop-playbook → **github-issue-loop**（本技能只记本仓参数）
- 会话经验蒸馏 → **session-distiller**（本仓蒸馏工件在 `.tasks/agent-loop/distill/`）

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
