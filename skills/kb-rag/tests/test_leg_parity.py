# kb-rag 两腿边界对账（机器门禁）：向量腿（ingest.SKIP_DIRS）索引什么，关键词腿
# （search.LEG_SKIP_DIRS）就扫什么——任何一边多跳目录都会造成「向量腿能中、关键词腿
# 无命中」的静默不一致。实测案例：search 侧单边跳过 "study/"，media-study 产物 study/
# 目录只进向量腿（2026-12 修复前）。
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from ingest import SKIP_DIRS  # noqa: E402
from search import LEG_SKIP_DIRS  # noqa: E402


def test_leg_skip_sets_aligned():
    assert LEG_SKIP_DIRS == SKIP_DIRS, (
        f"两腿 skip 集漂移：search={sorted(LEG_SKIP_DIRS)} vs ingest={sorted(SKIP_DIRS)}"
        "——改任一侧的目录跳过集时，必须两侧同批改"
    )
