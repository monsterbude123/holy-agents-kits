"""issue #39 回归测试 —— scaffold 页脚不再硬编码本仓来源，门禁按模式分级。

跑法: pytest skills/skill-creator-v2/tests/test_scaffold_footer.py -v
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_SCRIPTS = _HERE.parent / "scripts"
sys.path.insert(0, str(_SCRIPTS))

from skill_schema import FEEDBACK_URL, validate_skill  # noqa: E402
from scaffold_skill import build_feedback_line  # noqa: E402

SCAFFOLD = _SCRIPTS / "scaffold_skill.py"
KIT_ISSUES = "https://github.com/monsterbude123/holy-agents-kits/issues/new"


def _scaffold(tmp: Path, name: str, *extra: str) -> Path:
    """在 tmp/skills 下生成骨架，返回 SKILL.md 路径。"""
    skill_dir = tmp / "skills" / name
    r = subprocess.run(
        [sys.executable, str(SCAFFOLD), str(tmp / "skills"), name,
         "--description", "issue #39 回归测试用的自产技能骨架，描述凑满四十个字符长度。",
         *extra],
        capture_output=True, text=True,
    )
    assert r.returncode == 0, r.stderr
    assert (skill_dir / "SKILL.md").is_file()
    return skill_dir / "SKILL.md"


def _footer_codes(md: Path, repo_mode: bool):
    info = validate_skill(md.parent, require_feedback=True, repo_mode=repo_mode)
    return [(i.level, i.code) for i in info.issues
            if i.code.startswith("feedback.footer")]


def test_build_feedback_line_forms():
    with_source = build_feedback_line(KIT_ISSUES)
    assert with_source.startswith("> 反馈：")
    assert KIT_ISSUES in with_source
    neutral = build_feedback_line("")
    assert neutral.startswith("> 反馈：")
    assert "holy-agents-kits" not in neutral  # 不再误标本仓来源
    assert "<你的反馈渠道>" in neutral


def test_scaffold_with_source_passes_repo_mode(tmp_path):
    md = _scaffold(tmp_path, "src-skill", "--source", KIT_ISSUES)
    assert FEEDBACK_URL in md.read_text(encoding="utf-8")
    assert ("error", "feedback.footer") not in _footer_codes(md, repo_mode=True)


def test_scaffold_neutral_placeholder_rejected_in_repo_mode(tmp_path):
    """防 re-scaffold 静默换页脚:仓扫下中性占位必须报 error。"""
    md = _scaffold(tmp_path, "repo-skill")
    assert "holy-agents-kits" not in md.read_text(encoding="utf-8")
    assert ("error", "feedback.footer") in _footer_codes(md, repo_mode=True)


def test_scaffold_neutral_placeholder_only_warns_standalone(tmp_path):
    """单技能校验(用户自产场景):中性占位只 warn,不再两难。"""
    md = _scaffold(tmp_path, "user-skill")
    codes = _footer_codes(md, repo_mode=False)
    assert ("error", "feedback.footer") not in codes
    assert ("warn", "feedback.footer-source") in codes
