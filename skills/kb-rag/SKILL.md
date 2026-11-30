---
name: kb-rag
description: KB 语料向量检索技能（kb-rag）——把知识库 markdown 树（kb-distill/media-study 产物）分块嵌入 ChromaDB 并提供语义查询：article 按标题层级切+递归 ~512 字，transcript/study-note 按时间窗/段落切（chunk 带时间戳可回跳），bge-small-zh 起步（KB_EMBEDDING_MODEL 可切），manifest 幂等增量；search 输出带 provenance（路径/原文/来源），关键词腿内置（rapidfuzz 模糊匹配标题，进程内不 spawn docmap），--nav 标题级语义导航。KB 语料的块级+标题级语义检索唯一权威；docs/ 项目文档的语义检索归 doc-map-manager。供 agent CLI 与 kb-mcp 消费。触发词：知识库检索、语义搜索、kb搜索、kb入库索引、向量检索、kb导航。
license: MIT
compatibility: 宿主 Python 需 chromadb + fastembed（ONNX，无 torch；实测 fastembed 0.9.1 + chromadb 1.5.2，环境 300MB，冷启动无 CUDA 初始化）；sentence-transformers 作兜底（存在即用）。关键词腿需 rapidfuzz。脚本用系统解释器直跑——uv 隔离会重拉整套依赖，得不偿失；缺依赖时报错给出安装行。
owns: [kb-semantic-retrieval]
requires-skills: []
requires-optional: [kb-distill, kb-mcp, media-study, doc-map-manager, skill-creator-v2]
---

# kb-rag

使命：**KB 语料的语义检索唯一权威**——块级召回（kb_chunks）与标题级导航（kb_titles，`--nav`）都归它。
文档导航/新鲜度归 doc-map-manager（只管关键词层 grab/fuzzy/exact 与 docs/ 文件级 `--semantic`，不为 KB 树建语义索引）。
语料来自 kb-distill / media-study 的 KB 树产物；chunk 元数据带 provenance（路径/标题/来源 URL/时间戳），回答必须带出处。

## 第一屏：直接执行命令，不要读脚本源码

**Agent 第一反应 = 直接执行命令**；参数不确定先跑 `--help`。`<脚本>` = `<技能安装目录>/scripts/`
（本仓库开发副本在 `skills/kb-rag/`；用系统 `python` 跑，缺依赖按报错行安装）。

| 场景 | 命令 |
|---|---|
| 建索引 / 增量更新（日常） | `python "<脚本>ingest.py" "<KB根>"` |
| 语料结构性变化后全量重建 | 同上加 `--rebuild` |
| 语义检索（日常） | `python "<脚本>search.py" -q "怎么理解白模绿幕" --kb "<KB根>"` |
| 标题级语义导航（找哪篇/哪节） | 同上加 `--nav`（kb_titles collection） |
| 加关键词腿（模糊匹配标题，进程内） | 同上加 `--with-docmap` |
| 要第一名命中的整篇 | 同上加 `--full` |
| 改 KB 根 | `--kb`（单次）或配 `KB_DISTILL_DIR`（与 kb-distill 共用同一键） |
| 命令/参数不确定 | 加 `--help` |

stdout 一行 JSON：`{"ok": true, "data": {...}}` / `{"ok": false, "error": "..."}`；进度走 stderr。

## 判断依据

- **先 ingest 后 search** —— search 报 `NO_INDEX` 就是没建索引，不是故障
- **幂等** —— manifest（sha+模型）未变的文件跳过嵌入；树里消失的文件自动删 chunk；
  重跑一次 ingest 后 counts 应全 skip，不是 bug
- **换模型 = 全量重建** —— `KB_EMBEDDING_MODEL` 与索引不一致时脚本自动重建 collection；
  放量前一次性定模型（默认 bge-small-zh-v1.5，升级 bge-m3 需重建，首次下载 ~2GB 权重）
- **两腿检索** —— 向量腿（bge）+ 关键词腿（rapidfuzz 模糊匹配语料标题，进程内毫秒级）；`--with-docmap` 开启关键词腿。不 spawn 子进程、不耦合 docmap schema
- **一手优先** —— 命中 `study-note`（二手）时引用要标「据学习笔记」；
  `transcript`/`article` 是一手，带时间戳的 chunk 可回跳媒体原位置
- **有界扫描** —— ingest 单次上限 1000 文件（`--limit` 可调），禁无界扫描

## 配置（三级 .env 链：系统环境变量 > 项目根 .agents/.env > 技能目录 .env）

| 键 | 必填 | 说明 |
|---|---|---|
| `KB_DISTILL_DIR` | 否 | KB 根（与 kb-distill 共用一键；`--kb` 参数优先级最高） |
| `KB_EMBEDDING_MODEL` | 否 | 默认 `BAAI/bge-small-zh-v1.5`；切换即全量重建（嵌入 backend 变更也强制重建） |

## §5 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/chunking-spec.md` | 调整分块策略/排查召回质量前必读：两种分块的参数与依据 |
| `references/INDEX.md` | 找其他参考文件时 |

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
