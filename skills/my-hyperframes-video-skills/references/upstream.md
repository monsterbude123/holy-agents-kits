# vendor 能力地图与运行环境要求

本技能**自包含**：HyperFrames 官方技能包已 vendor 在 `vendor/` 下（锁定 `v0.10.11` / commit `8763d50983de5c39f2eea23f8caee5a3a1b0a3a8`，Apache-2.0）。**追溯地址与同步方式看 `vendor/PROVENANCE.md`，机器可读清单看 `vendor/MANIFEST.json`。** 通用视频的需求从这里找能力，教学流水线的规则在本技能自己的 `references/` 里。

## vendor/ 能力地图

| 要做的事 | 读哪个包 |
|---|---|
| **渲染契约**（`data-*` 语义、`window.__timelines`、字体规则、故事/规格/审片流程）——任何 HyperFrames 合成问题先读它 | `vendor/hyperframes/SKILL.md` + `vendor/hyperframes/references/` |
| CLI 命令面：脚手架、查帧、改时间轴、预览、渲染、分享、失败恢复 | `vendor/hyperframes-cli/SKILL.md` + `vendor/hyperframes-cli/references/` |
| 450+ 现成 block：转场、叠层、标题、动效字幕、图表、地图、3D、镜头运动 | `vendor/hyperframes-registry/SKILL.md` + `references/` + `examples/` |
| 素材层：音乐、音效、图片、图标、logo、配音、头像、生成视频、转写、抠像、调色、混音 | `vendor/media-use/SKILL.md` + `references/` + `scripts/` |
| 把任意外部视频重建为可编辑工程，逐帧比对 | `vendor/reverse-any-video/SKILL.md` |
| 五种成片风格（Collage / Finance / Animated Science / 3D Brand / 3D True Crime） | `vendor/style-sampling/SKILL.md` + `references/` |

**动手写某个具名视觉之前，先查 `vendor/hyperframes-registry/`**——上游有现成的 block，抄比新写省事且质量更高。

`vendor/` 是上游原件，**只读**：上游有错去 <https://github.com/heygen-com/hyperframes/issues> 提 issue，不要改本地副本（原因见 `vendor/PROVENANCE.md`）。上游出新版时跑 `scripts/sync-vendor.mjs check` 看差异、`update --yes` 同步，不要手改。

## HyperFrames 渲染契约（要点速查）

完整契约在 `vendor/hyperframes/references/format.md`。以下几条是本技能模板直接依赖的：

1. 根合成里只放**场景宿主 + 媒体 + 音频**；画面内容都在 `compositions/*.html` 里
2. 宿主 id、场景根 id、时间轴 key **三者同名**，否则每个场景白等 45 秒才显示静态帧
3. 场景文件的内容全在 `<template>` 内；场景根用 `#root` 定位，尺寸用 `inset: 0`，不写死像素
4. 场景内动画用 `fromTo` 不用 `from`——宿主每次显示都会重新 seek，`from` 只记录一次起始态会漂
5. 每个合成注册一条 paused 时间轴：`window.__timelines["<id>"] = tl`；根合成的那条才 paused，嵌套的不 paused
6. 定时元素要有 `class="clip"` + `data-start` + `data-duration`（秒）
7. 素材路径写 `assets/...`（不带前导斜杠），子合成里也一样
8. 不用 `Date.now()`、未播种的 `Math.random()`、网络 fetch、定时器、`repeat: -1`——画面一切必须是时间轴时间的函数

## 运行环境要求

跑之前先 `run.mjs doctor` 看本机实况；下表是**硬门槛**，不满足要按最后一列处理。

| 项 | 要求 | 不满足时 |
|---|---|---|
| hyperframes CLI | 0.10.11（npm 包名 `hyperframes`） | `npm i -g hyperframes` |
| Node | **≥ 22.19** | 硬门槛，低于直接拒绝运行；装一个够高的版本即可，不必动全局 |
| ffmpeg / ffprobe | 在 PATH 上 | 渲染与探测依赖它 |
| Chrome | 任意 Chromium 内核即可 | hyperframes 默认另下自带的（更可复现） |
| VoiceStudio | 后端在跑，默认 `http://127.0.0.1:3900` | 起服务或设 `VOICESTUDIO_URL` |
| TTS 模型 | `k2-fsa/OmniVoice`（**CC-BY-NC，仅非商用**） | 要商用就换模型，许可条款不同 |

渲染耗时随机器差异很大（12 秒成片在多核机器上约 30–35 秒），产物格式固定为 H.264 + AAC 48kHz 立体声。

## VoiceStudio 接入

- 密钥放**仓库外**的 `~/.agents/voicestudio-local.env`（只读字段名、输出掩码，**永远不要把值打印进对话或日志**）
- 官方 CLI 在 `~/.local/bin/voicestudio.exe`（`voicestudio --json connection test` / `models list`）
- 本技能走 REST：`POST /v1/audio/speech`（`{"model":"tts-1","voice":"<profile_id>","input":"...","response_format":"wav"}`）
- 密钥查找顺序：系统环境变量 `OMNIVOICE_API_KEY` → `<项目根>/.agents/.env` → `~/.agents/voicestudio-local.env`
- 音色 profile 列表：`run.mjs doctor` 的 `voices`

## 上游 CLI 的调用约定 vs 本技能的做法

上游技能把每条 `npx hyperframes <命令>` 转发到 `vendor/hyperframes/scripts/plugin-cli.mjs`，由它拉 npm 上 `hyperframes@>=0.9.80` 的最新版。

本技能**不走这条路**：自己的 `scripts/lib/hf.mjs` 直接定位本机已装的 CLI，原因是 HyperFrames 硬性要求 Node ≥ 22.19，而 npm 每次拉包与全局 node 版本都可能对不上。两条路都通，**本技能内部一律用自己的**。

## 为什么不用上游自带的 transcribe / tts

`hyperframes transcribe` 需要 whisper.cpp，`hyperframes tts` 用 Kokoro-82M（中文弱）。中文教学视频用 VoiceStudio 一步到位：中文 TTS + 已知时间戳 + 本地 GPU；两者都要额外部署环境，且不装就不能用。

需要英文旁白或要商用许可时，再评估上游那两个。
