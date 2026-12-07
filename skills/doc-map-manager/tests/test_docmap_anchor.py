"""build-index 视角锚守卫单测：归一化/首建登记/同视角放行/异视角拒绝/reanchor 清理。
跑法：pytest skills/doc-map-manager/tests/test_docmap_anchor.py（仓库门禁 run-tests 自动发现）。

背景（2026-12-07 事故）：两个执行环境共享同一物理 KB 目录，各以自己的 docs_dir 形态
写同一个 docmap.db，files 主键 (path, source_dir) 复合导致两套行并存互不清除，
查询一半命中报「文件不存在」。守卫：写库前锚校验 + 锚外残留自愈清理。
"""

import importlib.util
import sqlite3
import sys
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "build-index.py"
_spec = importlib.util.spec_from_file_location("build_index", _SCRIPT)
bi = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bi)


def _mk_db(tmp_path: Path) -> sqlite3.Connection:
    return bi._connect_db(tmp_path)


def _insert_file(conn: sqlite3.Connection, path: str, source_dir: str) -> None:
    conn.execute(
        "INSERT INTO files(path, source_dir, mtime, size) VALUES(?,?,0,0)",
        (path, source_dir),
    )
    conn.execute(
        "INSERT INTO tags(file_path, source_dir, tag) VALUES(?,?, 'x')",
        (path, source_dir),
    )
    conn.commit()


def test_norm_perspective_unifies_separators_and_case():
    # Windows 语义：/ 与 \\、大小写差异归一后相等
    assert bi._norm_perspective("D:/x/y") == bi._norm_perspective("d:\\x\\y")
    assert bi._norm_perspective("D:/x/y/") == bi._norm_perspective("D:/x/y")


@pytest.mark.skipif(sys.platform != "win32", reason="反斜杠路径形态仅 Windows 语义")
def test_norm_perspective_win_backslash():
    assert bi._norm_perspective("d:\\x\\y") == bi._norm_perspective("d:/x/y")


def test_first_build_registers_anchor(tmp_path):
    conn = _mk_db(tmp_path)
    d = tmp_path / "docs"
    d.mkdir()
    bi._check_source_anchor(conn, [d])
    row = conn.execute("SELECT value FROM db_meta WHERE key=?", (bi.ANCHOR_KEY,)).fetchone()
    assert row and bi._norm_perspective(str(d)) in [bi._norm_perspective(s) for s in __import__("json").loads(row[0])]
    conn.close()


def test_same_perspective_passes_and_keeps_rows(tmp_path):
    conn = _mk_db(tmp_path)
    d = tmp_path / "docs"
    d.mkdir()
    _insert_file(conn, "a.md", str(d))
    bi._check_source_anchor(conn, [d])  # 首建
    bi._check_source_anchor(conn, [d])  # 同视角复跑：放行，行保留
    assert conn.execute("SELECT count(*) FROM files").fetchone()[0] == 1
    conn.close()


def test_foreign_perspective_rejected_without_reanchor(tmp_path):
    conn = _mk_db(tmp_path)
    d1 = tmp_path / "docs"
    d1.mkdir()
    bi._check_source_anchor(conn, [d1])
    conn.close()
    conn = _mk_db(tmp_path)
    d2 = tmp_path / "elsewhere-docs"
    d2.mkdir()
    with pytest.raises(SystemExit) as ei:
        bi._check_source_anchor(conn, [d2])
    assert ei.value.code == 2  # 环境错误退出码，不写库
    conn.close()


def test_reanchor_switches_perspective_and_purges_old_rows(tmp_path):
    conn = _mk_db(tmp_path)
    d1 = tmp_path / "docs"
    d1.mkdir()
    _insert_file(conn, "old.md", str(d1))
    bi._check_source_anchor(conn, [d1])
    # 模拟异视角脏行（另一个环境写入的）
    d2 = tmp_path / "elsewhere-docs"
    d2.mkdir()
    _insert_file(conn, "dirty.md", str(d2))
    bi._check_source_anchor(conn, [d2], reanchor=True)  # 覆盖锚 + 清旧
    import json
    row = conn.execute("SELECT value FROM db_meta WHERE key=?", (bi.ANCHOR_KEY,)).fetchone()
    assert bi._norm_perspective(str(d2)) in [bi._norm_perspective(s) for s in json.loads(row[0])]
    assert bi._norm_perspective(str(d1)) not in [bi._norm_perspective(s) for s in json.loads(row[0])]
    remain = {r[0] for r in conn.execute("SELECT source_dir FROM files")}
    assert remain == {str(d2)}  # 旧视角行被清，新视角行保留
    conn.close()


def test_purge_covers_all_tables(tmp_path):
    conn = _mk_db(tmp_path)
    d1 = tmp_path / "docs"
    d1.mkdir()
    bi._check_source_anchor(conn, [d1])
    d2 = tmp_path / "other"
    d2.mkdir()
    _insert_file(conn, "a.md", str(d1))
    _insert_file(conn, "b.md", str(d2))
    conn.execute(
        "INSERT INTO links(from_file, from_source_dir, from_line, to_file) VALUES('b.md', ?, 1, 'x')",
        (str(d2),),
    )
    conn.commit()
    purged = bi._purge_foreign_rows(conn, [str(d1)])
    assert purged >= 3  # b.md 的 files+tags+links 至少 3 行
    assert conn.execute("SELECT count(*) FROM files").fetchone()[0] == 1
    assert conn.execute("SELECT count(*) FROM links").fetchone()[0] == 0
    conn.close()
