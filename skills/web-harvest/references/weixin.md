# 微信公众号文章采集细节

结论来源：GitHub 现成项目实测（wechat-article-fetcher 的防盗链实测、wechat-article-crawler 等），
不是猜测。改解析逻辑前先对照这里与 troubleshooting.md 的「查 GitHub」路径。

## 页面结构（解析锚点）

| 事项 | 锚点 | 说明 |
|---|---|---|
| 正文 | `<div id="js_content">` | 内容直接在 HTML 里（无需执行 JS） |
| 标题 | `og:title` meta / `<h1 id="activity-name">` | 依次兜底 |
| 公众号名 | `<span id="js_name">` / `og:article:author` | 采集条目的「来源文件夹」名 |
| 发布时间 | `var createTime = '2024-…'` / `var ct = "1732…"`（秒级时间戳） | 都取不到就留 null，不猜 |
| 摘要 | `og:description` | |
| 图片 | `<img data-src="https://mmbiz.qpic.cn/…">` | **懒加载：真图在 `data-src`，`src` 是占位**，必须取 data-src |

## 防盗链规则（实测结论，直接遵守）

- 下载 `mmbiz.qpic.cn` 图片：**带 `Referer: https://mp.weixin.qq.com/` 或不带 Referer** 都返回原图；
  带其他网站 Referer 会拿到「此图片来自微信公众平台 未经允许不可转载」占位图
- 脚本固定发 `Referer: https://mp.weixin.qq.com/`（两个安全值里选显式那个）
- 本机浏览器打开离线 `index.html` 时若仍有外链图，靠注入的
  `<meta name="referrer" content="no-referrer">` 兜底

## 验证页 / 异常态识别（红线：识别到即停，不绕过）

| 信号 | 判定 |
|---|---|
| HTML 里无 `js_content` 且出现「环境异常」「操作频繁」「请完成验证」 | 反爬验证页 → 报 `WX_VERIFY_PAGE`，转浏览器路线 |
| 出现「该内容已被发布者撤回」「此内容因违规无法查看」 | 文章不可见 → 如实报错，不做任何绕过尝试 |
| HTML 长度 < 3000 且无 js_content | 疑似拦截/跳转页 → 报错并附抓到的 title |

触发验证页通常是**频率/出口 IP**问题：手动隔几分钟再试一次是允许的；
连续失败就停，不要加并发、不要换 UA 字符串反复试（那是轰炸）。

## 未采集项（如实记 notes，不假装采到了）

- `<mpvideo>` 视频、`<mpvoice>` 音频：结构复杂，v1 只记录「含视频/音频未采集」
- `<iframe>` 内嵌内容：只记 notes
- 知乎/公众号付费文章、需登录内容：本技能永远不碰

## 离线可读性处理（index.html）

原始 HTML 里 `#js_content` 是 `visibility: hidden`（等 JS 点亮），离线打开会白屏。
脚本注入一段 `<style>#js_content{visibility:visible!important}</style>` 解决；
图片已改本地路径，不再依赖防盗链。`raw.html` 永远保持原始字节（溯源基准）。

**已知边界（实测 2026-11-29）**：`og:image`/`twitter:image` meta、`<script>` 里的
`cdn_url`/`msg_cdn_url` 等 JS 变量、dns-prefetch 仍保留远端 mmbiz 引用——它们不在正文
`<img>` 里，不影响离线阅读与内容解析；正文 `<img>`（含 data-src 懒加载）全部本地化。

标题里的**全角标点（？！｜（）等）在 Windows 文件名与 zip 条目里都合法**，`safeName`
只清 ASCII 非法字符——实测多篇中文标题（含全角问号感叹号）落盘、压缩、sha256 全过，
不要改成全角也替换（会白白截短可读标题）。`<mpvideo>`/`<mpvoice>` 触发 notes 提示已在
实测中按预期工作（只记不采）。
