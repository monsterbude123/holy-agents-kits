# 故障排查

## 错误对照

| 现象/错误 | 原因 | 处置 |
|---|---|---|
| `找不到 yt-dlp` | PATH 没有 yt-dlp | 安装独立 exe 加入 PATH，或 `.agents/.env` 配 `YT_DLP_PATH` |
| `ERROR: Unsupported URL` | 链接不是 B 站视频页 | 确认是 b23.tv / bilibili.com 视频、BV 号或 av 号 |
| `-412` / `请求被拦截` | 触发风控（高频请求、异常 UA） | 稍等几分钟再试；仍失败先 `yt-dlp -U` |
| `视频不存在 / -404` | 作品已删除或私密 | 预期失败，告知用户 |
| `ffmpeg not found` | DASH 音视频合流需要 ffmpeg | 安装 ffmpeg 加入 PATH（本机已有 full build） |
| 港澳台限定内容报错 | 地区限制 | 需要登录 cookie + 相应地区代理，默认不支持 |
| 画质低于预期 | 匿名画质上限（以实测为准） | 手动导出 cookies.txt 配 `YT_DLP_COOKIES`（见下） |
| 输出里中文消失 | yt-dlp exe 裸文本输出剥非 ASCII（见下节） | 已用 `%(...)j` JSON 转义取值；磁盘文件名不受影响 |
| 静默挂死几分钟无输出 | 默认 `--retries 10` + `--quiet` 静音重试告警，CDN 一次抖动被放大 | 已配 `--retries 3 --socket-timeout 20` 快速失败；仍失败多为 CDN 限流，稍等再试 |
| 路径/标题等输出里中文消失 | yt-dlp exe 裸文本输出剥掉非 ASCII | 已用 `%(...)j` JSON 转义取值；以后新增含中文的 print 也必须走 `%(...)j` |
| 重复运行时文件 hash 变化 | `--embed-metadata` 对已存在文件也会反复 remux | 已加预检：全部产物存在即整体跳过 yt-dlp；`--force` 才真正重下 |

## 画质与登录（升级路径）

- 匿名（无 cookie）实测可下 **1080p h264**（2026-07 引擎，7.9 分钟视频 55MB）。
- 更高画质（1080P 高码率 / 4K / HDR / 杜比）需要登录 cookie。引擎用 `SESSDATA`
  cookie 判断登录态（见 yt-dlp extractor `_get_cookies(...).get('SESSDATA')`）。
- 操作：让用户**自己**从浏览器导出 cookies.txt（`yt-dlp --cookies-from-browser` 会
  直接读浏览器登录库，**禁止自动执行**——不碰用户登录态是本技能红线），把文件路径
  配到 `.agents/.env` 的 `YT_DLP_COOKIES`。

## 引擎升级策略

B 站前端/API 改版导致批量失败时，第一动作永远是升级引擎，而不是改我们这层：

```bash
yt-dlp -U          # 或用技能子命令：node <脚本> engine-update
```

我们这层只做链接解析、目录约定、元数据 sidecar，**不实现任何 B 站请求逻辑**——
这是刻意设计：改版风险全部收敛在 yt-dlp 上游。

## 引擎核心事实（来自 yt-dlp bilibili extractor 源码，2026-07）

- playurl 走签名端点 `https://api.bilibili.com/x/player/wbi/playurl`，
  `w_rid = md5(query + wbi_key)`，wbi_key 从 `x/web-interface/nav` 取并缓存
- 作品详情也走签名端点（`x/web-interface/wbi/view/detail`）
- b23.tv 短链重定向由 extractor 原生处理（redirect 后重新匹配 URL）
- DASH 模式音视频分轨，合流依赖 ffmpeg；这就是本技能强依赖 ffmpeg 的原因

## yt-dlp 裸文本输出剥非 ASCII（本机实测，2026-07 exe）

- `od -c` 字节级证据：stdout/stderr 里的 CJK 字符全部缺失（ASCII 存活）；
  `PYTHONIOENCODING=utf-8`、`PYTHONUTF8=1` 均无效——剥离发生在 exe 内部输出层
- 磁盘文件名/目录不受影响（CJK 正确落盘），受损的只有**打印出来的文本**
- 结论：从 yt-dlp 输出里取任何含中文的值，必须走 JSON 转义通道：
  - 元数据：`-J`（整个输出是 ensure_ascii 的 JSON）
  - 单字段：`--print "%(字段)j"`（`j` 转换 = `json.dumps(ensure_ascii=True)`）
- 路径兜底：print 拿不到时按 -J 元数据推导 `目录/作者/作者-BV号.mp4`

## B 站 API 文档现状

- `SocialSisterYi/bilibili-API-collect` 已弃维护（默认分支已改名 `deprecated`）——
  不要再引用它；唯一活着的「核心代码」是 yt-dlp extractor（上游持续跟进 B 站改版）

## 多 P 说明

- `-J` 对多 P 视频返回 playlist 结构，`entries[]` 是各分 P（可能含 null 占位，需过滤）
- 默认只下 P1（`--playlist-items 1`）；`--all` 下全部分 P（文件名 `-P<序号>`）；
  链接带 `?p=N` 只下第 N P
- 多 P 的 sidecar 按 P 各写一个，`part` 字段记分 P 序号

## 已知边界

- 只支持普通视频（video/av/BV）；番剧、影视、课程等专区内容不在范围
- 直播回放、付费内容不支持
- 封面下载失败不致命（非官方 CDN 可能偶发防盗链）
