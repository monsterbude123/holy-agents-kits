#!/usr/bin/env python3
"""KB 语料语义检索（带 provenance），可合并 docmap 关键词腿。

用法:
  python search.py --query "怎么理解白模绿幕" [--kb "<KB根>"] [--top 5] [--with-docmap] [--full]

--with-docmap：入口层合并 doc-map-manager 的 --grab 关键词结果（不自建 BM25）。
--full：附带第一名命中的整篇 markdown。
I/O 契约：stdout 一行 JSON；进度走 stderr；退出 0/1。
依赖同 ingest.py（chromadb + sentence-transformers）。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

ENV_LINE_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")
QUOTE_LEN = 240


def load_env_file(path: Path) -> None:
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except OSError:
        return
    for line in lines:
        m = ENV_LINE_RE.match(line)
        if not m:
            continue
        value = m.group(2).strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        os.environ.setdefault(m.group(1), value)


_dir = Path.cwd().resolve()
while True:
    load_env_file(_dir / ".agents" / ".env")
    if _dir.parent == _dir:
        break
    _dir = _dir.parent
load_env_file(SCRIPT_DIR.parent / ".env")


def reply(payload: dict, exit_code: int = 0) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.exit(exit_code)


def fail(code: str, msg: str) -> None:
    reply({"ok": False, "error": f"{code}: {msg}"}, 1)


def log(*args: object) -> None:
    print("[kb-rag]", *args, file=sys.stderr)


def open_index(kb_root: Path, model_name: str):
    """加载 collection 与模型（serve 模式只加载一次；CLI 模式每进程一次）。"""
    import chromadb
    from sentence_transformers import SentenceTransformer

    col_dir = kb_root / ".kb" / "chroma"
    if not col_dir.exists():
        fail("NO_INDEX", "还没有向量索引——先跑 ingest.py 建索引")
    client = chromadb.PersistentClient(path=str(col_dir), settings=chromadb.config.Settings(anonymized_telemetry=False))
    try:
        collection = client.get_collection("kb_chunks")
    except Exception:
        fail("NO_INDEX", "还没有向量索引——先跑 ingest.py 建索引")
    model = SentenceTransformer(model_name)
    return collection, model


def query_once(collection, model, query: str, top: int) -> list[dict]:
    if not collection.count():
        return []
    res = collection.query(query_embeddings=[model.encode(query).tolist()], n_results=min(top, collection.count()),
                           include=["documents", "metadatas", "distances"])
    hits = []
    for doc, meta, dist in zip(res["documents"][0], res["metadatas"][0], res["distances"][0]):
        meta = meta or {}
        hits.append({
            "path": meta.get("relpath", ""),
            "doc_type": meta.get("doc_type", ""),
            "title": meta.get("title", ""),
            "source_url": meta.get("source_url", ""),
            "heading_path": meta.get("heading_path", ""),
            "t_start": meta.get("t_start", ""),
            "t_end": meta.get("t_end", ""),
            "score": round(1.0 - float(dist), 4),  # cosine distance → 相似度
            "quote": (doc or "").strip()[:QUOTE_LEN],
        })
    return hits


def vector_hits(kb_root: Path, model_name: str, query: str, top: int) -> list[dict]:
    collection, model = open_index(kb_root, model_name)
    return query_once(collection, model, query, top)


def serve(kb_root: Path, model_name: str) -> None:
    """常驻模式：模型只加载一次；stdin 每行一个 JSON {"query","top"}，stdout 回一行 JSON。
    供 kb-mcp 等常驻消费方使用（避免每次查询重载模型 30–60s）。"""
    collection, model = open_index(kb_root, model_name)
    log("serve 就绪（模型已加载，等 stdin NDJSON 查询）")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            hits = query_once(collection, model, req["query"], int(req.get("top", 5)))
            print(json.dumps({"ok": bool(hits), "hits": hits}, ensure_ascii=False), flush=True)
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False), flush=True)


def docmap_hits(kb_root: Path, query: str) -> list[dict]:
    """docmap 关键词腿（best-effort：失败不致命，附 note）。"""
    script = Path(os.environ.get("DOCMAP_SCRIPT", "")) or (
        Path.home() / ".agents" / "skills" / "doc-map-manager" / "scripts" / "query-index.py")
    if not script.exists():
        return [{"note": "docmap 脚本不存在，跳过关键词腿"}]
    try:
        r = subprocess.run([sys.executable, str(script), "--docs-dir", str(kb_root), "--grab", query, "--json"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
        data = json.loads(r.stdout) if r.stdout.strip() else None
    except Exception as e:  # noqa: BLE001
        return [{"note": f"docmap 腿失败（不致命）: {e}"}]
    if not data:
        return [{"note": "docmap 无命中"}]
    entries = data if isinstance(data, list) else data.get("results", data.get("data", []))
    out = []
    for e in entries if isinstance(entries, list) else []:
        if isinstance(e, dict):
            out.append({"path": e.get("path") or e.get("file_path", ""), "doc_type": "docmap-heading",
                        "heading": e.get("title", ""), "quote": str(e.get("content", ""))[:QUOTE_LEN]})
    return out or [{"note": "docmap 无命中"}]


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    argv = sys.argv[1:]
    if not argv or "--help" in argv or "-h" in argv:
        sys.stdout.write(__doc__.strip() + "\n")
        return
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--query", "-q", default=None)
    parser.add_argument("--kb", default=None)
    parser.add_argument("--top", type=int, default=5)
    parser.add_argument("--with-docmap", action="store_true", default=False)
    parser.add_argument("--full", action="store_true", default=False)
    parser.add_argument("--serve", action="store_true", default=False)
    try:
        args = parser.parse_args(argv)
    except SystemExit:
        fail("INVALID_INPUT", "参数不合法，跑 --help 看用法")

    kb_val = args.kb or os.environ.get("KB_DISTILL_DIR")
    if not kb_val:
        fail("NO_KB_ROOT", "缺少 KB 根：--kb <路径>，或 .env 配 KB_DISTILL_DIR（与 kb-distill 共用）")
    kb_root = Path(kb_val)
    model_name = os.environ.get("KB_EMBEDDING_MODEL", "BAAI/bge-small-zh-v1.5")

    if args.serve:
        try:
            import chromadb  # noqa: F401
            from sentence_transformers import SentenceTransformer  # noqa: F401
        except ImportError as e:
            fail("MISSING_DEPS", f"缺依赖: {e} —— pip install chromadb sentence-transformers")
        serve(kb_root, model_name)
        return

    if not args.query:
        fail("INVALID_INPUT", "缺 --query（或用 --serve 进常驻模式）")

    try:
        import chromadb  # noqa: F401
        from sentence_transformers import SentenceTransformer  # noqa: F401
    except ImportError as e:
        fail("MISSING_DEPS", f"缺依赖: {e} —— pip install chromadb sentence-transformers")

    hits = vector_hits(kb_root, model_name, args.query, args.top)
    data: dict = {"model": model_name, "hits": hits}
    if args.with_docmap:
        data["docmap"] = docmap_hits(kb_root, args.query)
    if args.full and hits:
        top_path = kb_root / hits[0]["path"]
        try:
            data["full"] = {"path": hits[0]["path"], "content": top_path.read_text(encoding="utf-8", errors="replace")}
        except OSError as e:
            data["full"] = {"error": str(e)}
    log(f"查询完成: 向量命中 {len(hits)}")
    reply({"ok": bool(hits), "data": data}, 0 if hits else 1)


if __name__ == "__main__":
    main()
