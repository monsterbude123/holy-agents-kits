# reuse-check: skills/kb-distill/scripts/distill.py
"""issue #194 回归：跨技能环境隔离（导入期 .env 污染 / SSH 键回退）。

两条黑盒用例：
  1. distill 模块导入期不得把 CWD 祖先链的 .agents/.env 灌进 os.environ；
  2. 进程环境里已被灌入 SSH 键时，本目录选套用例仍全绿（conftest 隔离生效）。
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[3]
_DISTILL_SCRIPTS = _REPO_ROOT / "skills" / "kb-distill" / "scripts"
_PROFILES_TEST = Path(__file__).resolve().parent / "test_profiles.py"

_SSH_KEYS = ("SSH_HOST", "SSH_USER", "SSH_PORT", "SSH_KEY_PATH", "SSH_PASSWORD")


def _clean_env() -> dict[str, str]:
    env = dict(os.environ)
    env.pop("PUBLISH_ENV_FILE", None)
    for key in _SSH_KEYS:
        env.pop(key, None)
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def test_import_distill_does_not_load_ancestor_dotenv_into_environ(tmp_path):
    """CWD 祖先链含 .agents/.env 时，import distill 不得改变进程环境（issue #194 第 1 环）。"""
    proj = tmp_path / "proj"
    (proj / ".agents").mkdir(parents=True)
    (proj / ".agents" / ".env").write_text(
        "SSH_HOST=1.2.3.4\nSSH_USER=root\nSSH_PORT=22\n", encoding="utf-8"
    )
    code = (
        "import os, sys; "
        f"sys.path.insert(0, {str(_DISTILL_SCRIPTS)!r}); "
        "import distill; "
        "leaked = sorted(k for k in ('SSH_HOST', 'SSH_USER', 'SSH_PORT') if k in os.environ); "
        "print('LEAKED=' + ','.join(leaked))"
    )
    r = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(proj),
        env=_clean_env(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=60,
    )
    assert r.returncode == 0, (r.stdout, r.stderr)
    assert "LEAKED=" in r.stdout, (r.stdout, r.stderr)
    leaked = r.stdout.split("LEAKED=", 1)[1].strip()
    assert leaked == "", f"import distill 把祖先 .agents/.env 灌进了 os.environ: {leaked}"


def test_selection_rules_stay_green_with_ssh_env_pollution():
    """进程环境里先被灌入 SSH 键时，选套用例仍全绿（conftest 兜底隔离，issue #194 第 3 环）。"""
    env = _clean_env()
    env.update({
        "SSH_HOST": "1.2.3.4",
        "SSH_USER": "root",
        "SSH_PORT": "22",
        "SSH_KEY_PATH": "~/.ssh/id_rsa",
        "SSH_PASSWORD": "polluted",
    })
    r = subprocess.run(
        [sys.executable, "-m", "pytest", str(_PROFILES_TEST), "-q"],
        cwd=str(_REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )
    assert r.returncode == 0, f"污染态下选套用例应全绿：\n{r.stdout}\n{r.stderr}"
