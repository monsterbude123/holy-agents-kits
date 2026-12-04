"""validate_jenkinsfile.py 的 post 定位回归（issue #64）。

裸 `text.find("post")` 会命中 stages 区间内的普通词（注释、`postgres://` 等小写 post 字样），
误报 `structure.post_in_stages`；修复后按行首块关键字锚定（`^[ \t]*post[ \t]*{`）。
两个用例分别锁住「不误报」与「不漏报」两面。
"""

import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "validate_jenkinsfile.py"


def run_validator(text: str) -> str:
    with tempfile.NamedTemporaryFile(
        "w", suffix=".Jenkinsfile", delete=False, encoding="utf-8"
    ) as f:
        f.write(text)
        path = f.name
    try:
        r = subprocess.run(
            [sys.executable, str(SCRIPT), path],
            capture_output=True,
            text=True,
            # 必须显式指定编码：text=True 默认用 locale.getpreferredencoding()，
            # Windows 上是 cp1252 —— 脚本输出 UTF-8 中文时直接 UnicodeDecodeError，
            # r.stdout 变 None → `r.stdout + r.stderr` 抛 TypeError（Linux/macOS 默认 UTF-8，不会暴露）。
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
        return r.stdout + r.stderr
    finally:
        Path(path).unlink(missing_ok=True)


def test_comment_or_url_post_not_flagged():
    """stages 内的小写 post 字样（注释/postgres://）不误报 structure.post_in_stages。"""
    out = run_validator(
        """pipeline {
    agent any
    stages {
        stage('smoke') {
            steps {
                // post 到消息总线
                sh 'psql postgres://bus@db:5432/bus'
            }
        }
    }
}
"""
    )
    assert "structure.post_in_stages" not in out, out


def test_real_post_in_stages_still_flagged():
    """post 块真写在 stage 内仍要检出（防修复把检出能力砍掉）。"""
    out = run_validator(
        """pipeline {
    agent any
    stages {
        stage('x') {
            post { always { echo 'cleanup' } }
            steps { echo 'hi' }
        }
    }
}
"""
    )
    assert "structure.post_in_stages" in out, out
