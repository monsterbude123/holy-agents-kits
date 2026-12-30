#!/usr/bin/env python3
# batch-cap: 1000
# max-threads: 1
# checkpoint: .kb/manifest.json
# reuse-check: kbchunk.py
# （分块/manifest 复用同目录 kbchunk.py；chromadb 上游 compaction 缺陷 #7090 的 workaround 无现成工具可复用）
"""KB 语料 → ChromaDB 向量索引（增量幂等）。

用法:
  python ingest.py "<KB根>" [--limit 1000] [--rebuild]

扫描 KB 树 *.md（跳过 .kb/.docmap/.git 隐藏目录，上限 --limit），按 doc_type 分块嵌入：
article 按标题层级+递归 ~500 字；transcript/study-note 按时间窗/段落（chunk 带时间戳）。
chunk 与标题的 metadata 都带 domain（frontmatter 抽取，缺失记「通用」）。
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

from kbchunk import (  # noqa: E402
    CHUNKER_VER,
    DOMAIN_DEFAULT,
    chunk_for,
    chunk_ids,
    plan_manifest,
    sha256_text,
    strip_frontmatter,
)

VERSION = "0.1.0"
COLLECTION = "kb_chunks"
SKIP_DIRS = {".kb", ".docmap", ".git", "node_modules", "images", ".trash", ".obsidian", ".claudian"}
DOC_TYPE_RE = re.compile(r"^doc_type:\s*\"?([\w-]+)\"?\s*$", flags=re.M)
DOMAIN_RE = re.compile(r"^domain:\s*\"?([^\"\n]*)\"?\s*$", flags=re.M)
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


def _load_env() -> None:
    """按需加载 .env（只在 CLI 入口 main() 调用——导入本模块不得写 os.environ，issue #194）。

    优先级：系统环境变量 > <项目根>/.agents/.env（从 CWD 向上找，找不到不报错） > <技能目录>/.env
    """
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


def close_client(client) -> None:
    """退出前显式关闭持久化 client——否则 WAL 不落盘。

    chromadb 1.5.x 的持久化 client 在进程退出时若没 close，HNSW 段没写完；
    下次打开同一个库会报 `Error loading hnsw index` / `Error sending backfill request to compactor`，
    索引直接读不出来（实测踩过：ingest 报成功、随后 search 全空）。
    """
    try:
        client.close()
    except Exception as e:  # noqa: BLE001
        print(f"[kb-rag] 关闭 client 失败（不影响索引已写入）：{e}", file=sys.stderr)


def fail(code: str, msg: str) -> None:
    reply({"ok": False, "error": f"{code}: {msg}"}, 1)


def log(*args: object) -> None:
    print("[kb-rag]", *args, file=sys.stderr)


DEFAULT_MAX_BATCH_SIZE = 5000  # #198：Chroma 单批上限随租户/集合动态变化，取不到就保守用这个


def max_batch_size(client) -> int:
    """取 Chroma 单条 upsert 的硬上限；老版本无此方法或调用失败 → 保守兜底 5000。"""
    try:
        size = int(client.get_max_batch_size())
        if size > 0:
            return size
    except Exception:  # noqa: BLE001
        pass
    return DEFAULT_MAX_BATCH_SIZE


def upsert_batched(collection, client, ids, embeddings, documents, metadatas) -> None:
    """四个序列按同一 batch 边界切片 upsert（#198：8656 chunks 一次写超 5461 必崩）。"""
    total = len(ids)
    if total == 0:  # #159 同路径：空批不调 upsert
        return
    size = max_batch_size(client)
    batches = (total + size - 1) // size
    log(f"分批 upsert: 共 {total} 条 → {batches} 批（每批上限 {size}）")
    for start in range(0, total, size):
        end = start + size
        collection.upsert(ids=ids[start:end], embeddings=embeddings[start:end],
                          documents=documents[start:end], metadatas=metadatas[start:end])


# chromadb ≥1.x rust compaction 缺陷（上游 #7090/#5925，1.5.9 仍未修）：
# collection 总量 ≥ sync_threshold（默认 1000）时 compactor 首次运行，写出的
# index_metadata.pickle 序列化有缺陷且随后清 WAL → 重开库报
# `Error constructing hnsw segment reader: Error loading hnsw index`，库永久损坏。
# 实测阈值 800~1000（700/823 chunks 健康、1000/1130 必坏），与上游「compactor 跑过即坏」吻合。
# 对策：sync_threshold 设大于预期总量（compactor 永不跑，数据留 WAL，打开时从 WAL 重放）。
# 代价：WAL 不清（向量双存）+ 打开慢一点——10 万 chunk 内可接受（上游 issue 同款结论）。
# env KB_HNSW_SYNC_THRESHOLD 可调；读取在 main() 加载 .env 后解析（模块级常量不得依赖 .env）
SYNC_THRESHOLD = 100000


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


def domain_of(text: str) -> str:
    """frontmatter 的 domain（内容领域；受控枚举全表见 kb-distill 的 collection-entry-contract.md）。

    缺失/空值 → 通用：domain 是可选字段，缺省不是错误。
    """
    m = DOMAIN_RE.search(text[:800])
    return (m.group(1).strip() if m else "") or DOMAIN_DEFAULT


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
    _load_env()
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
    sync_threshold = int(os.environ.get("KB_HNSW_SYNC_THRESHOLD", str(SYNC_THRESHOLD)))
    kb_dir = kb_root / ".kb"
    kb_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = kb_dir / "manifest.json"

    probe_deps()

    manifest: dict = {}
    if manifest_path.exists() and not args.rebuild:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    if args.rebuild and manifest_path.exists():
        manifest_path.unlink()

    # 先算计划再开模型：全 skip 且无删除、标题索引健康时秒退（实测省 28.9s——那全是模型加载）
    tree = collect_tree(kb_root, args.limit)
    truncated = len(tree) >= args.limit  # 达上限=截断视图：超限文件不在树里，「manifest 有、树里没有」不等于已消失
    plan = plan_manifest({rel: sha256_text(p.read_text(encoding="utf-8", errors="replace")) for rel, p in tree.items()},
                         manifest, model_name)

    # 存量迁移：manifest 条目里没有 domain = 该文件的 chunk 是旧版写入的（无 domain 元数据）。
    # 不补嵌的话，--domain 过滤会把这些文件全滤掉（chroma 的 where 不命中缺字段的记录）——一次性重嵌。
    legacy = [rel for rel in plan.skips if "domain" not in manifest.get(rel, {})]
    if legacy:
        log(f"存量索引缺 domain 元数据：{len(legacy)} 个文件本轮重嵌一次（domain 取 frontmatter，缺失记通用）")
        plan.skips = [rel for rel in plan.skips if rel not in legacy]
        plan.upserts = plan.upserts + legacy

    import chromadb

    client = chromadb.PersistentClient(path=str(kb_dir / "chroma"), settings=chromadb.config.Settings(anonymized_telemetry=False))
    # kb_titles 健康探测（早退前做）：存量库升级后可能没有 kb_titles（0.21.0 前建的库），
    # 或只有变化过的文件有标题向量（半残）——不健康就不早退，宁可付一次模型加载把 --nav 补齐。
    # 静默空结果比慢更伤：--nav 返回 {"titles": []} 而用户以为建了索引就有导航（实测复现过）。
    titles_need_fix = False
    if not args.rebuild:
        try:
            tp = client.get_collection("kb_titles")
            titles_need_fix = tp.count() < len(manifest)
        except Exception:
            titles_need_fix = len(manifest) > 0  # collection 不存在：库里有货才需要补
    if not plan.upserts and not plan.deletes and not titles_need_fix:
        log(f"无需更新：{len(plan.skips)} 个文件未变（跳过，未加载模型）")
        close_client(client)
        reply({"ok": True, "data": {"kb_root": str(kb_root), "model": model_name,
                                    "collection": COLLECTION,
                                    "counts": {"files": len(tree), "upserts": 0, "skips": len(plan.skips),
                                               "deletes": 0, "chunks": 0}, "skipped": True}})

    model = None
    backend = None
    if plan.upserts or titles_need_fix:  # 标题补齐同样要编码——只看 upserts 会让补齐路径拿到 None 模型
        try:
            from fastembed import TextEmbedding

            log("加载 embedding 模型(fastembed/ONNX):", model_name, "（首次运行会下载权重）")
            model = TextEmbedding(model_name)
            backend = "fastembed"
        except Exception as fe:
            try:
                from sentence_transformers import SentenceTransformer

                log("加载 embedding 模型(sentence-transformers):", model_name)
                model = SentenceTransformer(model_name)
                backend = "sentence-transformers"
            except Exception as se:
                # 兜底 import 也可能失败（纯 fastembed 环境没装 ST）——裸抛会违反「stdout 一行 JSON」契约
                fail("MISSING_DEPS",
                     f"嵌入器都不可用：fastembed: {str(fe)[:160]} | sentence-transformers: {str(se)[:160]}"
                     f"（若报模型下载失败，检查 HOME/HF_HOME 缓存目录可写与网络）")
    collection = None
    if not args.rebuild:
        try:
            collection = client.get_collection(COLLECTION)
            meta_m = collection.metadata or {}
            if meta_m.get("model") != model_name or (backend and meta_m.get("backend") != backend):
                # 换模型 或 换嵌入 backend = 向量语义可能变 → 必须重建 collection（不能静默混用）
                # backend 为 None（本进程纯删除/纯跳过，没加载模型）时不算切换——
                # 旧条件会把已记录的 "fastembed" 与 None 比成「切换」，删库重建后 model=None 直接崩
                # （实测：删一篇旧笔记 → index → 索引清空 + 崩溃死循环，--rebuild 才能救）
                log("索引与当前配置不一致（", meta_m.get("model"), "/", meta_m.get("backend"), "→", model_name, "/", backend, "），重建 collection")
                collection = None
        except Exception:
            collection = None
    if collection is None:  # --rebuild / 首次 / 模型切换：删旧建新（collection 维度在首次写入时钉死，metadata 看不出来，必须重建）
        try:
            client.delete_collection(COLLECTION)
        except Exception:
            pass
        collection = client.create_collection(COLLECTION, metadata={"model": model_name, "backend": backend or "?", "hnsw:space": "cosine", "hnsw:sync_threshold": sync_threshold})
        manifest = {}
        plan = plan_manifest({rel: sha256_text(p.read_text(encoding="utf-8", errors="replace")) for rel, p in tree.items()},
                             manifest, model_name)  # 重建后重算计划：空 manifest ⇒ 全量回 upsert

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
    # kb_titles（标题级 collection）与主 collection 同一「模型/backend 切换 ⇒ 重建」语义：
    # 不重建 ⇒ 切模型后旧标题向量留旧维度（--nav 查询直接报维度错）、已删文件留孤儿标题向量。
    # 探测期判了 titles_need_fix（存量库没有 kb_titles / 半残）⇒ 强制走重建 + 全量补标题。
    titles_col = None
    if not args.rebuild and not titles_need_fix:
        try:
            titles_col = client.get_collection("kb_titles")
            tmeta = titles_col.metadata or {}
            if tmeta.get("model") != model_name or (backend and tmeta.get("backend") != backend):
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
        titles_col = client.create_collection("kb_titles", metadata={
            "model": model_name, "backend": backend or "?", "hnsw:space": "cosine",
            "hnsw:sync_threshold": sync_threshold,
        })
        # 重建后给全部存量文件补标题——upserts 只含变化文件，skip 的不补则 --nav 永远半残
        if model is None:
            fail("INVALID_STATE", "标题索引需要重建但模型未加载（不应发生）——跑 --rebuild 修复")
        for rel, m in sorted(manifest.items()):
            if rel not in tree:
                continue
            text = tree[rel].read_text(encoding="utf-8", errors="replace")
            title = front_title(text)
            tvec = (list(model.embed([title or rel]))[0].tolist() if backend == "fastembed"
                    else model.encode([title or rel], normalize_embeddings=True)[0].tolist())
            titles_col.upsert(ids=[f"{rel}::title"], embeddings=[tvec], documents=[title or rel],
                              metadatas=[{"relpath": rel, "doc_type": m.get("doc_type") or doc_type_of(rel, text),
                                          "domain": domain_of(text),
                                          "title": title, "sha": m.get("sha", ""), "model": model_name}])
        log("kb_titles 重建/补齐:", len(manifest), "个文件的标题向量")
    if not truncated:
        for rel in plan.deletes:  # 树里已消失 → 标题向量同步清（防孤儿）；截断轮同上，宁可留旧不可误删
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
        domain = domain_of(text)
        chunks = chunk_for(doc_type, strip_frontmatter(text))  # frontmatter 不进语料（字段已在 metadata）
        ids = chunk_ids(rel, chunks)
        metas = [
            {
                "relpath": rel, "doc_type": doc_type, "domain": domain, "chunk_index": c.index,
                "heading_path": c.heading_path[:200], "t_start": c.t_start, "t_end": c.t_end,
                "title": front_title(text), "source_url": front_source(text), "sha": sha, "model": model_name,
            }
            for c in chunks
        ]
        texts = [c.text for c in chunks]
        if chunks:
            # fastembed 返回 ndarray 列表；sentence-transformers 返回 ndarray → 统一成 list[list[float]]
            embeds = ([v.tolist() for v in model.embed(texts)] if backend == "fastembed"
                      else model.encode(texts, normalize_embeddings=True).tolist())
            # 显式用 KB 模型编码——不传会被 chroma 默认嵌入器（384 维）接管，与查询维度错位
            upsert_batched(collection, client, ids, embeds, texts, metas)
        else:
            # 0 字节 / 仅 frontmatter 的文件切不出 chunk：空 embeddings 会让 upsert 抛错、整轮索引中断（issue #159）。
            # 只跳过 chunk upsert——下面的标题向量照常写（否则 titles_need_fix 永远为真，每轮全量重建标题），
            # manifest 照常记（chunk_ids 为空）→ 下轮该文件 sha 未变即跳过，不会反复重处理。
            log(f"跳过 chunk upsert（切不出 chunk：0 字节或仅 frontmatter）: {rel}")
        # 标题级向量（nav 语义模式用）：唯一写点（正文 upsert 时顺带刷新，不做第二次遍历）
        tvec = list(model.embed([title or rel]))[0].tolist()
        titles_col.upsert(ids=[f"{rel}::title"], embeddings=[tvec], documents=[title or rel],
                          metadatas=[{"relpath": rel, "doc_type": doc_type, "domain": domain, "title": title,
                                      "sha": sha, "model": model_name}])
        manifest[rel] = {"sha": sha, "model": model_name, "chunker": CHUNKER_VER, "doc_type": doc_type,
                         "domain": domain, "chunk_ids": ids}
        counts["upserts"] += 1
        counts["chunks"] += len(chunks)
        log(f"索引 {rel}: {len(chunks)} chunks ({doc_type})")
    for rel in plan.skips:
        counts["skips"] += 1

    # frontmatter title（若文章有）
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    log(f"完成: 入库 {counts['upserts']} / 跳过 {counts['skips']} / 删除 {counts['deletes']} / 共 {counts['chunks']} chunks")
    close_client(client)  # 先落盘 WAL 再退出，否则索引下次打不开
    reply({"ok": True, "data": {"kb_root": str(kb_root), "model": model_name,
                                "collection": COLLECTION, "counts": counts}})


if __name__ == "__main__":
    main()
