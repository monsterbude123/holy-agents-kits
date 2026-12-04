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

## 音色每句话都在变（听着像换了个人）

**原因**：不是音色 profile 失效，也不是随机抽说话人 —— profile 自带 seed，同一句重复合成逐字节相同（实测 sha256 一致）。真正的原因是**逐句独立合成**：每次调用都**重新抽一次表达**，十句话就是十种说法，耳朵判成换了个人。事后归一化只能拉齐基频与响度，压不掉表达差异；而且基频差里很大一部分是文本的自然语调（实测一条连续录音里逐句基频极差 93 Hz，比逐句合成的 52 Hz 还大），硬压等于压掉正常语调。

**处置**：`narrate` 默认走**整段一次合成**（一条录音）—— 整段文本交给引擎一次渲染，同一个人连续说，表达天然连续。这也是上游自己的长旁白做法（`/generate` 的 one take；OpenAI 兼容口 `/v1/audio/speech` 同样把整段文本交给一次引擎调用）。

⚠️ **别用 `[pause]` 标记来切句**：上游会把带 `[pause]` 的文本拆成 span，**每个 span 一次引擎调用**（上游 `generation.py` 的 `_render_with_pauses`）—— 那还是逐句，只是换了个端点。

一条录音里没有可依赖的句边界，句界这样定：

1. ASR 取词级时间戳（`/v1/audio/transcriptions` + `verbose_json` + `timestamp_granularities=word`），中文是**字级**
2. 脚本字符流与 ASR 字符流做**字符级强制对齐**（Needleman-Wunsch，容忍 ASR 错字：「递归地排」被听成「递归递排」不影响对齐）
3. 切点吸附到真实静音（包络法找间隙），切完按包络裁掉每句首尾静音 —— 精确边界由音频自己给，不依赖 ASR 的时间精度
4. 句间停顿由脚本的 `pause_after` 精确填上 —— 对外契约与逐句版完全一致（时间轴、narration.wav 长度都不变）

查 `captions.json` 的 `voice_synthesis`：

| 字段 | 说明 |
|---|---|
| `mode` | `one-take` = 整段一次合成；`per-sentence` = 已降级到逐句合成（此时 `fallback_reason` 写明原因） |
| `takes[]` | 每条 take 的句数 / 字符数 / 时长 / 切句方式 |
| `takes[].split` | `asr-align` = ASR 对齐切句；`gap-fallback` = ASR 不可用或不可信，退回静音间隙切句 |
| `takes[].align_ratio` | 脚本与 ASR 字符的对齐一致率。低于 0.6 判为「ASR 念的不是这段文本」，**不信任它**，改走间隙切分 |

若确实走了降级路径（`mode: per-sentence`）：逐句合成会重抽表达，音色漂移会回来，这时靠事后归一化压一部分（基频对齐批次中位数 + 响度对齐 −16 LUFS，**不改时长**）；参数在 `voice_normalization` 里（`clamped` 列出撞限幅没收敛的句）。`--no-normalize` 连这个也关掉。

| 选项 | 作用 |
|---|---|
| `--no-take` | 强制逐句合成路径（默认不启用） |
| `--take-chars <N>` | 一次合成的字符上限（默认 500；上游 800 字分片、1000+ 字会退化） |
| `--no-asr` | 不用 ASR，直接用静音间隙切句（句数多、句内长停顿时容易切偏） |
| `--target-lufs <N>` | 目标积分响度（默认 −16），只作用于整条音轨 |
| `--speed <N>` / `--num-step <N>` / `--guidance-scale <N>` | 引擎旋钮：语速 / 迭代步数（32 = 文档质量档）/ 对 profile 的贴合度 |

⚠️ 归一化**不改时长**（实测前后 duration 完全相同），所以字幕时间轴不受影响。

⚠️ `lufs_before` 指的是**原始文件**的积分响度（归一化前）；移调本身会改变 K 计权响度，所以移调后的值会与它差零点几分贝，这是正常的。

⚠️ **别拿基频极差当验收指标**：这条录音的谐波分布会让自相关估计器把二次谐波当基频（实测报成 320 Hz，长时平均频谱显示真实基频约 170 Hz）。判断「像不像同一个人」用耳朵和连续性，别用 F0 极差。

## 字幕条压住画面内容

字幕宿主要挂 `data-track-kind="captions"`，并且内容层别占到底部 18% 的字幕区。`check` 的 `caption-zone` 会报。
