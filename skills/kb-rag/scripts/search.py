#!/usr/bin/env python3
"""KB 语料语义检索（带 provenance），可合并关键词腿。

用法:
  python search.py --query "怎么理解白模绿幕" [--kb "<KB根>"] [--top 5] [--nav] [--with-docmap] [--full]
                    [--domain 编码,调研]

--nav：标题级语义导航（kb_titles collection，KB 语料找哪篇/哪节用；docs/ 项目文档的
       文件级语义检索归 doc-map-manager --semantic，不在本脚本职责内）。
--with-docmap：合并内置关键词腿（rapidfuzz 进程内模糊匹配语料标题，不 spawn docmap）。
--full：附带第一名命中的整篇 markdown。
--domain：按内容领域过滤（frontmatter 的 domain 字段，受控枚举全表见 kb-distill
       references/collection-entry-contract.md）；单值或逗号分隔多值。不传 = 不过滤。
I/O 契约：stdout 一行 JSON；进度走 stderr；退出 0/1。
依赖同 ingest.py（chromadb + fastembed；sentence-transformers 自动兜底）。
"""

# reuse-check: kbchunk.py
# batch-cap: 2000
# max-threads: 1
# checkpoint: none  # 只读检索，无续跑状态；corpus_headings 内已限 2000 条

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

from kbchunk import DOMAIN_DEFAULT, parse_domains  # noqa: E402

ENV_LINE_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")
QUOTE_LEN = 240
OVERFETCH = 4      # 过取倍数：过滤前多取 top*4 倍
OVERFETCH_MIN = 20  # 过取下限：top 小时也保证候选池够大
# 两腿边界：关键词腿的目录跳过集，必须与 ingest.SKIP_DIRS 同集（tests/test_leg_parity.py 机械对账）。
# 曾因单边多跳 "study/" 造成 media-study 产物只进向量腿的静默不一致（2026-12 实测）。
LEG_SKIP_DIRS = {".kb", ".docmap", ".git", "node_modules", "images", ".trash", ".obsidian", ".claudian"}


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


def fail(code: str, msg: str) -> None:
    reply({"ok": False, "error": f"{code}: {msg}"}, 1)


def log(*args: object) -> None:
    print("[kb-rag]", *args, file=sys.stderr)


def open_index(kb_root: Path, model_name: str):
    """加载 collection 与嵌入器（serve 模式只加载一次；CLI 模式每进程一次）。

    嵌入器优先级：**fastembed（ONNX，无 torch）** → sentence-transformers 兜底。
    两者对同一模型（BAAI/bge-small-zh-v1.5）产出一致向量；fastembed 冷启动无 CUDA 初始化、
    环境体积 300MB vs torch 栈 900MB+（实测）。
    """
    import chromadb

    col_dir = kb_root / ".kb" / "chroma"
    if not col_dir.exists():
        fail("NO_INDEX", "还没有向量索引——先跑 ingest.py 建索引")
    client = chromadb.PersistentClient(path=str(col_dir), settings=chromadb.config.Settings(anonymized_telemetry=False))
    titles = client.get_or_create_collection("kb_titles")  # 标题级（nav 语义模式用）
    try:
        collection = client.get_collection("kb_chunks")
    except Exception:
        fail("NO_INDEX", "还没有向量索引——先跑 ingest.py 建索引")
    return collection, titles, Embedder(model_name)


class Embedder:
    """统一嵌入接口：fastembed 优先，sentence-transformers 兜底；backend 记进 collection 元数据
    （换 backend = 向量语义可能变 → 必须重建 collection，不能静默混用）。

    回退时把 fastembed 的原始失败原因带进异常文本——否则模型缓存缺失/网络不通时，
    兜底的 ST 也会失败，用户只看到 tokenizers 的天书报错（实测踩过）。
    """

    def __init__(self, model_name: str):
        self.model_name = model_name
        self.backend = "?"
        self._impl = None
        try:
            from fastembed import TextEmbedding

            self._impl = TextEmbedding(model_name)
            self.backend = "fastembed"
        except Exception as fe:
            try:
                from sentence_transformers import SentenceTransformer

                self._impl = SentenceTransformer(model_name)
                self.backend = "sentence-transformers"
                print(f"[kb-rag] fastembed 不可用（{str(fe)[:120]}），回退 sentence-transformers", file=sys.stderr)
            except Exception as se:
                raise RuntimeError(
                    f"嵌入器都不可用：fastembed: {str(fe)[:160]} | sentence-transformers: {str(se)[:160]}"
                    f"（若报模型下载失败，检查 HOME/HF_HOME 缓存目录可写与网络）"
                ) from se

    def encode(self, texts: list[str]) -> list[list[float]]:
        if self.backend == "fastembed":
            return [v.tolist() for v in self._impl.embed(texts)]
        return self._impl.encode(texts, normalize_embeddings=True).tolist()


def domain_where(domains: list[str]) -> dict:
    """chroma 元数据过滤：domain ∈ 给定集合（单值也走 $in 同一形状）。"""
    return {"domain": {"$in": list(domains)}}


def entry_key(relpath: str) -> str:
    """一条知识 = 一个**条目目录**（KB 树结构：<来源>/<条目>/note.md + transcript.md）。

    同一条知识的多个文件（note + transcript）以及同一文件切出的多个 chunk，
    都算同一条；去重键取条目目录而不是文件路径。
    根目录下的文件没有上级目录，此时用文件名本身当键——避免把互不相关的文件并成一条。
    """
    return relpath.rsplit("/", 1)[0] if "/" in relpath else relpath


def dedupe_by_entry(hits: list[dict]) -> list[dict]:
    """同条去重：同一条目目录只留分数最高的那块。

    现状一条长内容会切出十几个 chunk，同一条知识还能拆成 note.md + transcript.md 两份，
    实测 top5 里有 3 条来自同一篇——同源占位把其他语料挤出去了。一条知识留一块即可
    （要整篇用 --full）。
    """
    seen: set[str] = set()
    out: list[dict] = []
    for h in hits:
        key = entry_key(h.get("path", ""))
        if key in seen:
            continue
        seen.add(key)
        out.append(h)
    return out


def query_once(collection, embedder, query: str, top: int, domains: list[str] | None = None) -> list[dict]:
    """块级向量检索。

    domains 非空时：过取 → where 过滤 → 分数降序 → 同条去重 → 取前 top。
    domains 为空时：不过滤，但**同样做同条去重**——去重治的是「一条内容霸榜」，
    与领域过滤无关，两条路径保持一致。
    """
    if not collection.count():
        return []
    qvec = embedder.encode([query])[0]
    if domains:
        # 过取：过滤会砍掉候选池（老版本 chroma 是「先取 top-N 再过滤」），
        # 先多取 max(top*4, 20) 再过滤重排，避免过滤后返回空。
        res = collection.query(query_embeddings=[qvec], n_results=min(max(top * OVERFETCH, OVERFETCH_MIN), collection.count()),
                               where=domain_where(domains), include=["documents", "metadatas", "distances"])
    else:
        # 不过滤时也要留出候选池给去重用，否则同条去重会把结果砍到只剩 1 条
        res = collection.query(query_embeddings=[qvec], n_results=min(max(top * OVERFETCH, OVERFETCH_MIN), collection.count()),
                               include=["documents", "metadatas", "distances"])
    hits = []
    for doc, meta, dist in zip(res["documents"][0], res["metadatas"][0], res["distances"][0]):
        meta = meta or {}
        hits.append({
            "path": meta.get("relpath", ""),
            "doc_type": meta.get("doc_type", ""),
            "domain": meta.get("domain") or DOMAIN_DEFAULT,
            "title": meta.get("title", ""),
            "source_url": meta.get("source_url", ""),
            "heading_path": meta.get("heading_path", ""),
            "t_start": meta.get("t_start", ""),
            "t_end": meta.get("t_end", ""),
            "score": round(1.0 - float(dist), 4),  # cosine distance → 相似度
            "quote": (doc or "").strip()[:QUOTE_LEN],
        })
    if domains:
        # 过滤后重排：分数降序
        hits = [h for h in hits if h["domain"] in domains]
        hits.sort(key=lambda h: -h["score"])
    return dedupe_by_entry(hits)[:top]


def title_hits(titles_col, embedder, query: str, top: int, domains: list[str] | None = None) -> list[dict]:
    """标题级语义检索（docmap --semantic 的替代）：kb_titles collection，按文件聚合。"""
    if not titles_col.count():
        return []
    if domains:
        res = titles_col.query(query_embeddings=[embedder.encode([query])[0]],
                               n_results=min(max(top * OVERFETCH, OVERFETCH_MIN), titles_col.count()),
                               where=domain_where(domains), include=["metadatas", "distances"])
    else:
        # #83：同块级分支的过取口径——候选池留 max(top*4,20) 供条目级去重消耗，
        # 否则去重会把 --nav 砍到不足 top（旧实现 min(top,count)）。
        res = titles_col.query(query_embeddings=[embedder.encode([query])[0]],
                               n_results=min(max(top * OVERFETCH, OVERFETCH_MIN), titles_col.count()),
                               include=["metadatas", "distances"])
    out = []
    seen = set()
    for meta, dist in zip(res["metadatas"][0], res["distances"][0]):
        meta = meta or {}
        rel = meta.get("relpath", "")
        dom = meta.get("domain") or DOMAIN_DEFAULT
        if domains and dom not in domains:
            continue
        key = entry_key(rel)  # 同一条知识只回一个标题（note + transcript 是同一条）
        if key in seen:
            continue
        seen.add(key)
        out.append({"path": rel, "doc_type": meta.get("doc_type", ""), "domain": dom,
                    "title": meta.get("title", ""), "score": round(1.0 - float(dist), 4)})
    return out[:top]


def serve(kb_root: Path, model_name: str) -> None:
    """常驻模式：模型只加载一次；stdin 每行一个 JSON {"query","top","domain"}，stdout 回一行 JSON。

    domain 可选（单值或逗号分隔多值），透传到向量腿与标题腿。
    供 kb-mcp 等常驻消费方使用（避免每次查询重载模型 30–60s）。"""
    collection, titles_col, embedder = open_index(kb_root, model_name)
    log(f"serve 就绪（嵌入器 {embedder.backend} / {model_name} 已加载，等 stdin NDJSON 查询）")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            domains = parse_domains(req.get("domain"))
            hits = query_once(collection, embedder, req["query"], int(req.get("top", 5)), domains)
            titles = title_hits(titles_col, embedder, req["query"], int(req.get("top", 5)), domains) if req.get("titles") else []
            print(json.dumps({"ok": bool(hits or titles), "hits": hits, "titles": titles}, ensure_ascii=False), flush=True)
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False), flush=True)


def docmap_hits(kb_root: Path, query: str) -> list[dict]:
    """关键词腿：进程内 rapidfuzz 模糊匹配语料标题（不再 spawn docmap 子进程）。

    为什么换：docmap 的 --grab 只做标题 LIKE 精确匹配，且每探一个关键词要起一次 Python 子进程
    （慢、且只能整词命中）。这里直接扫 KB 树的 md 标题，用 rapidfuzz 的模糊匹配打分，
    既容忍错字/变体，又快（毫秒级）且不耦合 docmap 的 schema。
    """
    try:
        from rapidfuzz import fuzz, process as rf_process
    except ImportError:
        return [{"note": "rapidfuzz 未安装，跳过关键词腿（pip install rapidfuzz）"}]

    headings = corpus_headings(kb_root)
    if not headings:
        return [{"note": "语料里没有标题，关键词腿无命中"}]
    tokens = [t for t in re.split(r"[\s，。、？?！!；;：:]+", query) if len(t) >= 2]
    # 中文长句：2–4 字滑窗（'AI审美提升' → 'AI审美'/'审美'/'提升'）
    windows = []
    for t in tokens:
        for size in (4, 3, 2):
            if len(t) >= size:
                windows.extend(t[i:i + size] for i in range(len(t) - size + 1))
    probes = list(dict.fromkeys(tokens + windows))[:12]

    titles = [h["title"] for h in headings]
    scored: dict[str, dict] = {}
    for kw in probes:
        # partial_ratio：短词命中长标题里的子串也给满分（默认 WRatio 有长度惩罚，只给 60 分）。
        # extract（非 extractOne）取前 3：并列分时 extractOne 永远只回第一个——同名标题条目被无声吞掉
        for choice, score, idx in rf_process.extract(kw, titles, scorer=fuzz.partial_ratio,
                                                     score_cutoff=55, limit=3):
            h = headings[idx]
            s = round(float(score) / 100, 3)
            prev = scored.get(h["relpath"])
            if not prev or s > prev["score"]:
                scored[h["relpath"]] = {"path": h["relpath"], "doc_type": "keyword-heading",
                                        "heading": h["title"], "lines": f"L{h['line']}",
                                        "score": s, "quote": ""}
    hits = sorted(scored.values(), key=lambda x: -x["score"])[:8]
    return hits or [{"note": "关键词腿无命中（标题模糊匹配未过阈值）"}]


def corpus_headings(kb_root: Path) -> list[dict]:
    """扫 KB 树的 md 文件取标题（含行号）——关键词腿的数据源；上限 2000 文件防无界扫描。"""
    out: list[dict] = []
    # LEG_SKIP_DIRS 必须与 ingest.SKIP_DIRS 同集（tests/test_leg_parity.py 机械对账）——
    # 两腿对同一棵树给一致的覆盖，任何一边多跳一个目录都会造成「向量腿能中、关键词腿无命中」的静默不一致
    for path in sorted(kb_root.rglob("*.md")):
        if any(part in LEG_SKIP_DIRS for part in path.parts):
            continue
        if len(out) >= 2000:
            break
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        rel = str(path.relative_to(kb_root)).replace("\\", "/")
        for i, line in enumerate(text.splitlines(), start=1):
            if line.startswith("#"):
                title = line.lstrip("#").strip()
                if title:
                    out.append({"relpath": rel, "title": title, "line": i})
    return out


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
    parser.add_argument("--query", "-q", default=None)
    parser.add_argument("--kb", default=None)
    parser.add_argument("--top", type=int, default=5)
    parser.add_argument("--with-docmap", action="store_true", default=False)
    parser.add_argument("--full", action="store_true", default=False)
    parser.add_argument("--nav", action="store_true", default=False)  # 标题级语义导航（docmap --semantic 替代）
    parser.add_argument("--domain", default=None)  # 内容领域过滤：单值或逗号分隔多值（受控枚举）
    parser.add_argument("--serve", action="store_true", default=False)  # 常驻模式（kb-mcp 用）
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
        except ImportError as e:
            fail("MISSING_DEPS", f"缺依赖: {e} —— pip install chromadb fastembed")
        serve(kb_root, model_name)
        return

    if not args.query:
        fail("INVALID_INPUT", "缺 --query（或用 --serve 进常驻模式）")

    try:
        import chromadb  # noqa: F401
    except ImportError as e:
        fail("MISSING_DEPS", f"缺依赖: {e} —— pip install chromadb fastembed")

    collection, titles_col, embedder = open_index(kb_root, model_name)
    domains = parse_domains(args.domain)
    if args.nav:  # 标题级语义导航：不返回块级命中
        data: dict = {"model": model_name, "titles": title_hits(titles_col, embedder, args.query, args.top, domains)}
        sys.stdout.write(json.dumps({"ok": True, "data": data}) + "\n")
        return 0
    hits = query_once(collection, embedder, args.query, args.top, domains)
    data: dict = {"model": model_name, "hits": hits}
    data["titles"] = title_hits(titles_col, embedder, args.query, args.top, domains)
    if args.with_docmap:
        data["docmap"] = docmap_hits(kb_root, args.query)
    if args.full and hits:
        top_path = kb_root / hits[0]["path"]
        try:
            data["full"] = {"path": hits[0]["path"], "content": top_path.read_text(encoding="utf-8", errors="replace")}
        except OSError as e:
            data["full"] = {"error": str(e)}
    log(f"查询完成: 向量命中 {len(hits)}" + (f"（domain={'/'.join(domains)}）" if domains else ""))
    reply({"ok": bool(hits), "data": data}, 0 if hits else 1)


if __name__ == "__main__":
    main()
