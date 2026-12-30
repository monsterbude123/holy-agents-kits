#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "mcp>=1.2,<2",  # 官方 MCP Python SDK（自带 FastMCP）；2.x 改名 MCPServer 且 API 不兼容，钉 <2
# ]
# ///
# reuse-check: skills/kb-rag/scripts/search.py
# batch-cap: none
# batch-cap-reason: kb_stats 是按 MCP 请求触发的单 KB 根只读统计（非批处理作业）
# max-threads: 1
# checkpoint: none
"""kb-mcp — 知识库 MCP 服务器（stdio 薄壳）：把 kb-rag 的检索面暴露成 3 个工具。

  kb_search(query, top?, with_docmap?, domain?)  语义检索（带 provenance；domain 单值或逗号分隔多值）
  kb_fetch(path)                        取 KB 条目全文
  kb_stats()                            语料概览（文件/chunk/来源统计）

薄壳零状态：索引与检索逻辑全在兄弟技能 kb-rag，本服务器只做子进程转发
（检索跑在系统 Python 上的 kb-rag 脚本里；本进程只依赖 mcp SDK）。

宿主注册（claude_desktop_config.json / 各宿主 MCP 配置同形）:
  { "command": "uv", "args": ["run", "<技能目录>/scripts/kb_mcp.py"],
    "env": { "KB_DISTILL_DIR": "<KB根>" } }
配置走三级 .env 链（系统环境变量 > 项目根 .agents/.env > 本技能 .env）；
同仓库开发副本默认能自动找到 kb-rag；装到别处时用 KB_RAG_SCRIPTS 指到 kb-rag 的 scripts 目录。
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
from pathlib import Path

from mcp.server.fastmcp import FastMCP

SCRIPT_DIR = Path(__file__).resolve().parent
SKILL_DIR = SCRIPT_DIR.parent
VERSION = "0.1.0"
ENV_LINE_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")
FETCH_MAX = 1_000_000  # kb_fetch 单文件读取上限（字节）——语料是小 md，防异常大文件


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
    """按需加载 .env（只在 STDIO 入口 main() 调用——导入本模块不得写 os.environ，issue #194）。

    优先级：系统环境变量 > <项目根>/.agents/.env（从 CWD 向上找，找不到不报错） > <技能目录>/.env
    """
    _dir = Path.cwd().resolve()
    while True:
        load_env_file(_dir / ".agents" / ".env")
        if _dir.parent == _dir:
            break
        _dir = _dir.parent
    load_env_file(SKILL_DIR / ".env")


def kb_root() -> Path:
    v = os.environ.get("KB_DISTILL_DIR", "")
    if not v:
        raise RuntimeError("缺 KB 根：宿主 MCP 配置的 env 里加 KB_DISTILL_DIR=<KB根>（或设系统环境变量）")
    p = Path(v)
    if not p.exists():
        raise RuntimeError(f"KB 根不存在: {p}")
    return p


def rag_scripts() -> Path:
    v = os.environ.get("KB_RAG_SCRIPTS", "")
    p = Path(v) if v else SKILL_DIR.parent / "kb-rag" / "scripts"
    if not (p / "search.py").exists():
        raise RuntimeError(f"kb-rag 脚本未找到: {p}（用 KB_RAG_SCRIPTS 指到 kb-rag 的 scripts 目录）")
    return p


def flow_cli() -> Path:
    """kb-flow 门面（运营命令 status/list/show 在那里；同仓同级自动探测）。"""
    v = os.environ.get("KB_FLOW_SCRIPTS", "")
    p = Path(v) if v else SKILL_DIR.parent / "kb-flow" / "scripts"
    if not (p / "kb.mjs").exists():
        raise RuntimeError(f"kb-flow 门面未找到: {p}（用 KB_FLOW_SCRIPTS 指到 kb-flow 的 scripts 目录）")
    return p


def run_flow(args: list[str]) -> str:
    """转发 kb-flow 门面（node 子进程；config/status/list 等运营命令住那里）。"""
    r = subprocess.run(["node", str(flow_cli() / "kb.mjs"), *args],
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
    return r.stdout or r.stderr


def run_rag(script: str, args: list[str]) -> dict:
    """在系统 Python 上跑 kb-rag 脚本（chromadb/torch 在宿主环境，不在本进程）。"""
    r = subprocess.run(
        [os.environ.get("KB_PYTHON", "python"), str(rag_scripts() / script), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300,
    )
    line = next((l for l in reversed(r.stdout.splitlines()) if l.strip().startswith("{")), None)
    if not line:
        raise RuntimeError(f"kb-rag {script} 无 JSON 输出（exit={r.returncode}）: {(r.stderr or '')[-300:]}")
    parsed = json.loads(line)
    if not parsed.get("ok"):
        raise RuntimeError(str(parsed.get("error", "未知错误")))
    return parsed["data"]


class RagResident:
    """kb-rag search.py --serve 的常驻会话：模型只加载一次，后续查询毫秒级。"""

    def __init__(self) -> None:
        self.proc: subprocess.Popen | None = None

    def _ensure(self, kb_root: Path) -> subprocess.Popen:
        if self.proc and self.proc.poll() is None:
            return self.proc
        cmd = [os.environ.get("KB_PYTHON", "python"), str(rag_scripts() / "search.py"), "--serve", "--kb", str(kb_root)]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace")
        return self.proc

    def query(self, kb_root: Path, query: str, top: int, domains: list[str] | None = None) -> list:
        proc = self._ensure(kb_root)
        payload = {"query": query, "top": top}
        if domains:  # 只在真要过滤时才带字段（默认线格式与加 domain 前一致）
            payload["domain"] = ",".join(domains)
        proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        proc.stdin.flush()
        timer = threading.Timer(180, proc.kill)
        timer.start()
        try:
            line = proc.stdout.readline()
        finally:
            timer.cancel()
        if not line:
            self.proc = None  # 进程已死（模型加载失败等），下次调用重启
            raise RuntimeError("kb-rag serve 进程无响应（已重启标记，重试一次仍失败就查 kb-rag 手动排错）")
        data = json.loads(line)
        if not data.get("ok"):
            raise RuntimeError(str(data.get("error", "检索失败")))
        return data["hits"]


_RESIDENT = RagResident()
mcp = FastMCP("kb-mcp")


@mcp.tool()
def kb_search(query: str, top: int = 5, with_docmap: bool = False, domain: str = "") -> str:
    """知识库语义检索。返回带 provenance 的命中列表（路径/doc_type/标题/来源URL/时间戳/引句/score）。

    domain 可选：内容领域过滤，单值或逗号分隔多值（如 "编码" / "编码,调研"）；
    取值来自 KB 条目 frontmatter 的 domain 字段（受控枚举，见 kb-distill 契约文档）。
    """
    domains = [d.strip() for d in domain.split(",") if d.strip()]
    data = {"hits": _RESIDENT.query(kb_root(), query, max(1, min(top, 20)), domains)}
    if with_docmap:  # 关键词腿走 CLI 慢路径（无模型加载，通常够快）
        args = ["-q", query, "--kb", str(kb_root()), "--top", "5", "--with-docmap"]
        if domains:
            args += ["--domain", ",".join(domains)]
        data["docmap"] = run_rag("search.py", args).get("docmap")
    return json.dumps({"ok": True, "data": data}, ensure_ascii=False)


@mcp.tool()
def kb_fetch(path: str) -> str:
    """取 KB 条目全文（相对 KB 根的路径；防路径逃逸；上限 1MB）。"""
    root = kb_root().resolve()
    target = (root / path).resolve()
    try:
        target.relative_to(root)   # 真包含校验：兄弟目录与根共享字符串前缀（根 <KB根>、兄弟 <KB根>2）也算逃逸
    except ValueError:
        raise RuntimeError(f"路径逃逸拒绝: {path}")
    if not target.exists():
        raise RuntimeError(f"条目不存在: {path}")
    data = target.read_bytes()[:FETCH_MAX]
    return json.dumps({"ok": True, "data": {"path": path, "truncated": target.stat().st_size > FETCH_MAX,
                                            "content": data.decode("utf-8", errors="replace")}}, ensure_ascii=False)


@mcp.tool()
def kb_stats() -> str:
    """语料概览：KB 根、模型、文件/chunk 统计、来源与 doc_type 分布。"""
    root = kb_root()
    manifest_path = root / ".kb" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig")) if manifest_path.exists() else {}
    by_type: dict[str, int] = {}
    sources: set[str] = set()
    chunks = 0
    for rel, m in manifest.items():
        by_type[m.get("doc_type", "?")] = by_type.get(m.get("doc_type", "?"), 0) + 1
        sources.add(str(m.get("doc_type", "?")).split("/")[0])
        chunks += len(m.get("chunk_ids", []))
    md_files = sum(1 for p in root.rglob("*.md") if not any(part in {".kb", ".docmap", ".git"} for part in p.parts))
    model = next(iter({m.get("model") for m in manifest.values()}), None)
    return json.dumps({"ok": True, "data": {"kb_root": str(root), "model": model, "md_files": md_files,
                                            "indexed_files": len(manifest), "chunks": chunks,
                                            "by_doc_type": by_type, "server": f"kb-mcp/{VERSION}"}}, ensure_ascii=False)


@mcp.tool()
def kb_list(source: str = "", doc_type: str = "", limit: int = 50) -> str:
    """浏览语料清单：可按来源/doc_type 过滤，带索引状态标注（✓ 已索引 / ⚠ 未索引）。"""
    args = ["list", "--limit", str(max(1, min(limit, 200))), "--json"]
    if source:
        args += ["--source", source]
    if doc_type:
        args += ["--type", doc_type]
    return run_flow(args)


@mcp.tool()
def kb_status() -> str:
    """知识库运营状态全景：语料量/索引量/模型/新鲜度（语料更新未索引会标 ⚠）/docmap。"""
    return run_flow(["status", "--json"])


@mcp.tool()
def kb_show(path: str) -> str:
    """取知识条目全文（相对 KB 根的 <来源>/<条目>/ 或 .md 路径）。"""
    return run_flow(["show", "--json", path])


def main() -> None:
    _load_env()
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
