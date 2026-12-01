---
name: media-study
description: 把一个媒体文件（视频/播客/音频/图片图集）加工成可溯源、可入库的图文笔记：转写+全量摸底+逐章深挖抽帧，产出 note.md（kb-entry 契约 frontmatter、[mm:ss] 时间戳、tags）+ transcript.md + 关键帧 images/，可选建索引入知识库。机械层复用宿主已有工具（video-agent-kit、ffmpeg、OCR/多模态读图），不做剪辑渲染。触发词：整理视频、收录、入库、归档、做笔记、打标签、这个视频讲了什么、播客笔记、视频笔记、看图整理笔记。学习计划类需求（消化、教我、面试、题库、按画像裁剪学习包）走 study-plan 技能——本技能只管把媒体如实记成笔记，知识无状态、不按人裁剪。
owns: [media-note-authoring]
requires-skills: []
requires-optional: [study-plan, kb-rag, kb-flow, doc-map-manager, kb-distill]
---

# Media Study — 媒体 → 笔记 + 标签 + 入库

输入：一个媒体（视频/音频/图片图集，本地文件或可下载链接）。
产出：`<媒体名>/` 一个目录 = `note.md`（图文笔记 + kb-entry frontmatter + tags）+ `transcript.md`（转写全文）+ `images/`（关键帧/关键图）。
**落点约定**：进知识库时产物目录建在 KB 树下（`<KB根>/<媒体名>/`，取 `KB_DISTILL_DIR`）——kb-rag 按 doc_type 直接索引；不进知识库的放调用时指定的普通目录。

## 意图分流（先于一切动作）

| 用户用词 | 意图 | 动作 |
|---|---|---|
| 整理 / 收录 / 入库 / 归档 / 做笔记 / 打标签 / 这个视频讲了什么 | 知识沉淀（无状态） | **本技能**：直奔下面的主流程，**不问学习者画像** |
| 学 / 消化 / 教我 / 面试 / 上手 / 出题 / 学习计划 / 验收标准 / 概念迁移表 / 前置知识清单 | 定制学习（按人裁剪） | **改调 study-plan 技能**（输入是笔记；若还没笔记，先用本技能产 note.md 再交给它） |

画像服务的是定制学习的按人裁剪；入库归档是无状态沉淀，问画像是噪音（issue #40/#42 实测）。

## 三步主流程

**Step 0 立档** —— 确定媒体路径（缺就问，就这一问）。建 `<媒体名>/` 目录（`note.md`、`images/`、`transcript.md`）。机械抽取全走宿主已有工具，工具对照表 → [video-tools.md](references/video-tools.md)；既没有 ASR 能力、又没有现成字幕文件时才停下报告（`.srt`/`.vtt` 可直接当转写用），不手搓转写。

**Step 1 摸底** —— 先看元数据（时长/音轨），**开卷先读画面底部的「来源：」标注行**——仓库路径、涨星数、采样口径、图示免责常只写在这里，是免费的一手事实。再转写全文 + 全片采样观察，得到章节结构；一章 = 一个主题完整闭环。时间戳来源按优先级取：① 画面编号卡 / 章节标题卡 ② 烧录字幕（裁字幕带做逐秒表，方法见 video-tools.md，**注意 fps 标签早 1 秒的坑**）③ 转写自带时间轴；转写只有整段文本时**不要按时间轴提问猜秒数**（实测偏 5–10 秒、片尾还会超出视频总长）。章节边界有 `No.N` 编号卡时以画面为准，口播常早 3–8 秒。按画面形态分叉：纯口播 → 跳过抽帧；有屏幕内容 → Step 2 逐段抽帧；静态图片/图集 → 走 video-tools.md 静态媒体档。

**Step 2 深挖** —— 对每章细看关键段：动作与动画用整段细看，屏幕小字与代码用原分辨率读帧；每章抽 1–3 张关键帧存 `images/`，文件名 = 序号+内容（如 `03-xxx界面.jpg`）。铁律：每条结论都要能落到时间戳或帧/图号上，记不清就回看，禁止凭印象补内容。取帧细则 → [note-format.md](references/note-format.md)。

**Step 3 写笔记 + frontmatter** —— `note.md` = 图文配对笔记：屏幕内容（引用 images/ 帧）与口播要点（转写）按章节编排，头部一句话总结，尾部 TL;DR。时间戳一律 **`[mm:ss]` 或 `【mm:ss】` 方括号形态**——kb-rag 分块器只认这两种包裹来抽 `t_start/t_end`；圆括号 `（mm:ss）` 不在识别集，会静默丢回跳能力（issue #40 实测 28 chunk 丢 7 个）。**头部必须加 kb-entry frontmatter**，字段填法 → [frontmatter-template.md](references/frontmatter-template.md)（`schema: kb-entry/1`、`doc_type: study-note`、`tags` 必填——doc-map-manager 建索引会把它抽进 SQLite；`provenance` 回指 `transcript.md` + sha，**先写完 transcript 再算 sha**）；转写全文另存 `transcript.md`（`doc_type: transcript`）。格式骨架与写作规则 → [note-format.md](references/note-format.md)。

**Step 4 自检 + 入库** —— 自检脚本（note-only 自动降级：没 `study/` 就跳过导航与术语两项）：

```bash
python "$HOME/.agents/skills/media-study/scripts/check-output.py" <产物目录>
```

**落 KB 树时（收尾必做）** —— 自检全绿后，把产物索引进知识库，否则新笔记检索不到：
跑 **kb-flow 技能的 `index` 命令**（门面脚本 `kb.mjs`，在 kb-flow 技能目录内；向量+导航双索引，语料指纹未变时自动跳过）。
`note.md`/`transcript.md` 的 frontmatter 用 kb-entry 契约（填法见 [frontmatter-template.md](references/frontmatter-template.md)）——
kb-rag 按 doc_type 自动选分块策略（时间窗切分，命中可回跳媒体原位置）。

`python` 不在 PATH 时依次试 `python3` / `py -3`（Windows）。

## 分叉与退出

| 情况 | 动作 |
|---|---|
| ASR 不可用、又没有现成字幕文件 | 停，报告缺口；不拿采样帧硬编讲稿内容（宿主自带多模态转写也算 ASR；有 `.srt`/`.vtt` 也不算缺口） |
| 只有音频轨（播客/录音） | 当播客处理：跳过抽帧，笔记按时间轴 |
| 静态图片/图集（无时间轴） | OCR（ali-ocr）/多模态全量描述当转写、关键区域原分辨率重看当深挖；可定位锚换成「页码/图号」（工具见 references/video-tools.md 静态媒体档） |
| 混剪无讲解结构 | 章节按镜头主题聚簇，并向用户明说"本片无连贯讲解" |
| 用户真实意图是定制学习 | 改调 study-plan 技能；不要在本技能里问画像 |

## 参考文件

- [references/video-tools.md](references/video-tools.md) —— Step 1/2 选工具时读：四档工具路径 ＋ 字幕带→逐秒表（裁剪窗口、fps 标签偏差、tile 拼页、静态媒体档）与落盘约定。
- [references/note-format.md](references/note-format.md) —— Step 3 写笔记时读：note.md 骨架模板（`[mm:ss]` 时间戳）、写作规则与取帧细则。
- [references/frontmatter-template.md](references/frontmatter-template.md) —— Step 3 落 frontmatter 时读：kb-entry 字段填法与 sha 顺序纪律。

## 相关技能

- **study-plan** —— 「笔记 → 学习计划」：拿本技能产出的 note.md 按画像加工成 study/ 学习包（原理深挖/题库/验收标准/概念迁移/前置清单）。两层接口 = note.md 的 frontmatter + 正文。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
