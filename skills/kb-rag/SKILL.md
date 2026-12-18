---
name: kb-rag
description: KB 语料向量检索技能（kb-rag）——把知识库 markdown 树（kb-distill/media-study 产物）分块嵌入 ChromaDB 并提供语义查询：article 按标题层级切+递归 ~512 字，transcript/study-note 按时间窗/段落切（chunk 带时间戳可回跳），bge-small-zh 起步（KB_EMBEDDING_MODEL 可切），manifest 幂等增量；search 输出带 provenance（路径/原文/来源），关键词腿内置（rapidfuzz 模糊匹配标题，进程内不 spawn docmap），--nav 标题级语义导航，--domain 按内容领域过滤（受控枚举，单值或多值）。KB 语料的块级+标题级语义检索唯一权威；docs/ 项目文档的语义检索归 doc-map-manager。供 agent CLI 与 kb-mcp 消费。触发词：知识库检索、语义搜索、kb搜索、kb入库索引、向量检索、kb导航、按领域检索、领域过滤。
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
| 按内容领域过滤（单值或多值） | 同上加 `--domain 编码` 或 `--domain 编码,调研` |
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
- **domain 来源 = frontmatter** —— `--domain` 只认 KB 条目 frontmatter 的 `domain` 字段
  （受控枚举，缺失按「通用」）；枚举全表与 doc_type 权威级表见 kb-distill
  `references/collection-entry-contract.md`。`domain`（内容领域）与 `doc_type`（权威级）正交，两者都要有
- **同条去重（始终生效）** —— 一次命中只回**一条知识**（一个条目目录 = 一条，
  `note.md` 与 `transcript.md` 同属一条）：同一条只留分数最高的那块，
  避免一篇内容的多块占满 top-N 把其他语料挤出去；要整篇用 `--full`
- **存量索引首次重嵌** —— 升级后的第一次 ingest 会把老 chunk 重嵌一次补上 domain 元数据
  （老记录没有 domain 字段，chroma 的过滤不命中缺字段的记录）；一次性开销，不是故障
- **索引读不出来 = 重建索引目录** —— 报 `Error loading hnsw index` /
  `Error sending backfill request to compactor` 时，是 chroma 的 HNSW 段没落盘
  （索引目录被污染/写盘中断），不是语料坏了：删掉 `<KB根>/.kb/chroma` 重跑 ingest 即可，
  索引是派生物，重建能力就是它的备份
- **同一报错两种病因，先分流再动手** —— 报 `Error loading hnsw index` 时先判是哪一种：
  chunk 总量 **< 该 collection 实际的 sync_threshold** → 旧条目「重建索引目录」即可恢复；
  **≥ 该阈值，或重建后复发** → 是下面的 compaction 缺陷，重建无效（重建出来的库同样坏），
  走 workaround。分流判据=总量数字 + 「重建是否复发」一次实验。
  **阈值取实际值，不取默认 1000**：本仓 ingest 建库时把 `hnsw:sync_threshold` 设成 100000
  （见 scripts/ingest.py），compactor 永不跑——这类库 1000 chunk 远不到阈值，
  重建索引目录仍是有效处方，别被「≥1000 就重建无效」误导
- **chromadb ≥1.x compaction 缺陷（上游 #7090/#5925，1.5.9 仍未修）** —— collection 总量
  ≥ sync_threshold（默认 1000）时 rust compactor 首次运行，写出的段元数据序列化有缺陷且随后
  清 WAL，重开库必报上面的错且**无法恢复**（实测 700/823 chunks 健康、1000/1130 必坏——
  「写完当下能读、重开必坏」是它的指纹）。ingest 建 collection 已带
  `hnsw:sync_threshold=100000`（env `KB_HNSW_SYNC_THRESHOLD` 可调）绕开：compactor 永不跑、
  数据留 WAL 打开时重放；代价是 WAL 不清（向量双存）+ 打开慢一点。**排查铁律：先查上游
  issue 再自己啃**——本次从现象到复现走完六轮重建才搜到 #7090，上游评论区一行 workaround
  直接终结战斗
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
