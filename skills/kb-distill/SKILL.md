---
name: kb-distill
description: 采集条目蒸馏技能——把 web-harvest 采集条目（raw.html + metadata.json sidecar）提炼成知识库 markdown 语料：trafilatura 抽正文出 article.md（frontmatter 契约字段 + 溯源 sha 回指采集条目），assets 随行复制，KB 树镜像采集树结构；供 doc-map-manager/kb-rag 消费。只做格式归一，不做摘要/学习蒸馏（那是学习技能的事）。触发词：入库知识库、蒸馏文章、采集转markdown、kb入库、文章入库。
license: MIT
owns: [kb-corpus-distill]
requires-skills: []
requires-optional: [web-harvest, kb-rag, media-study, skill-creator-v2, doc-map-manager, generic-storage-sync, knowledge-surface, social-media-video-download]
---

# kb-distill

使命：**采集条目 → KB 语料的格式归一**（正文 markdown 化 + 契约 frontmatter + 资产随行）。
只做归一：摘要/要点/分类是学习技能的事；索引是 doc-map-manager 的事；向量检索是 kb-rag 的事——两边不耦合。
KB 是派生层，随时可用采集 zip 全量重建；`archive_sha` 是幂等与溯源的锚。

## 第一屏：直接执行命令，不要读脚本源码

**Agent 第一反应 = 直接执行命令**；参数不确定先跑 `--help`；读完帮助仍不明白才读脚本源码（最后手段）。
`<CLI>` = `uv run <技能安装目录>/scripts/distill.py`（本仓库开发副本在 `skills/kb-distill/`，
宿主会告知实际安装位置；uv 缺失先装 uv——PEP 723 运行时，trafilatura 依赖由 uv 自动拉取）。

| 场景 | 命令 |
|---|---|
| 蒸馏（参数是采集条目目录或采集根，自动识别） | <!-- doc-hygiene:allow --> `<CLI> "C:\...\Web采集" --out "<KB根>"` |
| 改 KB 根目录 | `--out`（单次）或配 `KB_DISTILL_DIR`（长期，三级 .env 链） |
| 命令/参数不确定 | `<CLI> --help` |

stdout 一行 JSON：`{"ok": true, "data": {...}}` / `{"ok": false, "error": "..."}`；进度与警告走 stderr。

## 产物与组织（KB 树镜像采集树）

```
<KB根>\                          # KB_DISTILL_DIR 或 --out；<!-- doc-hygiene:allow --> 本机约定 D:\workspace\ai-video-note\知识库
└── <来源>\<日期_标题>\           # 目录名与采集条目一一对应（可互查）
    ├── article.md               # 正文 markdown + 契约 frontmatter（schema: kb-entry/1）
    └── assets\                  # 从采集条目原样复制（图片引用已重写为本地相对路径）
```

frontmatter 锚点：`archive_sha`＝采集 sidecar 的 `raw_html_sha256`（幂等判据 + 回指采集条目），
`doc_type=article`，`quality.ratio`＝抽取质量信号。字段全表 → `references/collection-entry-contract.md`。

## 判断依据

- **幂等** —— KB 条目已存在且 `archive_sha` 一致 → 跳过；不一致 → 重写（采集原文更新了）
- **质量信号不拦截** —— `quality.ratio` < 0.3 记 warning 照常入库（可能是非文章页/排版特殊），
  由消费方决定取舍；只有 trafilatura 抽出空正文才报错
- **增量扫描有界** —— 扫采集根时条目上限 200（`--limit` 可调），超限分批跑；禁无界扫描
- **图片重写** —— 依赖采集 sidecar `files[].source`（URL→本地文件映射，web-harvest 已带）；
  映射不上的远程图保留原 URL 并记 notes
- **失败岔路** —— 抽出空正文 → 报错（该条目可能是验证页/特殊排版，去查采集侧）；
  trafilatura 缺失/版本 <1.8 → uv 自动按 PEP 723 拉取，无需手管
- **本目录 .env 只放键名** —— `KB_DISTILL_DIR`（对照 `.env.example`）

## §5 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/collection-entry-contract.md` | 扩新采集模态接入 KB 前**必读**：统一条目契约与两层 schema |
| `references/related-tools.md` | 换引擎/扩模态前必读：trafilatura 选型理由与复用清单 |
| `references/INDEX.md` | 找其他参考文件时 |

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
