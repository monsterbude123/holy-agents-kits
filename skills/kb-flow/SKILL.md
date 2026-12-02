---
name: kb-flow
description: 知识库流水线编排（kb-flow）——五件套（web-harvest→kb-distill→kb-rag→doc-map-manager→kb-mcp）的统一入口与流程指导：一条 kb.mjs 命令串起 采集/蒸馏/双索引/混合检索，语料更新后必须重建索引的纪律、数据放置表、配置契约（KB_DISTILL_DIR 等全局键）都在这里。agent 对流程的可见面就是本技能；各阶段逻辑仍在兄弟技能，本技能只做编排转发，零业务逻辑。触发词：知识库流水线、入库知识库、知识库检索、重建索引、kb流程、跑一遍知识库。
license: MIT
owns: [kb-pipeline-orchestration, kb-backup-sync]
requires-skills: [web-harvest, kb-distill, kb-rag, doc-map-manager]
requires-optional: [kb-mcp, baidu-netdisk-mcp, media-study, study-plan, skill-creator-v2, generic-storage-sync]
---

# kb-flow

使命：**知识库全流程的可见面与统一入口**。五件套各管一段（采集→蒸馏→向量索引/导航索引→消费），
本技能把它们串成一条命令，并承载流程纪律——agent 不知道先 index 后 search、不知道配置在哪，就看这里。

## 第一屏：统一入口（自然语言触发后，agent 执行的就是同一组命令）

`<CLI>` = `node <技能安装目录>/scripts/kb.mjs`<!-- doc-hygiene:allow -->（全局安装后即 `node C:\Users\<你>\.agents\skills\kb-flow\scripts\kb.mjs`）。

| 命令 | 干什么（转发到谁） | 何时用 |
|---|---|---|
| `<CLI> harvest "<url>"` | 采集网页/微信文章（web-harvest） | 给了新链接 |
| `<CLI> distill [采集根]` | 采集条目 → KB 语料（kb-distill，缺省扫 `WEB_HARVEST_DIR`） | 采集后 / 语料未入库 |
| `<CLI> index [--rebuild]` | 双索引重建：kb-rag 向量 + docmap 导航（**语料指纹未变时自动跳过**，实测 23s→0.3s） | **语料有任何更新后必跑** |
| `<CLI> search "<问题>" [附加参数...]` | 混合检索：向量 + docmap 关键词腿合并（kb-rag `--with-docmap`），结果带 provenance；可加 `--domain 编码,调研` 按内容领域过滤 | 要答案时 |
| `<CLI> nav "<标题词>"` | 文档级导航（docmap grab，带新鲜度） | 找某篇/某节 |
| `<CLI> status`（`--json`） | 运营全景：语料/索引/模型/新鲜度/docmap（更新未索引会标 ⚠） | 每次开工先看一眼 |
| `<CLI> list [--source] [--type] [--limit]`（`--json`） | 浏览语料清单，带索引状态标注 | 「库里有什么」 |
| `<CLI> show <路径>` | 取条目全文（目录自动解析到 article/note/transcript） | 读某篇知识 |
| `<CLI> related <路径> [--impact]` | 知识关联：入站/出站链接（`--impact` 影响面） | 看引用关系/删改前评估 |
| `<CLI> verify`（`--json`） | 语料↔采集条目完整性对账（archive_sha + zip 在档；基准=`WEB_HARVEST_DIR`） | 怀疑语料损坏/搬移后 |
| `<CLI> doctor` | 环境与索引一致性体检（依赖/新鲜度/孤儿/git 覆盖），给修复提示 | 装完/出怪事先体检 |
| `<CLI> remove <来源>/<条目> --yes` | KB 侧受控下架 + 自动 reconcile 索引（采集条目 SSOT 不动） | 删一篇知识 |
| `<CLI> config`（`--json`） | 全链配置总览：各阶段键/当前值/**来源层级**/落盘位置 + 磁盘与网盘存储目标（gss） | 排查配置、看数据放哪、接归档前 |
| `<CLI> sync [task\|--all] [--dry-run]` | 备份到远端（百度网盘等，sync-tasks.json 驱动）：日期桶快照、无变更跳过、每任务保留 N 桶、**备份不镜像删除** | 定时备份/接归档后 |

stdout/stderr 直通各阶段脚本（单行 JSON 或原文；原生命令输出人类表格/单行 JSON）；失败即中止流水线并透传退出码。`--help` 看全表。

## 流程纪律（agent 按此走，不自由发挥）

- **标准流水线**：harvest → distill → index → search。中间任何阶段失败就停，如实上报，不跳步
- **index 是卡点**：只 distill 不 index，search 拿到的是旧索引——语料有增改必先 `index`
  （幂等：没变的文件自动跳过，重复跑无副作用）
- **检索两腿**：内容级答案用 `search`；找「哪篇文档/哪个章节」用 `nav`；引用事实带 provenance，
  study-note（二手）标注「据学习笔记」
- **媒体学习**：视频/音频/图集走 media-study（产物建到 KB 树下，见其 SKILL.md 落点约定），产完同样要 `index`；
  要「按笔记出学习计划」（画像裁剪学习包）则走 study-plan（输入是笔记，其产物 study/ 不进 KB 索引）

## 配置（用户级环境变量，setx 一次全局生效；三级 .env 链兜底）

| 键 | 说明 |
|---|---|
| `KB_DISTILL_DIR` | KB 根目录（蒸馏、索引、检索全指向它） |
| `KB_PYTHON` | 检索/索引用的 Python（须装有 chromadb + fastembed，ONNX 无 torch；sentence-transformers 自动兜底） |
| `WEB_HARVEST_DIR` | 采集根目录（distill 缺省扫这里） |

数据放置、阶段契约、MCP 注册段 → `references/pipeline-map.md`。

## §5 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/pipeline-map.md` | 排查数据/配置问题、扩新模态、注册 MCP 前必读：全流程数据流与放置表 |
| `references/INDEX.md` | 找参考文件时 |

单测：`node --test <技能安装目录>/scripts/test/kb_flow.test.mjs`（改门面转发逻辑后必跑；仓库门禁自动跑）。<!-- doc-hygiene:allow -->

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
