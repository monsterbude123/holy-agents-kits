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
| `segments[].id` | 否 | 缺省自动生成 `s001`、`s002`… |
| `segments[].text` | 是 | **念白**，逐字送去合成 |
| `segments[].point` | 否 | **画面要点**，要点层显示；缺省退回用 `text` |
| `segments[].pause_after` | 否 | 句后停顿秒数，默认 0。停顿会真的写进音轨 |

段数超过 3 时，只有前 3 段进要点层；要展示更多要点就拆成多支视频，或改 `assets/templates/scene-points.html` 扩行。

## `captions.json`（输出，时间轴唯一权威源）

```json
{
  "voice": "e9608a8d",
  "total_duration": 8.872,
  "narration_duration": 8.872,
  "segments": [
    { "id": "s1", "text": "…", "start": 0.0, "end": 2.345, "duration": 2.345, "audio": "s1.wav" }
  ],
  "voice_normalization": {
    "enabled": true,
    "target_f0_hz": 183.21,
    "target_lufs": -16,
    "segments": [
      {
        "id": "s1",
        "f0_before": 167.83,
        "pitch_ratio": 1.091603,
        "lufs_before": -17.41,
        "lufs_after": -16.02,
        "applied": ["pitch", "loudness"]
      }
    ]
  }
}
```

- `total_duration` = 所有句子时长 + 全部停顿 = 时间轴总长
- `narration_duration` = 音轨实际长度（ffprobe 量得）
- **两者必须相等**。不等 = 停顿没写进音轨 → 音画会错位 → 重跑 `narrate`

`start`/`end` 直接写进 `compositions/captions.html` 的 `data-start`/`data-duration`，以及 `compositions/points.html` 的要点出场时间。**任何地方都不该出现手写时间戳。**

`voice_normalization` 是音色一致性归一化的记录（`narrate` 默认开，`--no-normalize` 关掉时整段不出现）：

| 字段 | 说明 |
|---|---|
| `target_f0_hz` | 共同目标基频。默认取本批次各句基频的**中位数**（自校准，换音色不用改配置） |
| `target_lufs` | 目标积分响度，默认 −16（EBU R128 播客档） |
| `segments[].f0_before` | 归一化前该句的基频 |
| `segments[].pitch_ratio` | 该句的移调系数（= 目标基频 ÷ 原基频，再按 ±10% 限幅） |
| `segments[].lufs_before` / `lufs_after` | 归一化前后的积分响度 |
| `segments[].applied` | 实际做了哪些：`pitch`（移基频）/ `loudness`（对齐响度） |

归一化**不改时长**，所以这个段落的出现不会影响上面的时间轴字段。

## `cjk-font-faces.css`（输出，字体声明）

由 `run.mjs fonts` 生成，路径 `assets/fonts/cjk-font-faces.css`，被 `index.html` 用 `<link>` 引入。

里面是一组 `@font-face`，每条带 `unicode-range`，只覆盖工程实际用到的字符区间。`src` 用 `./xxx.woff2` 同目录相对路径——CSS 里的相对路径是相对 CSS 文件自身解析的，不是相对 HTML。

**不要手改这个文件**：改了会在下次 `fonts` 运行时被覆盖。

## `hyperframes.json`（工程配置）

`run.mjs new` 生成。`paths.blocks` 指向 `compositions`，`paths.assets` 指向 `assets`——素材路径一律写 `assets/...`（不带前导斜杠），子合成里也一样。
