#!/usr/bin/env python3
"""kb-rag 分块纯函数库：markdown 标题切分 / 递归切分 / 时间窗切分 / manifest 计划 /
domain 字段解析（ingest 与 search 共用）。

被 ingest.py、search.py 与 tests/ 共用；只依赖标准库，无副作用。
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field

CHUNK_SIZE = 500      # 目标块长（字符，CJK 场景近似 token）
CHUNK_MAX = 700       # 硬上限
CHUNK_OVERLAP = 60    # 相邻块重叠
CHUNKER_VER = "2"     # 分块逻辑版本：升级时 +1，让 manifest 失效触发全量重嵌
DOMAIN_DEFAULT = "通用"  # domain 缺省值（受控枚举全表见 kb-distill references/collection-entry-contract.md）
TIME_RE = re.compile(r"[\[【](\d{1,2}:\d{2}(?::\d{2})?)[\]】]")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
FRONTMATTER_RE = re.compile(r"\A---\s*\n[\s\S]*?\n---\s*\n?")


@dataclass
class Chunk:
    text: str
    heading_path: str = ""      # 所属标题路径（article 用）
    t_start: str = ""           # 时间窗起点（transcript 用）
    t_end: str = ""
    index: int = 0


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def strip_frontmatter(text: str) -> str:
    """剥 YAML frontmatter（元数据已由 ingest 提取进 chunk metadata，不进语料——否则污染嵌入）。"""
    return FRONTMATTER_RE.sub("", text, count=1) if text.startswith("---") else text


def split_markdown_sections(text: str) -> list[tuple[str, str]]:
    """按 markdown 标题切 (heading_path, section_text)；标题前的 preamble 归 ''。"""
    sections: list[tuple[str, str]] = []
    stack: list[str] = []       # 各级标题文本
    current: list[str] = []
    for line in text.splitlines():
        m = HEADING_RE.match(line)
        if m:
            if current:
                sections.append((" > ".join(stack), "\n".join(current).strip()))
                current = []
            level = len(m.group(1))
            stack = stack[: level - 1]
            stack.append(m.group(2).strip())
            current = [line]
        else:
            current.append(line)
    if current:
        sections.append((" > ".join(stack), "\n".join(current).strip()))
    return [(h, s) for h, s in sections if s]


def recursive_split(text: str, size: int = CHUNK_SIZE, max_len: int = CHUNK_MAX, overlap: int = CHUNK_OVERLAP) -> list[str]:
    """段落优先、句子兜底、字符硬切的递归分块，块间带 overlap。

    超长单段递归落到句子级；无标点超长文本按字符硬切（保证终止与上限）。
    """
    if len(text) <= max_len:
        return [text] if text.strip() else []
    paras = [p for p in re.split(r"\n\s*\n", text) if p.strip()]
    if len(paras) > 1:
        chunks: list[str] = []
        buf = ""
        for p in paras:
            piece = f"{buf}\n\n{p}".strip() if buf else p
            if len(piece) > max_len and buf:
                chunks.append(buf)
                buf = p
            else:
                buf = piece
        if buf:
            chunks.append(buf)
        result: list[str] = []
        for c in chunks:  # 超长单段（无空行分段）递归落到句子级
            result.extend(recursive_split(c, size, max_len, overlap))
        return [c for c in result if c.strip()]
    # 句子级
    sents = [s for s in re.split(r"(?<=[。！？!?\n])", text) if s.strip()]
    chunks, buf = [], ""
    for s in sents:
        if len(buf) + len(s) > size and buf:
            chunks.append(buf)
            buf = buf[-overlap:] + s if overlap else s
        else:
            buf += s
    if buf.strip():
        chunks.append(buf)
    final: list[str] = []
    for c in chunks:  # 无标点超长 → 字符硬切兜底（终止保证）
        while len(c) > max_len:
            final.append(c[:size])
            c = c[size - overlap:]
        if c.strip():
            final.append(c)
    return final


def chunk_article(text: str) -> list[Chunk]:
    """article：标题路径切 + 递归切；块首带标题路径行补上下文。"""
    out: list[Chunk] = []
    for heading_path, section in split_markdown_sections(text):
        for piece in recursive_split(section):
            prefix = f"[{heading_path}]\n" if heading_path else ""
            out.append(Chunk(text=prefix + piece, heading_path=heading_path))
    if not out:  # 无标题结构的纯文本
        out = [Chunk(text=p) for p in recursive_split(text)]
    for i, c in enumerate(out):
        c.index = i
    return out


def extract_times(line: str) -> list[str]:
    return TIME_RE.findall(line)


def chunk_transcript(text: str, size: int = CHUNK_SIZE, max_len: int = CHUNK_MAX) -> list[Chunk]:
    """transcript/study-note：按时间窗或段落聚簇 ~size 字；chunk 带首尾时间戳。"""
    lines = text.splitlines()
    groups: list[list[str]] = []
    buf: list[str] = []
    for line in lines:
        buf.append(line)
        if sum(len(l) for l in buf) >= size:
            groups.append(buf)
            buf = buf[-2:]  # 少量重叠保上下文
    if buf:
        groups.append(buf)

    out: list[Chunk] = []
    for g in groups:
        body = "\n".join(g).strip()
        if not body:
            continue
        if len(body) > max_len:  # 无换行长文本兜底
            parts = recursive_split(body, size=size, max_len=max_len)
        else:
            parts = [body]
        for part in parts:
            times = extract_times(part)
            out.append(Chunk(text=part, t_start=times[0] if times else "", t_end=times[-1] if times else ""))
    for i, c in enumerate(out):
        c.index = i
    return out


def chunk_for(doc_type: str, text: str) -> list[Chunk]:
    return chunk_transcript(text) if doc_type in ("transcript", "study-note") else chunk_article(text)


def chunk_ids(relpath: str, chunks: list[Chunk]) -> list[str]:
    return [f"{relpath}::{c.index}" for c in chunks]


@dataclass
class IngestPlan:
    upserts: list[str] = field(default_factory=list)   # relpath，内容有变需重嵌
    skips: list[str] = field(default_factory=list)     # sha+模型未变
    deletes: list[str] = field(default_factory=list)   # 树里已消失


def plan_manifest(tree: dict[str, str], manifest: dict, model: str, chunker: str = CHUNKER_VER) -> IngestPlan:
    """tree = {relpath: content_sha}；manifest = 旧清单 {relpath: {sha, model, chunker, chunk_ids}}。

    skip 条件 = 内容 sha + 模型 + 分块逻辑版本三者都未变。
    """
    plan = IngestPlan()
    for relpath, sha in tree.items():
        old = manifest.get(relpath)
        if old and old.get("sha") == sha and old.get("model") == model and old.get("chunker") == chunker:
            plan.skips.append(relpath)
        else:
            plan.upserts.append(relpath)
    for relpath in manifest:
        if relpath not in tree:
            plan.deletes.append(relpath)
    return plan


def parse_domains(raw: str | None) -> list[str]:
    """--domain 参数 → 领域值列表：支持单值与逗号分隔多值（半角/全角逗号都算分隔符）。

    空/None → []（不过滤，与改动前行为一致）。
    """
    if not raw:
        return []
    return [d.strip() for d in re.split(r"[,，]", raw) if d.strip()]
