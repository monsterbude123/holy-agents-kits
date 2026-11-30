#!/usr/bin/env python3
"""study-plan 产物自检入口——薄指针，实现在 media-study 技能（单一事实来源）。

用法与 media-study/scripts/check-output.py 完全一致（note-only 自动降级）。
"""
import runpy
import sys
from pathlib import Path


def _resolve() -> str:
    here = Path(__file__).resolve()
    # 仓内 skills/ 平级 与 全局安装 ~/.agents/skills/ 平级，同一形态：兄弟技能目录
    cand = here.parents[1].parent / "media-study" / "scripts" / "check-output.py"
    if cand.is_file():
        return str(cand)
    raise SystemExit(
        "找不到 media-study 的 check-output.py（本脚本只是指针，本体随 media-study 技能分发）"
    )


if __name__ == "__main__":
    runpy.run_path(_resolve(), run_name="__main__")
