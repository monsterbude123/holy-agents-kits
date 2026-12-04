# scripts

固化的可执行程序：把「每次都要重写一遍」的代码固定下来。

运行时协议（全文见 skill-creator-v2 `references/structure.md` §5）：
- Node ESM ≥ 20.12，零依赖；只用 Node 内置模块
- stdout 只出一行 JSON（`{"ok":true,"data":…}` / `{"ok":false,"error":…}`），日志走 stderr
- 成功退出 0、失败退出 1
- `.env` 定位基于脚本自身路径，不依赖 CWD；不覆盖已有环境变量

## 结构

| 文件 | 职责 |
|---|---|
| `run.mjs` | CLI 门面与子命令实现：`doctor` / `new` / `narrate` / `fonts` / `captions` / `points` / `check` / `render` |
| `lib/env.mjs` | `.env` 三级查找与键溯源 |
| `lib/hf.mjs` | 定位 Node ≥ 22.19 与 hyperframes CLI；派生渲染子进程 |
| `lib/fonts.mjs` | 按工程实际字符取 Noto Sans SC 分片、生成 `@font-face` |
| `lib/narrate.mjs` | 逐句 TTS、拼接含停顿的音轨、生成字幕时间轴 |
| `lib/audio.mjs` | 音色一致性归一化：WAV 解析、基频估计、响度测量、ffmpeg 移调/限幅 |
| `lib/project.mjs` | 由模板生成工程；字幕层与要点层的生成与重写 |

门面只做参数解析与转发，业务逻辑在 `lib/`；`lib/` 里的纯函数（时间轴推导、字符覆盖判定）不碰 I/O，便于单独测。

## `narrate` 的音色一致性归一化（默认开）

逐句独立合成时说话人身份是稳的，但**每次调用的表达重新抽**——实测三句基频 167.8/183.2/190.5 Hz（极差 22.6 Hz）、响度极差 3.14 LU，耳朵会听成「每句话换一个人」。

`narrate` 合成后统一两件事，**且不改时长**（字幕时间轴零风险）：

1. **基频对齐**：测每句中位基频 → 取批次中位数当共同目标 → `rubberband` 移调（`formant=preserved`，只移基频不动共振峰，听感仍是同一个人），移调系数按 ±10% 限幅
2. **响度对齐**：先补增益再限幅（`volume` + `alimiter`，天花板 −1 dBFS）

⚠️ 不用 `loudnorm` 的 linear 模式：TTS 输出是真峰归一化的（实测真峰都在 −1.7~−1.9 dBFS），linear 模式会被真峰天花板**提前卡死增益**（实测需要 +1.4 dB 只拿到 +0.2 dB，停在 −17.03 LUFS）。

| 选项 | 作用 |
|---|---|
| `--no-normalize` | 关掉归一化（退回逐句原样，音色漂移会重现） |
| `--target-f0 <Hz>` | 指定共同目标基频（默认取批次中位数，自校准） |
| `--target-lufs <N>` | 指定目标积分响度（默认 −16） |
| `--speed <N>` | 引擎语速（0.25–4.0），固定语速能再压一层差异 |
| `--num-step <N>` | 引擎迭代步数（32 = 模型文档的质量档） |
| `--guidance-scale <N>` | 对音色 profile 的贴合度（0–20） |

实测效果（男声 profile `e9608a8d`，三句教学脚本）：

| 指标 | 归一前 | 归一后 |
|---|---|---|
| 基频极差 | 22.6 Hz | **0.7 Hz** |
| 响度极差 | 3.14 LU | **0.02 LU** |
| 各句时长 | 2.345 / 3.039 / 1.888 s | 完全不变 |

`scripts/test/audio.test.mjs` 守着这三条不变量（基频估计准、归一化不改时长、离散度收敛）。
