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

# 语料真源必须有的表（session/message/part：zcode 与 opencode 同构，载荷在 data JSON 列）。
REQUIRED_TABLES = ("session", "message", "part")

# 候选宿主（顺序 = 探测优先级：当前宿主在前）。不含 rune —— 它没有 session 表（H3）。
HOST_ORDER = ("opencode", "zcode")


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
    missing = [t for t in REQUIRED_TABLES if t not in tables]
    if missing:
        info["reason"] = "schema 不合：缺表 %s（不是语料真源）" % "、".join(missing)
        return info
    info["ok"] = True
    info["reason"] = "schema 合（session/message/part 齐）"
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

    if failures:
        print("host_corpus 自检失败：\n  - " + "\n  - ".join(failures), file=sys.stderr)
        return 1
    print("host_corpus 自检：显式指定/指定宿主/自动探测 + 缺表拒收 + 探测不到明确报错 + 候选顺序全过")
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
