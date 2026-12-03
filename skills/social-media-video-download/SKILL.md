---
name: social-media-video-download
description: 社媒视频下载采集技能——给一个抖音/B站/百度视频链接（短链、完整链接、BV/av号、含emoji的分享文本、百度 vsearch 聚合页均可），直接下载视频或图集到配置目录：按作者分文件夹 + Civitai 式同名 .json 元数据 sidecar（作者/标题/标签/原链/时长/大小/SHA-256）+ 同名封面，不经浏览器扩展、不碰用户日常浏览器会话。抖音走独立无头 Chrome（未登录可下公开作品），B站复用 yt-dlp 引擎（匿名实测 1080p）。只管下载与元数据采集，不做内容分析与学习加工。适用于「下载这个抖音视频」「下载这个B站视频」「下载百度视频」「把这个链接的视频下下来」「发链接给 Agent」「无水印下载」「图集下载」「存下来」。触发词：下载抖音、下载B站、下载视频、下载这个视频、抖音链接、B站链接、百度视频、百度小视频、vsearch、b23.tv、BV号、av号、v.douyin.com、无水印、图集下载、发链接给 Agent。
license: MIT
owns: [social-media-video-download]
requires-skills: []
requires-optional: [kb-distill]
---

# social-media-video-download

使命：**把社媒平台上的视频拉下来并归档元数据**。用户发来链接，Agent 直接下载——
不经浏览器扩展、不碰用户日常浏览器会话。产物按作者分文件夹，附 Civitai 式同名
`.json` 元数据（便于溯源与离线消费；接入知识库时由 kb-distill 侧按其核心集转写字段，
本技能不改自己的既有格式）。

| 平台 | 引擎 | 说明 |
|---|---|---|
| 抖音 | `scripts/download-douyin.mjs`（独立无头 Chrome） | 强风控、需页面上下文签名；未登录可下公开作品 |
| B站 | `scripts/download-bilibili.mjs`（yt-dlp） | WBI 签名/DASH 合流由上游维护；匿名实测 1080p |
| 百度 | `scripts/download-baidu.mjs` → 转交 B站流水线 | vsearch 聚合页是搬运壳：从播放埋点提取原链再复用 B站流程 |

## 第一屏：直接调用 CLI，不要读代码

**Agent 第一反应 = 直接执行命令**。参数不确定先跑 `--help`；读完帮助仍不明白才读
对应脚本源码（最后手段）。下表 `<CLI>` 指本技能安装目录下的入口
（`~/.agents/skills/social-media-video-download/scripts/download-social.mjs`）：

| 场景 | 命令 |
|---|---|
| **发来任意抖音/B站/百度链接 → 下载** | `<CLI> "<链接或分享文本>"` |
| 只查信息不下载（仅 B站） | `<CLI> info "<链接>"` |
| 环境与配置自检（引擎、ffmpeg、目录） | `<CLI> engine-check` |
| 站点改版导致批量失败 | `<CLI> engine-update`（升引擎是第一动作） |
| 参数/命令不确定 | `<CLI> --help` |
| 改下载目录 | 编辑 `.agents/.env` 或本技能目录 `.env`（见配置节） |
| 临时换目录 / 多P全下 / 覆盖重下 | 加 `--dir <目录>` / `--all` / `--force` |

```bash
node ~/.agents/skills/social-media-video-download/scripts/download-social.mjs "https://v.douyin.com/xxxx/"
node ~/.agents/skills/social-media-video-download/scripts/download-social.mjs "https://b23.tv/BV1xxxxxxxxx"
node ~/.agents/skills/social-media-video-download/scripts/download-social.mjs info "BV1xxxxxxxxx"
```

stdout 一行 JSON：`{"ok": true, "data": {...}}` / `{"ok": false, "error": "..."}`；日志走 stderr。
已存在文件默认跳过（跳过时同样补写缺失的 sidecar/封面）；`--force` 覆盖。

## 步骤（下载模式内部行为——排错时理解用，调用时无需关心）

1. **解析输入** —— BV/av 号直接构造；短链跟随重定向；百度聚合页转交专用脚本；
   完成判据：拿到作品唯一 ID
2. **读元数据** —— 抖音走页面上下文 detail 接口，B站走 yt-dlp `-J`；
   完成判据：拿到标题与作者
3. **下载** —— 流式落盘并增量算 SHA-256；图集逐张；已存在自动跳过；
   完成判据：文件落盘且字节数 > 0
4. **元数据 + 封面** —— 写同名 sidecar（已存在不覆盖）、同名 `.png` 封面（失败不致命）

## 判断依据

- **路由只认链接特征** —— douyin/iesdouyin/v.douyin/纯数字ID → 抖音脚本；
  b23.tv/bilibili.com/BV/av → B站脚本；baidu.com → 百度脚本；都认不出则报错，
  并提示先探测 yt-dlp 是否支持该站（`references/yt-dlp.md` 的扩展判断流程）
- **两平台引擎互不复用** —— 抖音强风控必须走浏览器（页面上下文签名、UA 伪装、
  未登录可下公开作品）；B站走 yt-dlp（签名/DASH 由上游维护，站点改版时升级引擎即可）
- **百度是聚合壳，不直接下载** —— vsearch 聚合页静态 HTML 无数据、播放走 MSE、
  yt-dlp 不支持；策略是无头 Chrome 播放页面，从播放埋点提取原链再复用 B站流水线
- **抖音红线** —— 独立 profile 不碰用户会话；只按 PID 清理自己起的实例；
  默认无头 + UA 伪装（HeadlessChrome 会被风控识别）；禁批量；禁签名逆向
- **B站红线** —— cookies 只能由用户手动导出（`YT_DLP_COOKIES`），永远不要自动读取
  浏览器登录态；yt-dlp exe 的裸文本输出会剥掉非 ASCII 字符，含中文的取值一律走
  `%(...)j` JSON 转义或 `-J`
- **产物同路径互相去重** —— 文件名为「作者-唯一ID」，同名 sidecar 里带原链与哈希，
  同一作品重复下载自动跳过

## 配置（三级 .env 链：系统环境变量 > 当前项目根 `.agents/.env` > 本技能目录 `.env`）

| 键 | 必填 | 说明 |
|---|---|---|
| `DOUYIN_DOWNLOAD_DIR` | 抖音必填 | 抖音下载目录（缺省用命令行的 `--dir`） |
| `BILI_DOWNLOAD_DIR` | B站必填 | B站下载目录（缺省用命令行的 `--dir`） |
| `CHROME_PATH` / `DOUYIN_DEBUG_PORT` / `DOUYIN_PROFILE_DIR` / `DOUYIN_CDP_URL` | 否 | 抖音路线；`DOUYIN_CDP_URL` 是升级接缝（外部 CDP 端点，如指纹浏览器） |
| `YT_DLP_PATH` / `YT_DLP_COOKIES` | 否 | B站路线；cookies 须用户手动导出，禁止自动读取浏览器登录态 |

查找顺序由脚本实现（剥 UTF-8 BOM、不覆盖已存在的环境变量）；模板见本技能目录
`.env.example`。**运行时需要 Node ≥22**（脚本用 Node 全局 `WebSocket`；版本过低会
在入口直接报错并说明原因）。

## §4 脚本

**直接执行下面的命令，不要先读脚本源码**；命令报错或输出不符合预期时才读源码，
参数不确定先跑 `--help`。四个平台脚本在 `scripts/`：
`download-social.mjs`（路由入口）、`download-douyin.mjs`、`download-bilibili.mjs`、
`download-baidu.mjs`；端口探测与自测在 `scripts/port-scan.mjs`。
零依赖，Node ESM ≥ 22。

## §5 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/douyin-troubleshooting.md` | 抖音下载失败、风控、短链解析失败 |
| `references/douyin-escalation.md` | 担心风控：兜底梯子（人工过验证→节奏→指纹浏览器 CDP）与使用红线 |
| `references/bilibili-troubleshooting.md` | B站下载失败、错误码、画质与 cookies 升级 |
| `references/yt-dlp.md` | 扩展其他平台前必读：支持范围、探测流程、命令速查、本机实测坑 |

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
