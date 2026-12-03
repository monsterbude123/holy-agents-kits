# 通用网页采集边界与浏览器兜底

## 通用路线能力边界（best-effort，如实标注）

- 采：当前页 HTML（raw 一份 + 重写一份）+ 页内 `<img>`（http/https 绝对化后下载，上限 150 个）
- 不采：css/js/字体/视频/iframe —— 留远端 URL 原样在 index.html 里
  （离线打开时文本与图片可用，样式可能丢失；对「学习技能读内容」这个消费场景够用）
- 页面 >10MB 或资产总量 >300MB：停止扩采，notes 记录已采部分

## SPA / JS 渲染页识别与兜底（浏览器路线）

识别信号：正文文本极少 + `<script>` 密集 / noscript 提示启用 JS / 关键内容缺失。
此时 fetch 拿到的是空壳，**不要反复调参硬试**，走浏览器：

1. 用 gsd browser MCP（`browser_navigate` → `browser_wait_for network_idle`）打开页面
2. `browser_eval` 取 `document.documentElement.outerHTML`（此时 JS 已渲染完）
3. 把返回的 HTML 原样写成本地 .html 文件（放临时目录，别放进采集根）
4. 打包：`node <技能目录>/scripts/harvest.mjs pack "<保存的.html>" --url "<原url>"`
   —— pack 走同一条组织/sidecar/zip 流水线，`source_type=packed`，元数据里记 `--url` 来源

浏览器路线同样守红线：不动用户日常浏览器的登录态，用独立会话；被墙/付费内容放弃并如实上报。

## 新站点扩展

某个站采集屡屡失败时：先看 `troubleshooting.md` 的「查 GitHub」路径找现成结论，
再判断是「通用路线小修」（如补一个图片域名的 Referer 规则，改 harvest.mjs 的 refererFor）
还是「该站值得独立路线」（结构特殊、反爬强）。后者按 social-media-video-download 的
「抖音独立脚本」模式拆新脚本，别把特例塞进通用路线。
