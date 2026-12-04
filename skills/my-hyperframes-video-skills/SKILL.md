---
name: my-hyperframes-video-skills
description: 用 HyperFrames（HTML 原生、确定性渲染）做视频，agent 全程可操作。教学片有现成快路径：教学脚本 → 中文配音 → 字幕轨 → 合成 → 本地渲染出 MP4；通用视频（讲解片、片头、竖屏短片、图表动画、照着现有视频复刻）走内置的官方技能包。中文靠 Noto Sans SC 字体分片 + 本机 VoiceStudio 配音。当用户要「做教学视频／出教学动画／讲解视频／课程视频／知识点短视频」「把这份讲稿做成视频」「做个视频／做支片头／做竖屏短视频」时使用。技能自包含：上游 HyperFrames 官方技能包已 vendor 在 vendor/ 下，不依赖机器上是否另装。
owns: [hyperframes-video-production]
requires-skills: []
requires-optional: [skill-creator-v2, media-study, study-plan]
---

# my-hyperframes-video-skills

用 HyperFrames 做视频。渲染引擎是 HTML 原生的 HyperFrames（同一份输入永远出同一帧，可进 CI），本技能提供两条路：**教学片快路径**（脚本→配音→字幕→出片全自动）与**通用视频**（走内置的官方技能包）。

## 第一屏：怎么做

- **出一支教学片** = 写 `script.json` → `narrate`（配音+时间轴）→ `new`（生成工程）→ `fonts`（中文字体）→ `check`（闸门）→ `render`（出片）
- **出一支通用视频**（片头 / 竖屏 / 图表动画 / 复刻现有视频） = 读 `vendor/hyperframes/SKILL.md` 的渲染契约，再按需求读 `vendor/hyperframes-registry/`（现成 block）或 `vendor/media-use/`（素材）；自己写 `index.html` + `compositions/`，再用 `check` / `render` 收尾
- **改一句话重渲** = 只改 `script.json` 的 `text`/`point` → 重跑 `narrate` + `points` → `check` → `render`；**保留工程目录**，别重新 `new`
- **三个岔路**：画面中文变方块 → `fonts` 没跑，或工程里新增了字没同步；音画错位 → 字幕时间轴与音轨不同源，重跑 `narrate`；渲染报 Node 版本 → 跑 `doctor` 看 hyperframes 解析
- **音色听着每句都变** → `narrate` 默认已做基频+响度归一；查 `captions.json` 的 `voice_normalization`（离散度是否收敛）与 `doctor` 的 `ffmpeg.filters`（缺 rubberband / loudnorm 会降级）

## 步骤

1. **写教学脚本** —— 知识点拆成一句一句，每句同时给「念白」和「画面要点」；完成判据：每句一个知识点、念白脱离画面也能听懂
2. **逐句配音** —— 每句独立合成 + 音色一致性归一化，时长由此得出；完成判据：`captions.json` 里 `total_duration` 与 `narration_duration` 相等（不等就是停顿没写进音轨），且 `voice_normalization` 里各句基频/响度离散度收敛
3. **生成工程** —— 标题层 / 要点层 / 字幕层三个子合成 + 一条音轨；完成判据：工程目录下有 `compositions/` 与 `assets/audio/narration.wav`
4. **落中文字体** —— 按工程实际用到的字符拉字体分片；完成判据：`assets/fonts/cjk-font-faces.css` 存在且 `faces > 0`
5. **过闸门** —— lint + 运行时 + 布局 + 对比度一次跑完；完成判据：0 error
6. **渲染出片** —— 出 MP4；完成判据：`renders/` 下有 MP4，时长与 `total_duration` 吻合

通用视频跳过 1–4，直接从第 5 步开始（自己写合成，第 4 步的字体规则依然适用：中文必须自带 `@font-face`）。

## 判断依据（挂在步骤上）

- **Step 1 每句一个知识点** —— 时间轴由每句的合成时长推导，句子越长字幕停留越久；需要长论证就拆成两句，用 `pause_after` 留气口
- **Step 2 时间轴单一来源** —— 字幕的 `data-start`、要点的出场时间、音频时长全部来自 `captions.json`；手写时间戳必然和音轨漂移
- **Step 2 音色要归一** —— 逐句独立合成时说话人身份是稳的，但每次调用的**表达重新抽**：实测三句基频 167.8/183.2/190.5 Hz（极差 22.6 Hz）、响度极差 3.14 LU，耳朵会听成「每句话换一个人」。`narrate` 默认把基频对齐到批次中位数、响度对齐到 −16 LUFS（**不改时长**，时间轴零风险）；归一化后离散度应 < 3 Hz / < 0.5 LU，参数记在 `captions.json` 的 `voice_normalization` 里
- **Step 3 字幕是独立一层** —— 字幕宿主挂 `data-track-kind="captions"`，画面要点是 `graphics`；别把字幕塞进要点层，字幕区与安全区检查会失效
- **Step 3 要点累积到片尾** —— 第 n 条要点在第 n 句念白开始时出现，之后一直留到片尾（学生要看得到逐条垒起来的全貌）；缩短它的 `data-duration` 会撞上 `check` 的 `line_unread`（停留须 ≥ 0.5s + 0.3s×字数）
- **Step 4 字体是硬门槛** —— Noto Sans SC 不在 hyperframes 内置白名单（只有 Noto Sans JP），不带 `@font-face` 会渲染成方块；工程里新增了字就重跑 `fonts`
- **Step 4 只取用到的字** —— 全量 Noto Sans SC 有 101 个分片约 12 MB，按字符裁剪后通常 30 片上下、1~2 MB；`fonts` 命令会跳过已存在的分片，可重复跑
- **Step 5 首帧不能空** —— 社交平台拿 0s 帧当封面，标题层必须 0s 就在画面上（模板已处理：标题只做位移不做透明度淡入）
- **Step 6 先 draft 后 delivery** —— 改得多时先 `--quality draft` 确认节奏，成品再 `--quality delivery`

## vendor：上游原件，只读 + 跟着上游更新

`vendor/` 下是 **HyperFrames 官方技能包的逐字副本**（Apache-2.0，锁定 `v0.10.12` / commit `6672e8ed`，见 `vendor/PROVENANCE.md`），让本技能自包含。**机器可读的权威清单是 `vendor/MANIFEST.json`**：上游锚点、每个包的追溯地址、每个文件的双哈希。

**不要改 vendor 里的文件。** 上游有错、缺步骤或命令跑不通：提 issue 到 <https://github.com/heygen-com/hyperframes/issues>，不要在本机改副本——改了就变成「上游缺陷私有化」，上游的修复永远到不了这里，而且失效的样子是「守卫不拦了、统计归零」，没有报错没人会发现。

上游出了新版本时按固定流程跟上（`scripts/sync-vendor.mjs` 是薄壳，真正干活的是仓级通用引擎 —— skill-creator-v2 技能里的 `vendor-tool.mjs`，清单驱动、零依赖）：

```bash
# 载荷 vs 上游 pinned commit（逐文件）+ 上游有没有新版本
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/sync-vendor.mjs" check

# 离线校验：本地是否偏离清单（发现本机手改）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/sync-vendor.mjs" verify

# 同步：先 dry-run 看计划，确认后 --yes 落盘（自动重写清单与上游锚点）
# vX.Y.Z 换成 check 报出来的新版本 tag（当前锁定 v0.10.12）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/sync-vendor.mjs" update --ref vX.Y.Z
```

同步后必须重跑本技能端到端验收（`check` + `render`），`verify` 要回到 0 差异。

本技能自己的 `SKILL.md` / `scripts/` / `references/` / `assets/` 是自产的，可以直接改。

## 脚本

**直接执行下面的命令，不要先读脚本源码**；命令报错或输出不符合预期时才读源码，参数不确定先跑 `--help`，不要靠读源码猜参数。

脚本在本技能安装目录的 `scripts/` 下（默认 `$HOME/.agents/skills/my-hyperframes-video-skills`；宿主会告知实际安装位置，按它代入）。

```bash
# 环境体检：node / hyperframes / ffmpeg / VoiceStudio / 音色清单
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/run.mjs" doctor

# 逐句配音（每句独立合成 → 音色归一 → 拼接含停顿 → 字幕时间轴）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/run.mjs" narrate --script script.json --out-dir out/assets/audio
# 归一化默认开（基频对齐批次中位数 + 响度对齐 −16 LUFS，不改时长）
#   --no-normalize 关掉 / --target-f0 <Hz> / --target-lufs <N> / --speed <N>

# 生成工程骨架（标题层 / 要点层 / 字幕层 + 音轨）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/run.mjs" new out --script script.json --captions out/assets/audio/captions.json

# 画面要点：由脚本的 point 文案 + 时间轴重写
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/run.mjs" points --project out --captions out/assets/audio/captions.json --script script.json

# 中文字体：按工程实际字符拉分片 + 生成 @font-face
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/run.mjs" fonts --project out

# 闸门 + 出片（通用视频同样用这两条收尾）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/run.mjs" check --project out
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/run.mjs" render --project out -o out/renders/lesson.mp4 --fps 30 --quality delivery
```

实现分模块放在 `scripts/lib/`：`scripts/lib/env.mjs`（配置溯源）、`scripts/lib/hf.mjs`（定位 Node ≥ 22.19 与 hyperframes）、`scripts/lib/fonts.mjs`（中文字体分片）、`scripts/lib/narrate.mjs`（逐句配音与时间轴）、`scripts/lib/audio.mjs`（音色一致性归一化：基频估计 + 响度对齐）、`scripts/lib/project.mjs`（工程与子合成生成）。要改行为时先读对应模块。

- 用例：`node --test <skill-dir>/scripts/test/audio.test.mjs`（音色归一化的三条不变量：基频估计准、归一化不改时长、离散度收敛；ffmpeg 缺失时显式 skip）

运行时：Node ESM ≥ 20.12，零依赖；stdout 只出一行 JSON，日志在 stderr，退出码 0/1。
缺 `OMNIVOICE_API_KEY` 时：在系统环境变量、`<项目根>/.agents/.env` 或本技能目录 `.env`（对照 `.env.example`）配置。

## 退出条件

`render` 成功且产出的 MP4 抽帧看过、中文字形正常、字幕与配音对齐——这三条都成立才算完成；`check` 过了不代表画面好看。

## §5 参考文件

- `references/pipeline.md` —— 六步的完整操作、每步的产出文件与判据；要做非标准流程（批量出片、换引擎、加背景音乐）时读
- `references/script-format.md` —— `script.json` / `captions.json` 字段契约；写脚本或接上游笔记自动生成脚本时读
- `references/layout.md` —— 画幅与版式常量、安全区、首帧与字幕区规则；换画幅或调版式时读
- `references/troubleshooting.md` —— 症状 → 处置；渲染失败、方块字、音画错位、许可被拦时读
- `references/upstream.md` —— `vendor/` 各包的能力地图与运行环境要求；做通用视频、要转场/图表/背景音乐时读
- `vendor/PROVENANCE.md` —— 上游来源、许可、锁定 commit、追溯地址、同步命令；更新 vendor 或给上游提 issue 前读
- `vendor/MANIFEST.json` —— 机器可读清单：上游锚点 + 每包追溯地址 + 每文件双哈希；核对本地与上游差异时读

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。命令跑不通、有错或步骤缺失，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
