# 轮内操作手册（闭环质量与耗时纪律）

> 什么时候读：每轮三步（检测→幂等解决→审核）执行中的操作纪律。状态语义见 [state.md](state.md)，
> 定时任务接线见 [scheduled-task.md](scheduled-task.md)。各条来自 2026-12 真实轮次的翻车与复盘。

## 1 轮初侦查必须双向对账（单查询给不出「无人竞争」的结论）

- `git fetch origin` 后**双向**都要看：`git log origin/main..HEAD`（本地领先）与
  `git log HEAD..origin/main`（**远端新增**）。只查单向＝结论是「没看」，不是「没有」。
- 领 feat/多技能实现的 issue 动手前再加一道：`gh pr list --state open` 扫进行中的修复分支，
  可选在 issue 下评论认领（GitHub 无占用标记，评论是唯一轻量占位）。
  双会话并行修同一 issue 的代价是整份实现报废＋rework——一次 fetch 对账是它的全部预防成本。
- 实战：#65 修复提交于凌晨（另一会话，含发版），本会话轮初未 fetch、单向查询后直接实现，
  push 被拒才发现，整份五层实现丢弃让位。

## 2 push 失败决策树：non-fast-forward 三叉 + 网络类分型

首次被拒即 fetch 比对（带间隔重试只对网络类错误有意义；non-fast-forward 重试零信息增益）：

| 远端情形 | 处置 |
|---|---|
| 远端已有同 issue 完整实现（覆盖 ⊇ 本地），尤其已随发版 | **丢弃本地实现**：`git rebase origin/main` 冲突时 `--skip`；其余提交重放；组合树重跑全量再推；差异点与丢弃决定写进 issue 关单评论留档（reflog 可达旧 hash，无需额外备份） |
| 部分覆盖 | 按差异合并或反馈上游，不静默二选一 |
| 无文件重叠 | 纯 rebase 重放，照常走 |

- 丢弃/重放**改变提交树 ⇒ worktree 全量必须重跑**（哪怕上一轮刚绿过）。
  全量带宽参考：看门狗改造后磁盘不饱和时单次约 1 分钟——便宜，不要省。
- 竞争比对要落到实现层：看对方提交的 `--stat` 与关键函数（grep 去重/过滤/分页逻辑），
  逐项比对本会话实现要点，「覆盖 ⊇ 本地」才成立。

### 2.1 网络类错误先分型再选重试形态

- 间歇抖动＝重试 2-3 次即恢复，维持前台串行重试；**长断连＝累计 ≥5 次重试、跨约 10 分钟仍未恢复**——
  别再前台串行干等：转**后台重试环**（固定间隔+重试上限+日志落盘）+ 宿主 monitor 盯日志关键字
  （如 `push OK` / `push FAILED`），主线不阻塞，结果由监控事件带回。
- 对照组：同一断连窗口里 `api.github.com`（gh api 关单/查询/compare）可照常工作，而 `github.com:443`
  （fetch/push）持续 RST——两域恢复不同步；fetch/push 不可用时对比远端可降级 gh api
  （`branches/main`、compare API），且「gh api 通」不能推出「git push 通」。
- 边界：per-issue push 失败仍按 state.md「不记账下轮重试」，本条只适用 push 是轮内主线收尾的场景。
- 反例：non-fast-forward 重试零信息增益（本节三叉），不得套用网络分型的重试形态。
  实战（2026-12 round 9）：前台三段重试共 13 次（跨约 10 分钟）未恢复，转后台环后第 5 次成功（约 5 分钟），
  同窗 gh api 完成 ≥7 次调用；fetch×3 同样 RST，远端对比靠 compare API 完成。

## 3 issue 复现示例必须实测校验

- issue 原文示例跑不通 ≠ 无 bug。先疑示例本身（大小写/路径/环境差异），换形态做**二次红复现**，
  回归用例按**实测触发形态**写，不按 issue 原文写。
- 实战：#64 示例 `curl -X POST`（大写）对 `str.find("post")` 天然不命中（区分大小写），
  真实触发是小写 post（注释/`postgres://`）——红复现换小写形态才触发；关单评论向报告者说明。

## 4 账面写入时点 = 核实通过时点

- `--mark-done`/关单的顺序契约：先核实状态（`gh issue view --json state`）再记账；
  命令失败 ≠ 状态未变——重发前先查实际状态，别按报错推断。
- gh 评论内嵌双引号会被 shell 拆参（`accepts 1 arg(s), received 2`）：评论文本一律用
  here-string 传递（PowerShell `@'…'@` / bash heredoc），失败后先查 issue 实际状态再重发。

## 5 审核 dispatch：能力预检 + 降级路径

- 子代理的能力提示 ≠ 实际可用的 exec——运行时可能裁掉 shell。dispatch 前按宿主能力清单预检；
  没跑成的验证在报告里**显式标注「未执行」**，用替代证据补位（全量通读 + 远端 diff 交叉核对），
  同层校验由主会话兜底（提交前 check-skill ×N + worktree 全量）。
- 并发上限与批次口径见 [scheduled-task.md](scheduled-task.md) 铁律；多批并行审核单轮可压到约 10 分钟。
- 审核发现的出口（2026-12-04 起）：Must/Should 属于本轮自己修的 issue → 即时修复闭环；其余当轮逐条自动开
  GitHub issue（标题带技能名+一句话病灶，正文引用报告路径+最小修复+不修后果），Nice 只留报告——
  发现没有出口就会逐轮堆积（真实教训：三轮积压 2 Must + 13 Should 未处置，2026-12-04 集中清算）。

## 6 提交-验证顺序契约

本地流程固定为：逐 issue `check-skill` → `git commit`（引用编号，未推送可 amend/fixup）→
worktree 全量 → push → 核实 CLOSED → `--mark-done`。rebase/skip 之后全量必须重跑（见 §2）。
耗时画像参考（2026-12 真实轮）：文档类 issue 分钟级、代码类 TDD issue 十分钟级（红复现造夹具是主体）、
竞争让位 rework 分钟级、三批并行审核约 12 分钟。
