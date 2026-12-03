# 统一采集条目契约（collection-entry/1）

目的：网页/视频/音频/图片四种采集模态产出**同形条目**，下游（蒸馏/KB/MinIO/RAG）零适配接入。
本契约只描述约定，不做强制器；出现真实漂移伤害再立门禁。

## 两层 schema 的关系

```
采集层 sidecar（capture）：metadata.json，schema 字段标识来源（如 web-harvest/1）
    │  distill/ingest 时转写
    ▼
KB 层 frontmatter（kb-entry/1）：article.md / transcript.md / note.md 头部，doc_type 区分
```

原则：**采集层字段只加不改**（向后兼容）；KB 层 frontmatter 由消费技能从 sidecar 转写生成，
不允许手工编辑（KB 是派生层，重建即刷新）。

## 核心字段（所有模态必有的最小集）

| 字段 | 类型 | 说明 |
|---|---|---|
| `schema` | string | 采集侧如 `web-harvest/1`；KB 侧固定 `kb-entry/1` |
| `source_type` | string | `weixin` / `generic` / `packed` / `video` / `audio` / `image` |
| `url` 或 `file` | string | 在线来源 URL 或本地媒体实体路径 |
| `title` | string\|null | 标题；取不到为 null 不猜 |
| `author` | string\|null | 作者/公众号/UP 主 |
| `captured_at` | string | 采集时刻 ISO 8601 |
| `files[]` | array | `{file, bytes, role, source?}`，路径相对 sidecar 自身；`source`＝原始 URL（资产溯源） |
| `sha256` 类字段 | string | 主内容的完整性锚（web-harvest 为 `raw_html_sha256`，媒体侧为主文件哈希） |
| `notes[]` | array | 边界与警告，如实记录 |

## 各模态附加字段（在核心集上只增）

| 模态 | 附加字段 | 已有载体 |
|---|---|---|
| 网页（weixin） | `publish_time`、`description`、`site`、`http_status`、`zip` | web-harvest metadata.json ✓ |
| 视频 | `duration`、`platform`、`stats`（点赞/播放等） | social-media-video-download sidecar（字段名对齐核心集即可接入） |
| 音频 | `duration`、`transcript_file` | 待 audio-capture 落地时定 |
| 图片 | `ocr_text_file`、`image_count` | 待 image-capture 落地时定 |
| 蒸馏/笔记（KB 层独有） | `doc_type`、`domain`（内容领域，受控枚举）、`provenance`（回指一手条目 id+sha）、`quality` | kb-entry/1 ✓ |

## doc_type 与权威级（KB 层）

| doc_type | 含义 | 权威级 |
|---|---|---|
| `article` | 网页正文归一（kb-distill 产） | 一手 |
| `transcript` | 媒体转写文本（media-study 产） | 一手（对媒体内容而言） |
| `study-note` | 学习蒸馏笔记（media-study 产） | 二手——`provenance` 必须回指 article/transcript |

检索方（kb-rag/agent）引用事实时一手优先；二手标注「据学习笔记」。

## domain 与 doc_type 正交（KB 层）

`doc_type` 说「这份东西是什么、权威级多高」（一手/二手）；`domain` 说「它讲哪个领域」。两者都要有、互不替代：
一篇 `article`（一手）可以是 `domain: 架构`；一份 `study-note`（二手）也可以是 `domain: 编码`。

| domain | 含义 |
|---|---|
| `编码` | 代码实现、调试、具体写法 |
| `架构` | 系统设计、架构方案、技术选型 |
| `调研` | 行业调研、竞品分析、市场信息 |
| `产品设计` | 需求、交互、产品方案 |
| `模型` | 机器学习/大模型相关（训练、推理、评测） |
| `通用` | 不属于以上任一类（缺省值） |
| `提示词` | Prompt 工程与模板 |
| `工具` | 工具/软件的使用与运维 |

上表是**参考枚举，不是封闭清单**——它给出一套通用的内容领域划分供起步用。
消费方可以在自己的项目里定义并扩展自己的取值（例如按行业分 `医疗`/`法律`/`金融`），
仓库只保证「字段 + 过滤机制」这一层通用能力，不管理具体词表。
消费方的词表与「任务意图 → 领域」的映射表应放在消费方自己的项目内技能里，不进本仓库。

规则：

- **可选**：frontmatter 没有 `domain` 时按 `通用` 处理（kb-rag 建索引时写入 `通用`，不是错误）。
- **写入方定值、检索方按值过滤**——写入方（kb-distill / media-study / 人工标注）负责选值，
  检索方（kb-rag `--domain`）只按值过滤；仓库不做枚举强制（契约本身不做强制器，代码层同理）。
- **正交**：`domain` 不替代 `doc_type`，两者都要有。

## 现有载体对照

- web-harvest：`metadata.json`（schema `web-harvest/1`）——核心集已全齐，是契约的参考实现
- social-media-video-download：Civitai 式同名 sidecar——字段名与核心集略有出入（如 原链↔url），
  接入 KB 时在媒体侧 distill 转写一层即可，**不改它的既有格式**（两套产物同路径互相去重的机制别碰）
- 未来 audio-capture / image-capture：落地时按本契约设计 sidecar，从源头对齐
