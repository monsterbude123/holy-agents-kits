#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "trafilatura>=1.8,<2",  # <1.8 是 GPLv3，必须带下限（详见 references/related-tools.md）
# ]
# ///
"""采集条目 → KB markdown 语料蒸馏（web-harvest 条目 → article.md + assets/）。

用法:
  uv run distill.py "<采集条目目录或采集根>" --out "<KB根>" [--limit 200]

参数为单条目目录（含 metadata.json）或采集根（自动识别，扫 <根>/<来源>/<条目> 两层，有界）。
I/O 契约：stdout 一行 JSON（ok 信封）；日志/警告走 stderr；成功退出 0、失败退出 1。
完整规范：holy-agents-kits skills/skill-creator-v2/references/structure.md §5。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
VERSION = "0.3.0"  # 0.2.0: 补图集节（trafilatura 对图片流文章丢图）+ 幂等锚加蒸馏版本
QUALITY_FLOOR = 0.3  # 正文长度比低于此值记 warning（不拦截，见 SKILL.md 判断依据）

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


def fail(code: str, msg: str) -> None:
    reply({"ok": False, "error": f"{code}: {msg}"}, 1)


def log(*args: object) -> None:
    print("[kb-distill]", *args, file=sys.stderr)


# —— 纯函数（tests/test_distill.py 直接测这部分；trafilatura 惰性导入保证无依赖可测） ——

def yaml_scalar(value: object) -> str:
    # JSON 字符串/数字/布尔/null 都是合法 YAML 标量，转义交给 json
    return json.dumps(value, ensure_ascii=False)


def build_frontmatter(fields: dict) -> str:
    lines = ["---"]
    for key, value in fields.items():
        if isinstance(value, dict):
            lines.append(f"{key}:")
            for k2, v2 in value.items():
                lines.append(f"  {k2}: {yaml_scalar(v2)}")
        elif isinstance(value, list):
            if value:
                lines.append(f"{key}:")
                for item in value:
                    lines.append(f"  - {yaml_scalar(item)}")
            else:
                lines.append(f"{key}: []")
        else:
            lines.append(f"{key}: {yaml_scalar(value)}")
    lines.append("---")
    return "\n".join(lines)


def strip_blocks(html: str) -> str:
    return re.sub(r"<(script|style)\b[^>]*>[\s\S]*?</\1>", "", html, flags=re.I)


def strip_tags(html: str) -> str:
    return re.sub(r"<[^>]+>", "", html)


def visible_text_len(html: str) -> int:
    return len(strip_tags(strip_blocks(html)).strip())


def quality_ratio(md_text: str, html: str) -> float:
    total = visible_text_len(html)
    if total <= 0:
        return 0.0
    return round(len(md_text.strip()) / total, 3)


def asset_url_map(meta: dict) -> dict:
    # files[].source（资产绝对 URL，web-harvest 已带）→ files[].file（KB 条目内相对路径）
    return {
        f["source"]: f["file"]
        for f in meta.get("files", [])
        if isinstance(f, dict) and f.get("role") == "asset" and f.get("source") and f.get("file")
    }


def rewrite_images(md: str, url_map: dict) -> str:
    for url, rel in url_map.items():
        for form in {url, url.replace("&", "&amp;")}:
            if form != rel:
                md = md.replace(form, rel)
    return md


def read_anchors(article_path: Path) -> tuple[str | None, str | None]:
    """读 frontmatter 的 (archive_sha, kb-distill 版本)；幂等锚 = 内容 sha + 蒸馏逻辑版本。"""
    try:
        head = article_path.read_text(encoding="utf-8", errors="replace")[:800]
    except OSError:
        return None, None
    sha = re.search(r"^archive_sha:\s*\"?([0-9a-f]{64})\"?\s*$", head, flags=re.M)
    ver = re.search(r"^extracted_by:\s*\"kb-distill/([\d.]+)[^']*\"?\s*$", head, flags=re.M)
    return (sha.group(1) if sha else None), (ver.group(1) if ver else None)


def append_gallery(md: str, meta: dict) -> str:
    """trafilatura 对图片流文章常整篇丢图：sidecar 里有、正文没引用的资产统一补成「图集」节。"""
    referenced = set(re.findall(r"!\[[^\]]*\]\(([^)\s]+)\)", md))
    missing = [
        f["file"]
        for f in meta.get("files", [])
        if isinstance(f, dict) and f.get("role") == "asset" and f.get("file") and f["file"] not in referenced
    ]
    if not missing:
        return md
    gallery = "\n".join(f"![]({f})" for f in missing)
    # 标题下写一句摘要（视图/索引会取它当叶节点摘要，空摘要会被 warn）
    summary = f"本文共 {len(missing)} 张配图（原文以图为主，正文抽取比例低时以此节为准）。"
    return md.rstrip() + f"\n\n## 图集\n\n{summary}\n\n{gallery}\n"


def kb_entry_dir(kb_root: Path, entry: Path, collection_root: Path | None) -> Path:
    # KB 树镜像采集树：<来源>/<条目>；单条目模式取其父目录名当来源
    if collection_root is not None:
        rel = entry.relative_to(collection_root)
        return kb_root.joinpath(*rel.parts)
    return kb_root / entry.parent.name / entry.name


def decide_status(article_path: Path, archive_sha: str) -> str:
    # 幂等判据：article.md 在 且 archive_sha 一致 且 蒸馏版本一致 → skipped；否则 new/updated
    if not article_path.exists():
        return "new"
    sha, distill_ver = read_anchors(article_path)
    if archive_sha and sha == archive_sha and distill_ver == VERSION:
        return "skipped"
    return "updated"


# —— 提取（惰性导入 trafilatura，纯函数测试不依赖它） ——

def extract_markdown(html: str) -> str | None:
    import trafilatura

    return trafilatura.extract(
        html,
        output_format="markdown",
        include_links=True,
        include_images=True,
        include_tables=True,
        favor_recall=True,  # 语料场景宁可多带尾部杂物，不可丢正文
    )


def trafilatura_version() -> str:
    try:
        import trafilatura

        return str(getattr(trafilatura, "__version__", "?"))
    except Exception:
        return "?"


# —— 流程 ——

def distill_entry(entry: Path, kb_root: Path, collection_root: Path | None) -> dict:
    rel_id = str(entry.relative_to(collection_root)) if collection_root else f"{entry.parent.name}/{entry.name}"
    try:
        meta = json.loads((entry / "metadata.json").read_text(encoding="utf-8-sig"))
        html = (entry / "raw.html").read_text(encoding="utf-8", errors="replace")
    except (OSError, json.JSONDecodeError) as e:
        return {"entry": rel_id, "status": "failed", "error": f"SIDECAR_READ: {e}"}

    sha = meta.get("raw_html_sha256") or ""
    art = kb_entry_dir(kb_root, entry, collection_root) / "article.md"
    status = decide_status(art, sha)
    if status == "skipped":
        return {"entry": rel_id, "status": "skipped"}

    md = extract_markdown(html)
    if not md or len(md.strip()) < 50:
        return {"entry": rel_id, "status": "failed", "error": "EMPTY_EXTRACT: trafilatura 未抽出正文（疑似验证页/特殊排版，去查采集侧）"}

    ratio = quality_ratio(md, html)
    warnings = []
    if ratio < QUALITY_FLOOR:
        warnings.append(f"quality.ratio={ratio} < {QUALITY_FLOOR}，正文可能不全")

    md = rewrite_images(md, asset_url_map(meta))
    md = append_gallery(md, meta)
    frontmatter = build_frontmatter(
        {
            "schema": "kb-entry/1",
            "doc_type": "article",
            "source_type": meta.get("source_type"),
            "source_url": meta.get("url") or meta.get("final_url"),
            "site": meta.get("site"),
            "title": meta.get("title"),
            "author": meta.get("author"),
            "publish_time": meta.get("publish_time"),
            "captured_at": meta.get("captured_at"),
            "archive_sha": sha,
            "collection_entry": rel_id,
            "extracted_by": f"kb-distill/{VERSION} trafilatura/{trafilatura_version()}",
            "quality": {"ratio": ratio, "warnings": warnings},
        }
    )

    kentry = art.parent
    kentry.mkdir(parents=True, exist_ok=True)
    assets = entry / "assets"
    if assets.is_dir():
        shutil.copytree(assets, kentry / "assets", dirs_exist_ok=True)
    art.write_text(frontmatter + "\n\n" + md.strip() + "\n", encoding="utf-8")
    log("入库:", rel_id, f"(ratio={ratio})")
    return {"entry": rel_id, "status": status, "ratio": ratio, "warnings": warnings}


def collect_entries(target: Path, limit: int) -> tuple[list[Path], Path | None]:
    # 单条目（含 metadata.json）或采集根（扫 <根>/<来源>/<条目> 两层，上限 limit，禁无界扫描）
    if (target / "metadata.json").exists():
        return [target], None
    entries: list[Path] = []
    for source in sorted(target.iterdir()):
        if not source.is_dir() or source.name.startswith("."):
            continue
        for child in sorted(source.iterdir()):
            if child.is_dir() and (child / "metadata.json").exists():
                entries.append(child)
    if len(entries) > limit:
        log(f"条目数 {len(entries)} 超过上限 {limit}，本次只处理前 {limit} 个（--limit 可调）")
    return entries[:limit], target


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
    parser.add_argument("target")
    parser.add_argument("--out", default=None)
    parser.add_argument("--limit", type=int, default=200)
    try:
        args = parser.parse_args(argv)
    except SystemExit:
        fail("INVALID_INPUT", "参数不合法，跑 --help 看用法")

    kb_val = args.out or os.environ.get("KB_DISTILL_DIR")
    if not kb_val:
        fail("NO_KB_ROOT", "缺少 KB 根目录：--out <路径>，或在 .agents/.env 加一行 KB_DISTILL_DIR=<路径>（对照技能目录 .env.example）")
    kb_root = Path(kb_val)
    target = Path(args.target)
    if not target.exists():
        fail("INVALID_INPUT", f"目标不存在: {target}")

    entries, collection_root = collect_entries(target, args.limit)
    if not entries:
        fail("NO_ENTRIES", f"{target} 下没找到含 metadata.json 的采集条目")

    results = [distill_entry(e, kb_root, collection_root) for e in entries]
    counts: dict[str, int] = {"total": len(results), "new": 0, "updated": 0, "skipped": 0, "failed": 0, "warned": 0}
    for r in results:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
        if r.get("warnings"):
            counts["warned"] += 1
    log(f"完成: 新增 {counts['new']} / 更新 {counts['updated']} / 跳过 {counts['skipped']} / 失败 {counts['failed']}")
    all_failed = counts["failed"] == counts["total"]
    reply({"ok": not all_failed,
           "data": {"kb_root": str(kb_root), "counts": counts, "results": results}},
          1 if all_failed else 0)


if __name__ == "__main__":
    main()
