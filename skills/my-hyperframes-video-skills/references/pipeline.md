# 六步完整流程

标准流程的每一步、产出文件、完成判据，以及非标准分支怎么走。

## 步骤 1：写教学脚本

产出一个 `script.json`（契约见 `script-format.md`）。这一步是**唯一需要人/agent 做内容判断的步骤**，其余全是机器活。

要点：
- 每个知识点一句，`text` 是念白、`point` 是画面上出现的字
- 念白要能脱离画面听懂（画面是补充，不是全部）
- 一句话最长 25 字左右：字幕条一行的容量，超了会换行挤压

## 步骤 2：配音

`run.mjs narrate --script script.json --out-dir <工程>/assets/audio`

默认走**参考音色法**：先合成一段锚点，再让每句都带这段锚点 + 精确转写，说话人由锚点钉死
（`--voice-mode take` 整段一条录音 / `--voice-mode sentence` 逐句合成 + 归一化，见 `SKILL.md`）。

产出：
- `assets/audio/s1.wav …` 每句独立音轨（留档，便于单独重配某句）
- `assets/audio/narration.wav` 拼接后的整轨，**含句间静音**
- `assets/audio/captions.json` 字幕时间轴（唯一权威时间源）
- `assets/audio/captions.srt` 给播放器/平台用的字幕

判据：`captions.json` 的 `total_duration` == `narration_duration`。不等说明停顿没写进音轨，必须重跑而不是手改。

## 步骤 3：生成工程

`run.mjs new <工程> --script script.json --captions <工程>/assets/audio/captions.json`

产出结构：

```
<工程>/
├── index.html                 根合成：三个场景宿主 + 一条 <audio>
├── hyperframes.json           工程配置
├── compositions/
│   ├── title.html             标题层（graphics）
│   ├── points.html            要点层（graphics）
│   └── captions.html          字幕层（captions）
└── assets/
    ├── gsap.min.js            动画库（已内置在技能里）
    ├── audio/                 配音与字幕时间轴
    └── fonts/                 中文字体分片（由 fonts 命令生成）
```

判据：`index.html` 里 `<audio>` 的 `data-duration` 与 `narration_duration` 一致（`new` 会自动对齐）。

**重新 `new` 会覆盖工程**。改内容重渲时不要 `new`，只改脚本再重跑 `narrate` + `points`。

## 步骤 4：画面要点对齐

`run.mjs points --project <工程> --captions … --script script.json`

要点层的文案取自脚本的 `point` 字段，出场时间取自 `captions.json` 的对应 `start`（第 n 条要点 = 第 n 句念白）。

要点的条数不够或顺序要调时，**改脚本再重跑**，不要手改 HTML。

## 步骤 5：落中文字体

`run.mjs fonts --project <工程>`

按工程里实际出现的非 ASCII 字符去 Google Fonts 取覆盖它们的 woff2 分片，写进 `assets/fonts/`，并生成 `assets/fonts/cjk-font-faces.css`。

判据：`faces > 0`。**工程里新增了字就要重跑**——命令幂等，已下载的分片不会重复下载。

## 步骤 6：过闸门 + 出片

```
run.mjs check  --project <工程>
run.mjs render --project <工程> -o <工程>/renders/lesson.mp4 --fps 30 --quality delivery
```

`check` 一次跑完 lint、运行时、布局、动效、WCAG 对比度。判据：0 error。

`render` 出 MP4（H.264 + AAC）。

## 非标准分支

### 批量出片（同一模板，多份内容）

每份内容一个独立工程目录，各跑一遍 narrate→new→fonts→check→render。字体分片可以在工程之间复制（`assets/fonts/` 整个目录），省重复下载。

### 换引擎 / 加转场 / 图表 / 背景音乐

这些是上游 HyperFrames 的能力，不是本技能的编排层。看 `upstream.md` 的 vendor 能力地图，读 `vendor/hyperframes-registry/`（现成 block）与 `vendor/media-use/`（素材）。

### 只要画面不要配音

跳过步骤 2，`new` 不带 `--captions`，然后把 `index.html` 里 `<audio>` 整段删掉。此时字幕与要点的时间要自己写（没有时间轴来源），建议写死成片长度的等分。

### 接已有笔记 / 学习包

把笔记拆成「一句一个知识点」就是步骤 1 的脚本。本技能不做笔记解析——那是 `media-study` / `study-plan` 的职责。
