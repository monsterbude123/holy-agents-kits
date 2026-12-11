#!/usr/bin/env python3
"""Step 1.5 全量工作簇盘点裁决表的机械校验（issue #122 缺口 2）。

漏蒸没有任何机制会暴露——本脚本把 distillation-steps.md §十一 的完整性判据变成可执行的：
  1. 裁决表存在且 ≥1 行；
  2. 每行「裁决」∈ {提炼, 合并, 跳过}；
  3. 每行「本次是否用过」∈ {用过, 只扫过, 没用过}；
  4. 「跳过」行的理由列非空（无理由的跳过 = 漏蒸的藏身处）；
  5. 给 --clusters N 时断言「裁决行数 = 声明的工作簇数」。

I/O 契约：stdout 只输出一行 JSON {ok, rows, problems}；成功 0、失败 1；
stdout 强制 UTF-8（Windows cp1252/gbk 直跑不崩）。--self-test：夹具表跑通五类断言。
"""

from __future__ import annotations

import argparse
import json
import re
import sys

VERDICTS = {"提炼", "合并", "跳过"}
USED = {"用过", "只扫过", "没用过"}

SEP_ROW = re.compile(r"^\|[\s:\-|]+\|\s*$")


def parse_tables(text: str) -> list[dict]:
    """按连续「|」行块切表：每块 {header, rows}。遇非 | 行断表——
    裁决表常与评分表等同居一个文件（审核清算 M2：先前不按边界截断，后续表全并入）。"""
    tables: list[dict] = []
    current: dict | None = None
    for ln in text.splitlines():
        if ln.strip().startswith("|"):
            if SEP_ROW.match(ln):
                continue
            cells = [c.strip() for c in ln.strip().strip("|").split("|")]
            if current is None:
                current = {"header": cells, "rows": []}
            elif len(current["rows"]) >= 500:
                tables.append(current)
                current = {"header": cells, "rows": []}
            else:
                current["rows"].append(cells)
        elif current is not None:
            tables.append(current)
            current = None
    if current is not None:
        tables.append(current)
    return tables


def pick_warden_table(tables: list[dict]) -> dict | None:
    """按表头选裁决表（含 工作簇+裁决 列的第一张）；都不是则退回首张。"""
    for t in tables:
        head = "".join(t["header"])
        if "工作簇" in head and "裁决" in head:
            return t
    return tables[0] if tables else None


def check(text: str, clusters: int | None) -> dict:
    problems: list[str] = []
    table = pick_warden_table(parse_tables(text))
    rows = table["rows"] if table else []
    if not rows:
        return {"ok": False, "rows": 0, "problems": ["找不到裁决表（需要 markdown 表格，表头含 工作簇/裁决/本次是否用过 列）"]}
    for i, cells in enumerate(rows, 1):
        where = f"第 {i} 行"
        if len(cells) < 5:
            problems.append(f"{where}：列数不足 5（应为 工作簇/主题指纹/裁决/本次是否用过/去向或跳过理由）")
            continue
        verdict, used, reason = cells[2], cells[3], cells[4]
        if verdict not in VERDICTS:
            problems.append(f"{where}：裁决「{verdict}」不合法（只认 {'/'.join(sorted(VERDICTS))}）")
        if used not in USED:
            problems.append(f"{where}：「本次是否用过」「{used}」不合法（只认 {'/'.join(sorted(USED))}）")
        if verdict == "跳过" and not reason:
            problems.append(f"{where}：跳过必须带非空理由（无理由的跳过 = 漏蒸的藏身处）")
    if clusters is not None and len(rows) != clusters:
        problems.append(f"裁决行数 {len(rows)} ≠ 声明的工作簇数 {clusters}——多簇会话漏锚定指纹是漏蒸主因")
    return {"ok": not problems, "rows": len(rows), "problems": problems}


def selftest() -> None:
    header = "| 工作簇 | 主题指纹（一句话） | 裁决 | 本次是否用过 | 去向 / 跳过理由 |\n|---|---|---|---|---|\n"
    clean = header + (
        "| 研究 | 跨会话聚类同一根因 | 提炼 | 用过 | 进 Step 2 |\n"
        "| 文档 | 一次性改稿 | 跳过 | 没用过 | 无复用面 |\n"
    )
    r = check(clean, 2)
    if not (r["ok"] and r["rows"] == 2):
        _fail("干净样例应通过", r)

    # 表边界（审核清算 M2）：同文件后续评分表不并入；裁决表不在首位时按表头选表
    scoring = "| 维度 | 得分 |\n|---|---|\n| 验证性 | 4 |\n| 具体性 | 3 |\n"
    r = check(clean + "\n" + scoring, 2)
    if not (r["ok"] and r["rows"] == 2):
        _fail("后续评分表不应并入数据行", r)
    r = check(scoring + "\n" + clean, 2)
    if not (r["ok"] and r["rows"] == 2):
        _fail("裁决表非首表时应按表头选中", r)

    bad = header + (
        "| 研究 | a | 收编 | 用过 | x |\n"
        "| 部署 | b | 提炼 | 看过 | y |\n"
        "| 文档 | c | 跳过 | 没用过 |  |\n"
    )
    r = check(bad, None)
    if r["ok"] or len(r["problems"]) != 3:
        _fail("三类违规应各抓一条（裁决不合法/用过列不合法/跳过无理由）", r)

    r = check(clean, 4)
    if r["ok"] or "裁决行数" not in r["problems"][0]:
        _fail("行数 ≠ 簇数应被点名", r)

    r = check("没有表格的文本", None)
    if r["ok"]:
        _fail("无表应报问题", r)

    print("check_warden_table 自检：干净放行 + 四类违规抓取全过")
    sys.exit(0)


def _fail(name: str, got: dict) -> None:
    print(f"check_warden_table 自检失败：{name}\n  got = {json.dumps(got, ensure_ascii=False)}", file=sys.stderr)
    sys.exit(1)


def main() -> None:
    for _stream in (sys.stdout, sys.stderr):
        if _stream is not None and hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="Step 1.5 裁决表机械校验（session-distiller 配套）")
    parser.add_argument("--file", help="裁决表所在 markdown 文件路径")
    parser.add_argument("--clusters", type=int, default=None, help="声明的工作簇数（给=断言行数一致）")
    parser.add_argument("--self-test", action="store_true", help="夹具回归，不需要 --file")
    args = parser.parse_args()

    if args.self_test:
        selftest()
    if not args.file:
        reply_fail("缺 --file（或用 --self-test）")
    try:
        with open(args.file, encoding="utf-8") as f:
            text = f.read()
    except OSError as exc:
        reply_fail(f"读不了裁决表文件：{exc}")
    result = check(text, args.clusters)
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    sys.exit(0 if result["ok"] else 1)


def reply_fail(msg: str) -> None:
    sys.stdout.write(json.dumps({"ok": False, "rows": 0, "problems": [msg]}, ensure_ascii=False) + "\n")
    sys.exit(1)


if __name__ == "__main__":
    main()
