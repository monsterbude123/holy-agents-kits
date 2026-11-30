---
name: media-study
description: 把一个媒体文件（视频/播客/音频/图片图集：课程、技术分享、讲座、教程）加工成可直接用的学习材料：转写+全量摸底，按章节/主题深挖关键段并抽关键帧，产出图文笔记 note.md（含 kb-entry 契约 frontmatter）与按学习者画像裁剪的结构化学习包 study/（导航、原理深挖、概念迁移表、题库、验收标准、术语速查等按需组合）。机械层复用宿主已有工具（video-agent-kit 的转写与采样、ffmpeg、OCR/多模态读图），不做剪辑渲染，不管出题评分训练循环。用户说视频学习、看视频学、整理视频笔记、视频转学习包、这个视频讲了什么、帮我消化这个视频、播客笔记、音频转笔记、图片讲解、看图整理笔记、媒体转学习包、媒体学习时用。
owns: [media-study-pack]
requires-skills: []
requires-optional: [kb-distill, kb-rag, kb-flow]
---

# Media Study — 媒体学习加工

输入：一个媒体（视频/音频/图片图集，本地文件或可下载链接）+ 学习者背景（缺就问）。
产出：`<媒体名>/` 一个目录 = `note.md`（图文笔记）+ `study/`（结构化学习包）+ `images/`（关键帧/关键图）+ `transcript.md`（转写全文）。
**落点约定**：要进知识库时，产物目录建在 KB 树下（`<KB根>/<媒体名>/`，取 `KB_DISTILL_DIR`）——kb-rag 按 doc_type 直接索引；不进知识库的学习产物放调用时指定的普通目录即可。

## 怎么用

| 用户要什么 | 你做什么 |
|---|---|
| 学习这个媒体 / 转成学习包 | 走全流程五步 |
| 只要笔记 / 这个视频讲了什么 | 走 Step 1–3，到 note.md 停 |
| 学习包已有，补或改某一块 | 读 [study-package-spec.md](references/study-package-spec.md)，只重做对应模块 |

## 五步主流程

**Step 0 立档** —— 确定媒体路径与学习者画像（背景会什么 / 目标学来干什么 / 自认缺口），缺任何一项就问，不猜。画像只决定 Step 4 的**选配**模块；必产三件（README 导航 / 逐主题原理深挖 / 术语速查）不依赖画像，可以先开工——问卷发出去，同时跑 Step 1–3。建 `<媒体名>/` 目录（`note.md`、`study/`、`images/`、`transcript.md`）。机械抽取全走宿主已有工具，工具对照表 → [video-tools.md](references/video-tools.md)；既没有 ASR 能力、又没有现成字幕文件时才停下报告（`.srt`/`.vtt` 可直接当转写用），不手搓转写。

**Step 1 摸底** —— 先看元数据（时长/音轨），**开卷先读画面底部的「来源：」标注行**——仓库路径、涨星数、采样口径、图示免责常只写在这里，是免费的一手事实。再转写全文 + 全片采样观察，得到章节结构；一章 = 一个主题完整闭环。时间戳来源按优先级取：① 画面编号卡 / 章节标题卡 ② 烧录字幕（裁字幕带做逐秒表，方法见 video-tools.md）③ 转写自带时间轴；转写只有整段文本时**不要按时间轴提问猜秒数**（实测偏 5–10 秒、片尾还会超出视频总长）。章节边界有 `No.N` 编号卡时以画面为准，口播常早 3–8 秒。按画面形态分叉：纯口播无板书演示 → Step 2 跳过抽帧，笔记按纯时间轴组织；有屏幕内容（幻灯片/代码/图表/演示）→ Step 2 逐段抽帧；静态图片/图集 → 走静态档（无时间轴，OCR/多模态全量描述当转写、关键区域原分辨率重看当深挖，见 video-tools.md 静态媒体档）。

**Step 2 深挖** —— 对每章细看关键段：动作与动画用整段细看，屏幕小字与代码用原分辨率读帧；每章抽 1–3 张关键帧存 `images/`，文件名 = 序号+内容（如 `03-replit-agent-界面.jpg`）。铁律：每条结论都要能落到时间戳或帧上，记不清就回看，禁止凭印象补内容。取帧细则（数字类取动画停稳后 1–2 秒、候选→联系表→原分辨率重抽）→ [note-format.md](references/note-format.md)。

**Step 3 写笔记** —— `note.md` = 图文配对笔记：屏幕内容（引用 images/ 帧）与口播要点（转写）按章节编排，头部元信息+一句话总结，尾部 TL;DR。**头部必须加 kb-entry 契约 frontmatter**（`schema: kb-entry/1`、`doc_type: study-note`、`provenance` 回指媒体实体路径与 sha，字段表见 kb-distill 技能 `references/collection-entry-contract.md`）；转写全文另存 `transcript.md`（`doc_type: transcript`）——kb-rag 靠这两个文件直接索引。格式骨架 → [note-format.md](references/note-format.md)。

**Step 4 产学习包** —— `study/` 按画像裁剪模块：必产 README 导航、逐主题原理深挖、术语速查；选配概念迁移表（有旧领域经验）、题库（面试/考核导向）、动手验收标准（实操导向）、前置知识清单（入门导向）。模块决策表与各文件骨架 → [study-package-spec.md](references/study-package-spec.md)。事实来源优先级：画面「来源：」标注行 > 媒体正文/画面 > 联网补证（仓库路径先用 GitHub API 核验存在性）。四条纪律：数字必须可溯源到媒体原话或画面；需要学习者本人真实经历处用 `[填空]` 占位、不许代填；讲原理讲边界（为什么这样设计、何时失效），不复述 API 用法；不虚构：媒体没讲的不混进正文，确需补充的知识明确标「媒体外补充」并说明补它的原因。

**Step 5 收尾自检** —— 机械项先跑自检脚本，对 `note.md` + `study/` 查四类硬错（引用帧是否存在 / study 文件是否都被导航 / 讲点是否都带时间戳 / 术语条数与 README 宣称是否一致）：

```bash
python "$HOME/.agents/skills/media-study/scripts/check-output.py" <产物目录>
```

**落 KB 树时（收尾必做）** —— 自检全绿后，把产物索引进知识库，否则新笔记检索不到：
跑 **kb-flow 技能的 `index` 命令**（门面脚本 `kb.mjs`，在 kb-flow 技能目录内；向量+导航双索引，语料指纹未变时自动跳过）。
产物目录名照 `<作者>/<日期>_<标题>/`；`note.md`/`transcript.md` 的 frontmatter 用 kb-entry 契约
（`doc_type: study-note` / `transcript`、`file`/`sha256` 回指媒体实体、`provenance` 互指）——
kb-rag 按 doc_type 自动选分块策略（时间窗切分，命中可回跳媒体原位置）。

`python` 不在 PATH 时依次试 `python3` / `py -3`（Windows）。脚本全绿后，再按 [study-package-spec.md](references/study-package-spec.md) 自检清单过它覆盖不到的判断题（无臆测、图文对应、口径一致）。交付时报告产出清单 + 给学习者一条建议使用路径（先读什么后读什么）。

## 分叉与退出

| 情况 | 动作 |
|---|---|
| ASR 不可用、又没有现成字幕文件 | 停，报告缺口；不拿采样帧硬编讲稿内容（宿主自带多模态转写也算 ASR；有 `.srt`/`.vtt` 也不算缺口） |
| 只有音频轨（播客/录音） | 当播客处理：跳过抽帧，笔记按时间轴，学习包照常 |
| 静态图片/图集（无时间轴） | OCR（ali-ocr）/多模态全量描述当转写、关键区域原分辨率重看当深挖；笔记按主题组织，时间戳纪律换成「页码/图号」可定位锚（工具见 references/video-tools.md 静态媒体档） |
| 混剪无讲解结构 | 章节按镜头主题聚簇，并向用户明说"本片无连贯讲解" |
| 学习目标没说 | Step 0 必问；不默认任何场景（面试/求职是特例不是通例） |

## 参考文件

- [references/video-tools.md](references/video-tools.md) —— Step 1/2 选工具时读：四档工具路径（video-agent-kit / video2code / 宿主自带多模态 ASR / 裸 ffmpeg）＋ 字幕带→逐秒表（裁剪余量、tile 拼页写法、两个实测坑）与落盘约定。
- [references/note-format.md](references/note-format.md) —— Step 3 写笔记时读：note.md 骨架模板、写作规则与取帧细则。
- [references/study-package-spec.md](references/study-package-spec.md) —— Step 4 产学习包、Step 5 自检时读：模块裁剪决策表、各文件骨架、事实来源优先级、纪律与自检清单。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
