# 知识库流水线全景（数据流 + 数据放置 + 配置契约）

## 数据流

```
web-harvest ──采集条目（raw.html+assets+metadata.json+zip）──▶ 采集根 WEB_HARVEST_DIR
                                                                  │ kb-distill（格式归一）
media-study ──note.md/transcript.md（doc_type frontmatter）───────┤
     └─study-plan：note.md ──▶ study/ 学习包（不走 KB 索引）        ▼
                                                                  ▼
                                              KB 树 KB_DISTILL_DIR\<来源>\<条目>\
                                                  │ kb-rag ingest            │ docmap build-index
                                                  ▼                          ▼
                                        .kb\（chroma+manifest）      .docmap\（docmap.db）
                                                  └────────┬─────────┘
                                     kb-flow search（两腿合并）/ nav / kb-mcp 六工具
```

## 数据放置表（谁的数据在哪、进不进快照）

| 数据 | 位置 | 进 git/gss 快照？ |
|---|---|---|
| 采集条目 + zip | `<WEB_HARVEST_DIR>\<来源>\<条目>\` | 是（实体，未来 MinIO 第一棵树） |
| KB 语料 article.md/transcript.md/note.md | `<KB_DISTILL_DIR>\<来源>\<条目>\` | 是（实体，第二棵树） |
| 向量索引 chroma + manifest | `<KB根>\.kb\` | **否**（.gitignore；从语料可重建） |
| 导航索引 docmap.db | `<KB根>\.docmap\` | **否**（同上） |
| 媒体学习产物 study/ images/ | 产物目录（进 KB 树则随树走） | 跟所在树 |
| minio 驱动 | generic-storage-sync/scripts/（随 0.18.0+ 发布） | —（实采待 endpoint） |

索引放树内 = 索引跟树走（换机器/换根需重建一次，重建能力即备份）；派生物全部 gitignore，
保证 gss 快照只有实体、永不因重建索引产生新版本。

## 配置契约（三级 .env 链：系统环境变量 > 项目根 .agents/.env > 技能目录 .env）

| 键 | 级别 | 消费方 |
|---|---|---|
| `KB_DISTILL_DIR` | **用户级环境变量（setx）**<!-- doc-hygiene:allow --> 本机值 `D:\workspace\ai-video-note\知识库` | kb-distill / kb-rag / kb-mcp / kb-flow |
| `KB_PYTHON` | 用户级（须有 chromadb+fastembed，ONNX 无 torch；uv venv 的 python 不行） | kb-rag / kb-mcp / kb-flow / docmap |
| `WEB_HARVEST_DIR` | 用户级（缺省 ~/Web采集） | web-harvest / kb-flow distill |
| `KB_EMBEDDING_MODEL` | 可选（默认 bge-small-zh-v1.5；换=重建 collection） | kb-rag |

教训记录：仓库级 .env 曾被 printf 的 `\a` 转义污染（`D:\workspace` → `D:`+BEL+`workspace`）—— <!-- doc-hygiene:allow -->
写 .env 用 Python/编辑器，不用 shell printf 直接插值；Windows 路径在 .env 里可用正斜杠消歧义。

## MCP 注册（kb-mcp，配置已全局化后 env 段可省）

```json
{ "mcpServers": { "kb-mcp": {
    "command": "uv",
    "args": ["run", "C:\\Users\\<你>\\.agents\\skills\\kb-mcp\\scripts\\kb_mcp.py"] } } } <!-- doc-hygiene:allow -->
```

## 扩新模态（音频/图片采集）的接入位

1. 新采集技能按 kb-distill 的 `collection-entry-contract.md` 出 sidecar
2. 蒸馏/归一产物落 KB 树并带 doc_type frontmatter
3. kb-rag 若需新分块策略 → 改 kbchunk 并升 CHUNKER_VER（references/chunking-spec.md 调参守则）
4. 无需动 kb-flow：命令表只在加**新阶段**时才扩

## 备份同步（kb.mjs sync）

- 任务驱动：用户级 `~/.kb-flow/sync-tasks.json`（模板=技能目录 `sync-tasks.example.json`，默认 enable:false
  ——备份是可选能力，每人按需开）；state 记账在 `~/.kb-flow/sync-state.json`（相对路径+sha）。
- 粒度：collection=仅 zip+.sha256（自包含归档）；kb=整 md 树（排除派生目录）。
- 快照=日期桶（每天至多一桶，无变更不建桶）；保留每任务最近 N 桶（默认 10，超出 `bdpan rm` 剪枝）；
  **备份不镜像删除**——本地误删不传染到网盘。
- 引擎：百度=baidu-netdisk-mcp 的 `transfer.mjs`（原生分片/服务端驱动续传/SVIP 自动 32MB 切片，
  凭据走 `~/.zcode/cli/config.json`）；剪枝=`bdpan rm -f --auth-confirmed`。ssh/local 任务 schema 已预留未实现。
- 上传中途失败不动 state（下次全量补齐），已传对象留桶内无害。
- **覆盖放行是分层的**：`transfer.mjs` 拒绝覆盖（同名不同大小直接抛错）是**引擎层安全属性**，
  永不改；桶语义（同日桶=当日可变快照，每天至多一桶）归**编排层**——`shouldSameDayOverwrite`
  纯函数只对「今天自己的桶 + 同名文件但大小不同这一类护栏错误」放行定向删后重传一次，
  历史桶与其它错误一律不放。改 sync/transfer 任一侧前先读这条分层
  （出处：2026-12-06 首次同日二次同步实测 + 当日 13/13、67/67 修复验证）。
- **桶可能是部分快照，须显式说破**：某文件连续上传失败（如网盘拒 emoji 文件名）时当日桶
  就是残缺快照——日报必须带「部分快照」标注，不能只报「其余文件上传完成」；回读校验须能
  发现缺失（出处：2026-12-11 起 emoji 条目连续失败，桶 12-11~12-18 均缺同一篇）。
- **未决项的每日汇报收敛**：连续多日无变化的未决项，日报只报「状态未变 + 当前等待的裁决点 +
  首报出处（日期/链接）」，不复述错误原文与备选方案——复述是给首日看的，不是给每日看的
  （出处：2026-12-14~18 连续 5 天重复复述同两条错误原文）。
- **备份 exit 0 ≠ 备份有效**：只写不读的备份未经验证——定期做恢复演练（从桶回读抽样文件、
  对 sha 与本地一致方为验收完成）。周期与抽检口径待首次演练后回填。
  （出处：2026-11-29~12-04 运维链连续多日 exit 0 且零恢复演练的空白观测）
