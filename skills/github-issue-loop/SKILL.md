---
name: github-issue-loop
description: 把一个 GitHub 仓库的 open issues 跑成幂等闭环：检测（res n/res 0）→ 逐 issue 修复→commit→push→评论并关闭→记账，并对上次记账 commit 以来的新增提交做增量审核（首次审最新 20 条）。当用户要「定时巡检 GitHub issue」「拉 issue 修复闭环」「幂等修 issue」「新增提交审核」「res n」时使用。触发词：GitHub issue、闭环、巡检、幂等、记账、res n、提交审核、轮内操作手册、竞争让位、non-fast-forward。
owns: [github-issue-closed-loop]
requires-skills: []
requires-optional: [github-kownledge-helper]
---

# github-issue-loop · GitHub issue 幂等闭环 + 新增提交审核

把一个仓库的 open issues 从「检测」跑到「修完关掉」，并对期间新增提交做增量审核记账。
每轮三步，状态文件是唯一事实源（默认 `<仓库根>/.tasks/github-issue-loop/`，可用 `--state-dir` 改）。

边界：GitLab 仓库的 issue 闭环走 gitlab-issue-fix-loop；第三方仓库收录/镜像/知识答疑走
github-kownledge-helper；发版（release）不归本技能——归 kit-release，且必须用户确认收敛后手动执行；
代码规范归各仓库自身 standards。

## 第一屏：怎么做（主轴）

| 场景 | 动作 | 指针 |
|---|---|---|
| 巡检一轮 | 检测 `res n` → n>0 逐 issue 解决 → 增量审核 | 本页「步骤」 |
| 挂成定时日常任务 | 按「间隔+overlap skip+错失 skip」接线 | `references/scheduled-task.md` |
| 接手已有状态目录 / 对账 | `--state-dir` 指过去；以 issues-state.json 为准 | `references/state.md` |
| 检测/记账命令报错 | 先看退出码：1=API/环境、2=用法 | `references/state.md` 失败判据 |

## 步骤

1. **检测** —— 运行检测脚本 → stdout `res <n>`；完成判据：退出码 0。n=0 跳第 4 步；n>0 读 `pending-issues.json`（PR 已剔除、已记账已排除）
2. **修复** —— 缺陷定位用 diagnosing-bugs，修复走 tdd 红绿；跑仓库自身声明的同层校验（holy-agents-kits：改技能跑单技能校验入口 check-skill、提交前全量 npm test；其他仓按其 CI/包配置）；commit 信息引用 `(#编号)`
3. **闭环** —— push 当前分支 → `gh issue close <编号> --comment "<修复方式+提交号>"` → `--mark-done <编号>`；完成判据：重跑检测该 issue 不再出现
4. **审核** —— 上次基线以来的新增提交逐条用 ponytail-review（读 diff 及其触及的全部代码），报告落 `review-reports/<日期>-<HEAD短hash>.md`；报告 Must fix 属于本循环自己修的 issue → 回第 2 步闭环；完成判据：当前 HEAD id 已覆写进 `last-reviewed-commit.txt`

## 判断依据（挂在步骤上）

- **第 1 步检测只读** —— 检测不写 `issues-state.json`，重复运行结果一致；脚本 exit≠0 → 如实报告并中止本轮，不得记账、不得推进审核基线
- **第 2-3 步记账是唯一写入口** —— 只有 commit 且 push 成功才可 `--mark-done`；修不动/push 失败 → 不记账写明现状（下轮重试）；评论/关闭失败（无凭据）→ 可记账但报告写明「issue 未关」遗留
- **第 4 步首次基线** —— `last-reviewed-commit.txt` 不存在 = 首次启动，审最新 20 条后立即写当前 HEAD id
- **gh 报「未登录」** —— 多半是 `%APPDATA%` 被环境裁剪（gh 靠它找 hosts.yml），先设回真实 AppData 再重试；或改走 REST（带 GITHUB_TOKEN）

## 循环与退出

```
检测 res n ──n>0→ 修复 → 闭环(记账) ─┐
   └───────n=0───────────────────────┼→ 审核 → 覆写 HEAD id → 本轮结束
        (审核发现本循环自己的 Must fix) → 回修复
```

**退出条件**：pending 清空（全部记账）、审核基线推进到当前 HEAD、报告落盘；连续两轮无实质进展停下交回用户。

## §4 脚本

**直接执行下面的命令，不要先读脚本源码**；报错或输出不符预期才读源码，参数不确定先 `--help`。

```bash
# 在目标仓库根执行；<skill-dir> = 安装目录（~/.agents/skills/github-issue-loop）或仓内 skills/github-issue-loop
node <skill-dir>/scripts/check-new-issues.mjs                    # 检测 → res <n> / res 0（明细 pending-issues.json）
node <skill-dir>/scripts/check-new-issues.mjs --mark-done 47     # 解决并 push 后记账（幂等去重）
node <skill-dir>/scripts/check-new-issues.mjs --state-dir <dir>  # 状态目录（默认 <CWD>/.tasks/github-issue-loop）
```

- 接口约定（用户指定，覆盖本仓 stdout JSON 信封惯例）：stdout 单行 `res <n>`；退出码 0=成功（含 res 0）、1=API/环境失败、2=用法错误
- 认证：公开仓匿名即可；私有仓/提限额配 `GITHUB_TOKEN`（见 `.env.example`）；评论/关 issue 走 gh CLI
- 环境变量：`GITHUB_API_URL`（GHE/本地 mock）、`GH_ISSUE_LOOP_REPO`（显式 owner/repo）、`GH_ISSUE_LOOP_RETRY_MS`（重试退避基数）
- 用例：`node --test <skill-dir>/scripts/test/check-new-issues.test.mjs`（本地 mock GitHub API，不出网）

## §5 参考文件

- `references/state.md` —— 状态文件 schema、幂等语义、失败判据与迁移；**接手已有状态目录或对账时读**
- `references/scheduled-task.md` —— 接线成定时巡检任务（调度参数 + 提示词模板）；**要挂定时日常任务时读**
- `references/INDEX.md` —— references 索引
- `references/loop-playbook.md` —— 轮内操作手册：轮初双向对账、push non-fast-forward 三叉处置、issue 示例实测校验、记账时序契约、审核 dispatch 降级；**每轮执行中卡住或复盘时读**

> 反馈：本技能来自 https://github.com/monsterbude123/holy-agents-kits/issues/new。发现错误、缺步骤或命令跑不通，请到该渠道反馈。
