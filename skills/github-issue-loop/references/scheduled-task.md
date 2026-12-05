# 接线成定时日常任务

以 AutoClaw `schedule_task` 为例，其他宿主按同语义配置。

## 调度参数（10 分钟巡检基线）

| 参数 | 值 | 为什么 |
|---|---|---|
| schedule | `interval 600000ms` | 匿名 REST 限额 60 次/小时，10 分钟一次绰绰有余 |
| overlap | `skip` | 修复+审核可能超 10 分钟；漏掉的负载由下轮幂等补上 |
| misfire | `skip, grace 60s` | 睡眠唤醒后跳过错过的触发点，下轮追赶 |
| retry | 2 次，backoff 60s | 网络抖动重试；脚本内部另有 3 次指数退避 |

## 任务提示词模板（每轮自包含，占位符按宿主替换）

```text
工作目录 <仓库路径>（GitHub 仓库 <owner/repo>，推送目标为当前 checkout 分支）。每轮按顺序执行三步，
全程幂等，<状态目录> 下状态文件是唯一事实源。

1) 检测：运行 <skill-dir>/scripts/check-new-issues.mjs，stdout 为 res n（n=新增未处理 issue 数）或 res 0，
   明细在 <状态目录>/pending-issues.json；脚本 exit 非 0 时如实报告并结束本轮，不得记账。
2) 幂等解决（n=0 跳过）：先读仓库 AGENTS.md 再动手。每个 issue 走「复现→定位根因→修复→补回归用例→
   跑同层校验」（缺陷定位用 diagnosing-bugs，修复用 tdd 红绿；校验按仓库自身 CI/包配置，holy-agents-kits
   为单技能校验入口 check-skill + 提交前全量 npm test）；通过后 git commit（信息引用 #编号）→
   git push origin HEAD → gh issue close <编号> --comment "修复方式+提交号" → 检测脚本 --mark-done <编号>。
   某个 issue 修不动或 push 失败：停止该 issue 后续动作、不记账（下轮重试），写明现状后继续下一个。
3) 审核新增提交：读 <状态目录>/last-reviewed-commit.txt；不存在（首次启动）→ 审核最新 20 条 commit；
   存在 → git log <该commit id>..HEAD --oneline，有输出才审。审核用 ponytail-review（读 diff 及其触及的
   全部代码），报告写入 <状态目录>/review-reports/<日期>-<HEAD短hash>.md；报告 Must fix 属于本轮自己修的
   issue 立即按第 2 步闭环；不属于的 Must/Should 当轮逐条自动开 GitHub issue（gh issue create，正文带
   来源报告路径、发现摘要、最小修复建议与不修后果），由后续轮次闭环——不再只记录不改；Nice 留报告。
   审核完成后把当前 HEAD 完整 commit id 覆写写入
   last-reviewed-commit.txt；无新提交则不动该文件。

铁律：禁止 release/发版（须用户确认收敛后手动做）；禁止改写 git 历史、禁止 force push；
子代理最多 3 个并发且后台跑；状态 JSON 与大文件禁全读，一律走脚本子命令查写；
遇到无法自动处理的阻塞，写明现状后正常结束本轮。
```

## 状态连续性

- **已有旧状态目录**（如历史版本的 `.tasks/agent-loop/`）：检测命令加 `--state-dir <旧目录>`，
  processed 与审核基线无缝延续，不必迁移文件。
- **首轮**：无 `last-reviewed-commit.txt` → 审最新 20 条 commit 后写基线，属预期行为。
