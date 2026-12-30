# kb-rag 分批 upsert 单测（issue #198；不依赖 chromadb——用假 client/collection，不连真实库）。
# 跑法：pytest skills/kb-rag/tests/test_ingest_batch.py 或仓库门禁 check-skill.mjs 自动跑。
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from ingest import DEFAULT_MAX_BATCH_SIZE, max_batch_size, upsert_batched  # noqa: E402


class FakeClient:
    """最小 chroma client 替身：max_batch_size 可配置，或抛异常模拟取不到。"""

    def __init__(self, max_batch=5000):
        self.max_batch = max_batch

    def get_max_batch_size(self):
        if self.max_batch is None:
            raise RuntimeError("get_max_batch_size unavailable")
        return self.max_batch


class LegacyClient:
    """老版本 chroma：没有 get_max_batch_size 方法（取不到 → 兜底）。"""


class FakeCollection:
    def __init__(self):
        self.calls = []

    def upsert(self, ids=None, embeddings=None, documents=None, metadatas=None):
        self.calls.append({
            "ids": list(ids), "embeddings": list(embeddings),
            "documents": list(documents), "metadatas": list(metadatas),
        })


def _data(n):
    ids = [f"f.md::{i}" for i in range(n)]
    embeds = [[float(i), 0.0] for i in range(n)]
    docs = [f"正文 {i}" for i in range(n)]
    metas = [{"relpath": "f.md", "chunk_index": i} for i in range(n)]
    return ids, embeds, docs, metas


def test_upsert_batched_slices_by_max_batch_size(capsys):
    col = FakeCollection()
    ids, embeds, docs, metas = _data(10)
    upsert_batched(col, FakeClient(max_batch=3), ids, embeds, docs, metas)

    assert len(col.calls) == 4                       # 10 条 / 每批 3 → 3+3+3+1
    assert [len(c["ids"]) for c in col.calls] == [3, 3, 3, 1]
    assert all(len(c["ids"]) <= 3 for c in col.calls)
    assert [i for c in col.calls for i in c["ids"]] == ids   # 全覆盖且顺序不乱
    # 四个序列同切片边界：id / embedding / document / metadata 逐项对齐
    for c in col.calls:
        assert len(c["ids"]) == len(c["embeddings"]) == len(c["documents"]) == len(c["metadatas"])
        for k, cid in enumerate(c["ids"]):
            idx = int(cid.split("::")[1])
            assert c["documents"][k] == f"正文 {idx}"
            assert c["metadatas"][k] == {"relpath": "f.md", "chunk_index": idx}
            assert c["embeddings"][k] == [float(idx), 0.0]

    err = capsys.readouterr().err
    assert "10" in err and "4" in err                # 批次日志：总条数 / 批数


def test_upsert_batched_fallback_5000_when_unavailable():
    assert DEFAULT_MAX_BATCH_SIZE == 5000
    assert max_batch_size(LegacyClient()) == 5000     # 没有方法
    assert max_batch_size(FakeClient(max_batch=None)) == 5000   # 调用抛异常

    ids, embeds, docs, metas = _data(5001)
    col = FakeCollection()
    upsert_batched(col, LegacyClient(), ids, embeds, docs, metas)
    assert [len(c["ids"]) for c in col.calls] == [5000, 1]
    assert [i for c in col.calls for i in c["ids"]] == ids


def test_upsert_batched_empty_ids_makes_no_call():
    col = FakeCollection()
    upsert_batched(col, FakeClient(max_batch=3), [], [], [], [])
    assert col.calls == []
