# reuse-check: skills/kb-distill/scripts/distill.py
"""issue #194 同形态残留回归：导入 kb-rag / kb-mcp 脚本不得写 os.environ。

三条黑盒用例：
  1. CWD 祖先链含 .agents/.env（假凭据）时，import ingest, search 不得灌进 os.environ；
  2. 同场景 import kb_mcp 同样不得写入（kb-mcp 独立一条）；
  3. --help 不打印 reuse-check 声明行。
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[3]
_KB_RAG_SCRIPTS = _REPO_ROOT / "skills" / "kb-rag" / "scripts"
_KB_MCP_SCRIPTS = _REPO_ROOT / "skills" / "kb-mcp" / "scripts"

_FAKE_KEYS = ("SSH_HOST", "SSH_PORT", "SSH_USER")
_FAKE_ENV = "SSH_HOST=1.2.3.4\nSSH_PORT=2222\nSSH_USER=fake-user\n"


def _clean_env(scripts_dir: Path) -> dict[str, str]:
    env = dict(os.environ)
    for key in _FAKE_KEYS:
        env.pop(key, None)
    env["PYTHONPATH"] = str(scripts_dir)
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def _import_leak(tmp_path: Path, scripts_dir: Path, modules: str) -> str:
    proj = tmp_path / "proj"
    (proj / ".agents").mkdir(parents=True)
    (proj / ".agents" / ".env").write_text(_FAKE_ENV, encoding="utf-8")
    cwd = proj / "sub" / "deep"
    cwd.mkdir(parents=True)
    code = (
        f"import {modules}; import os; "
        "leaked = sorted(k for k in ('SSH_HOST', 'SSH_PORT', 'SSH_USER') if k in os.environ); "
        "print('LEAKED=' + ','.join(leaked))"
    )
    r = subprocess.run([sys.executable, "-c", code], cwd=str(cwd), env=_clean_env(scripts_dir),
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
    assert r.returncode == 0, (r.stdout, r.stderr)
    assert "LEAKED=" in r.stdout, (r.stdout, r.stderr)
    return r.stdout.split("LEAKED=", 1)[1].strip()


def test_kb_rag_scripts_import_does_not_write_os_environ(tmp_path):
    leaked = _import_leak(tmp_path, _KB_RAG_SCRIPTS, "ingest, search")
    assert leaked == "", f"import ingest/search 把祖先 .agents/.env 灌进了 os.environ: {leaked}"


def test_kb_mcp_script_import_does_not_write_os_environ(tmp_path):
    leaked = _import_leak(tmp_path, _KB_MCP_SCRIPTS, "kb_mcp")
    assert leaked == "", f"import kb_mcp 把祖先 .agents/.env 灌进了 os.environ: {leaked}"


def test_kb_rag_help_does_not_print_reuse_check():
    for name in ("ingest.py", "search.py"):
        r = subprocess.run([sys.executable, str(_KB_RAG_SCRIPTS / name), "--help"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
        assert r.returncode == 0, (r.stdout, r.stderr)
        assert "reuse-check" not in r.stdout, f"{name} --help 打印了声明行: {r.stdout}"
