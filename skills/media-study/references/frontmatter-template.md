# media-study 产物 frontmatter 模板（kb-entry 契约的媒体侧填法）

字段总表在 kb-distill 技能 `references/collection-entry-contract.md`（采集层 + KB 层通用契约）；
本文件只给 **media-study 产物（study-note / transcript）的具体填法**，照抄改值即可。

## note.md 的 frontmatter

```yaml
---
schema: kb-entry/1
doc_type: study-note
domain: <内容领域，受控枚举>      # 全表与选取判据见 kb-distill references/collection-entry-contract.md；拿不准落「通用」——空缺/缺字段会被 kb-rag --domain 过滤排除
name: <标题，与 note.md H1 一致>
description: <一句话总结，与 H1 下方引用块一致>
tags:
  - <标签1>
  - <标签2>
collection_entry: <媒体采集树路径，如 抖音采集/AI教练振轩/AI教练振轩-7667416314029411594>
source_type: video            # video / audio / image-set
platform: douyin              # douyin / bilibili / youtube / local …
content_id: <平台内容 id>      # 如 7667416314029411594；无平台 id 用文件名
provenance:
  - doc_type: transcript
    file: transcript.md
    sha256: <transcript.md 的 sha256>
---
```

## transcript.md 的 frontmatter

```yaml
---
schema: kb-entry/1
doc_type: transcript
domain: <同 note.md>
name: <同标题> · 转写
collection_entry: <同 note.md>
source_type: video
platform: <同 note.md>
content_id: <同 note.md>
---
```

## 三条纪律（每条都翻过车）

1. **sha 顺序**：`provenance` 回指的 sha256 必须在 `transcript.md` **写完之后**计算
   （`sha256sum transcript.md`）——先算后写，provenance 就是错的。
2. **`tags` 必填且用块列表（新建一律）**：doc-map-manager 的 `build-index.py` 会把 frontmatter tags
   抽进 SQLite tags 表（issue #41 起支持 `key:` + 缩进 `- item` 块列表），入库检索靠它。
   标签从笔记内容归纳（技术领域/主题/方案名），8–15 条为宜（既有语料实态 11–17 条，检索靠它，别为凑数裁到失真）。
   **与历史条目的关系**：早期条目用内联逗号串（`tags: "a, b, c"`），两种形态 `build-index.py`
   都能解析——历史条目**保持原样不强制迁移**，本模板只约束新建；不要新建条目再用逗号串。
3. **`provenance` 回指同目录产物，key 名以本模板为准**：条目形态是 `doc_type` + `file` + `sha256`
   （与知识库已入库条目一致；早期模板写的 `path:` 是纸面形态，无消费者，已废弃）。
   study-note 回指 `transcript.md`；媒体实体本身的路径写 `collection_entry`（采集树相对路径），别混进 provenance。
