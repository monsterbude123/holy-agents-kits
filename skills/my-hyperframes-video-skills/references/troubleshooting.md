# 症状 → 处置

每条都来自实测（2026-12）。上游细节看 `upstream.md`。

## 中文渲染成方块（tofu）

**原因**：Noto Sans SC 不在 hyperframes 内置白名单（内置只有 Latin 族 + Noto Sans JP），没有 `@font-face` 就没字形。

**处置**：
1. 跑 `run.mjs fonts --project <工程>`，确认 `faces > 0`
2. 检查 `index.html` 有 `<link rel="stylesheet" href="assets/fonts/cjk-font-faces.css" />`
3. 工程里新增了字没同步 → 重跑 `fonts`（幂等，不会重复下载已有分片）

## 音画错位（配音和字幕对不上）

**原因**：音轨比时间轴短——句间停顿只存在于时间轴、没写进音频，渲染器按媒体实际长度截断音轨。

**症状**：`check` 报 `clip_media_fit: Audio "narration" is Xs but its slot is Ys`。

**处置**：重跑 `narrate`（当前实现会把停顿写成真实静音）。验收口径：`captions.json` 的 `total_duration` == `narration_duration`。

## 渲染报 Node 版本

**症状**：`HyperFrames requires Node.js >= 22.19 (current: 22.14.0)`。

**原因**：hyperframes 硬性要求 Node ≥ 22.19，低版本直接拒绝（不是警告）。常见于系统全局 node 还没升的环境。

**处置**：
- `run.mjs doctor` 看 `hyperframes.node_version`——本技能会自动去 nvm 目录里找够新的版本并用它，不需要改全局 node
- 找不到时：`nvm install 22.19.0`（或更高），再 `npm i -g hyperframes` 装到那个版本目录
- 手动指定：`HYPERFRAMES_BIN` 环境变量

## 渲染报字体 `font_family_without_font_face`

lint 发现用了未声明的字族。两种正解：
- 字体文件随工程走：`@font-face` + `src: url('assets/fonts/x.woff2')`（云端渲染也能用）
- 只有 `local('微软雅黑')` 只能在本机渲染，lint 会额外报 `font_face_local_only`

## 配音偶发 `fetch failed`

VoiceStudio 是本地 GPU 服务，连发合成请求时偶发连接抖动（不是后端挂了——`doctor` 能通就说明服务在）。

脚本已内置 3 次重试（退避 2s / 4s），多数抖动自愈。持续失败时依次查：

1. `voicestudio --json connection test` —— 后端是否还活着
2. `docker ps --filter name=voicestudio` —— 容器是否 healthy（Docker Desktop 停了容器就停）
3. 仍不通就是后端确实挂了：起 Docker Desktop 让 `restart: unless-stopped` 拉回容器

## check 报 `first_frame_empty`

0s 帧只有背景。社交平台封面会是空白图。模板已处理（标题只做位移不淡入），自己加场景时注意首帧要有可见元素。

## check 报 `timeline_track_too_dense`

单个 HTML 里定时元素超过 6 个。拆成多个子合成文件（`compositions/*.html`），由 `index.html` 用 `data-composition-src` 挂载。

## check 报 `nested_structure_needs_subcomposition`

定时元素里嵌了子元素。定时元素只能是叶子——把内层那个改成定时元素，外层留成普通容器。

## 渲染慢

12 秒 1080p30 在多核机器上约 30–35 秒（6 个并行 worker，每个 worker 一个 Chrome 进程约 256 MB）。机器核少时用 `--workers 2` 限并发。

## 首次渲染下载浏览器

hyperframes 默认下载自带的 Chromium（约 150 MB）。想复用系统 Chrome：

```
HYPERFRAMES_BROWSER_PATH="<系统 Chrome 的 chrome.exe 绝对路径>"
```

自带浏览器版本固定、渲染更可复现；系统 Chrome 只省一次下载。

## 配音被许可闸门拦下（403 `model_licence_required`）

TTS 模型许可没被接受。**必须由使用者本人在 VoiceStudio 设置页确认，agent 不得代点**。agent 只负责查状态、盯住、验收。

OmniVoice 的许可状态：`run.mjs doctor` 的 `voicestudio.tts_ready`。

⚠️ OmniVoice 是 **CC-BY-NC（非商用）**。课程要商用/对外收费时，换可商用的引擎再出片。

## 配音音色不对（播的是英文/机械音）

`voice` 填的是 OpenAI 兼容别名（如 `alloy`）而不是音色 profile id。跑 `run.mjs doctor` 看 `voices` 列表，从中挑中文音色（男声/女声各一个）。

## 字幕条压住画面内容

字幕宿主要挂 `data-track-kind="captions"`，并且内容层别占到底部 18% 的字幕区。`check` 的 `caption-zone` 会报。
