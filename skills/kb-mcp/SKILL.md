---
name: kb-mcp
description: 知识库 MCP 服务器（kb-mcp）——把 kb-rag 检索能力以 MCP 工具暴露给任意 Agent 宿主（stdio）：kb_search（语义检索带 provenance，可并 docmap 关键词腿）、kb_fetch（取全文/条目）、kb_stats（语料概览）、kb_list（语料清单）、kb_status（运营状态全景）、kb_show（条目全文）。薄壳零状态：转发兄弟技能 kb-rag 的 CLI，索引与检索逻辑都在 kb-rag。触发词：kb-mcp、知识库 MCP、注册知识库服务器。
license: MIT
owns: [kb-mcp-tools]
requires-skills: [kb-rag]
requires-optional: [kb-flow, kb-distill, doc-map-manager, skill-creator-v2]
---

# kb-mcp

使命：**知识库的 MCP 接口面**。六个工具（kb_search / kb_fetch / kb_stats / kb_list / kb_status / kb_show），薄壳零状态——
索引与检索逻辑全在 kb-rag，本服务器只做子进程转发；KB 树更新后无需动本服务器（kb-rag ingest 即可）。

## 第一屏：宿主注册（一次性）

宿主 MCP 配置（claude_desktop_config.json / 各宿主同形）：

```json
{
  "mcpServers": {
    "kb-mcp": {
      "command": "uv",
      "args": ["run", "<技能安装目录>/scripts/kb_mcp.py"],
      "env": { "KB_DISTILL_DIR": "<KB根>" }
    }
  }
}
```

- `<技能安装目录>`：宿主告知的技能位置（本仓库开发副本 `skills/kb-mcp/`）
- `<KB根>`：知识库根目录（与 kb-distill/kb-rag 共用 `KB_DISTILL_DIR` 一键）
- 检索子进程跑在系统 Python 上的 kb-rag 脚本（chromadb/fastembed 在宿主环境，不在本进程）；
  `python` 不在 PATH 时配 `KB_PYTHON`；兄弟技能不在同级目录时配 `KB_RAG_SCRIPTS`
- 可选键（对照 `.env.example`，三级 .env 链同样生效）

## 工具面

| 工具 | 入参 | 返回 |
|---|---|---|
| `kb_search` | `query, top(≤20), with_docmap, domain（可选，单值或逗号分隔多值）` | 带 provenance 的命中：路径/doc_type/domain/标题/来源 URL/时间戳/引句/score |
| `kb_fetch` | `path`（相对 KB 根） | 条目全文（防路径逃逸，上限 1MB） |
| `kb_stats` | — | KB 根/模型/文件与 chunk 统计/doc_type 分布 |
| `kb_list` | `source, doc_type, limit(≤200)` | 语料清单，带索引状态标注（✓ 已索引 / ⚠ 未索引） |
| `kb_status` | — | 运营状态全景：语料量/索引量/模型/新鲜度（未索引标 ⚠）/docmap |
| `kb_show` | `path`（<来源>/<条目>/ 或 .md） | 知识条目全文（JSON） |

## 判断依据

- **改了语料先索引再用** —— MCP 不自动建索引；`kb_search` 报「无 JSON 输出/NO_INDEX」
  就是让 agent 跑 kb-rag 的索引命令（用法见 kb-rag 技能 SKILL.md 第一屏）
- **读的是 KB 派生层** —— 引用事实时一手（article/transcript）优先，study-note 标「据学习笔记」
  （权威级表见 kb-distill `references/collection-entry-contract.md`）
- **domain 只做透传** —— 过滤与同条去重都在 kb-rag 做，本层不复制检索逻辑；
  domain 取值来自 KB 条目 frontmatter 的 `domain` 字段（受控枚举，缺失按「通用」）
- **报错可自释** —— 配置缺失/路径逃逸/依赖缺失都会在 error 文本里给出要加的键或命令

## §5 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/INDEX.md` | 找参考文件时（本技能很薄，细节都在兄弟技能 kb-rag / kb-distill） |

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
