---
name: git-conflict-craft
description: git merge/rebase 卡在冲突时的通用解算流程：溯源双方变更集意图（提交信息/PR/issue）→ 逐文件一次读全双方变更 diff → 以文件为单位一次解完全部冲突 hunk（保留双方意图，不兼容按本次合并的目标选边并记录取舍，不发明新行为，禁 --abort）→ 跑项目自动检查修复合并破坏（typecheck→tests→format）→ 暂存提交/续 rebase 收尾。冲突 marker 只标文本碰撞，语义碰撞藏在自动合并成功的区域——逐文件通读双方变更才看得见。触发词：合并冲突、解冲突、冲突文件、UU、both modified、unmerged paths、rebase 卡住、MERGING、REBASE、conflict。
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
- **读的单位 = 文件级双方 diff，一次读全**：`git diff <merge-base>...HEAD -- <file>` 与
  `git diff <merge-base>...MERGE_HEAD -- <file>` 回答「怎么改的」。双方全文（`git show`）是兜底：
  变更 diff 读不出结构关系（整段重排/函数搬家）时才拉。
- **改的单位 = 文件**：一个文件的全部冲突 hunk 一次解完；hunk 间有耦合（此处定义、彼处使用）整文件一起定。
- **hunk 只是核对项**：解算时当清单用，收尾自检每个 marker 都必须有着落。

## 五步主流程

1. **看清现状** —— 当前是 merge 还是 rebase？先看 git 历史与冲突文件全貌：
   双方各有哪些分叉提交、冲突 marker 落在哪些文件——对规模心里有数再动手。

2. **溯源双方，一次读全** —— 先读提交信息/PR/issue 弄清双方各自的变更集意图；
   再逐文件一次读全双方变更 diff。到这一步，双方「为什么改」与「怎么改的」都已到手，
   不再逐 hunk 二次溯源。

3. **逐文件解算** —— 以文件为单位一次解完它的全部冲突 hunk，把双方意图落到该文件的最终形态。
   能保留双方意图就保留；确实不兼容时，选符合**本次合并声明的目标**的一边，并把取舍记录下来。
   **不发明新行为**。总是解算到底，**NEVER** `--abort`。
   每解完一个文件，通读它的解算 diff：冲突 marker 只标文本碰撞，语义碰撞常藏在自动合并成功的区域，
   核对自动合并区没有被两边语义打架带坏。

4. **跑项目自动检查** —— 先摸清项目有哪些自动检查，按典型顺序跑：typecheck → tests → format；
   修掉合并弄坏的东西。冲突解完 ≠ 合并解完，检查绿了才算。

5. **收尾** —— 全部暂存并提交（merge）；rebase 则 `git rebase --continue` 续跑，
   直到所有提交重放完毕，不把半截状态留给人。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
