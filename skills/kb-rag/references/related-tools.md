# 现成方案清单与选型理由（复用优先工件）

调查时间：2026-11-29（GitHub 实测 + 本机 spike，非凭印象）。换嵌入器/检索库/框架前先更新这份清单。

## RAG 框架与成品（为什么不整体采用）

| 方案 | 是什么 | 实测结论 |
|---|---|---|
| **LlamaIndex**（core + vector-stores-chroma + embeddings） | 成熟 RAG 框架 | ✗ **127 依赖 / 3 包**；API 0.12→0.14 搬家（`DocstoreIngestionCache` 不存在、`HuggingFaceEmbedding` 挪包），3 个导入猜错 2 个；embedding 抽象与 chroma EF 还要写适配层 |
| **Super-Knowledge-Base (ZHIXU)** | 整个产品：Electron 桌面端 + Node 24 + TypeScript 7 + SQLite + Git + 评审流 + MCP | ✗ 是**产品不是库**；采用=换掉整套栈（且要 Node ≥22.13 的 `node:sqlite`）。其检索设计值得借鉴（见下） |
| **gt-rag**（MIT） | Python 6 模块：ChromaDB + fastembed + rapidfuzz + 8 工具 MCP + doctor 自修 | ⚠ 架构与我方同构，但**领域深度耦合**：`VALID_TRADING_STYLES` 是俄语交易风格枚举，不匹配直接抛错；frontmatter 是 Notion/交易语义。采用需 fork → 整体不采用，**但吸收两个零件**（见下） |
| **官方 Chroma MCP 服务器** | — | ✗ **不存在**（GitHub 搜索 0 结果）→ 薄壳自建 MCP 是正解（已做） |

## 吸收的两个轮子（已落地，附实测收益）

| 零件 | 来源 | 实测收益 |
|---|---|---|
| **fastembed**（ONNX）替代 sentence-transformers+torch | gt-rag | 同模型同维度（BAAI/bge-small-zh-v1.5, 512 维）；洁净环境 **300MB** vs torch 栈 900MB+（torch 443 + transformers 90 + onnxruntime-GPU 334，另甩掉 CUDA nvidia 库）；索引重建 **3 秒** vs ~20 秒；安装 30 包 0.8s vs 127 包 9.5s。保留 sentence-transformers 作兜底 |
| **rapidfuzz** 做关键词腿 | gt-rag | 进程内模糊匹配语料标题，**毫秒级**（旧实现每探一个关键词 spawn 一次 docmap 子进程）；`fuzz.partial_ratio` 对「短词在长标题」给满分（默认 WRatio 有长度惩罚只给 60 分，会被阈值滤掉——实测踩过） |

## 保留自研的部分（领域胶水，换框架也省不掉）

- **kb-entry 契约**：`doc_type`（article/transcript/study-note）、`archive_sha`、`provenance` 互指
- **doc_type 路由 + 时间窗分块**：转写按时间窗切、chunk 带 `t_start` 回跳锚（gt-rag 的分块不带这个）
- **provenance 组装**：path / title / source_url / t_start / 引句 / score 的统一形状
- **`--serve` 驻留会话**：MCP 热查询（首查冷 22s → 后续 0.0s）
- **MCP 六工具面 + 路径逃逸防护**：kb_search/kb_fetch/kb_stats/kb_list/kb_status/kb_show

## 借鉴但未采用的设计（记下来备查）

- ZHIXU 的 **4 信号融合**（双语 BM25 + 持久化向量 + TF-IDF 互索引 + 精确技术 token 加权 + sigmoid 校准 rerank）——将来要提召回质量时的升级路线
- ZHIXU 的**行/页级 excerpt 定位校验**（引用必须能在原文定位，否则丢弃幻觉）——与我们 `quality.warnings` 的思路同源
- gt-rag 的 **index hash = 文件字节 + schema 版本 + 影响该页的 override 摘要**（与我们的「内容 sha + 逻辑版本」双锚同构，互相印证）
