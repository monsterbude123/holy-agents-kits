# 现成方案清单与选型理由（复用优先工件）

调查时间：2026-11-29。按仓库规则「动手前先出现成方案清单」留档；
换引擎或扩展站点前先更新这份清单，不要凭印象选型。

## 候选清单

| 方案 | 能干什么 | 没选它的理由 |
|---|---|---|
| monolith（Rust CLI，Y2Z/monolith） | 整页存单个 HTML（内联资产） | 需额外装二进制，宿主不可假设；产物是单文件，出不了结构化元数据/sidecar |
| SingleFile（浏览器扩展+CLI） | 浏览器级高保真存档 | 依赖浏览器+puppeteer 链路，重；产物同样单文件难编目 |
| wget / httrack --page-requisites | 递归抓资产 | Git Bash 自带 wget 对 mmbiz 防盗链与路径重写无处理；递归属性与本技能「禁递归」红线相抵 |
| website-scraper（npm 库） | 页面+资产下载与重写，成熟 | 引入 npm install 步骤，违背「宿主裸跑零依赖」；且对微信 data-src 懒加载无特化 |
| wechat-article-exporter / WeChatDownload 等 | 公众号**全量/批量**导出（多数要扫码登录凭证） | 面向批量场景，与单文章采集错位；要登录态踩本技能红线 |
| gxcsoccer/wechat-article-crawler | Claude Code skill 形式的微信抓取 | 参考了它的防盗链与解析结论；但产物契约（zip/sidecar/采集根）要对齐本仓，自建薄层更省 |
| mrlong0129/wechat-article-fetcher | 防盗链实测数据 | 结论已吸收进 weixin.md（Referer 规则），无需引入代码 |

## 选型结论

自建一个**零依赖 Node ESM 脚本**（Node ≥ 20.12 原生 fetch），理由：

1. 核心需求只是「单页 HTML + 页内图片 + 元数据 + zip」，fetch + 字符串处理就够，
   自建部分很小，且产物契约（来源文件夹/sidecar/zip/.sha256）与 social-media-video-download 一致，
   两类采集在「Web 采集/视频采集」根目录下体验统一
2. 微信特有知识（data-src、防盗链 Referer、验证页识别）来自 GitHub 调查结论，
   写死在 references，不靠运行时盲试
3. zip 不手搓格式，引擎后备链 = `pwsh-zipfile` → `bsdtar` → `zip`（每次落盘后校验 `PK\x03\x04`
   魔数，全失败才报 ZIP_FAILED）。**2026-11-29 实测结论**（本机 Windows，中文标题是常态）：
   - `pwsh-zipfile`（PowerShell 调 .NET `ZipFile` API，经带 BOM 的临时 .ps1）＝
     唯一对中文条目名规范合规的引擎（UTF-8 名 + 正斜杠分隔符）→ **主引擎**
   - `Compress-Archive`（PS5.1）：条目名按 ANSI 编码，中文变 `?`；分隔符用反斜杠。
     **不进后备链**——名字损坏 PK 魔数查不出来，会静默产出坏 zip
   - System32 bsdtar（`-a` 按后缀出 zip）：参数走 ANSI，中文文件名/zip 名变 `?` → 仅兜底
     （<!-- doc-hygiene:allow --> `C:\Windows\System32\tar.exe`）
   - `zip` CLI：Git Bash 里可用，但 node `spawnSync` 触达不了（MSYS PATH）→ 仅兜底
   - Git Bash 默认的 GNU tar 根本不能写 zip（产出假 zip）——魔数校验会拦下，这是校验存在的理由

## 何时重开调查

- 新站点扩展前（先查该站是否有现成导出工具/上游库）
- 微信改版导致解析失效且 references 现有结论覆盖不了时（先查上游 issue 再改）
- Node 宿主环境变化（如宿主不再内置 fetch）

## 下游契约

本技能的 sidecar 是「统一采集条目契约」的参考实现；扩新模态（视频/音频/图片采集）接入 KB 前，
对照契约文档：kb-distill 技能 `references/collection-entry-contract.md`（两层 schema 与 doc_type 权威级）。
