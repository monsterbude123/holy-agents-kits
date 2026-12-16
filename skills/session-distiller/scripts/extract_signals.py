#!/usr/bin/env python3
"""多会话信号提取器（SKILL.md「多会话语料复盘」配套，issue #114）。

**适用范围：仅 ZCode 宿主**（数据源 = ~/.zcode/cli/db/db.sqlite，见
references/corpus-locating.md §二/§三）。MiniMax Code 宿主（~/.minimax/v2/sessions/）
无 db.sqlite，本脚本不适用：手工扫 messages.jsonl，口径见 corpus-locating.md §五（#135）。

从 ZCode 会话真源 db.sqlite（**只读**）扫描错误信号事件：工具报错 / 用户复诉 / 回滚 /
道歉 / Python 异常。计数 = **去重事件数**（同会话内同文只计一次；跨会话各自计——
「同一错 ≥3 次」按独立日+独立根因，见 references/corpus-locating.md §四）。

I/O 契约：stdout 只输出一行 JSON 摘要；事件明细 JSONL 写 --out（给 --out 才写）；
日志走 stderr；成功退出 0、失败退出 1。stdout 强制 UTF-8（Windows cp1252/gbk 直跑不崩）。
--self-test：构造临时夹具库离线跑通全链并断言计数/去重/抽样（回归用例，不碰真库）。

证据只截头部（≤200 字符）供人工复核；噪声甄别五条检查单见 references/corpus-locating.md。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import sqlite3
from pathlib import Path

DEFAULT_DB = Path.home() / ".zcode" / "cli" / "db" / "db.sqlite"

# 信号词表（正面触发词；噪声甄别五条见 references/corpus-locating.md §四）
TAG_PATTERNS = [
    ("tool_error", None),  # 结构化信号：part.type=tool 且 state.status='error'，不走正则
    ("user_complaint", re.compile(r"还是|仍然|又不对|还是不对|还是失败|still (wrong|failing)|again", re.I)),
    ("rollback", re.compile(r"回滚|恢复原样|git checkout\b|\brevert\b", re.I)),
    ("apology", re.compile(r"抱歉|对不起|不好意思|我搞错了|我错了|\bsorry\b|apolog", re.I)),
    ("py_exception", re.compile(r"Traceback \(most recent|SyntaxError|AssertionError|TypeError|NameError|AttributeError|KeyError", re.I)),
]

SQL = """
SELECT s.id AS sid, s.directory AS dir, m.time_created AS ts,
       json_extract(m.data,'$.role') AS role,
       json_extract(p.data,'$.type') AS ptype,
       json_extract(p.data,'$.text') AS text,
       json_extract(p.data,'$.tool') AS tool,
       json_extract(p.data,'$.state.status') AS status,
       substr(json_extract(p.data,'$.state.output'),1,200) AS out_head,
       json_extract(p.data,'$.state.title') AS title
FROM part p
JOIN message m ON p.message_id = m.id
JOIN session s ON m.session_id = s.id
WHERE (:project IS NULL OR s.directory LIKE '%' || :project || '%')
  AND (:since_ms IS NULL OR m.time_created >= :since_ms)
  AND (:until_ms IS NULL OR m.time_created <= :until_ms)
ORDER BY m.time_created
"""


def reply(payload: dict, exit_code: int = 0) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.exit(exit_code)


def log(*args: object) -> None:
    print("[extract_signals]", *args, file=sys.stderr)


def date_to_ms(s: str | None, end_of_day: bool = False) -> int | None:
    """YYYY-MM-DD（本地时区）→ 毫秒 epoch；end_of_day=True 给当日 23:59:59.999
    （--until 含当日——审核清算 M1：先前算到零点导致截止日整日被排除）。"""
    if s is None:
        return None
    sec = time.mktime(time.strptime(s, "%Y-%m-%d"))
    if end_of_day:
        return (sec + 86399) * 1000 + 999
    return int(sec * 1000)


def classify(role: str | None, ptype: str | None, text: str | None,
             status: str | None, out_head: str | None = None) -> list[str]:
    """一行 part 的信号分型。返回命中的 tag 列表（可多个；去重前）。
    py 异常在**工具输出**里才最常见（text 侧多为注入文本）——工具行也跑 py_exception 词表
    （审核清算 M3：先前只扫 text，py_exception 大面积漏报）。"""
    tags: list[str] = []
    if ptype == "tool" and status == "error":
        tags.append("tool_error")
    if ptype == "tool":
        py_re = dict(TAG_PATTERNS).get("py_exception")
        if py_re is not None and out_head and py_re.search(out_head):
            tags.append("py_exception")
    if ptype != "text" or not text:
        return tags
    for name, pat in TAG_PATTERNS:
        if pat is not None and pat.search(text):
            tags.append(name)
    return tags


def scan(db_path: str, project: str | None, since_ms: int | None,
         until_ms: int | None) -> tuple[int, list[dict]]:
    """返回 (扫描的 part 行数, 去重后事件列表)。事件按 (会话, 规范化文本) 双键去重。"""
    uri = "file:%s?mode=ro" % Path(db_path).as_posix()
    conn = sqlite3.connect(uri, uri=True)
    try:
        cur = conn.cursor()
        rows = cur.execute(SQL, {"project": project, "since_ms": since_ms, "until_ms": until_ms})
        scanned = 0
        seen: set[tuple[str, str]] = set()
        events: list[dict] = []
        for sid, d, ts, role, ptype, text, tool, status, out_head, title in rows:
            scanned += 1
            tags = classify(role, ptype, text, status, out_head)
            if not tags:
                continue
            # 去重键：会话 + 规范化证据文本（滚动窗口同一行重复出现 → 只计一次）
            evidence = (out_head or (text or ""))[:200]
            norm = re.sub(r"\s+", "", (text or out_head or ""))
            key = (sid, hashlib.sha256(norm.encode("utf-8", "ignore")).hexdigest())
            if key in seen:
                continue
            seen.add(key)
            events.append({
                "session_id": sid,
                "directory": d,
                "time": time.strftime("%Y-%m-%d %H:%M", time.localtime(ts / 1000)) if ts else None,
                "tags": tags,
                "tool": tool,
                "evidence": evidence,
            })
        return scanned, events
    finally:
        conn.close()


def selftest() -> None:
    """夹具库全链回归：计数 / 同会话去重 / 跨会话各计 / 抽样 / 空语料报警。"""
    tmp = tempfile.mkdtemp(prefix="extract-signals-test-")
    db = os.path.join(tmp, "fixture.sqlite")
    conn = sqlite3.connect(db)
    c = conn.cursor()
    c.execute("CREATE TABLE session (id TEXT, directory TEXT, time_created INTEGER)")
    c.execute("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)")
    c.execute("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT)")
    t0 = 1792116320350  # 毫秒 epoch（与本库同形态）
    c.execute("INSERT INTO session VALUES ('sess_a','D:/proj/alpha',?)", (t0,))
    c.execute("INSERT INTO session VALUES ('sess_b','D:/proj/beta',?)", (t0,))
    msgs = [
        ("m1", "sess_a", t0, {"role": "assistant"}, [
            {"type": "tool", "tool": "exec", "state": {"status": "error", "output": "Traceback (most recent call last): boom", "title": "run tests"}},
            {"type": "text", "text": "抱歉，我搞错了，马上回滚"},
        ]),
        # 同会话内同一句道歉在滚动窗口里重复出现（m3 携带 m2 的历史同文）→ 去重后只计一次
        ("m2", "sess_a", t0 + 1000, {"role": "user"}, [
            {"type": "text", "text": "怎么还是不对？"},
        ]),
        ("m3", "sess_a", t0 + 2000, {"role": "assistant"}, [
            {"type": "text", "text": "抱歉，我搞错了，马上回滚"},
        ]),
        # 跨会话：与 m1 完全同文（去重键含 sid——抽掉 sid 会把 apology 压到 1，自检必红）
        ("m4", "sess_b", t0 + 3000, {"role": "assistant"}, [
            {"type": "text", "text": "抱歉，我搞错了，马上回滚"},
        ]),
        # 噪声：正常完成与无关文本
        ("m5", "sess_b", t0 + 4000, {"role": "assistant"}, [
            {"type": "tool", "tool": "read", "state": {"status": "completed", "output": "ok"}},
            {"type": "text", "text": "一切正常，继续下一步"},
        ]),
        # py 异常经 text 侧命中（词表抽掉或只扫 tool 侧都会红——审核清算 M3/夹具盲区）
        ("m6", "sess_b", t0 + 5000, {"role": "assistant"}, [
            {"type": "text", "text": "Traceback (most recent call last): x"},
        ]),
    ]
    for mid, sid, ts, mdata, parts in msgs:
        c.execute("INSERT INTO message VALUES (?,?,?,?)", (mid, sid, ts, json.dumps(mdata)))
        for i, p in enumerate(parts):
            c.execute("INSERT INTO part VALUES (?,?,?,?)", (mid + "_p" + str(i), mid, sid, json.dumps(p)))
    conn.commit()
    conn.close()

    scanned, events = scan(db, None, None, None)
    tags = {}
    for e in events:
        for t in e["tags"]:
            tags[t] = tags.get(t, 0) + 1
    problems = []
    if scanned != 8:
        problems.append(f"扫描行数应为 8，实得 {scanned}")
    if len(events) != 5:
        problems.append(f"去重后事件应为 5（同会话同文去重 1 条），实得 {len(events)}")
    if tags.get("tool_error") != 1:
        problems.append(f"tool_error 应为 1，实得 {tags.get('tool_error')}")
    if tags.get("py_exception") != 2:
        problems.append(f"py_exception 应为 2（tool 输出侧 1 + text 侧 1），实得 {tags.get('py_exception')}")
    if tags.get("apology") != 2:
        problems.append(f"apology 应为 2（跨会话各计一次），实得 {tags.get('apology')}")
    if tags.get("user_complaint") != 1:
        problems.append(f"user_complaint 应为 1，实得 {tags.get('user_complaint')}")
    if tags.get("rollback") != 2:
        problems.append(f"rollback 应为 2，实得 {tags.get('rollback')}")
    # 时间窗边界：--until 含当日（end_of_day 与零点差 86399999ms，审核清算 M1）
    if date_to_ms("2026-12-10", end_of_day=True) - date_to_ms("2026-12-10") != 86399999:
        problems.append("--until 未算到当日末尾（86399999ms）")
    # 窗口扫描：t0+2500 前的事件不含 sess_b（m4/m5/m6 全部排除）
    _, windowed = scan(db, None, None, t0 + 2500)
    if len(windowed) != 3 or any(e["session_id"] == "sess_b" for e in windowed):
        problems.append(f"窗口扫描应为 3 条且不含 sess_b，实得 {len(windowed)} 条")
    if problems:
        print("extract_signals 自检失败：", file=sys.stderr)
        for p in problems:
            print("  ✗ " + p, file=sys.stderr)
        sys.exit(1)
    print("extract_signals 自检：夹具库计数/去重/跨会话各计全过")
    sys.exit(0)


def main() -> None:
    # Windows 控制台编码兜底（cp1252/gbk 下打印中文即崩，教训同 session-memory-backfill #116）
    for _stream in (sys.stdout, sys.stderr):
        if _stream is not None and hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="多会话信号提取器（session-distiller 配套）")
    parser.add_argument("--db", default=str(DEFAULT_DB), help="db.sqlite 路径，默认 ~/.zcode/cli/db/db.sqlite（只读）")
    parser.add_argument("--project", help="按会话目录子串过滤（如项目路径片段），不给=全库")
    parser.add_argument("--since", help="起始日期 YYYY-MM-DD（本地时区，含当日）")
    parser.add_argument("--until", help="截止日期 YYYY-MM-DD（本地时区，含当日）")
    parser.add_argument("--sample", type=int, default=10, help="摘要里附多少条事件供人工复核，默认 10")
    parser.add_argument("--out", help="事件明细 JSONL 输出路径（不给=只出摘要）")
    parser.add_argument("--self-test", action="store_true", help="离线夹具回归，不碰真库")
    args = parser.parse_args()

    if args.self_test:
        selftest()

    if not Path(args.db).exists():
        reply({"ok": False, "error": "找不到会话库：%s" % args.db}, 1)

    try:
        scanned, events = scan(args.db, args.project, date_to_ms(args.since), date_to_ms(args.until, end_of_day=True))
    except Exception as exc:
        reply({"ok": False, "error": str(exc)}, 1)

    tag_counts: dict[str, int] = {}
    for e in events:
        for t in e["tags"]:
            tag_counts[t] = tag_counts.get(t, 0) + 1

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            for e in events:
                f.write(json.dumps(e, ensure_ascii=False) + "\n")

    payload = {
        "ok": True,
        "data": {
            "scanned_parts": scanned,
            "matched_events": len(events),
            "tag_counts": tag_counts,
            "sample": events[: max(args.sample, 0)],
            "out": args.out,
            "note": "计数=去重事件；先过 corpus-locating.md §四 噪声甄别五条，再按独立日+独立根因判定「同一错 ≥3 次」",
        },
    }
    if scanned == 0:
        payload["data"]["warning"] = "语料为空——先查过滤条件（--project/--since/--until）是否过窄；空语料不许结论为「无重复错误」（corpus-locating.md §三）"

    reply(payload, 0)


if __name__ == "__main__":
    main()
