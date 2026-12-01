---
name: study-plan
description: 把一份可溯源的笔记（media-study 产出的 note.md 或同构笔记：要点带时间戳/锚、含关键帧引用）按学习者画像加工成结构化学习包 study/——README 导航、逐主题原理深挖、术语速查必产；概念迁移表、题库、动手验收标准、前置知识清单按画像裁剪。本技能是「学习计划」层：输入是笔记而非媒体，不重复转写、不重复贴帧。触发词：学、消化、教我、面试、上手、出题、学习计划、按画像裁剪、验收标准、概念迁移表、前置知识清单。媒体转写与入库归档走 media-study 技能——本技能不碰媒体文件、不做如实记录。
owns: [media-study-pack]
requires-skills: []
requires-optional: [media-study]
---

# Study Plan — 笔记 → 学习计划

输入：一份可溯源笔记（`note.md`：要点带 `[mm:ss]`/锚、引用关键帧）+ 学习者画像（背景会什么 / 目标学来干什么 / 自认缺口）。
产出：`study/` 结构化学习包（必产 README 导航 / 逐主题原理深挖 / 术语速查；选配按画像裁剪）。

**与 media-study 的分工**（issue #42）：media-study 把媒体如实记成笔记（无状态，不按人裁剪）；
本技能拿笔记做**按人裁剪**的加工——画像问卷在这里是合法动作，因为题库/验收标准/前置清单必须按人出。
两层接口 = note.md 的 frontmatter + 正文；本技能只做提炼加工，**不重复贴帧**。

## 主流程

**Step 0 读笔记 + 画像问卷** —— 用户提供 note.md 路径（没有笔记？先用 media-study 产笔记，本技能不吃媒体）。读全文后问画像三件：背景会什么 / 目标学来干什么 / 自认缺口——缺任何一项就问，不猜；画像决定 Step 2 的选配模块，必产三件不依赖画像。问卷与 Step 2 可并行。

**Step 1 笔记可溯源性校验** —— 逐要点检查：带 `[mm:ss]`/图号锚、引用帧在盘上、frontmatter 完整。缺锚的要点先打回补锚（找 media-study 回看），**不可溯源的笔记不进本技能**——在假笔记上做题库等于放大错误。

**Step 2 模块裁剪** —— 按 [study-package-spec.md](references/study-package-spec.md) 决策表：必产三件 + 选配按画像（有旧领域经验→概念迁移表；面试/考核→题库；实操→动手验收标准；入门→前置知识清单；散/不成体系→方法论篇）。拿不准就问一句，不替学习者猜场景。

**Step 3 产学习包** —— 按 spec 各文件骨架产出。事实来源优先级：笔记内的时间戳/帧引用 > 笔记正文 > 联网补证（仓库路径先用 GitHub API 核验存在性）。四条纪律：数字必须可溯源到笔记标注；需要学习者本人真实经历处用 `[填空]` 占位、不许代填；讲原理讲边界（为什么这样设计、何时失效），不复述 API 用法；不虚构：笔记里没有的不混进正文，确需补充的知识明确标「笔记外补充」并说明补它的原因。

**Step 4 自检** —— 机械项跑自检脚本（本技能 scripts/ 下是指针，实现在 media-study；study/ 存在时自动查导航与术语条数，note-only 自动降级）：

```bash
python "$HOME/.agents/skills/study-plan/scripts/check-output.py" <产物目录>
```

`python` 不在 PATH 时依次试 `python3` / `py -3`（Windows）。脚本全绿后按 [study-package-spec.md](references/study-package-spec.md) 自检清单过判断题（无臆测、图文对应、口径一致、选配与画像对得上）。交付时报告产出清单 + 给学习者一条建议使用路径。

## 分叉与退出

| 情况 | 动作 |
|---|---|
| 用户给的是媒体文件而不是笔记 | 改调 media-study 先产笔记；本技能不吃媒体 |
| 笔记要点缺时间戳/锚 | 打回补锚，不加工不可溯源的笔记 |
| 学习目标没说 | Step 0 必问；不默认任何场景（面试/求职是特例不是通例） |
| 笔记太薄（只有 TL;DR 级） | 向用户说明：学习包质量受笔记质量上限约束，建议先回 media-study 深挖 |

## 参考文件

- [references/study-package-spec.md](references/study-package-spec.md) —— Step 2 裁剪、Step 3 产出、Step 4 自检时读：模块决策表、各文件骨架、纪律与自检清单。
- 笔记格式契约在 media-study 技能 `references/note-format.md`（跨技能只留指针，不复制规范——单一事实来源）。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
