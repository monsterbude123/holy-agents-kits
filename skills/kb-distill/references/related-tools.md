# 现成方案清单与选型理由（复用优先工件）

调查时间：2026-11-29。换引擎或扩模态前先更新这份清单，不凭印象选型。

## 提炼引擎（HTML → markdown）

| 方案 | 能干什么 | 结论 |
|---|---|---|
| **trafilatura ≥1.8（Apache-2.0）** | 正文提取基准精度 0.958、原生 markdown 输出、保表格链接；PEP 723 经 uv 自动拉取 | **主选**。注意 <1.8 是 GPLv3，依赖声明必须带 `>=1.8` 下限 |
| markitdown（微软，MIT） | Office/PDF→md 见长，网页正文弱（评测 68/100） | 不选（将来 KB 收 office/pdf 文档时可另作分支） |
| jina reader（r.jina.ai） | 在线 API 转 md | 不选：URL 外发+联网；HTML 已在本地 |
| readability+turndown（js） | DOM 读化+md 转换 | 不选：需 DOM 实现，精度低于 trafilatura |

## KB 生态复用清单（本仓/本机已有，勿重造）

| 组件 | 职责 | 关系 |
|---|---|---|
| doc-map-manager | 文档/标题级导航索引 + 新鲜度 + 模糊检索 | KB 树直接喂给它 build-index |
| kb-rag（P1 待建） | 段落级向量召回（chroma） | 消费同一棵 KB 树；混合检索=入口层合并两者，**不自建 BM25** |
| knowledge-surface | markdown 目录 → 可视化 HTML（`--in`） | 人看层即插即用，零改造 |
| video-agent-kit `speech_transcribe` | 云 ASR（长媒体自动分段+时间轴重拼） | media-study 的音频腿；音频采集层无需重做转写 |
| generic-storage-sync | git bundle 快照同步（Driver SPI：local/sftp/smb/baidu/quark） | **MinIO 走它的驱动 SPI 子项**（minio 驱动 + 官方 mc 传输），不另起独立上传器；它的同步单位是仓快照，KB 根/采集根 git 化后天然适配 |

## 落选记录（防止将来重复调查）

- basic-memory / rag-mcp 等 MCP 现成件：数据模型是「笔记记忆」或引入 PostgreSQL，给不了
  「sidecar↔frontmatter↔MinIO↔chunk 同源」的全链路一致性，自建薄层更省
- Obsidian：KB 树天然是其 vault 格式，需要人看时零成本打开；**不作为依赖引入**
- mc mirror 镜像松散文件到桶：与 gss 快照模型重复，统一走 gss minio 驱动（快照版本化+保留策略白拿）
