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

## 配音偶发 `fetch failed` / 连接被重置

VoiceStudio 是本地 GPU 服务（Docker 容器 `ghcr.io/debpalash/voicestudio`），**连发合成请求会把它压崩** —— 实测连续 50 次请求后出现过 `[WinError 10054] 远程主机强迫关闭了一个现有的连接` 与 `10061 目标计算机积极拒绝`，容器随后被 `restart: unless-stopped` 拉回。

脚本已内置 3 次重试（退避 2s / 4s）。持续失败时依次查：

1. `voicestudio --json connection test` —— 后端是否还活着
2. `docker ps --filter name=voicestudio` —— 容器是否 healthy（Docker Desktop 停了容器就停）
3. 仍不通就是后端确实挂了：起 Docker Desktop 让 `restart: unless-stopped` 拉回容器

⚠️ **容器重启会改变合成结果**：同一请求（同样的文本、同样的 profile、同样的参考音频）在重启前后产出**不同字节**（实测 sha256 不同）。原因是 design profile 的 `ref_text` 为空，服务端会用 ASR 自动转写参考音频并缓存，那份转写跨重启不稳定。所以**不要跨会话比较音色指标**，要比就在同一场内比。

## check 报 `first_frame_empty`

0s 帧只有背景。社交平台封面会是空白图。模板已处理（标题只做位移不淡入），自己加场景时注意首帧要有可见元素。

## check 报 `timeline_track_too_dense`

单个 HTML 里定时元素超过 6 个。**教学片的字幕子合成每句一个定时元素，10 句就会触发这条 warning**（实测 `warningCount: 1`，其余段落 0 error / 0 warning）——这是 lint 的风格建议，不是缺陷，可以放着。要消掉就拆成多个子合成文件（`compositions/*.html`），由 `index.html` 用 `data-composition-src` 挂载。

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

**原因**：逐句独立合成时**每次调用重抽一次说话人**，十句话就是十种说法。事后 DSP 归一化只能拉齐基频与响度，压不掉表达差异；而且基频差里很大一部分是文本的自然语调，硬压等于压掉正常语调。

**处置**：`narrate` 默认走**参考音色法**（`mode: ref-anchor`）—— 先合成一段锚点音频，之后**每一句都把这段锚点连同它的精确转写一起传回去**（`POST /generate` 的 `ref_audio` + `ref_text`）。说话人由锚点钉死，句界天然精确（一句一次调用），**不需要 ASR 对齐、不需要切句**。

为什么锚点自己合成、不用 profile 自带的样本：design profile 存的样本 `ref_text` 是空的，服务端会调 ASR 自动转写并缓存，而那份转写**跨容器重启不稳定**（见上文「连接被重置」）。自己合成锚点时文本已知，转写精确，条件可复现。

**两条上游硬约束**（VoiceStudio 0.5.8 / OmniVoice）：

1. OmniVoice 的 `max_ref_seconds = 20`、`ref_strategy = "best_window"`：参考音频**超过 20s** 时引擎自己挑 15s 片段，此时**传 `ref_text` 会直接 400**。上游 400 正文是 `clone_ref_too_long`，提示「把音频与转写裁到同一段 **3–10 秒**」（上游源码里的函数名是 `clone_ref_transcript_too_long_message`）。所以锚点要么 ≤20s 且带转写，要么 >20s 且不带 —— 代码里按锚点实测时长自动判断（`shouldSendRefText`）
2. 锚点长度有最优点，**不是越长越好**（实测见下表）：默认 50 字（约 8.9s）

**instruct 只用 profile 自己存的那份**（design 音色靠它描述说话人），绝不自己编 —— 对克隆来的真人音色凭空加描述会改掉那个人的声音。实测丢掉 instruct 会让组内一致性从 0.929 掉到 0.903。

实测（10 句同场对照，WavLM x-vector 说话人相似度 + numpy YIN 基频 + ffmpeg 响度）：

| 路径 | 两两余弦均值 | **最差一句** | 基频 std | 响度极差 |
|---|---|---|---|---|
| 现状基线（兼容口 + profile） | 0.931 | 0.843 | 14.9 | 3.25 LU |
| **参考音色 + 保留 instruct（默认）** | 0.929 | **0.884** | **12.2** | 2.75 LU |
| 参考音色（丢掉 instruct） | 0.903 | 0.808 | 19.8 | 2.08 LU |

均值与基线持平，但**最差一句最好**、基频最稳、可复现、且免掉 ASR 切句这一整类失败。「每句话都在变」本来就是被最差那句暴露的，所以看最低值比看均值更贴题。

锚点长度扫描（同场、同 instruct）：

| 锚点 | 两两余弦均值 | 最差一句 | 基频 std | 响度极差 |
|---|---|---|---|---|
| 2.6s（1 句） | 0.911 | 0.759 | 13.5 | 2.19 LU |
| **7.8s（3 句）** | 0.907 | **0.802** | **11.3** | 2.34 LU |
| 16.4s（5 句） | 0.871 | 0.717 | 18.5 | 2.64 LU |

默认取 **50 字 ≈ 8.9s**：落在实测最优点附近，也在上游建议的「音频与转写裁到同一段 **3–10 秒**」窗口内。⚠️ 实际锚点时长**随句子长度浮动**（累加到目标字数即停），不是固定秒数 —— 60 字按实测语速约 10.7s，会顶到那个窗口的上沿之外，所以往下收了一点。

查 `captions.json` 的 `voice_synthesis`：

| 字段 | 说明 |
|---|---|
| `mode` | `ref-anchor` = 参考音色法（默认）；`one-take` = 整段一条录音；`per-sentence` = 逐句独立合成（最后兜底） |
| `anchor.source` | `bootstrap` = 自己用 profile 合成脚本开头若干句；`file` = 调用方给了 `--ref-audio` |
| `anchor.ref_text_sent` | 是否真的带了转写（锚点 >20s 时为 false） |
| `anchor.ref_text_source` | `script` = 转写就是那段脚本文本（精确）；`given` = `--ref-text`；`asr` = ASR 转写；`none` = **没把转写发出去** |
| `anchor.ref_text_omitted_reason` | 没带转写的**真实成因**：`over_limit` = 超过上游 20s 上限；`no_text` = 压根没有转写可用（`--ref-text` 没给且 ASR 不可用）；`duration_unknown` = 锚点时长读不出来（ffprobe 量不出）；带了转写时为 `null`。**这四种成因不同，别混说** —— `duration_unknown` 意味着服务端会调自己的 ASR 转写锚点，那份转写跨容器重启不稳定 |
| `anchor.instruct_used` | 是否带了 profile 的 instruct |
| `anchor.path` | 锚点**文件名**（只写文件名，不写绝对路径 —— 这个 json 常被提交进仓）。默认 `_ref-anchor.wav`，段 id 撞名时自动加序号 |
| `takes[]` | 只在 `one-take` 出现：每条 take 的句数 / 字符数 / 时长 / 切句方式 |
| `takes[].split` | `asr-align` = ASR 对齐切句；`gap-fallback` = ASR 不可用或不可信，退回静音间隙切句 |
| `takes[].align_ratio` | 脚本与 ASR 字符的对齐一致率。低于 0.6 判为「ASR 念的不是这段文本」，**不信任它**，改走间隙切分 |
| `fallback_reason` | 降级后出现：**整条降级链的原因**（` → ` 连接），最初的根因不会被后面几级覆盖 |
| `fallback_reasons` | 同一批原因的数组形态，逐条一个元素 |

| 选项 | 作用 |
|---|---|
| `--voice-mode ref\|take\|sentence` | 显式选路径（默认 `ref`） |
| `--anchor-chars <N>` | 锚点目标字数（默认 50，约 8.9s） |
| `--anchor-text <T>` | 直接指定锚点文本（用它合成锚点，转写就是它） |
| `--ref-audio <file>` / `--ref-text <T>` | 直接指定参考音频与转写，不自己合成锚点。**参考音频不能放在输出目录里** —— 输出目录是本次运行的产物目录，工具会往里写文件并删除同名文件，放进去会被覆盖（直接报错拦住；判定比的是**物理路径**，symlink / junction 绕不过去） |
| `--no-take` | 老开关，等价 `--voice-mode sentence` |
| `--take-chars <N>` | 一条录音路径一次合成的字符上限（默认 500；上游 800 字分片、1000+ 字会退化） |
| `--no-asr` | 不用 ASR（一条录音路径改用静音间隙切句；`--ref-audio` 不带 `--ref-text` 时也不转写） |
| `--target-lufs <N>` | 目标积分响度（默认 −16），只作用于整条音轨 |
| `--speed <N>` / `--num-step <N>` / `--guidance-scale <N>` | 引擎旋钮：语速 / 迭代步数（32 = 文档质量档）/ 对音色 profile 的贴合度 |

**兜底链**：参考音色法 → 整段一条录音（one take，ASR 对齐切句）→ 逐句合成 + DSP 归一化。每降一级都在 `voice_synthesis.fallback_reason` 里写明原因，不静默换路径。

⚠️ **别用 `[pause]` 标记来切句**：上游会把带 `[pause]` 的文本拆成 span，**每个 span 一次引擎调用**（上游 `generation.py` 的 `_render_with_pauses`）—— 那还是逐句，只是换了个端点；兼容口还会把标签当文字念出来（实测整段多 14.1s）。

⚠️ **两个参数在 0.5.8 镜像里是空操作**，别指望它们：
- `seed`：profile 自带 seed 会自动生效，显式传 `seed=42` 与不传**产出字节完全相同**（实测 sha256 一致）
- `preprocess_prompt`：API 文档里有、请求也接受，但 0.5.8 镜像**静默忽略**（`false` 与 `true` 产出字节相同）。上游仓库的 `tts_backend.py` 已修（注释写明「used to be dropped on the floor」），但发布镜像还没带上

⚠️ 归一化**不改时长**（实测前后 duration 完全相同），所以字幕时间轴不受影响。

⚠️ `lufs_before` 指的是**原始文件**的积分响度（归一化前）；移调本身会改变 K 计权响度，所以移调后的值会与它差零点几分贝，这是正常的。

⚠️ **别拿基频极差当验收指标**：这条录音的谐波分布会让自相关估计器把二次谐波当基频（实测报成 320 Hz，长时平均频谱显示真实基频约 170 Hz）。判断「像不像同一个人」用耳朵和连续性；要看数字就用**说话人嵌入的余弦相似度**（WavLM x-vector），别用 F0 极差。

## 字幕条压住画面内容

字幕宿主要挂 `data-track-kind="captions"`，并且内容层别占到底部 18% 的字幕区。`check` 的 `caption-zone` 会报。
