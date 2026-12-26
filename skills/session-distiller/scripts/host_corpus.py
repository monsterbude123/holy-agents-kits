#!/usr/bin/env python3
# reuse-check: skills/session-distiller/references/corpus-locating.md
"""宿主会话库探测（session-distiller 配套；issue #180 实测补充 #1/#4/#5）。

**为什么要有它**：仓内原口径把语料真源写死在 zcode 宿主
（`~/.zcode/cli/db/db.sqlite`）。本机当前宿主是 Orca/opencode2，真源是
`~/.local/share/opencode/opencode.db`——照旧口径取语料会拿到 3 天前的旧库，
「子代理经验召不回来」有一个直接来源就在这里：**被扫的库里根本没有子代理会话**。

**三条铁律**（每条都有机器判据，见 `--self-test`）：

  H1 按宿主探测，不写死路径：候选顺序 = opencode（CLI/opencode2）→ zcode；
  H2 探测不到 ⇒ 明确报错，**不许静默回退**到别的宿主的老库
      （静默回退 = 拿 3 天前的数据当今天，会产出假结论）；
  H3 schema 不合 ⇒ 判「不是语料真源」：本机第三形态
      `~/AppData/Roaming/rune-opencode.stable/opencode.sqlite`（document/state/
      session_preview，无 session 表）**不是语料真源**，不许当。

schema 口径（表名、载荷在 data JSON 列、sqlite 只读打开）→ references/corpus-locating.md。

**为什么不是「按库内 parent_id 找子代理」**：实测 Orca 托管会话的
`session.parent_id` 全为 NULL（12/12）⇒ 这条现成路径在 Orca 宿主上静默返回空集
——「做了也不管用」。召回入口是 `orca agent list --json`（见 check_recall.py），
本模块只管**语料库**在哪。

用法：
  python host_corpus.py                 # 探测并打印当前真源（stdout 一行 JSON）
  python host_corpus.py --host zcode    # 只认 zcode 宿主（探测不到就报错，不回退）
  python host_corpus.py --self-test     # 离线夹具回归（不碰真库）
退出码：0 = 探测到；2 = 探测不到（明确报错）；1 = 用法错。
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

# 语料真源必须有的表。**两套 schema 都算**（同一宿主的新旧两代表并存）：
#   旧代（zcode 形态）：session / message / part
#   新代（opencode 形态）：session_v2 / session_message / session_part
# 实测（2026-12-26，本机 opencode.db）：两套都在库里，老表（message 9331 行 / part 31117 行）
# 只覆盖老代 `session` 表的 163 个会话；worker 会话在 `session_v2` 里，正文在新表
# ⇒ **只认老表会把新代库判成「不是真源」，也会让 worker 正文查不到**。
REQUIRED_TABLES = ("session", "message", "part")
REQUIRED_TABLE_SETS = (
    REQUIRED_TABLES,
    ("session_v2", "session_message", "session_part"),
)

# 候选宿主（顺序 = 探测优先级：当前宿主在前）。不含 rune —— 它没有 session 表（H3）。
HOST_ORDER = ("opencode", "zcode")

# 单次 join 取数的行数上限（不许无界全表扫；超了就是「查不全」，调用方要能看见）
MAX_JOIN_ROWS = 20000


def host_candidates(home: Path | None = None) -> list[tuple[str, Path]]:
    """返回 [(宿主名, 库路径)]，顺序即优先级。"""
    base = Path(home) if home is not None else Path.home()
    return [
        ("opencode", base / ".local" / "share" / "opencode" / "opencode.db"),
        ("zcode", base / ".zcode" / "cli" / "db" / "db.sqlite"),
    ]


class CorpusDbError(RuntimeError):
    """探测不到语料真源（或指定的库不合 schema）——必须显式抛出，不许静默回退。"""


def _tables(path: Path) -> list[str]:
    uri = path.resolve().as_uri() + "?mode=ro"
    con = sqlite3.connect(uri, uri=True)
    try:
        return [r[0] for r in con.execute(
            "select name from sqlite_master where type='table' order by name")]
    finally:
        con.close()


def probe(path: Path) -> dict:
    """只读探测一个候选库。返回 {path, exists, ok, reason, tables, size_bytes, mtime}。"""
    info: dict = {"path": str(path), "exists": False, "ok": False, "reason": "",
                  "tables": [], "size_bytes": 0, "mtime": ""}
    p = Path(path)
    if not p.exists():
        info["reason"] = "文件不存在"
        return info
    info["exists"] = True
    st = p.stat()
    info["size_bytes"] = st.st_size
    info["mtime"] = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat()
    try:
        tables = _tables(p)
    except Exception as exc:  # 坏库 / 不是 sqlite / 权限
        info["reason"] = "打不开（%s）" % exc
        return info
    info["tables"] = tables
    matched: tuple[str, ...] | None = None
    misses: list[str] = []
    for tableset in REQUIRED_TABLE_SETS:
        missing = [t for t in tableset if t not in tables]
        if not missing:
            matched = tableset
            break
        misses.append("%s（缺 %s）" % ("/".join(tableset), "、".join(missing)))
    if matched is None:
        info["reason"] = "schema 不合：两套表都没齐 —— %s（不是语料真源）" % "；".join(misses)
        return info
    info["ok"] = True
    info["schema_tables"] = list(matched)
    info["reason"] = "schema 合（%s 三表齐）" % "/".join(matched)
    return info


def resolve(explicit: str | Path | None = None,
            host: str | None = None,
            home: Path | None = None,
            candidates: list[tuple[str, Path]] | None = None) -> dict:
    """解析出本次要用的语料真源。

    - `explicit` 给了：只认它；不合 schema ⇒ 报错（不回退到候选）。
    - `host` 给了：只认该宿主的候选；探测不到 ⇒ 报错（**不回退到别的宿主**）。
    - 都没给：按候选顺序取第一个探测成功的。

    任何失败都抛 CorpusDbError（消息里点名试过的每个路径与失败原因）。
    """
    cands = list(candidates) if candidates is not None else host_candidates(home)

    if explicit is not None:
        info = probe(Path(explicit))
        if not info["ok"]:
            raise CorpusDbError("指定的语料库不可用：%s（%s）" % (info["path"], info["reason"]))
        info["host"] = "explicit"
        info["selected_by"] = "explicit"
        return info

    if host is not None:
        picked = [(h, p) for h, p in cands if h == host]
        if not picked:
            raise CorpusDbError("未知宿主：%s（候选：%s）" % (host, "、".join(h for h, _ in cands)))
        tried = []
        for h, p in picked:
            info = probe(Path(p))
            tried.append("%s=%s（%s）" % (h, info["path"], info["reason"]))
            if info["ok"]:
                info["host"] = h
                info["selected_by"] = "host"
                return info
        raise CorpusDbError("指定宿主 %s 未探测到可用语料库，且不回退到其它宿主：%s"
                            % (host, "；".join(tried)))

    tried = []
    for h, p in cands:
        info = probe(Path(p))
        tried.append("%s=%s（%s）" % (h, info["path"], info["reason"]))
        if info["ok"]:
            info["host"] = h
            info["selected_by"] = "auto"
            return info
    raise CorpusDbError("未探测到任何可用的语料真源（探测过：%s）"
                        % "；".join(tried))


def latest_session_time(path: str | Path) -> str:
    """库里最新一条 session 的 time_updated（ISO8601）；查不到返回空串。"""
    try:
        uri = Path(path).resolve().as_uri() + "?mode=ro"
        con = sqlite3.connect(uri, uri=True)
        try:
            row = con.execute("select max(time_updated) from session").fetchone()
        finally:
            con.close()
    except Exception:
        return ""
    if not row or not row[0]:
        return ""
    try:
        return datetime.fromtimestamp(float(row[0]) / 1000.0, tz=timezone.utc).isoformat()
    except Exception:
        return str(row[0])


def earliest_session_time(path: str | Path) -> str:
    """库里**最早**一条 session 的 time_created（ISO8601）；查不到返回空串。

    用途（第十四封 D8 的例外）：语料会话若**创建早于库最早可用时刻**，
    说明这个库被轮转/重建过 ⇒ 「查不到语料」不能判红，只能记 unavailable。
    """
    try:
        uri = Path(path).resolve().as_uri() + "?mode=ro"
        con = sqlite3.connect(uri, uri=True)
        try:
            row = None
            for table in ("session_v2", "session"):
                try:
                    row = con.execute("select min(time_created) from %s" % table).fetchone()
                except sqlite3.Error:
                    continue
                if row and row[0]:
                    break
        finally:
            con.close()
    except Exception:
        return ""
    if not row or not row[0]:
        return ""
    try:
        return datetime.fromtimestamp(float(row[0]) / 1000.0, tz=timezone.utc).isoformat()
    except Exception:
        return str(row[0])


def corpus_facts() -> dict:
    """给上层用的事实包：当前宿主的语料真源 + 探测明细（不抛异常，失败写进 error）。"""
    cands = host_candidates()
    probes = []
    for h, p in cands:
        info = probe(Path(p))
        probes.append({"host": h, "path": info["path"], "ok": info["ok"], "reason": info["reason"]})
    try:
        chosen = resolve()
    except CorpusDbError as exc:
        return {"ok": False, "error": str(exc), "probes": probes}
    chosen = dict(chosen)
    chosen["ok"] = True
    chosen["latest_session_at"] = latest_session_time(chosen["path"])
    chosen["probes"] = probes
    return chosen


def _normalize_workspace(value: str) -> str:
    """工作区 join key 归一（与 check_recall.normalize_workspace 同口径，别造第二套）。

    编排器给的 workspace 形如 `<worktree-uuid>::<绝对路径>` ⇒ 取 `::` 后段；
    库里的 directory 形如 `<绝对路径>` ⇒ 正斜杠 + 去尾斜杠 + 小写。
    """
    text = str(value or "").strip()
    if "::" in text:
        text = text.split("::", 1)[1].strip()
    text = text.replace("\\", "/")
    while len(text) > 1 and text.endswith("/"):
        text = text[:-1]
    return text.lower()


def _ms_to_iso(value) -> str:
    """epoch 毫秒 → ISO8601（UTC）；取不到返回空串（不当 0，不假装有时刻）。"""
    if value is None:
        return ""
    try:
        return datetime.fromtimestamp(float(value) / 1000.0, tz=timezone.utc).isoformat()
    except Exception:
        return ""


def _session_table(con) -> str:
    """会话表名（opencode 形态 = session_v2；zcode 形态 = session）。取不到 ⇒ session。"""
    try:
        names = {r[0] for r in con.execute(
            "select name from sqlite_master where type='table'")}
    except sqlite3.Error:
        names = set()
    for table in ("session_v2", "session"):
        if table in names:
            return table
    return "session"


def _part_table(con) -> str:
    """part 表名（新代 = session_part；旧代 = part）。取不到 ⇒ session_part（查不到 ⇒ 0 行）。

    实测依据：zcode 宿主的库里没有 `session_part` ⇒ 只查 `session_part` 会让
    **每个**会话的 parts_count 都是 0 ⇒ D8「有 parts_count > 0 的会话才算命中」永远不成立
    ⇒ 在 zcode 宿主上把「有语料」误判成「召不回来」⇒ 假红。故两代都认。
    """
    try:
        names = {r[0] for r in con.execute(
            "select name from sqlite_master where type='table'")}
    except sqlite3.Error:
        names = set()
    for table in ("session_part", "part"):
        if table in names:
            return table
    return "session_part"


def sessions_by_workspace(workspace: str, db_path: str | Path) -> list[dict]:
    """按**工作区目录** join 语料会话（只读）⇒ 第十四封 D8 的取数面。

    实测依据（opencode 库）：`session_v2.directory` = 会话工作目录，
    与编排器 worker-list 的 `workspace`（`::` 后段）同形 ⇒ 按目录 join 命中。
    `session_v2.parent_id` 全为 NULL ⇒ 按父子链接找子代理**不可用**，别走那条路。

    返回 `[{session_id, created_at, updated_at, parts_count, last_part_at}]`，
    按创建时刻升序；查不到 ⇒ 空列表（调用方自己判「没命中」，不许假装有语料）。
    库打不开 ⇒ 抛异常（调用方自己决定降级，不静默当「没有语料」）。
    """
    target = _normalize_workspace(workspace)
    if not target:
        return []
    uri = Path(db_path).resolve().as_uri() + "?mode=ro"
    con = sqlite3.connect(uri, uri=True)
    try:
        table = _session_table(con)
        hits: list[tuple[str, object, object]] = []
        # 有界取数：WHERE 把候选收到同一目录 + LIMIT 兜底（不许无界全表扫）
        sql = ("select id, directory, time_created, time_updated from %s "
               "where rtrim(replace(lower(directory), char(92), '/'), '/') = ? "
               "limit %d" % (table, MAX_JOIN_ROWS))
        for sid, directory, created, updated in con.execute(sql, (target,)):
            hits.append((str(sid), created, updated))
        if not hits:
            # SQL 口径没命中（库里的目录写法更花）⇒ 退到归一化扫描（仍有上限）
            for sid, directory, created, updated in con.execute(
                    "select id, directory, time_created, time_updated from %s limit %d"
                    % (table, MAX_JOIN_ROWS)):
                if _normalize_workspace(directory) != target:
                    continue
                hits.append((str(sid), created, updated))
        if not hits:
            return []
        counts: dict[str, tuple[int, object]] = {}
        part_table = _part_table(con)
        try:
            for sid, cnt, last in con.execute(
                    "select session_id, count(*), max(time_created) from %s "
                    "where session_id in (%s) group by session_id"
                    % (part_table, ",".join("?" * len(hits))),
                    [h[0] for h in hits]):
                counts[str(sid)] = (int(cnt or 0), last)
        except sqlite3.Error:
            counts = {}          # 没有 part 表 ⇒ 语料行数为 0（可见，不当命中）
        out: list[dict] = []
        for sid, created, updated in hits:
            cnt, last = counts.get(sid, (0, None))
            out.append({
                "session_id": sid,
                "created_at": _ms_to_iso(created),
                "updated_at": _ms_to_iso(updated),
                "parts_count": cnt,
                "last_part_at": _ms_to_iso(last),
            })
        out.sort(key=lambda row: (row["created_at"] or "", row["session_id"]))
        return out
    finally:
        con.close()


def session_created_at(session_id: str, db_path: str | Path) -> str:
    """按 session id 查会话创建时刻（ISO8601）；查不到 ⇒ 空串。

    用途：机制生效时刻 T（第十四封 §一）= 协调者会话的创建时刻——
    台账文件名就是协调者 session id（`ses_xxx.jsonl`）⇒ 按 id 查库拿 T。
    """
    sid = str(session_id or "").strip()
    if not sid:
        return ""
    uri = Path(db_path).resolve().as_uri() + "?mode=ro"
    con = sqlite3.connect(uri, uri=True)
    try:
        names = {r[0] for r in con.execute(
            "select name from sqlite_master where type='table'")}
        for table in ("session_v2", "session"):
            if table not in names:
                continue
            row = con.execute("select time_created from %s where id = ?" % table,
                              (sid,)).fetchone()
            if row and row[0]:
                return _ms_to_iso(row[0])
        return ""
    finally:
        con.close()


def _make_db(path: Path, tables: tuple[str, ...]) -> Path:
    con = sqlite3.connect(str(path))
    try:
        for t in tables:
            con.execute("create table if not exists %s (id text primary key, time_updated integer)" % t)
        if "session" in tables:
            con.execute("insert into session (id, time_updated) values ('ses_x', 1767225600000)")
        con.commit()
    finally:
        con.close()
    return path


def _make_corpus_db(path: Path, sessions: list[tuple[str, str, int]],
                    parts: list[tuple[str, str, int]]) -> Path:
    """造一个「按工作区 join 语料」的离线库（session_v2 + session_part）。"""
    con = sqlite3.connect(str(path))
    try:
        con.execute("create table session_v2 (id text primary key, directory text, "
                    "time_created integer, time_updated integer)")
        con.execute("create table session_part (message_id text, session_id text, "
                    "ordinal integer, type text, time_created integer)")
        for sid, directory, created in sessions:
            con.execute("insert into session_v2 values (?,?,?,?)",
                        (sid, directory, created, created + 1000))
        for mid, sid, created in parts:
            con.execute("insert into session_part values (?,?,?,?,?)",
                        (mid, sid, 1, "text", created))
        con.commit()
    finally:
        con.close()
    return path


def _make_legacy_corpus_db(path: Path, sessions: list[tuple[str, str, int]],
                           parts: list[tuple[str, str, int]]) -> Path:
    """造一个「旧代 schema」的语料库（session + part，**没有** session_part）。

    用途：zcode 宿主形态。只查 `session_part` 会让每个会话的 parts_count 恒为 0
    ⇒ D8「有 parts_count > 0 的会话才算命中」永远不成立 ⇒ 在 zcode 上假红。
    """
    con = sqlite3.connect(str(path))
    try:
        con.execute("create table session (id text primary key, directory text, "
                    "time_created integer, time_updated integer)")
        con.execute("create table part (message_id text, session_id text, "
                    "ordinal integer, type text, time_created integer)")
        for sid, directory, created in sessions:
            con.execute("insert into session values (?,?,?,?)",
                        (sid, directory, created, created + 1000))
        for mid, sid, created in parts:
            con.execute("insert into part values (?,?,?,?,?)",
                        (mid, sid, 1, "text", created))
        con.commit()
    finally:
        con.close()
    return path


def selftest() -> int:
    """离线夹具回归：先红后绿。不碰真库。"""
    failures: list[str] = []

    def expect(cond: bool, label: str) -> None:
        if cond:
            print("  ✓ " + label)
        else:
            failures.append(label)
            print("  ✗ " + label)

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        good = _make_db(root / "good.db", REQUIRED_TABLES)
        no_part = _make_db(root / "nopart.db", ("session", "message"))
        rune_like = _make_db(root / "rune.db", ("document", "state", "session_preview"))

        # ① 显式指定且 schema 合 ⇒ 选中
        info = resolve(explicit=good, candidates=[("opencode", good)])
        expect(info["ok"] and info["host"] == "explicit", "显式指定 schema 合的库 ⇒ 选中")

        # ② 显式指定但缺表 ⇒ 报错，且**不回退**到别的候选
        try:
            resolve(explicit=no_part, candidates=[("opencode", good), ("zcode", no_part)])
            expect(False, "显式指定 schema 不合的库 ⇒ 必须报错")
        except CorpusDbError as exc:
            expect("nopart.db" in str(exc), "显式指定 schema 不合的库 ⇒ 报错并点名该库")

        # ③ 候选里没有 session 表（rune 形态）⇒ 判「不是语料真源」
        info = probe(rune_like)
        expect(not info["ok"] and "不是语料真源" in info["reason"],
               "没有 session 表的库 ⇒ 判不是语料真源")

        # ④ 指定宿主但该宿主不存在 ⇒ 报错，不回退到别的宿主
        try:
            resolve(host="zcode", candidates=[("opencode", good), ("zcode", root / "missing.db")])
            expect(False, "指定宿主探测不到 ⇒ 必须报错")
        except CorpusDbError as exc:
            expect("不回退" in str(exc) and "zcode" in str(exc),
                   "指定宿主探测不到 ⇒ 报错且声明不回退")

        # ⑤ 自动探测：候选顺序内第一个可用的被选中
        info = resolve(candidates=[("opencode", no_part), ("zcode", good)])
        expect(info["host"] == "zcode" and info["selected_by"] == "auto",
               "自动探测 ⇒ 跳过不合的候选、取第一个可用的")

        # ⑥ 一个都探测不到 ⇒ 报错并列出试过的路径
        try:
            resolve(candidates=[("opencode", root / "a.db"), ("zcode", root / "b.db")])
            expect(False, "全部候选都不可用 ⇒ 必须报错")
        except CorpusDbError as exc:
            expect("a.db" in str(exc) and "b.db" in str(exc),
                   "全部候选都不可用 ⇒ 报错并列出试过的路径")

        # ⑦ 报错文案里必须出现「未探测到」这类明确话术（不许静默）
        try:
            resolve(candidates=[])
            expect(False, "候选为空 ⇒ 必须报错")
        except CorpusDbError as exc:
            expect("未探测到" in str(exc), "候选为空 ⇒ 报错文案明确说「未探测到」")

        # ⑧ 候选表按 opencode → zcode 排序（本机当前宿主在前）
        names = [h for h, _ in host_candidates(Path("/nonexistent-home"))]
        expect(names == ["opencode", "zcode"], "候选顺序 = opencode → zcode")

        # ⑨ 按工作区目录 join 语料会话（第十四封 D8 取数面）
        #    目录串用**占位形态**（不带盘符）：机器绝对路径不许进仓（门禁 grep 会拦）
        corpus_db = _make_corpus_db(
            root / "corpus.db",
            [("ses_w1", "/wt/alpha", 1798200000000),
             ("ses_w2", "/wt/beta", 1798300000000)],
            [("m1", "ses_w1", 1798200001000), ("m2", "ses_w1", 1798200002000)])
        rows = sessions_by_workspace("/wt/alpha", corpus_db)
        expect(len(rows) == 1 and rows[0]["session_id"] == "ses_w1",
               "按工作区目录 join ⇒ 命中该目录下的语料会话，实际=%s" % rows)
        expect(rows and rows[0]["parts_count"] == 2,
               "命中会话的语料行数应为 2，实际=%s" % (rows[0]["parts_count"] if rows else None))
        expect(rows and rows[0]["created_at"].startswith("2026-12-"),
               "命中会话应带创建时刻（LB），实际=%s" % (rows[0]["created_at"] if rows else None))
        expect(rows and rows[0]["last_part_at"] >= rows[0]["created_at"],
               "语料尾部时刻（UB）不该早于创建时刻，实际=%s" % (rows[0] if rows else None))
        # `::` 前缀形态（编排器给的 workspace）也必须命中同一个键
        expect(len(sessions_by_workspace("ec0b1::/wt/alpha", corpus_db)) == 1,
               "带 `::` 前缀的 workspace 必须命中同一个语料会话")
        expect(sessions_by_workspace("/wt/nowhere", corpus_db) == [],
               "目录对不上 ⇒ 空列表（不假装有语料）")

        # ⑩ 按 session id 查创建时刻（T = 协调者会话创建时刻）
        created = session_created_at("ses_w1", corpus_db)
        expect(created.startswith("2026-12-"),
               "按 session id 应查到创建时刻，实际=%r" % created)
        expect(session_created_at("ses_missing", corpus_db) == "",
               "查不到的 session ⇒ 空串（不返回 0 时刻）")

        # ⑪ 库打不开 ⇒ 抛异常（调用方自己降级，不静默当「没有语料」）
        try:
            sessions_by_workspace("/wt/alpha", root / "not-a-db.db")
            expect(False, "库打不开 ⇒ 必须抛异常")
        except sqlite3.Error:
            expect(True, "库打不开 ⇒ 抛异常（调用方自己降级）")

        # ⑫ 库里最早可用时刻（D8「库被轮转/重建 ⇒ unavailable 不判红」的判据输入）
        earliest = earliest_session_time(corpus_db)
        expect(earliest.startswith("2026-12-") and earliest <= rows[0]["created_at"],
               "最早可用时刻应不晚于最早那条会话的创建时刻，实际=%r" % earliest)
        expect(earliest_session_time(root / "not-a-db.db") == "",
               "打不开的库 ⇒ 最早时刻为空串（不返回 0 时刻）")

        # ⑬ 新代表（session_v2/session_message/session_part）单独存在 ⇒ 也算真源
        #    （只认老表会把新代库判成「不是语料真源」——实测缺陷：worker 正文就在新表里）
        new_set = _make_db(root / "newset.db",
                           ("session_v2", "session_message", "session_part"))
        info = probe(new_set)
        expect(info["ok"] and info.get("schema_tables") ==
               ["session_v2", "session_message", "session_part"],
               "只带新代表的库 ⇒ 也算语料真源，实际=%s" % info["reason"])
        # ⑭ 两套都没齐 ⇒ 仍判「不是语料真源」（不许放宽成「有 session 就算」）
        half = _make_db(root / "half.db", ("session_v2", "session_message"))
        info = probe(half)
        expect(not info["ok"] and "不是语料真源" in info["reason"],
               "两套都没齐 ⇒ 判不是语料真源，实际=%s" % info["reason"])

        # ⑮ 旧代 part 表（zcode 形态）⇒ parts_count 也数得到（否则 D8 在 zcode 上恒假红）
        legacy_db = _make_legacy_corpus_db(
            root / "legacy-corpus.db",
            [("ses_l1", "/wt/legacy", 1798400000000)],
            [("m1", "ses_l1", 1798400001000), ("m2", "ses_l1", 1798400002000)])
        lrows = sessions_by_workspace("/wt/legacy", legacy_db)
        expect(len(lrows) == 1 and lrows[0]["parts_count"] == 2,
               "旧代 part 表也要数得到语料行数（zcode 形态），实际=%s" % lrows)
        expect(sessions_by_workspace("/wt/nowhere-legacy", legacy_db) == [],
               "旧代库里目录对不上 ⇒ 空列表（不假装有语料）")

    if failures:
        print("host_corpus 自检失败：\n  - " + "\n  - ".join(failures), file=sys.stderr)
        return 1
    print("host_corpus 自检：显式指定/指定宿主/自动探测 + 缺表拒收 + 探测不到明确报错 + 候选顺序 + "
          "按工作区 join 语料会话（新旧两代表 + 旧代 part 表）+ 按 session id 查创建时刻全过")
    return 0


def main() -> None:
    for _stream in (sys.stdout, sys.stderr):
        if _stream is not None and hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="宿主会话库探测（session-distiller 配套）")
    parser.add_argument("--host", choices=list(HOST_ORDER), help="只认该宿主（探测不到就报错，不回退）")
    parser.add_argument("--db", help="显式指定库路径（不合 schema 就报错，不回退）")
    parser.add_argument("--home", help="换掉探测根目录（默认用户主目录）——用于离线夹具与跨机复跑")
    parser.add_argument("--json", action="store_true", help="输出 JSON（默认也输出 JSON）")
    parser.add_argument("--self-test", action="store_true", help="离线夹具回归，不碰真库")
    args = parser.parse_args()

    if args.self_test:
        sys.exit(selftest())

    try:
        info = resolve(explicit=args.db, host=args.host,
                       home=Path(args.home) if args.home else None)
    except CorpusDbError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(2)
    info = dict(info)
    info["ok"] = True
    info["latest_session_at"] = latest_session_time(info["path"])
    print(json.dumps(info, ensure_ascii=False))


if __name__ == "__main__":
    main()
