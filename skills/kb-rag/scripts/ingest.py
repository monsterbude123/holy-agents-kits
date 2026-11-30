#!/usr/bin/env python3
"""KB 语料 → ChromaDB 向量索引（增量幂等）。

用法:
  python ingest.py "<KB根>" [--limit 1000] [--rebuild]

扫描 KB 树 *.md（跳过 .kb/.docmap/.git 隐藏目录，上限 --limit），按 doc_type 分块嵌入：
article 按标题层级+递归 ~500 字；transcript/study-note 按时间窗/段落（chunk 带时间戳）。
manifest（<KB根>/.kb/manifest.json）幂等：sha+模型未变跳过，树里消失的自动删除。
I/O 契约：stdout 一行 JSON；进度走 stderr；退出 0/1。

依赖（宿主 Python）：chromadb + fastembed（ONNX，无 torch；sentence-transformers 自动兜底）。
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
    """轻量探测：只看模块可导入性（importlib.util.find_spec），不真导入——
    真导入 sentence_transformers 会拉 torch，实测 ~10s；跳过路径不该付这个成本。"""
    import importlib.util

    missing = [m for m in ("chromadb",) if importlib.util.find_spec(m) is None]
    if not any(importlib.util.find_spec(m) for m in ("fastembed", "sentence_transformers")):
        missing.append("fastembed|sentence-transformers")
    if missing:
        fail("MISSING_DEPS", f"缺依赖: {', '.join(missing)} —— 在宿主环境执行 pip install chromadb fastembed"
                             f"（推荐 fastembed：ONNX 无 torch，环境 300MB；实测组合 chromadb 1.5.2 + fastembed 0.3）")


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

    manifest: dict = {}
    if manifest_path.exists() and not args.rebuild:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    if args.rebuild and manifest_path.exists():
        manifest_path.unlink()

    # 先算计划再开模型/客户端：全 skip 且无删除时秒退（实测省 28.9s——那全是模型加载）
    tree = collect_tree(kb_root, args.limit)
    plan = plan_manifest({rel: sha256_text(p.read_text(encoding="utf-8", errors="replace")) for rel, p in tree.items()},
                         manifest, model_name)
    if not plan.upserts and not plan.deletes:
        log(f"无需更新：{len(plan.skips)} 个文件未变（跳过，未加载模型）")
        reply({"ok": True, "data": {"kb_root": str(kb_root), "model": model_name,
                                    "collection": COLLECTION,
                                    "counts": {"files": len(tree), "upserts": 0, "skips": len(plan.skips),
                                               "deletes": 0, "chunks": 0}, "skipped": True}})

    model = None
    backend = None
    if plan.upserts:
        try:
            from fastembed import TextEmbedding

            log("加载 embedding 模型(fastembed/ONNX):", model_name, "（首次运行会下载权重）")
            model = TextEmbedding(model_name)
            backend = "fastembed"
        except Exception:
            from sentence_transformers import SentenceTransformer

            log("加载 embedding 模型(sentence-transformers):", model_name)
            model = SentenceTransformer(model_name)
            backend = "sentence-transformers"

    import chromadb

    client = chromadb.PersistentClient(path=str(kb_dir / "chroma"), settings=chromadb.config.Settings(anonymized_telemetry=False))
    collection = None
    if not args.rebuild:
        try:
            collection = client.get_collection(COLLECTION)
            meta_m = collection.metadata or {}
            if meta_m.get("model") != model_name or (meta_m.get("backend") and meta_m.get("backend") != backend):
                # 换模型 或 换嵌入 backend = 向量语义可能变 → 必须重建 collection（不能静默混用）
                log("索引与当前配置不一致（", meta_m.get("model"), "/", meta_m.get("backend"), "→", model_name, "/", backend, "），重建 collection")
                collection = None
        except Exception:
            collection = None
    if collection is None:  # --rebuild / 首次 / 模型切换：删旧建新（collection 维度在首次写入时钉死，metadata 看不出来，必须重建）
        try:
            client.delete_collection(COLLECTION)
        except Exception:
            pass
        collection = client.create_collection(COLLECTION, metadata={"model": model_name, "backend": backend or "?", "hnsw:space": "cosine"})
        manifest = {}
        plan = plan_manifest({rel: sha256_text(p.read_text(encoding="utf-8", errors="replace")) for rel, p in tree.items()},
                             manifest, model_name)

    for rel in plan.deletes:  # 树里已消失 → 清 chunk
        ids = manifest.get(rel, {}).get("chunk_ids", [])
        if ids:
            collection.delete(ids=ids)
        manifest.pop(rel, None)
    if plan.deletes:
        log("删除失效条目:", len(plan.deletes))

    counts = {"files": len(tree), "upserts": 0, "skips": 0, "deletes": len(plan.deletes), "chunks": 0}
    # kb_titles（标题级 collection）与主 collection 同一「模型/backend 切换 ⇒ 重建」语义：
    # 不重建 ⇒ 切模型后旧标题向量留旧维度（--nav 查询直接报维度错）、已删文件留孤儿标题向量
    titles_col = None
    if not args.rebuild:
        try:
            titles_col = client.get_collection("kb_titles")
            tmeta = titles_col.metadata or {}
            if tmeta.get("model") != model_name or (tmeta.get("backend") and tmeta.get("backend") != backend):
                log("kb_titles 与当前配置不一致（", tmeta.get("model"), "/", tmeta.get("backend"), "→",
                    model_name, "/", backend, "），重建 collection")
                titles_col = None
        except Exception:
            titles_col = None
    if titles_col is None:
        try:
            client.delete_collection("kb_titles")
        except Exception:
            pass
        titles_col = client.create_collection(
            "kb_titles", metadata={"model": model_name, "backend": backend or "?", "hnsw:space": "cosine"})
    for rel in plan.deletes:  # 树里已消失 → 标题向量同步清（防孤儿）
        try:
            titles_col.delete(ids=[f"{rel}::title"])
        except Exception:
            pass

    for rel in plan.upserts:
        path = tree[rel]
        text = path.read_text(encoding="utf-8", errors="replace")
        sha = sha256_text(text)
        doc_type = doc_type_of(rel, text)
        title = front_title(text)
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
        texts = [c.text for c in chunks]
        # fastembed 返回 ndarray 列表；sentence-transformers 返回 ndarray → 统一成 list[list[float]]
        embeds = ([v.tolist() for v in model.embed(texts)] if backend == "fastembed"
                  else model.encode(texts, normalize_embeddings=True).tolist())
        # 显式用 KB 模型编码——不传会被 chroma 默认嵌入器（384 维）接管，与查询维度错位
        collection.upsert(ids=ids, embeddings=embeds, documents=texts, metadatas=metas)
        # 标题级向量（nav 语义模式用）：唯一写点（正文 upsert 时顺带刷新，不做第二次遍历）
        tvec = list(model.embed([title or rel]))[0].tolist()
        titles_col.upsert(ids=[f"{rel}::title"], embeddings=[tvec], documents=[title or rel],
                          metadatas=[{"relpath": rel, "doc_type": doc_type, "title": title,
                                      "sha": sha, "model": model_name}])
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
