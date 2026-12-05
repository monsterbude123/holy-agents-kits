# 数据契约

## `script.json`（输入，人/agent 写）

```json
{
  "voice": "e9608a8d",
  "title": "二分查找：O(log n) 是怎么来的",
  "eyebrow": "算法基础 · 第 03 讲",
  "aspect": "landscape",
  "segments": [
    {
      "id": "s1",
      "text": "二分查找，每次比较砍掉一半。",
      "point": "每次比较砍掉一半，n → n/2 → n/4",
      "pause_after": 0.6
    }
  ]
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `voice` | 是 | VoiceStudio 音色 profile id。`run.mjs doctor` 的 `voices` 列表里有中文音色（本机：`e9608a8d` 中文男声、`ecffe880` 中文女声） |
| `title` | 否 | 主标题，进标题层 |
| `eyebrow` | 否 | 标题上方的眉题（课程名 · 第几讲） |
| `aspect` | 否 | `landscape`（1920×1080）/ `portrait`（1080×1920）/ `square`（1080×1080） |
| `segments[].id` | 否 | 缺省自动生成 `s001`、`s002`…。**不能叫 `narration`、`_take-*`、`_silence-*`** —— 那是工具自己的产物名，撞名会互相覆盖（`_silence-*` 最危险：那句话会被当停顿中间件删掉，成片里变成静音且退出码 0） |
| `segments[].text` | 是 | **念白**，逐字送去合成 |
| `segments[].point` | 否 | **画面要点**，要点层显示；缺省退回用 `text` |
| `segments[].pause_after` | 否 | 句后停顿秒数，默认 0。停顿会真的写进音轨 |

段数超过 3 时，只有前 3 段进要点层；要展示更多要点就拆成多支视频，或改 `assets/templates/scene-points.html` 扩行。

## `captions.json`（输出，时间轴唯一权威源）

```json
{
  "voice": "e9608a8d",
  "total_duration": 29.08,
  "narration_duration": 29.08,
  "segments": [
    { "id": "s1", "text": "…", "start": 0.0, "end": 2.3, "duration": 2.3, "audio": "s1.wav" }
  ],
  "voice_synthesis": {
    "mode": "ref-anchor",
    "anchor": {
      "source": "bootstrap",
      "path": "_ref-anchor.wav",
      "chars": 48,
      "duration": 7.763,
      "ref_text_sent": true,
      "ref_text_source": "script",
      "ref_text_omitted_reason": null,
      "instruct_used": true
    },
    "takes": [],
    "note": "参考音色法：每句都带同一段锚点音频 + 精确转写，说话人由锚点钉死；句界天然精确，不需要 ASR 对齐"
  },
  "voice_normalization": {
    "enabled": true,
    "scope": "track",
    "target_lufs": -16,
    "lufs_before": -17.87,
    "lufs_after": -16.03,
    "applied": ["loudness"],
    "note": "只对齐整条音轨的响度（不移动基频、不改时长）"
  }
}
```

- `total_duration` = 所有句子时长 + 全部停顿 = 时间轴总长
- `narration_duration` = 音轨实际长度（ffprobe 量得）
- **两者必须相等**。不等 = 停顿没写进音轨 → 音画会错位 → 重跑 `narrate`

`start`/`end` 直接写进 `compositions/captions.html` 的 `data-start`/`data-duration`，以及 `compositions/points.html` 的要点出场时间。**任何地方都不该出现手写时间戳。**

`voice_synthesis` 记录**走了哪条合成路径**（默认 `ref-anchor`；失败会依次降级，降级原因如实写在里面）：

| 字段 | 说明 |
|---|---|
| `mode` | `ref-anchor` = 参考音色法（默认，每句带同一段锚点音频 + 精确转写）；`one-take` = 整段一条录音；`per-sentence` = 逐句独立合成（最后兜底） |
| `anchor` | 只在 `ref-anchor` 出现：`source`（`bootstrap` 自己合成 / `file` 调用方给 `--ref-audio`）、`chars`、`duration`、`ref_text_sent`、`ref_text_source`（`script` / `given` / `asr` / `none`）、`instruct_used` |
| `anchor.path` | 锚点文件名（**只写文件名，不写绝对路径** —— 这个 json 躺在用户工程目录里，常被提交进仓）。默认 `_ref-anchor.wav`；段 id 恰好撞名时自动加序号 |
| `anchor.ref_text_sent` | 是否真的带了转写。锚点超过上游 `max_ref_seconds`（20s）时为 `false` —— 那种情况传转写会被 400 拒 |
| `anchor.ref_text_source` | `script` = 转写就是那段脚本文本（精确）；`given` = `--ref-text`；`asr` = ASR 转写；**`none` = 没把转写发出去**（不是「转写来自脚本」） |
| `anchor.ref_text_omitted_reason` | 没带转写的**真实成因**：`over_limit` = 锚点超过上游 20s 上限；`no_text` = 压根没有转写可用（`--ref-text` 没给且 ASR 不可用）；`duration_unknown` = 锚点时长读不出来（ffprobe 量不出）；带了转写时为 `null`。**这四种成因不同，不能混说** —— 尤其 `duration_unknown` 不是「超上限」 |
| `takes[]` | 只在 `one-take` 出现：每条 take 的句数、字符数、时长、切句方式 |
| `takes[].split` | `asr-align` = ASR 词级时间戳对齐切句；`gap-fallback` = ASR 不可用/不可信，退回静音间隙切句 |
| `takes[].align_ratio` | 脚本与 ASR 字符的对齐一致率（低于 0.6 判为不可信，不采用） |
| `fallback_reason` | 只在降级后出现：**整条降级链的原因**（用 ` → ` 连接，如「参考音色法失败：… → 整段一条录音失败：…」） |
| `fallback_reasons` | 同一批原因的数组形态，逐条一个元素；**最初的根因不会被后面几级覆盖掉** |

`voice_normalization` 是响度/基频归一化的记录。两种 `scope`：

- `scope: "track"`（参考音色法与一条录音路径）：只把**整条音轨**的响度对齐到目标，**不移动基频**（这两条路径的音色一致性由合成方式保证，逐句对齐基频反而会压掉自然语调）。字段：`enabled` / `target_lufs` / `lufs_before` / `lufs_after` / `applied`
- `scope` 缺省（逐句路径）：每句各自做基频 + 响度归一化，字段如下

| 字段 | 说明 |
|---|---|
| `enabled` | **至少有一段真的应用了处理**才为 true。滤镜缺失或全部句失败时是 false（不谎称已归一） |
| `target_f0_hz` | 共同目标基频。默认取本批次各句基频的**中位数**（自校准，换音色不用改配置） |
| `target_lufs` | 目标积分响度，默认 −16（EBU R128 播客档） |
| `max_pitch_ratio` | 移调限幅，默认 ±15%（单句基频与目标的最大允许偏差） |
| `filters` | ffmpeg 滤镜是否可用（缺 `rubberband` 只修响度、缺 `loudnorm` 只修基频） |
| `segments[].f0_before` | 归一化前该句的基频 |
| `segments[].pitch_ratio` | **实际施加**的移调系数（没移调就是 1） |
| `segments[].pitch_applied` | 是否真的做了移调 |
| `segments[].pitch_clamped` | 移调撞上限幅 → 这句离目标太远，收敛不到目标基频 |
| `segments[].f0_rejected` | 该句基频与批次中位数差过 50% → 判为估计不可信，**不做移调**（只做响度） |
| `segments[].lufs_before` | **原始文件**的积分响度（归一化前） |
| `segments[].lufs_after` | 归一化后的积分响度 |
| `segments[].applied` | 实际做了哪些：`pitch`（移基频）/ `loudness`（对齐响度） |
| `segments[].error` | 该句归一化失败时的原因；失败不影响其余句，原始音频保留 |

归一化**不改时长**，所以这个段落的出现不会影响上面的时间轴字段。

## `cjk-font-faces.css`（输出，字体声明）

由 `run.mjs fonts` 生成，路径 `assets/fonts/cjk-font-faces.css`，被 `index.html` 用 `<link>` 引入。

里面是一组 `@font-face`，每条带 `unicode-range`，只覆盖工程实际用到的字符区间。`src` 用 `./xxx.woff2` 同目录相对路径——CSS 里的相对路径是相对 CSS 文件自身解析的，不是相对 HTML。

**不要手改这个文件**：改了会在下次 `fonts` 运行时被覆盖。

## `hyperframes.json`（工程配置）

`run.mjs new` 生成。`paths.blocks` 指向 `compositions`，`paths.assets` 指向 `assets`——素材路径一律写 `assets/...`（不带前导斜杠），子合成里也一样。
