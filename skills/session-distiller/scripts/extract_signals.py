#!/usr/bin/env python3
# batch-cap: none
# batch-cap-reason: 本脚本是**只读**语料扫描（单进程、无并发、无批量写），递归遍历的范围是
#   用户自己的会话目录，条目数由宿主会话量决定；它不是「一批处理 N 个就停」的批量作业，
#   截断会直接改变计数口径（#150/#154 的对账前提是全量并集）。
# max-threads: 1
# checkpoint: none —— 只读扫描无写操作、无断点续跑状态（重跑即重扫）。
"""多会话信号提取器（SKILL.md「多会话语料复盘」配套，issue #114/#150）。

**适用两个宿主、两套口径**（issue #150；schema 与字段坑见 references/corpus-locating.md）：

- **sqlite 宿主（zcode / opencode-opencode2）**：``--db <db.sqlite>``（显式给路径，**只读**）
  或不给 ``--db`` 时**按宿主探测**真源（``--host opencode|zcode``；默认自动探测，
  顺序 opencode → zcode，**探测不到明确报错、不回退到别的宿主的老库**——见 host_corpus.py），
  口径 = ``sqlite-snapshot``：模型调用快照，每行一个 part（corpus-locating.md §二/§三）。
- **MiniMax Code 宿主**：``--sessions-dir <会话目录根>``（如 ~/.minimax/v2/sessions），
  口径 = ``MCode-message-stream``：会话消息流，每行一条 message（corpus-locating.md §五）。
  递归发现 ``messages.jsonl`` 与 ``snapshots/g*.jsonl`` 代际快照：代际是**互不重叠的
  时间切片**（#154 实测），**必须全代际并集 + 按 message_id 去重**——只读最新一代会
  丢掉绝大部分语料（实测只读 g18=351 条 vs 正确窗口 1575 条）。

``--sessions-dir`` 与 ``--db`` 同时给时以 ``--sessions-dir`` 优先，并在摘要注明用了哪条
输入路径（#150 边界）。**两套口径不是同一把尺子**：sqlite 侧是模型调用快照，JSONL 侧是
会话消息流，可比单位 = **同一错误类别的去重后出现次数**，不要求两侧数值相同（#150 边界）。

扫描错误信号事件：工具报错 / 用户复诉 / 回滚 / 道歉 / Python 异常。计数 = **去重事件数**
（同会话内同文只计一次；跨会话各自计——「同一错 ≥3 次」按独立日+独立根因，见
references/corpus-locating.md §四）。

**MCode 口径纪律**（#154 订正记录）：toolResult 失败原因只取**错误信封首部**
（``PTC child … failed with CODE`` / ``tool message: "…"`` / ``completed with exit code``），
**不扫全文**；样板句 ``do not assume its side effect completed`` 是失败伴随文本、永不作根因；
**两栏计数**（宽 = 文本命中，严 = ``message.isError=true``）；**自回显排除**
（``--exclude-echo`` 文件名模式，给了 ``--out`` 时默认再排除其自身文件名）；
**语料为空必须报警**；摘要携带扫描时点快照时间（数字是扫描时点快照，只增不减）。

I/O 契约：stdout 只输出一行 JSON 摘要（``data.input`` 注明所用输入路径与口径）；事件明细
JSONL 写 --out（给 --out 才写；两种宿主的事件同名键同义，MCode 侧多带 message_id/
is_error/text_hit/source 供两栏计数与审计）；日志走 stderr。
**退出码口径（0/1/2，与 host_corpus.py 一致）**：
  0 = 扫描完成（哪怕语料为空：空语料是**结论的一部分**，由 payload.warning 承担）；
  1 = 扫描过程出错（库能打开但读不动、写不出 --out 等）；
  2 = **语料真源不可得**（--db 指到的库不存在/schema 不合，或按宿主探测不到真源）
      ——两种入口（--db / 探测）**同一个错、同一个退出码**（旧实现 --db 给 1、探测给 2
      ⇒ 脚本没有稳定的退出码契约，调用方没法按码分支）。
stdout 强制 UTF-8（Windows cp1252/gbk 直跑不崩）。
--self-test：构造临时夹具（sqlite 夹具库 + MCode 合成会话语料目录）离线跑通全链并断言
计数/去重/抽样/信封首部/自回显/空语料报警（回归用例，不碰真库与真语料 ~/.minimax）。

证据只截头部（≤200 字符）供人工复核；噪声甄别五条检查单见 references/corpus-locating.md。
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from host_corpus import CorpusDbError, resolve as resolve_corpus_db  # noqa: E402

# 语料真源不再写死（#180 实测补充 #4）：写死 zcode 路径会在 Orca/opencode2 宿主上
# 静默取到 3 天前的旧库（子代理会话根本不在被扫的库里 ⇒ 经验召不回来）。
# 真源解析只有一处实现 = 同技能 host_corpus.py（按宿主探测，探测不到明确报错，不回退）。
DEFAULT_DB = None  # 兼容旧名：真源由 host_corpus 按宿主探测给出

# 信号词表（正面触发词；噪声甄别五条见 references/corpus-locating.md §四）
TAG_PATTERNS = [
    ("tool_error", None),  # 结构化信号：part.type=tool 且 state.status='error'，不走正则
    ("user_complaint", re.compile(r"还是|仍然|又不对|还是不对|还是失败|still (wrong|failing)|again", re.I)),
    ("rollback", re.compile(r"回滚|恢复原样|git checkout\b|\brevert\b", re.I)),
    ("apology", re.compile(r"抱歉|对不起|不好意思|我搞错了|我错了|\bsorry\b|apolog", re.I)),
    ("py_exception", re.compile(r"Traceback \(most recent|SyntaxError|AssertionError|TypeError|NameError|AttributeError|KeyError", re.I)),
]

# MCode 消息流口径常量（issue #150/#154；schema 见 references/corpus-locating.md §五）。
# 失败原因只在信封首部扫描：正文（stdout 全文）里出现的同名关键字不是根因（#154 订正事故④）。
MCODE_ENVELOPE_HEAD = 500
MCODE_ENVELOPE_PATTERNS = [
    re.compile(r"PTC child .*failed with", re.I),   # PTC child … failed with CODE
    re.compile(r'tool message:\s*["\u201c]'),        # tool message: "…"
    re.compile(r"completed with exit code", re.I),   # completed with exit code
]
MCODE_TEMPLATE_NOISE = "do not assume its side effect completed"  # 宿主失败伴随样板句：永不作根因（#154 订正事故②）
MCODE_TS_FIELDS = ("timestamp", "time", "created_at", "createdAt", "ts")  # 快照行内联时间戳候选字段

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


def _dir_timestamp(path: Path) -> int | None:
    """从目录路径 ``<YYYY>/<MM>/<DD>/<HH-MM-SS-session_*>`` 推导本地毫秒时间戳。
    messages.jsonl 行内无时间戳，日期只能取自目录名（corpus-locating.md §五 坑③）；
    目录名不符模式返回 None。"""
    parts = path.parts
    base: tuple[int, int, int] | None = None
    for i in range(len(parts) - 2):
        y, mo, d = parts[i], parts[i + 1], parts[i + 2]
        if len(y) == 4 and y.isdigit() and len(mo) == 2 and mo.isdigit() and len(d) == 2 and d.isdigit():
            base = (int(y), int(mo), int(d))
            break
    if base is None:
        return None
    hour = minute = second = 0
    for part in parts:
        hit = re.match(r"^(\d{2})-(\d{2})-(\d{2})", part)
        if hit:
            hour, minute, second = int(hit.group(1)), int(hit.group(2)), int(hit.group(3))
            break
    try:
        return int(time.mktime((base[0], base[1], base[2], hour, minute, second, 0, 0, -1)) * 1000)
    except (OverflowError, ValueError):
        return None


def _parse_mcode_ts(value: object) -> int | None:
    """解析快照行内联时间戳：毫秒/秒 epoch 数（或纯数字串）或 ISO 8601 串；
    naive ISO 串按本地时区解释；解不出返回 None。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        try:
            return int((value / 1000 if abs(value) >= 1e11 else value) * 1000)
        except (OverflowError, ValueError, OSError):
            return None
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        if s.lstrip("-").isdigit():
            return _parse_mcode_ts(int(s))
        iso = s[:-1] + "+00:00" if s.endswith("Z") else s
        try:
            return int(datetime.fromisoformat(iso).timestamp() * 1000)
        except ValueError:
            return None
    return None


def _row_timestamp(row: dict, message: dict) -> int | None:
    """取快照行内联时间戳：行顶层字段优先，其次 message 层字段。"""
    for holder in (row, message):
        for key in MCODE_TS_FIELDS:
            ts = _parse_mcode_ts(holder.get(key))
            if ts is not None:
                return ts
    return None


def _message_text(message: dict) -> str:
    """拼接 content 里的文本块（只取 type=text；thinking/toolCall 不是文本信号——
    corpus-locating.md §五 坑②）；content 直接为字符串时也接受。"""
    content = message.get("content")
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts = [item["text"] for item in content
             if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str)]
    return "\n".join(parts)


def _session_dir_of(path: Path) -> Path:
    """语料文件所属会话目录：messages.jsonl 的父目录；g*.jsonl 在 snapshots/ 下时上跳一级。"""
    if path.name != "messages.jsonl" and path.parent.name == "snapshots":
        return path.parent.parent
    return path.parent


def classify_mcode(message: dict, text: str) -> tuple[list[str], bool]:
    """一条 MCode 消息的信号分型，返回 (tags, text_hit)。

    纪律（#154 订正记录）：toolResult 失败原因只取**错误信封首部**（≤MCODE_ENVELOPE_HEAD
    字符），**不扫全文**——别的工具打印的正文里出现的同名关键字不是根因；样板句
    do not assume its side effect completed 是伴随文本，永不参与分型。user/assistant 的
    文本块走全量信号词表（与 sqlite text 侧同口径）。text_hit = 文本是否出现错误信号
    （宽栏）；严栏（isError）由调用方判定。"""
    tags: list[str] = []
    if message.get("role") == "toolResult":
        head = text[:MCODE_ENVELOPE_HEAD]
        text_hit = any(pat.search(head) for pat in MCODE_ENVELOPE_PATTERNS)
        if text_hit or bool(message.get("isError")):
            tags.append("tool_error")
        py_re = dict(TAG_PATTERNS).get("py_exception")
        if py_re is not None and py_re.search(head):
            tags.append("py_exception")
        return tags, text_hit
    if not text:
        return tags, False
    text_hit = False
    for name, pat in TAG_PATTERNS:
        if pat is not None and pat.search(text):
            tags.append(name)
            text_hit = True
    return tags, text_hit


def scan_sessions_dir(sessions_dir: str, project: str | None, since_ms: int | None,
                      until_ms: int | None, exclude_echo: list[str]) -> tuple[dict, list[dict]]:
    """MCode 消息流扫描（口径 = MCode-message-stream；schema 见 corpus-locating.md §五）。

    发现：递归找 sessions_dir 下的 messages.jsonl 与 g*.jsonl 代际快照（--project 按
    目录子串过滤）。合并：**全代际并集 + 按 message_id 去重**（first-wins；代际文件按
    目录+文件名序、messages.jsonl 其后处理——快照行带内联时间戳更精，优先采信）。
    切窗：--since/--until **横跨全部代际**；快照行用内联时间戳，messages.jsonl 行用
    目录日期；完全无时间戳的行不参与过滤、计入 rows_without_date。
    自回显：将成事件且文本命中 exclude_echo 模式的 toolResult → 剔除并计 echo_excluded
    （#154 订正事故③）。返回 (stats, 去重后事件列表)；事件与 sqlite 路径同构（同名键
    同义），另带 message_id/is_error/text_hit/source 供两栏计数与审计。"""
    stats = {
        "lines_read": 0, "malformed_lines": 0, "out_of_window": 0,
        "unique_messages": 0, "dedup_dropped": 0, "echo_excluded": 0,
        "template_noise_messages": 0, "snapshot_rows_using_dir_date": 0,
        "rows_without_date": 0, "generation_files": 0, "messages_files": 0,
        "empty": False,
    }
    events: list[dict] = []
    seen_ids: set[str] = set()

    messages_files: list[Path] = []
    generation_files: list[Path] = []
    root = Path(sessions_dir)
    if root.is_dir():
        for path in sorted(root.rglob("*")):
            if not path.is_file():
                continue
            if project is not None and project not in str(path):
                continue
            if path.name == "messages.jsonl":
                messages_files.append(path)
            elif fnmatch.fnmatch(path.name, "g*.jsonl"):
                generation_files.append(path)
    generation_files.sort(key=lambda p: (str(p.parent), p.name))
    stats["generation_files"] = len(generation_files)
    stats["messages_files"] = len(messages_files)

    echo_res = []
    for pat in exclude_echo:
        try:
            echo_res.append(re.compile(pat, re.I))
        except re.error:
            echo_res.append(re.compile(re.escape(pat), re.I))

    for file_path in generation_files + messages_files:
        is_messages = file_path.name == "messages.jsonl"
        dir_ts = _dir_timestamp(file_path)
        sess_dir = _session_dir_of(file_path)
        with open(file_path, "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                stats["lines_read"] += 1
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    stats["malformed_lines"] += 1
                    continue
                message = row.get("message") if isinstance(row, dict) else None
                message_id = row.get("message_id") if isinstance(row, dict) else None
                if not isinstance(message_id, str) or not message_id or not isinstance(message, dict):
                    stats["malformed_lines"] += 1
                    continue
                ts = _row_timestamp(row, message)
                if ts is None:
                    ts = dir_ts
                    if ts is None:
                        stats["rows_without_date"] += 1
                    elif not is_messages:
                        stats["snapshot_rows_using_dir_date"] += 1
                if ts is not None:
                    if (since_ms is not None and ts < since_ms) or (until_ms is not None and ts > until_ms):
                        stats["out_of_window"] += 1
                        continue
                if message_id in seen_ids:
                    stats["dedup_dropped"] += 1
                    continue
                seen_ids.add(message_id)
                stats["unique_messages"] += 1
                text = _message_text(message)
                if MCODE_TEMPLATE_NOISE in text:
                    stats["template_noise_messages"] += 1
                tags, text_hit = classify_mcode(message, text)
                is_tool_result = message.get("role") == "toolResult"
                if tags and is_tool_result and any(rx.search(text) for rx in echo_res):
                    stats["echo_excluded"] += 1
                    continue
                if not tags:
                    continue
                events.append({
                    "session_id": sess_dir.name,
                    "directory": str(sess_dir),
                    "time": time.strftime("%Y-%m-%d %H:%M", time.localtime(ts / 1000)) if ts else None,
                    "tags": tags,
                    "tool": message.get("toolName"),
                    "evidence": text[:200],
                    "message_id": message_id,
                    "is_error": bool(message.get("isError")) if is_tool_result else None,
                    "text_hit": text_hit if is_tool_result else None,
                    "source": file_path.name,
                })
    stats["empty"] = stats["unique_messages"] == 0
    return stats, events


def mcode_column_counts(events: list[dict]) -> dict:
    """tool_error 两栏计数（#154 / corpus-locating.md §五）：宽 = 文本命中，严 = isError=true。"""
    tool_errors = [e for e in events if "tool_error" in e["tags"]]
    return {
        "broad_text_hit": sum(1 for e in tool_errors if e.get("text_hit")),
        "strict_is_error": sum(1 for e in tool_errors if e.get("is_error")),
        "union": len(tool_errors),
    }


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

    # ---- MCode --sessions-dir 路径回归（issue #150/#154）：合成脱敏夹具，不碰真语料 ~/.minimax ----
    mcode_root = os.path.join(tmp, "mcode-sessions")
    sess_dir = os.path.join(mcode_root, "2026", "12", "19", "08-10-21-362-session_fx")
    snap_dir = os.path.join(sess_dir, "snapshots")
    os.makedirs(snap_dir)

    def write_jsonl(path: str, rows: list) -> None:
        with open(path, "w", encoding="utf-8") as f:
            for row in rows:
                f.write((row if isinstance(row, str) else json.dumps(row, ensure_ascii=False)) + "\n")

    def text_block(t: str) -> list:
        return [{"type": "text", "text": t}]

    def mcode_msg(mid: str, role: str, content: list, is_error=None, tool=None, ts=None) -> dict:
        message: dict = {"role": role, "content": content}
        if is_error is not None:
            message["isError"] = is_error
        if tool is not None:
            message["toolName"] = tool
        row: dict = {"message_id": mid, "message": message}
        if ts is not None:
            row["timestamp"] = ts
        return row

    # messages.jsonl：行内无时间戳（日期取目录路径 2026-12-19 08-10-21）
    write_jsonl(os.path.join(sess_dir, "messages.jsonl"), [
        mcode_msg("m-a1", "toolResult", text_block("PTC child exec-7 failed with code 1\nstderr: boom"), True, "bash"),
        mcode_msg("m-a2", "user", text_block("怎么还是不对？重来")),
        # thinking 块含「还是不对」而 text 块是道歉 → thinking 若被扫会误出 user_complaint（夹具盲区检查）
        {"message_id": "m-a3", "message": {"role": "assistant", "content": [
            {"type": "thinking", "thinking": "其实还是不对的味道"},
            {"type": "text", "text": "抱歉，我搞错了"}]}},
    ])
    # g0 代际：时间切片一（内联 ts 09:00–09:05Z）
    write_jsonl(os.path.join(snap_dir, "g000000000000--aaaa.jsonl"), [
        # 信封首部命中但 isError=false → 只进宽栏；正文在首部之外塞 sorry/Traceback/PTC → 不得被扫到
        mcode_msg("m-b1", "toolResult",
                  text_block('tool message: "timeout after 30s"\n' + "padding " * 80 +
                             "\nPTC child ghost failed with code 99\nsorry Traceback (most recent call last)"),
                  False, "bash", "2026-12-19T09:00:00Z"),
        # 样板句伴随文本：非独立根因 → 不得成事件（#154 订正事故②）
        mcode_msg("m-b2", "toolResult",
                  text_block("一切正常完成\n提示: do not assume its side effect completed"),
                  False, "bash", "2026-12-19T09:02:00Z"),
        # 跨代际重复 message_id（g1 再现）→ 去重只计一次（#154 订正事故①）
        mcode_msg("m-shared", "toolResult", text_block("completed with exit code 1"),
                  True, "write", "2026-12-19T09:05:00Z"),
        # 快照行无内联时间戳 → 回退目录日期并计数
        mcode_msg("m-b3", "user", text_block("一切正常")),
    ])
    # g1 代际：时间切片二（内联 ts 09:10–09:20Z）+ 坏行 + 自回显行
    write_jsonl(os.path.join(snap_dir, "g000000000001--bbbb.jsonl"), [
        mcode_msg("m-shared", "toolResult", text_block("completed with exit code 1"),
                  True, "write", "2026-12-19T09:10:00Z"),
        mcode_msg("m-c1", "toolResult",
                  text_block("Traceback (most recent call last):\nValueError: bad input\ncompleted with exit code 1"),
                  True, "python", "2026-12-19T09:15:00Z"),
        # 自回显：toolResult 回显了分析自身产物 events.jsonl → 按文件名模式剔除（#154 订正事故③）
        mcode_msg("m-c2", "toolResult",
                  text_block('tool message: "file not found"\n随后回显了 events.jsonl 的内容'),
                  True, "read", "2026-12-19T09:20:00Z"),
        "not-json{{{",  # 坏行：JSON 解析失败 → 计 malformed，不中断扫描
    ])
    empty_dir = tempfile.mkdtemp(prefix="extract-signals-empty-")

    stats, events = scan_sessions_dir(mcode_root, None, None, None, ["events.jsonl"])
    ids = sorted(e["message_id"] for e in events)
    m_tags: dict[str, int] = {}
    for e in events:
        for t in e["tags"]:
            m_tags[t] = m_tags.get(t, 0) + 1
    if stats["lines_read"] != 11:
        problems.append(f"MCode 夹具应读 11 行，实得 {stats['lines_read']}")
    if stats["malformed_lines"] != 1:
        problems.append(f"坏行应计 1，实得 {stats['malformed_lines']}")
    if stats["generation_files"] != 2 or stats["messages_files"] != 1:
        problems.append(f"应发现 2 代际 + 1 个 messages.jsonl，实得 {stats['generation_files']}+{stats['messages_files']}")
    if stats["unique_messages"] != 9:
        problems.append(f"全代际并集+message_id 去重后应 9 条，实得 {stats['unique_messages']}")
    if stats["dedup_dropped"] != 1:
        problems.append(f"跨代际重复应去重 1 条，实得 {stats['dedup_dropped']}")
    if ids != ["m-a1", "m-a2", "m-a3", "m-b1", "m-c1", "m-shared"]:
        problems.append(f"事件集应为 6 条（样板句/自回显/无信号行不计），实得 {ids}")
    if m_tags.get("tool_error") != 4:
        problems.append(f"tool_error 应为 4，实得 {m_tags.get('tool_error')}")
    if m_tags.get("py_exception") != 1:
        problems.append(f"py_exception 应为 1（仅 m-c1 信封首部），实得 {m_tags.get('py_exception')}")
    if m_tags.get("apology") != 1 or m_tags.get("user_complaint") != 1:
        problems.append(f"apology/user_complaint 应各 1，实得 {m_tags.get('apology')}/{m_tags.get('user_complaint')}")
    cols = mcode_column_counts(events)
    if cols != {"broad_text_hit": 4, "strict_is_error": 3, "union": 4}:
        problems.append(f"两栏计数应 宽4/严3/并4，实得 {cols}")
    if stats["template_noise_messages"] != 1:
        problems.append(f"样板句伴随文本应计 1，实得 {stats['template_noise_messages']}")
    if stats["echo_excluded"] != 1:
        problems.append(f"自回显应剔除 1 条，实得 {stats['echo_excluded']}")
    if stats["snapshot_rows_using_dir_date"] != 1:
        problems.append(f"无时间戳快照行回退目录日期应计 1，实得 {stats['snapshot_rows_using_dir_date']}")
    by_id = {e["message_id"]: e for e in events}
    # 信封首部 only：m-b1 证据取自首部；首部外的正文关键字（PTC ghost/sorry）不得漏进证据、不得产出其它 tag
    b1 = by_id.get("m-b1", {})
    if not b1.get("evidence", "").startswith('tool message: "timeout'):
        problems.append("m-b1 证据应来自错误信封首部")
    if "PTC child ghost" in b1.get("evidence", "") or "sorry" in b1.get("evidence", ""):
        problems.append("m-b1 信封首部之外的正文关键字漏进了证据（全文扫描复发）")
    if b1.get("tags") != ["tool_error"]:
        problems.append(f"m-b1 应只命中 tool_error（正文 sorry/Traceback 不扫），实得 {b1.get('tags')}")
    if by_id.get("m-a3", {}).get("tags") != ["apology"]:
        problems.append("m-a3 thinking 块不应被扫（应只命中 apology）")
    if by_id.get("m-shared", {}).get("source") != "g000000000000--aaaa.jsonl":
        problems.append("m-shared 应保留 first-wins（最早代际 g0）")
    # 不排自回显对照：无 --exclude-echo 时 m-c2 应成事件（证明剔除的是回显，不是缺信号）
    _, events_no_excl = scan_sessions_dir(mcode_root, None, None, None, [])
    if len(events_no_excl) != 7 or "m-c2" not in {e["message_id"] for e in events_no_excl}:
        problems.append(f"不排自回显时应 7 条含 m-c2，实得 {len(events_no_excl)}")
    # 切窗横跨全部代际：窗口 [09:04Z,09:08Z] 只含 g0 的 m-shared；目录日期行（本地 08:10）在任何时区都落窗外
    win_since = int(datetime(2026, 12, 19, 9, 4, tzinfo=timezone.utc).timestamp() * 1000)
    win_until = int(datetime(2026, 12, 19, 9, 8, tzinfo=timezone.utc).timestamp() * 1000)
    stats_w, events_w = scan_sessions_dir(mcode_root, None, win_since, win_until, ["events.jsonl"])
    if [e["message_id"] for e in events_w] != ["m-shared"] or stats_w["out_of_window"] != 9:
        problems.append(f"窗口应只剩 g0 的 m-shared 且窗外 9 行，实得 "
                        f"{[e['message_id'] for e in events_w]}/{stats_w['out_of_window']}")
    # 窗口整体移到语料日期之后 → 空语料报警（empty=True、0 事件，不许「无重复错误」）
    stats_e, events_e = scan_sessions_dir(
        mcode_root, None, date_to_ms("2026-12-20"), date_to_ms("2026-12-20", end_of_day=True), ["events.jsonl"])
    if not stats_e["empty"] or events_e:
        problems.append("窗口移出语料应触发空语料报警（empty=True 且 0 事件）")
    # 空目录 → 空语料报警
    stats_x, events_x = scan_sessions_dir(empty_dir, None, None, None, [])
    if not stats_x["empty"] or stats_x["lines_read"] != 0 or events_x:
        problems.append("空目录应 lines_read=0 且 empty=True")

    if problems:
        print("extract_signals 自检失败：", file=sys.stderr)
        for p in problems:
            print("  ✗ " + p, file=sys.stderr)
        sys.exit(1)
    print("extract_signals 自检：sqlite 夹具计数/去重/跨会话各计 + MCode sessions-dir 并集/去重/"
          "信封首部/样板句/自回显/切窗/空语料报警全过")
    sys.exit(0)


def main() -> None:
    # Windows 控制台编码兜底（cp1252/gbk 下打印中文即崩，教训同 session-memory-backfill #116）
    for _stream in (sys.stdout, sys.stderr):
        if _stream is not None and hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="多会话信号提取器（session-distiller 配套；ZCode sqlite / MCode 会话目录双宿主）")
    parser.add_argument("--db", default=None,
                        help="db.sqlite 路径（只读）；不给则按宿主探测真源（--host 指定，探测不到明确报错）")
    parser.add_argument("--host", choices=("opencode", "zcode"), default=None,
                        help="语料真源宿主（opencode/opencode2 优先，zcode 兜底）；"
                             "只认该宿主，探测不到就报错，不静默回退到别的宿主的老库")
    parser.add_argument("--sessions-dir", metavar="<dir>",
                        help="MiniMax Code 会话目录根（递归发现 messages.jsonl 与 snapshots/g*.jsonl 代际快照，"
                             "全代际并集 + message_id 去重）；与 --db 同给时以 --sessions-dir 优先并在摘要注明（#150）")
    parser.add_argument("--exclude-echo", action="append", default=None, metavar="PATTERN",
                        help="自回显排除正则（可重复，仅 MCode 口径）：toolResult 文本命中即不计；"
                             "给了 --out 时默认再排除其自身文件名（#154）")
    parser.add_argument("--project", help="按会话目录子串过滤（如项目路径片段），不给=全库/全目录")
    parser.add_argument("--since", help="起始日期 YYYY-MM-DD（本地时区，含当日）")
    parser.add_argument("--until", help="截止日期 YYYY-MM-DD（本地时区，含当日）")
    parser.add_argument("--sample", type=int, default=10, help="摘要里附多少条事件供人工复核，默认 10")
    parser.add_argument("--out", help="事件明细 JSONL 输出路径（不给=只出摘要）")
    parser.add_argument("--self-test", action="store_true", help="离线夹具回归（sqlite + MCode 合成夹具），不碰真库/真语料")
    args = parser.parse_args()

    if args.self_test:
        selftest()

    exclude_echo = list(args.exclude_echo or [])
    if args.out:
        exclude_echo.append(Path(args.out).name)

    if args.sessions_dir is not None:
        if not Path(args.sessions_dir).is_dir():
            reply({"ok": False, "error": "找不到会话目录：%s" % args.sessions_dir}, 1)
        try:
            stats, events = scan_sessions_dir(args.sessions_dir, args.project,
                                              date_to_ms(args.since), date_to_ms(args.until, end_of_day=True),
                                              exclude_echo)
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
                "input": {"mode": "sessions-dir", "path": str(args.sessions_dir), "caliber": "MCode-message-stream"},
                "scanned_messages": stats["unique_messages"],
                "matched_events": len(events),
                "tag_counts": tag_counts,
                "tool_error_columns": mcode_column_counts(events),
                "generations": {"merged": stats["generation_files"], "messages_files": stats["messages_files"]},
                "dedup": {"lines_read": stats["lines_read"], "malformed": stats["malformed_lines"],
                          "out_of_window": stats["out_of_window"],
                          "unique_message_ids": stats["unique_messages"],
                          "duplicates_dropped": stats["dedup_dropped"]},
                "noise": {"template_messages": stats["template_noise_messages"],
                          "self_echo_excluded": stats["echo_excluded"],
                          "snapshot_rows_using_dir_date": stats["snapshot_rows_using_dir_date"],
                          "rows_without_date": stats["rows_without_date"]},
                "sample": events[: max(args.sample, 0)],
                "out": args.out,
                "snapshot_time": datetime.now().astimezone().isoformat(timespec="seconds"),
                "note": "口径=MCode消息流：每行一条 message（非 sqlite 请求/响应快照形态）；两套口径不是同一把尺子，"
                        "可比单位=同一错误类别的去重后出现次数（#150 边界）；数字是扫描时点快照；"
                        "先过 corpus-locating.md §四/§五 再下结论",
            },
        }
        if args.db is not None:
            payload["data"]["db_ignored"] = "同时给了 --db 与 --sessions-dir：以 --sessions-dir 为准，--db 被忽略（#150）"
        if stats["empty"]:
            payload["data"]["warning"] = ("语料为空——先查过滤条件（--project/--since/--until）是否过窄、目录里有没有 "
                                          "messages.jsonl/g*.jsonl；空语料不许结论为「无重复错误」（corpus-locating.md §三/§五）")
        reply(payload, 0)

    # 语料真源：显式 --db > 指定 --host > 自动探测；探测不到 ⇒ 明确报错（不回退到旧库）
    #   --db 分支也走 host_corpus.resolve(explicit=...)：同一套探测与报错口径
    #   （旧实现自己判「文件不存在」⇒ 同一个错（语料真源不可得）有两个退出码：--db 给 1、
    #   探测给 2 ⇒ 脚本没有稳定的退出码契约）。
    db_host = None
    if args.db is not None:
        try:
            resolved = resolve_corpus_db(explicit=args.db)
        except CorpusDbError as exc:
            reply({"ok": False, "error": "语料真源探测失败：%s" % exc,
                   "hint": "用 --host opencode|zcode 指定宿主，或用 --db 显式给路径（不回退到旧库）"}, 2)
        db_path = resolved["path"]
        db_host = resolved.get("host")
    else:
        try:
            resolved = resolve_corpus_db(host=args.host)
        except CorpusDbError as exc:
            reply({"ok": False, "error": "语料真源探测失败：%s" % exc,
                   "hint": "用 --host opencode|zcode 指定宿主，或用 --db 显式给路径（不回退到旧库）"}, 2)
        db_path = resolved["path"]
        db_host = resolved.get("host")

    try:
        scanned, events = scan(db_path, args.project, date_to_ms(args.since), date_to_ms(args.until, end_of_day=True))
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
            "input": {"mode": "db", "path": db_path, "caliber": "sqlite-snapshot", "host": db_host},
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
