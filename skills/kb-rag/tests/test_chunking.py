# kb-rag 分块纯函数单测（不依赖 chromadb/sentence-transformers——ingest/search 对它们惰性导入）。
# 跑法：pytest skills/kb-rag/tests/ 或仓库门禁 check-skill.mjs 自动跑。
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from kbchunk import (  # noqa: E402
    chunk_article,
    chunk_for,
    chunk_ids,
    chunk_transcript,
    plan_manifest,
    recursive_split,
    split_markdown_sections,
)


def test_split_markdown_sections_heading_path_nesting():
    md = "前言\n\n# 一章\n\n正文A\n\n## 小节\n\n正文B\n\n# 二章\n\n正文C\n"
    secs = split_markdown_sections(md)
    assert [h for h, _ in secs] == ["", "一章", "一章 > 小节", "二章"]
    assert "前言" in secs[0][1] and "正文B" in secs[2][1]


def test_recursive_split_respects_max_len_and_terminates():
    long_para = "无标点超长文本。" * 300  # 单段无换行超长
    parts = recursive_split(long_para, size=500, max_len=700, overlap=60)
    assert parts and all(len(p) <= 700 for p in parts)
    assert "".join(parts).startswith(long_para[:100])  # 内容不丢
    # 多段落正常合并
    multi = "\n\n".join(f"段落{i}：" + "内容" * 80 for i in range(5))
    parts2 = recursive_split(multi, size=500, max_len=700)
    assert len(parts2) >= 2 and all(len(p) <= 700 for p in parts2)


def test_chunk_article_prefixes_heading_and_indexes():
    md = "---\nfrontmatter 区不算章节内容锚点也可被切\n---\n\n# 章一\n\n" + "要点。" * 100 + "\n\n## 图集\n\n![](assets/a.jpg)\n"
    chunks = chunk_article(md)
    assert chunks, "应产出 chunk"
    assert any(c.heading_path == "章一" for c in chunks)
    assert any("图集" in c.heading_path for c in chunks)
    assert [c.index for c in chunks] == list(range(len(chunks)))


def test_chunk_transcript_timestamps_window():
    lines = []
    for sec in range(0, 600, 30):
        lines.append(f"[{sec // 60:02d}:{sec % 60:02d}] 这是第 {sec} 秒的讲解内容，" + "细节。" * 10)
    chunks = chunk_transcript("\n".join(lines), size=300)
    assert len(chunks) > 1
    assert all(c.t_start and c.t_end for c in chunks)  # 每 chunk 带首尾时间戳
    assert chunks[0].t_start == "00:00"


def test_chunk_for_routing():
    assert chunk_for("article", "# t\ntext")[0].heading_path == "t"
    assert chunk_for("transcript", "[00:01] hi")[0].t_start == "00:01"
    assert chunk_for("study-note", "正文段落")[0].t_start == ""


def test_chunk_ids_deterministic():
    from kbchunk import Chunk
    chunks = [Chunk(text="a", index=0), Chunk(text="b", index=1)]
    assert chunk_ids("p/article.md", chunks) == ["p/article.md::0", "p/article.md::1"]


def test_plan_manifest_skip_upsert_delete():
    from kbchunk import CHUNKER_VER, strip_frontmatter
    tree = {"a.md": "sha-a", "b.md": "sha-b-new"}
    manifest = {
        "a.md": {"sha": "sha-a", "model": "m1", "chunker": CHUNKER_VER, "chunk_ids": ["a.md::0"]},
        "b.md": {"sha": "sha-b-old", "model": "m1", "chunker": CHUNKER_VER, "chunk_ids": ["b.md::0"]},
        "gone.md": {"sha": "sha-x", "model": "m1", "chunker": CHUNKER_VER, "chunk_ids": ["gone.md::0"]},
    }
    plan = plan_manifest(tree, manifest, "m1")
    assert plan.skips == ["a.md"]
    assert plan.upserts == ["b.md"]
    assert plan.deletes == ["gone.md"]
    # 换模型 → 全部 upsert
    assert set(plan_manifest(tree, manifest, "m2").upserts) == {"a.md", "b.md"}
    # 分块逻辑升级（chunker 版本变）→ 全部 upsert
    assert set(plan_manifest(tree, manifest, "m1", chunker="X").upserts) == {"a.md", "b.md"}
    # strip_frontmatter：剥头部 frontmatter，正文保留
    doc = "---\ntitle: \"t\"\ndoc_type: \"article\"\n---\n\n正文开始"
    assert strip_frontmatter(doc) == "正文开始"
    assert strip_frontmatter("无 frontmatter 正文") == "无 frontmatter 正文"
