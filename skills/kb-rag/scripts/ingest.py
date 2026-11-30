#!/usr/bin/env python3
"""KB 语料 → ChromaDB 向量索引（增量幂等）。

用法:
  python ingest.py "<KB根>" [--limit 1000] [--rebuild]

扫描 KB 树 *.md（跳过 .kb/.docmap/.git 隐藏目录，上限 --limit），按 doc_type 分块嵌入：
article 按标题层级+递归 ~500 字；transcript/study-note 按时间窗/段落（chunk 带时间戳）。
manifest（<KB根>/.kb/manifest.json）幂等：sha+模型未变跳过，树里消失的自动删除。
I/O 契约：stdout 一行 JSON；进度走 stderr；退出 0/1。

依赖（宿主 Python）：chromadb + sentence-transformers + torch。
完整规范：holy-agents-kits skills/skill-creator-v2/references/structure.md §5。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

from kbchunk import CHUNKER_VER, chunk_for, chunk_ids, plan_manifest, sha256_text, strip_frontmatter  # noqa: E402

VERSION = "0.1.0"
COLLECTION = "kb_chunks"
SKIP_DIRS = {".kb", ".docmap", ".git", "node_modules", "images"}
DOC_TYPE_RE = re.compile(r"^doc_type:\s*\"?([\w-]+)\"?\s*$", flags=re.M)
ENV_LINE_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")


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


def probe_deps() -> None:
    try:
        import chromadb  # noqa: F401
        from sentence_transformers import SentenceTransformer  # noqa: F401
    except ImportError as e:
        fail("MISSING_DEPS", f"缺依赖: {e} —— 在宿主环境执行 pip install chromadb sentence-transformers"
                             f"（已验证组合 chromadb 1.5.2 + sentence-transformers 5.2.3 + torch 2.10）")


def doc_type_of(relpath: str, text: str) -> str:
    m = DOC_TYPE_RE.search(text[:800])
    if m:
        return m.group(1)
    name = Path(relpath).name.lower()
    if name == "transcript.md":
        return "transcript"
    if name == "note.md" or "/study/" in relpath.replace("\\", "/"):
        return "study-note"
    return "article"


def front_title(text: str) -> str:
    m = re.search(r"^title:\s*\"?([^\"]*)\"?\s*$", text[:800], flags=re.M)
    return (m.group(1) if m else "")[:150]


def front_source(text: str) -> str:
    m = re.search(r"^source_url:\s*\"?([^\"]*)\"?\s*$", text[:800], flags=re.M)
    return (m.group(1) if m else "")


def collect_tree(kb_root: Path, limit: int) -> dict[str, Path]:
    tree: dict[str, Path] = {}
    for p in sorted(kb_root.rglob("*.md")):
        if any(part in SKIP_DIRS for part in p.parts):
            continue
        rel = p.relative_to(kb_root).as_posix()
        tree[rel] = p
        if len(tree) >= limit:
            log(f"文件数达上限 {limit}（--limit 可调），余下忽略")
            break
    return tree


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
    parser.add_argument("kb_root")
    parser.add_argument("--limit", type=int, default=1000)
    parser.add_argument("--rebuild", action="store_true", default=False)
    try:
        args = parser.parse_args(argv)
    except SystemExit:
        fail("INVALID_INPUT", "参数不合法，跑 --help 看用法")

    kb_root = Path(args.kb_root or os.environ.get("KB_DISTILL_DIR") or "")
    if not kb_root.exists():
        fail("INVALID_INPUT", f"KB 根不存在: {kb_root}（也可配 KB_DISTILL_DIR，与 kb-distill 共用）")
    model_name = os.environ.get("KB_EMBEDDING_MODEL", "BAAI/bge-small-zh-v1.5")
    kb_dir = kb_root / ".kb"
    kb_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = kb_dir / "manifest.json"

    probe_deps()
    import chromadb
    from sentence_transformers import SentenceTransformer

    log("加载 embedding 模型:", model_name, "（首次运行会下载权重）")
    model = SentenceTransformer(model_name)

    manifest: dict = {}
    if manifest_path.exists() and not args.rebuild:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    if args.rebuild and manifest_path.exists():
        manifest_path.unlink()

    client = chromadb.PersistentClient(path=str(kb_dir / "chroma"), settings=chromadb.config.Settings(anonymized_telemetry=False))
    collection = None
    if not args.rebuild:
        try:
            collection = client.get_collection(COLLECTION)
            if (collection.metadata or {}).get("model") != model_name:  # 换模型 = 全量重建
                log("模型与索引不一致（", (collection.metadata or {}).get("model"), "→", model_name, "），重建 collection")
                collection = None
        except Exception:
            collection = None
    if collection is None:  # --rebuild / 首次 / 模型切换：删旧建新（collection 维度在首次写入时钉死，metadata 看不出来，必须重建）
        try:
            client.delete_collection(COLLECTION)
        except Exception:
            pass
        collection = client.create_collection(COLLECTION, metadata={"model": model_name, "hnsw:space": "cosine"})
        manifest = {}

    tree = collect_tree(kb_root, args.limit)
    truncated = len(tree) >= args.limit
    plan = plan_manifest({rel: sha256_text(p.read_text(encoding="utf-8", errors="replace")) for rel, p in tree.items()},
                         manifest, model_name)

    # 达上限时 tree 是截断视图——此时「manifest 有、树里没有」不代表文件已消失，
    # 按 deletes 执行会把超限部分的向量静默删掉。截断轮跳过清理：宁可留旧不可误删。
    if truncated:
        log(f"文件数达上限 {args.limit}，本轮跳过失效清理（deletes={len(plan.deletes)} 保留不动）")
    else:
        for rel in plan.deletes:  # 树里已消失 → 清 chunk
            ids = manifest.get(rel, {}).get("chunk_ids", [])
            if ids:
                collection.delete(ids=ids)
            manifest.pop(rel, None)
        if plan.deletes:
            log("删除失效条目:", len(plan.deletes))

    counts = {"files": len(tree), "upserts": 0, "skips": 0, "deletes": 0 if truncated else len(plan.deletes), "chunks": 0}
    for rel in plan.upserts:
        path = tree[rel]
        text = path.read_text(encoding="utf-8", errors="replace")
        sha = sha256_text(text)
        doc_type = doc_type_of(rel, text)
        chunks = chunk_for(doc_type, strip_frontmatter(text))  # frontmatter 不进语料（字段已在 metadata）
        ids = chunk_ids(rel, chunks)
        metas = [
            {
                "relpath": rel, "doc_type": doc_type, "chunk_index": c.index,
                "heading_path": c.heading_path[:200], "t_start": c.t_start, "t_end": c.t_end,
                "title": front_title(text), "source_url": front_source(text), "sha": sha, "model": model_name,
            }
            for c in chunks
        ]
        embeds = model.encode([c.text for c in chunks], normalize_embeddings=True)  # 显式用 KB 模型编码——不传会被 chroma 默认嵌入器（384 维）接管，与查询维度错位
        collection.upsert(ids=ids, embeddings=embeds.tolist(), documents=[c.text for c in chunks], metadatas=metas)
        manifest[rel] = {"sha": sha, "model": model_name, "chunker": CHUNKER_VER, "doc_type": doc_type, "chunk_ids": ids}
        counts["upserts"] += 1
        counts["chunks"] += len(chunks)
        log(f"索引 {rel}: {len(chunks)} chunks ({doc_type})")
    for rel in plan.skips:
        counts["skips"] += 1

    # frontmatter title（若文章有）
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    log(f"完成: 入库 {counts['upserts']} / 跳过 {counts['skips']} / 删除 {counts['deletes']} / 共 {counts['chunks']} chunks")
    reply({"ok": True, "data": {"kb_root": str(kb_root), "model": model_name,
                                "collection": COLLECTION, "counts": counts}})


if __name__ == "__main__":
    main()
