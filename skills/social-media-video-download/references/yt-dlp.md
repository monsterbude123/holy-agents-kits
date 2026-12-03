# yt-dlp 引擎手册（复用指南）

yt-dlp 是命令行视频下载器，**官方 extractor 覆盖上千个站点**（YouTube、B站、Twitter/X、
Instagram、TikTok、SoundCloud、各类新闻站……），每站点一个 extractor 由社区持续维护。
站点改版 → 上游跟进修复 → 我们只需升级引擎。这就是「不手搓请求逻辑」的根本理由。

本机环境事实：

- **yt-dlp**：独立可执行文件，PATH 可见即用（`where yt-dlp` / `which yt-dlp` 都能找到）；
  找不到时用 `YT_DLP_PATH` 指定完整路径；支持 `yt-dlp -U` 自更新
- **ffmpeg**：PATH 可见即用——DASH 音视频合流必需它
- 版本以 `engine-check` 子命令或 `yt-dlp --version` 实时输出为准

## 新平台扩展判断流程（第一反应）

1. **先探测**（`--print` 自带 simulate，不会下载）：

   ```bash
   yt-dlp --print "%(title)s|%(uploader)s|%(id)s" "<链接>"
   ```

   能出结果 = 官方 extractor 支持 → **直接用 yt-dlp，禁止手写请求**。
2. 探测失败再确认支持面：查
   `https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md`，
   或 `yt-dlp --list-extractors | grep -i <平台名>`
3. 仍不支持（如抖音/小红书这类强风控平台）→ 才写定制脚本
   （浏览器方案参考本技能 scripts/download-douyin.mjs 与 references/douyin-escalation.md）

## 常用命令速查

```bash
# 下载最佳画质（h264+aac 优先保证 mp4 兼容），作者文件夹命名
yt-dlp -S "res,vcodec:h264,acodec:aac" --merge-output-format mp4 \
  -P "<下载目录>" -o "%(uploader|未知作者)s/%(uploader|未知作者)s-%(id)s.%(ext)s" "<链接>"

# 只看元数据不下载（--print 自带 simulate）
yt-dlp --print "%(title)s|%(uploader)s|%(duration)s|%(id)s" "<链接>"
yt-dlp -J "<链接>"            # 完整元数据 JSON（ensure_ascii，纯 ASCII 输出）

# 列出该视频所有可用格式（画质/编码/容器）
yt-dlp -F "<链接>"

# 只提取音频（需 ffmpeg）
yt-dlp -x --audio-format mp3 -o "%(title)s.%(ext)s" "<链接>"

# 封面
yt-dlp --write-thumbnail --skip-download "<链接>"

# 多 P / 播放列表
yt-dlp --playlist-items 3 "<链接>"      # 只下第 3 P
yt-dlp --playlist-items 1-5 "<链接>"    # 区间

# 登录态（手动导出的 cookies.txt；见红线）
yt-dlp --cookies "<手动导出的 cookies.txt 路径>" ...

# 引擎自更新（站点改版批量失败时的第一动作）
yt-dlp -U
```

## 输出模板字段速查（-o 命名 / --print 取值）

| 字段 | 含义 | | 字段 | 含义 |
|---|---|---|---|---|
| `%(id)s` | 平台唯一 ID（B站=BV号） | | `%(uploader)s` | 作者名 |
| `%(title)s` | 标题 | | `%(uploader_id)s` | 作者平台 ID |
| `%(duration)s` | 时长秒 | | `%(playlist_index)s` | 分 P 序号 |
| `%(ext)s` | 扩展名 | | `%(tags)j` | 标签列表（JSON） |

- 默认值语法：`%(uploader|未知作者)s`（字段缺失时用默认）
- **JSON 转义：`%(字段)j`** = `json.dumps(ensure_ascii=True)`，输出纯 ASCII。
  任何含中文的值要从 yt-dlp 输出里取，必须走它（见下「本机坑」）

## 本机实测的坑（必读）

1. **裸文本输出剥非 ASCII**：yt-dlp exe 的 stdout/stderr 里中文字符会被整体剥掉
   （`od -c` 字节级证据；`PYTHONIOENCODING=utf-8`、`PYTHONUTF8=1` 均无效，
   剥离发生在 exe 内部输出层）。**磁盘文件名不受影响**（CJK 正确落盘）。
   对策：含中文的值一律 `-J` 或 `%(...)j` 取，绝不解析裸文本。
2. **默认 `--retries 10` + `--quiet` = 静默挂死**：CDN 一次抖动会被放大成
   几分钟无输出假死（重试告警被 --quiet 静音）。脚本类调用一律加
   `--retries 3 --socket-timeout 20`（fail-fast，错误可见）。
3. **登录画质**：B站用 SESSDATA cookie 判断登录态（extractor 源码可见）。
   `--cookies-from-browser chrome` 会直接读浏览器登录库——**禁止自动执行**
   （不碰用户登录态是红线）；让用户手动导出 cookies.txt 后配 `YT_DLP_COOKIES`。

## 与本技能路线的关系

- **B站路线**（`scripts/download-bilibili.mjs`）= yt-dlp + 作者文件夹命名 +
  Civitai sidecar + 封面。扩展新平台支持时优先复制这个 wrapper 模式
  （改：输入解析正则、命名模板、.env 配置键、sidecar 的 platform 字段），
  再在 `scripts/download-social.mjs` 路由里加平台分支
- **抖音路线**（`scripts/download-douyin.mjs`）不用 yt-dlp：抖音需要页面上下文
  签名与风控对抗，yt-dlp 无官方 extractor——走的是独立 profile 浏览器方案
- **百度路线**（`scripts/download-baidu.mjs`）本身不下载：vsearch 聚合页是搬运壳
  （静态 HTML 无数据、MSE 播放、yt-dlp 的 BaiduVideo extractor 只认老的
  `v.baidu.com/<type>/<id>.htm`），提取埋点里的原链 loc 后复用对应平台脚本
- B 站 API 文档仓库 `SocialSisterYi/bilibili-API-collect` 已弃维护（默认分支改名
  `deprecated`）——不要再引用；唯一活着的「核心代码」就是 yt-dlp extractor 本身
