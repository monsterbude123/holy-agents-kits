---
name: web-harvest
description: 网页采集存档技能——给一个 URL（微信公众号文章一等公民，也支持通用网页/浏览器另存的 HTML），把原站内容原样爬回本机「Web 采集」文件夹：来源文件夹/日期_标题 组织 + Civitai 式 metadata.json sidecar + zip 包（PK 魔数校验），供后续学习技能离线消费。只管采集，不做学习/摘要/markdown 转换（与学习解耦）。适用于「爬微信文章」「采集这个网页」「存档这个链接」「web采集」「离线保存文章」。触发词：爬微信文章、mp.weixin.qq.com、采集网页、存档链接、web采集、文章存档、离线保存。
license: MIT
owns: [web-collection-archive]
requires-skills: []
requires-optional: [kb-distill, skill-creator-v2, social-media-video-download]
---

# web-harvest

使命：**把网页原样搬回本机**（原始 HTML + 图片资产 + 元数据 + zip）。只管采集：
学习/摘要/转 markdown 是学习技能的事，它从条目里的 `index.html` / `raw.html` 自行解析，两边不耦合。

## 第一屏：直接执行命令，不要读脚本源码

**Agent 第一反应 = 直接执行命令**；参数不确定先跑 `--help`；读完帮助仍不明白才读脚本源码（最后手段）。
`<CLI>` = `node <技能安装目录>/scripts/harvest.mjs`（本仓库开发副本在 `skills/web-harvest/`，
随 holy-agents-kits 安装后在 `.agents/skills/web-harvest/`，宿主会告知实际位置，其余不变）。

| 场景 | 命令 |
|---|---|
| 给了 URL（微信文章/普通网页）→ 采集 | `<CLI> "<url>"` |
| JS 渲染页抓不全 → 浏览器路线 | 浏览器拿到渲染后完整 HTML 再：`<CLI> pack "<保存的.html>" --url "<原url>"` |
| 本次换采集根目录 | <!-- doc-hygiene:allow --> `<CLI> "<url>" --out "D:\某目录"`（长期换目录配 `WEB_HARVEST_DIR`） |
| 命令/参数不确定 | `<CLI> --help` |

stdout 一行 JSON：`{"ok": true, "data": {...}}` / `{"ok": false, "error": "..."}`；进度与警告走 stderr。
改解析逻辑后必跑单元测试（路径按技能实际安装位置代入）：`node --test .agents/skills/web-harvest/scripts/test/harvest.test.mjs`（仓库门禁 check-skill 也会自动跑）。

## 产物结构（与 social-media-video-download 同一套 sidecar 契约）

```
<采集根>\                          # WEB_HARVEST_DIR，缺省 ~\Web采集；--out 优先级最高
└── <来源>\                        # 微信=公众号名（取不到则用域名）；其他网页=域名
    ├── 2026-11-29_<标题slug>\     # 同名冲突自动追加 -2、-3
    │   ├── raw.html               # 原始响应一字不改（溯源基准）
    │   ├── index.html             # 离线版：资产改本地路径，双击可直接打开
    │   ├── assets\img-001.jpg     # 页内图片资产（重命名落盘）
    │   └── metadata.json          # sidecar：标题/作者/原链/时间/SHA-256/files[]（路径相对自身）
    └── 2026-11-29_<标题slug>.zip  # 整个条目的 zip（zip 根=条目文件夹），旁有同名 .sha256
```

## 判断依据

- **路由只认 URL/内容特征** —— `mp.weixin.qq.com` → 微信路线（js_content 解析、data-src
  懒加载图、qpic.cn 防盗链规则）；其余 → 通用路线（页内图片 best-effort，css/js/字体留远端）
- **微信红线** —— 抓到「环境异常/操作频繁」验证页：**停止并如实上报，绝不重试轰炸、不绕验证、
  不伪造登录态**；改走浏览器路线（gsd browser 打开页面 → 渲染后 HTML 另存 → pack）。
  只采公开文章，不携带 cookie
- **禁递归禁批量** —— 只下当前页 + 页内图片（上限 150 个/单图 30MB/总量 300MB，超限如实记
  notes）；不追页内链接、不爬整站、不做循环抓取
- **不做同源查重（调用方自查）** —— harvest 对同名目录只追加 `-2` 后缀继续采，**不比对
  metadata.json 的原链**：同一 URL 被两个会话/两轮先后采集会产出完全冗余的 `-2` 条目并随
  备份进桶（实测两例，2026-12）。采集前（或对 `-2` 后缀条目入库前）先比对采集根已有条目的
  `metadata.json` 原链，命中即停，不重复采
- **部分失败不弃稿** —— 个别资产下载失败写进 `metadata.json` 的 `failed_assets`/`notes`，
  条目照常产出；只有主 HTML 拿不到或 zip 全链失败才整体报错
- **隔离自己已有内容** —— 采集前显式列出自己已有的同类内容并排除在采集范围外，产物放单独目录；
  判据：采集目录里搜不到自己已有内容的正文（零命中）。把自己的先验一起当素材，下游裁决就失去基准
- **逐源点名核对** —— 用户点名的平台逐源记命中数，**零命中也要记「已查，0 命中」**；
  判据：每个点名平台有一行记录，凭「找过了」交差不算（实测自称「全面」却漏官方公开面与模板正文，
  多出两轮补采且前后裁决基准不一致）
- **失败岔路** —— 验证页/防盗链占位图 → `references/weixin.md`；SPA 空壳页 →
  `references/generic-pages.md`；报错码 → `references/troubleshooting.md`

## 配置（三级 .env 链：系统环境变量 > 当前项目根 .agents/.env > 本技能目录 .env）

| 键 | 必填 | 说明 |
|---|---|---|
| `WEB_HARVEST_DIR` | 否 | 采集根目录；缺省 `~/Web采集`；`--out` 参数优先级最高 |

其他键不消费；密钥类配置本技能一律不需要（匿名采集，不碰任何登录态）。

## §5 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/weixin.md` | 微信文章解析细节、验证页识别、图片防盗链排查 |
| `references/generic-pages.md` | 通用网页采集边界、SPA/JS 渲染页浏览器兜底流程、pack 用法 |
| `references/metadata-schema.md` | sidecar 字段表（学习技能/检索工具消费前先读） |
| `references/related-tools.md` | 换引擎/扩展新站点前必读：现成方案清单与选型理由 |
| `references/troubleshooting.md` | 报错码对照表、失败形态分级、何时查 GitHub 上游 |

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
