# 分块策略规格（chunking-spec）

两种分块按 doc_type 自动路由（ingest 的 `doc_type_of`：frontmatter 优先，文件名兜底）。

## article（kb-distill 产物，结构化）

- 先按 markdown 标题层级切 section（heading path 形如 `一章 > 小节`）
- 每段递归切：目标 500 字 / 硬上限 700 / 重叠 60；段落优先合并，超长单段落句级，无标点超长字符硬切
- 块首注入 `[heading path]` 行补上下文（嵌入时带上章节语境）
- 无标题结构的纯文本整篇递归切

## transcript / study-note（media-study 产物，时序性）

- 按行聚簇 ~500 字（末 2 行重叠保上下文）；超长块落 recursive_split
- chunk 元数据带 `t_start`/`t_end`（识别 `[mm:ss]`/`【mm:ss】` 标记；图集类无时间轴则留空，
  可定位锚是 frontmatter 的 provenance 图号）
- 用途：命中即可回跳媒体原位置（配合 media-study 的「每条结论落到时间戳/图号」纪律）

## 参数为什么是这些值

- 500/700：2025 年基准测试甜点区（512 token 上下；CJK 一字≈一 token），过小丢语义、过大稀释向量
- 重叠 60：足够接续上下文，不明显放大索引体积
- 标题路径进块首：召回时「章节名+正文」比裸正文相似度更稳

## 调参守则

1. 只改 `scripts/kbchunk.py` 常量（CHUNK_SIZE/CHUNK_MAX/CHUNK_OVERLAP），ingest/search 不动
2. 改完必须重跑 ingest `--rebuild`（chunk 边界变了，manifest 的 sha 相同会误 skip——
   所以调参时同时把 `KB_EMBEDDING_MODEL` 名字带上后缀或在 rebuild 前删 `.kb/manifest.json`）
3. 召回质量排查顺序：先看命中的 quote 是否被切碎（调 CHUNK_SIZE）→ 再看模型（换 embedding）→ 最后才考虑 rerank
