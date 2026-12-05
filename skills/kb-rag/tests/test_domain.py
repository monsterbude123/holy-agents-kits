# kb-rag domain 维度单测（不依赖 chromadb/sentence-transformers——ingest/search 对它们惰性导入）。
# 跑法：pytest skills/kb-rag/tests/ 或仓库门禁 check-skill.mjs 自动跑。
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from ingest import domain_of  # noqa: E402
from kbchunk import DOMAIN_DEFAULT, parse_domains  # noqa: E402
from search import query_once, title_hits  # noqa: E402


class FakeCollection:
    """最小 chroma 替身：按 distance 升序返回；where 支持 {"domain": {"$in": [...]}}（服务端过滤语义）。

    records = [(id, document, metadata, distance)]；calls 记录每次 query 的实参（验证调用形态）。
    """

    def __init__(self, records):
        self.records = records
        self.calls = []

    def count(self):
        return len(self.records)

    def query(self, query_embeddings=None, n_results=10, where=None, include=None, **kw):
        self.calls.append({"n_results": n_results, "where": where})
        rows = list(self.records)
        if where:
            allowed = where.get("domain", {}).get("$in", [])
            # #82：不回填默认值——真 chroma 的 $in 对**缺字段记录不命中**（存了什么过滤什么），
            # 旧替身把缺字段回填成「通用」再放行，方向与真实引擎相反。
            rows = [r for r in rows if r[2].get("domain") in allowed]
        rows.sort(key=lambda r: r[3])
        rows = rows[:n_results]
        return {
            "documents": [[r[1] for r in rows]],
            "metadatas": [[r[2] for r in rows]],
            "distances": [[r[3] for r in rows]],
        }


class FakeEmbedder:
    def encode(self, texts):
        return [[0.0, 0.0, 0.0] for _ in texts]


def _rec(rel, domain, dist, chunk=0):
    return (f"{rel}::{chunk}", f"{rel} 的正文 {chunk}", {"relpath": rel, "domain": domain, "title": rel,
                                                          "doc_type": "article"}, dist)


def _sample():
    return FakeCollection([
        _rec("编码笔记.md", "编码", 0.10, 0),
        _rec("编码笔记.md", "编码", 0.20, 1),   # 同源第二块（分数更低）
        _rec("架构方案.md", "架构", 0.15),
        _rec("行业调研.md", "调研", 0.25),
        _rec("杂谈.md", "通用", 0.30),
    ])


def test_parse_domains_single_multi_and_empty():
    assert parse_domains("编码") == ["编码"]
    assert parse_domains("编码,调研") == ["编码", "调研"]
    assert parse_domains("编码，调研") == ["编码", "调研"]   # 全角逗号也是分隔符
    assert parse_domains(" 编码 , 调研 ") == ["编码", "调研"]  # 去空格
    assert parse_domains("") == []                          # 空 = 不过滤
    assert parse_domains(None) == []
    assert parse_domains(",,") == []


def test_domain_of_frontmatter_variants():
    assert domain_of('---\ntitle: "t"\ndomain: "编码"\n---\n\n正文') == "编码"
    assert domain_of('---\ndomain: 架构\n---\n\n正文') == "架构"
    assert domain_of('---\ndomain: " 提示词 "\n---\n\n正文') == "提示词"
    assert domain_of('---\ntitle: "t"\n---\n\n正文') == DOMAIN_DEFAULT   # 缺失 → 通用
    assert domain_of('---\ndomain: ""\n---\n\n正文') == DOMAIN_DEFAULT   # 空值 → 通用
    assert domain_of("没有 frontmatter 的正文") == DOMAIN_DEFAULT


def test_query_once_filters_by_domain():
    col = _sample()
    hits = query_once(col, FakeEmbedder(), "向量", 3, ["编码"])
    assert [h["path"] for h in hits] == ["编码笔记.md"]   # 只剩编码，且同源只留一块
    assert col.calls[0]["where"] == {"domain": {"$in": ["编码"]}}
    assert col.calls[0]["n_results"] == 5                # 过取 max(top*4,20)=20，但不超过 count=5


def test_query_once_overfetch_is_top_times_four_min_twenty():
    col = FakeCollection([_rec(f"f{i}.md", "编码", 0.01 * i) for i in range(50)])
    query_once(col, FakeEmbedder(), "向量", 3, ["编码"])
    assert col.calls[0]["n_results"] == 20               # max(3*4, 20)
    col2 = FakeCollection([_rec(f"f{i}.md", "编码", 0.01 * i) for i in range(50)])
    query_once(col2, FakeEmbedder(), "向量", 10, ["编码"])
    assert col2.calls[0]["n_results"] == 40              # max(10*4, 20)


def test_query_once_multi_domain_filter():
    col = _sample()
    hits = query_once(col, FakeEmbedder(), "向量", 5, ["编码", "架构"])
    assert {h["path"] for h in hits} == {"编码笔记.md", "架构方案.md"}
    assert all(h["domain"] in ("编码", "架构") for h in hits)
    assert col.calls[0]["where"] == {"domain": {"$in": ["编码", "架构"]}}


def test_query_once_dedupes_same_entry_keeping_best_score():
    """同一条目目录只留分数最高的一块（同一文件的多个 chunk、note+transcript 都算一条）。"""
    col = _sample()
    hits = query_once(col, FakeEmbedder(), "向量", 5, ["编码"])
    assert len(hits) == 1
    assert hits[0]["score"] == 0.9          # 0.10 距离的那块（分数最高）胜出
    assert hits[0]["path"] == "编码笔记.md"


def test_query_once_dedupes_note_and_transcript_of_same_entry():
    """note.md 与 transcript.md 同属一个条目目录 → 只回一条，不让同一条知识占两个坑。"""
    col = FakeCollection([
        _rec("某来源/某条目/note.md", "工具", 0.10),
        _rec("某来源/某条目/transcript.md", "工具", 0.12),
        _rec("另一来源/另一条目/note.md", "工具", 0.20),
    ])
    hits = query_once(col, FakeEmbedder(), "向量", 5, ["工具"])
    assert [h["path"] for h in hits] == ["某来源/某条目/note.md", "另一来源/另一条目/note.md"]


def test_query_once_without_domain_still_dedupes_and_overfetches():
    """不传 domain：不过滤、不带 where，但**同样做同条去重**（两条路径行为一致）。

    候选池留 max(top*4,20) 供去重消耗——否则同条去重会把结果砍到只剩 1 条。
    """
    col = _sample()
    hits = query_once(col, FakeEmbedder(), "向量", 3)
    assert col.calls[0]["where"] is None
    assert col.calls[0]["n_results"] == 5          # min(max(3*4,20)=20, count=5)
    # 距离升序：0.10 编码 / 0.15 架构 / 0.20 编码（同条，去掉）/ 0.25 调研 / 0.30 杂谈 → 去重后取前 3
    assert [h["path"] for h in hits] == ["编码笔记.md", "架构方案.md", "行业调研.md"]
    assert [h["score"] for h in hits] == [0.9, 0.85, 0.75]
    assert hits[0]["domain"] == "编码"


def test_query_once_domain_overfetch_capped_by_collection_size():
    col = FakeCollection([_rec("a.md", "编码", 0.1)])
    query_once(col, FakeEmbedder(), "向量", 50, ["编码"])
    assert col.calls[0]["n_results"] == 1   # 不超过 collection.count()


def test_title_hits_filters_by_domain():
    col = FakeCollection([
        ("a::title", "编码笔记", {"relpath": "a.md", "domain": "编码", "title": "编码笔记"}, 0.1),
        ("b::title", "架构方案", {"relpath": "b.md", "domain": "架构", "title": "架构方案"}, 0.2),
        ("c::title", "杂谈", {"relpath": "c.md", "domain": "通用", "title": "杂谈"}, 0.3),
    ])
    hits = title_hits(col, FakeEmbedder(), "标题", 5, ["编码", "调研"])
    assert [h["path"] for h in hits] == ["a.md"]
    assert col.calls[0]["where"] == {"domain": {"$in": ["编码", "调研"]}}

    col2 = FakeCollection([
        ("a::title", "编码笔记", {"relpath": "a.md", "domain": "编码", "title": "编码笔记"}, 0.1),
        ("b::title", "架构方案", {"relpath": "b.md", "domain": "架构", "title": "架构方案"}, 0.2),
    ])
    all_titles = title_hits(col2, FakeEmbedder(), "标题", 5)
    assert [h["path"] for h in all_titles] == ["a.md", "b.md"]
    assert col2.calls[0]["where"] is None   # 不传 domain 时不传 where


def test_query_once_domain_filter_excludes_missing_field_records():
    """#82：真 chroma 语义——缺 domain 字段的记录**不命中 $in**，替身不得回填默认值放行。

    旧替身把缺字段回填成「通用」再过 $in，方向与真实引擎相反：旧索引（无 domain 字段）
    在真实库会被 $in 排除，替身却绿——替身语义失真，测试反而锁错了行为。
    """
    col = FakeCollection([
        _rec("有域.md", "通用", 0.10),
        # 手造缺 domain 字段的记录（模拟旧索引）：距离更优也必须被排除
        ("缺域.md::0", "缺域.md 的正文 0", {"relpath": "缺域.md", "title": "缺域.md", "doc_type": "article"}, 0.05),
    ])
    hits = query_once(col, FakeEmbedder(), "向量", 5, ["通用"])
    assert [h["path"] for h in hits] == ["有域.md"]


def test_title_hits_no_domain_overfetches_for_dedupe():
    """#83：标题腿不传 domain 也得过取 max(top*4,20)——条目级去重吃掉坑位后仍够 top。

    旧实现 min(top, count)：top=3 时只取 3 条，若头部有同条目重复（note+transcript），
    去重后只剩 2 条，--nav 被砍不足 top。
    """
    recs = [_rec("某来源/某条目/note.md", "通用", 0.00),
            _rec("某来源/某条目/transcript.md", "通用", 0.001)]
    recs += [_rec(f"独苗{i}.md", "通用", 0.01 + 0.01 * i) for i in range(19)]   # count=21
    col = FakeCollection(recs)
    titles = title_hits(col, FakeEmbedder(), "标题", 3)
    assert col.calls[0]["n_results"] == 20      # max(3*4,20)——旧实现这里是 3
    assert len(titles) == 3
    assert titles[0]["path"] == "某来源/某条目/note.md"
