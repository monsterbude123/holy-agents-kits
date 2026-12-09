#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   # "httpx>=0.27.0",  # uv 运行时按需取消注释；纯 python 运行时保持注释（零依赖）
# ]
# ///
"""session-memory-backfill 运行脚本。

子命令：
  inventory  盘点记忆库现状与已被运行时捕获的会话
  write      校验候选条目并输出待写入清单（落盘由 memories_add_ad_hoc_note 工具完成）
  verify     回读校验：确认条目能否在 MEMORY.md 中检索到

I/O 契约：stdout 只输出一行 JSON；日志走 stderr；成功退出 0、失败退出 1。
stdout 强制 UTF-8（Windows cp1252/gbk 控制台直跑不崩）。
只依赖 Python 标准库。记忆库路径从环境变量 MINIMAX_HOME 推导，默认 %USERPROFILE%\\.minimax。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
SKILL_DIR = SCRIPT_DIR.parent
MEMORY_DB_REL = Path("v2") / "sqlite" / "runtime-state.sqlite"
SCOPES_REL = Path("memories") / "scopes" / "global"

# 隐私红线：这些模式命中的候选条目拒绝写入
SECRET_PATTERNS = [
    (re.compile(r"(?i)\b(?:api[_-]?key|secret|password|passwd|token)\s*[:=]\s*\S{8,}"), "疑似硬编码凭据"),
    (re.compile(r"\bsk-[A-Za-z0-9]{16,}\b"), "疑似 OpenAI 风格密钥"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{16,}\b"), "疑似 GitHub token"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"), "私钥内容"),
    (re.compile(r"(?i)\b(?:验证码|校验码|动态码)\s*[:：]?\s*\d{4,8}\b"), "验证码"),
]


def reply(payload: dict, exit_code: int = 0) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.exit(exit_code)


def log(*args: object) -> None:
    print("[session-memory-backfill]", *args, file=sys.stderr)


def minimax_home() -> Path:
    env = os.environ.get("MINIMAX_HOME")
    if env:
        return Path(env).expanduser()
    return Path.home() / ".minimax"


def scopes_dir() -> Path:
    return minimax_home() / SCOPES_REL


def open_db() -> sqlite3.Connection:
    db = minimax_home() / MEMORY_DB_REL
    if not db.exists():
        reply({"ok": False, "error": "找不到运行时数据库：%s" % db}, 1)
    # 只读打开：绝不写运行时自己的库
    uri = "file:%s?mode=ro" % db.as_posix()
    return sqlite3.connect(uri, uri=True)


def cmd_inventory(args: argparse.Namespace) -> None:
    home = minimax_home()
    scopes = scopes_dir()
    conn = open_db()
    cur = conn.cursor()

    cur.execute(
        "SELECT session_id, agent_name, project_name, captured_at_ms, "
        "exclusion_reason, length(content) FROM local_runtime_v2_memory_session_states"
    )
    states = cur.fetchall()

    captured_sessions = []
    ad_hoc = []
    for sid, agent, project, captured_at, exclusion, length in states:
        row = {
            "session_id": sid,
            "agent": agent,
            "project": project,
            "captured_at_ms": captured_at,
            "exclusion_reason": exclusion,
            "content_bytes": length,
        }
        if sid.startswith("note-"):
            ad_hoc.append(row)
        else:
            captured_sessions.append(row)

    cur.execute(
        "SELECT session_id, agent_name, title, project_workspace_dir, archived, updated_at_ms "
        "FROM local_runtime_sessions WHERE agent_name = ? ORDER BY updated_at_ms DESC",
        (args.agent,),
    )
    all_sessions = [
        {
            "session_id": r[0],
            "title": r[2],
            "workspace": r[3],
            "archived": bool(r[4]),
            "updated_at_ms": r[5],
        }
        for r in cur.fetchall()
    ]
    conn.close()

    captured_ids = {r["session_id"] for r in captured_sessions}
    uncaptured = [s for s in all_sessions if s["session_id"] not in captured_ids]

    index = scopes / "MEMORY.md"
    summary = scopes / "memory_summary.md"
    reply(
        {
            "ok": True,
            "data": {
                "memory_home": str(home),
                "scopes_dir": str(scopes),
                "index_exists": index.exists(),
                "index_bytes": index.stat().st_size if index.exists() else 0,
                "summary_exists": summary.exists(),
                "summary_bytes": summary.stat().st_size if summary.exists() else 0,
                "captured_count": len(captured_sessions),
                "ad_hoc_count": len(ad_hoc),
                "session_total": len(all_sessions),
                "uncaptured_count": len(uncaptured),
                "uncaptured": uncaptured[: args.limit],
                "captured": captured_sessions,
                "ad_hoc": ad_hoc,
            },
        },
        0,
    )


def load_entries(path: Path) -> list[dict]:
    if not path.exists():
        reply({"ok": False, "error": "候选文件不存在：%s" % path}, 1)
    entries: list[dict] = []
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("//"):
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as exc:
            reply({"ok": False, "error": "第 %d 行不是合法 JSON：%s" % (lineno, exc)}, 1)
        if not isinstance(obj, dict) or not obj.get("text"):
            reply({"ok": False, "error": "第 %d 行缺少 text 字段" % lineno}, 1)
        entries.append(obj)
    if not entries:
        reply({"ok": False, "error": "候选文件里没有任何条目"}, 1)
    return entries


def screen(entries: list[dict]) -> tuple[list[dict], list[dict]]:
    """准入与隐私筛查：返回 (通过, 拒绝)。拒绝项带 reason。"""
    passed, rejected = [], []
    seen_texts = set()
    for entry in entries:
        text = str(entry.get("text", ""))
        reasons: list[str] = []
        for pattern, label in SECRET_PATTERNS:
            if pattern.search(text):
                reasons.append("隐私红线：%s" % label)
        if not str(entry.get("evidence", "")).strip():
            reasons.append("缺 evidence：没有可定位的证据")
        if not str(entry.get("scope", "")).strip():
            reasons.append("缺 scope：没有落点")
        normalized = re.sub(r"\s+", "", text)
        if normalized in seen_texts:
            reasons.append("本批内重复条目")
        seen_texts.add(normalized)
        if reasons:
            rejected.append({"text": text[:80], "reasons": reasons})
        else:
            passed.append(entry)
    return passed, rejected


def cmd_write(args: argparse.Namespace) -> None:
    entries = load_entries(Path(args.file))
    passed, rejected = screen(entries)
    if rejected and not args.partial:
        reply(
            {
                "ok": False,
                "error": "有 %d 条候选未通过准入/隐私筛查，未输出待写入清单。"
                "修正后重试，或用 --partial 只输出通过的条目（被拒条目仍会被丢弃）。" % len(rejected),
                "rejected": rejected,
            },
            1,
        )

    # 只输出「待写入」清单，不自己写文件。
    # 原因：直接往 memories/ 写文件不会登记进运行时数据库，
    # 归并任务认不出它，条目永远进不了 MEMORY.md（实测）。
    # 真正落盘必须走 memories_add_ad_hoc_note 工具（由运行时登记 + 落盘）。
    pending = []
    for entry in passed:
        pending.append(
            {
                "text": entry["text"],
                "evidence": entry.get("evidence", ""),
                "scope": entry.get("scope", ""),
                "type": entry.get("type", ""),
            }
        )

    reply(
        {
            "ok": True,
            "data": {
                "pending": pending,
                "pending_count": len(pending),
                "rejected_count": len(rejected),
                "rejected": rejected,
                "next_step": "对 pending 里每条调用 memories_add_ad_hoc_note 工具落盘；不要直接写 memories 目录，"
                "那样不会被运行时登记，条目进不了 MEMORY.md。写完用 verify --note-id 校验归并情况。",
            },
        },
        0,
    )


def cmd_verify(args: argparse.Namespace) -> None:
    index = scopes_dir() / "MEMORY.md"
    if not index.exists():
        reply({"ok": False, "error": "记忆索引不存在：%s" % index}, 1)
    text = index.read_text(encoding="utf-8", errors="replace")

    if args.note_id:
        # 按 note id 查：归并会改写条目正文，只靠原文取词会假阴性；
        # 但「来源: note-<id>」这行保留完整 id，按 id 查才稳。
        hits = [i + 1 for i, line in enumerate(text.splitlines()) if args.note_id in line]
        reply(
            {
                "ok": True,
                "data": {
                    "note_id": args.note_id,
                    "hit_count": len(hits),
                    "hit_lines": hits[:50],
                    "found": bool(hits),
                    "note": "按 note id 查的是 MEMORY.md 的归并结果；冷却期内可能 0 命中（未归并），"
                    "此时用 memories_search 确认写入是否成功。",
                },
            },
            0,
        )
    elif args.keyword:
        hits = [i + 1 for i, line in enumerate(text.splitlines()) if args.keyword in line]
        reply(
            {
                "ok": True,
                "data": {
                    "keyword": args.keyword,
                    "hit_count": len(hits),
                    "hit_lines": hits[:50],
                    "found": bool(hits),
                    "note": "归并会改写条目正文，按原文取词可能假阴性；"
                    "确认单条是否已归并请改用 --note-id。",
                },
            },
            0,
        )
    else:
        lines = text.splitlines()
        sections = [ln for ln in lines if ln.startswith("## ")]
        reply(
            {
                "ok": True,
                "data": {
                    "index_bytes": len(text.encode("utf-8")),
                    "line_count": len(lines),
                    "section_count": len(sections),
                    "sections": sections,
                },
            },
            0,
        )


def main() -> None:
    # Windows 控制台编码兑底：cp1252/gbk 下打印中文即崩（issue #116，实测复现）。
    # stdout 契约是单行 JSON，消费方按字节读，强制 UTF-8；errors=replace 保错误回显也不崩。
    for _stream in (sys.stdout, sys.stderr):
        if _stream is not None and hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="session-memory-backfill 运行脚本")
    sub = parser.add_subparsers(dest="command", required=True)

    p_inv = sub.add_parser("inventory", help="盘点记忆库与已捕获会话")
    p_inv.add_argument("--agent", default="mavis", help="按 Agent 名过滤会话，默认 mavis")
    p_inv.add_argument("--limit", type=int, default=20, help="最多列出多少个未捕获会话，默认 20")
    p_inv.set_defaults(func=cmd_inventory)

    p_write = sub.add_parser("write", help="筛查候选条目并输出待写入清单（落盘由 memories_add_ad_hoc_note 完成）")
    p_write.add_argument("--file", required=True, help="候选条目 JSONL 文件路径")
    p_write.add_argument(
        "--partial",
        action="store_true",
        help="有被拒条目时仍输出通过的条目（被拒条目仍被丢弃，不会写入）",
    )
    p_write.set_defaults(func=cmd_write)

    p_ver = sub.add_parser("verify", help="回读校验记忆索引")
    p_ver.add_argument("--keyword", help="按关键词检索 MEMORY.md；不给则输出索引结构")
    p_ver.add_argument("--note-id", help="按 note id 检索（推荐：归并会改写正文，按 id 查才稳）")
    p_ver.set_defaults(func=cmd_verify)

    args = parser.parse_args()
    try:
        args.func(args)
    except Exception as exc:
        reply({"ok": False, "error": str(exc)}, 1)


if __name__ == "__main__":
    main()
