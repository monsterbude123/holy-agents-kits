# media-study 产物 frontmatter 模板（kb-entry 契约的媒体侧填法）

字段总表在 kb-distill 技能 `references/collection-entry-contract.md`（采集层 + KB 层通用契约）；
本文件只给 **media-study 产物（study-note / transcript）的具体填法**，照抄改值即可。

## note.md 的 frontmatter

```yaml
---
schema: kb-entry/1
doc_type: study-note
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
  - path: transcript.md
    sha256: <transcript.md 的 sha256>
---
```

## transcript.md 的 frontmatter

```yaml
---
schema: kb-entry/1
doc_type: transcript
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
2. **`tags` 必填且用块列表**：doc-map-manager 的 `build-index.py` 会把 frontmatter tags
   抽进 SQLite tags 表（issue #41 起支持 `key:` + 缩进 `- item` 块列表），入库检索靠它。
   标签从笔记内容归纳（技术领域/主题/方案名），3–8 条为宜。
3. **`provenance` 回指同目录产物**：study-note 回指 `transcript.md`；
   媒体实体本身的路径写 `collection_entry`（采集树相对路径），别混进 provenance。
