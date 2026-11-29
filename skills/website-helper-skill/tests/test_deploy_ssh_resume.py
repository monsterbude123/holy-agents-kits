"""断点续传决策表 —— 2026-10-31 真实事故的回归测试。

事故形态：远端 /opt/vvicat-23000-compose.yml 是上一版同名文件（内容已变），
旧逻辑「取远端字节数当续传起点 + 以追加模式写入」⇒ 远端被拼成
「旧版前 2228 字节 + 新版 434 字节尾巴」⇒ compose 报
`yaml: line 58, column 27: mapping values are not allowed in this context`。

测试三态（AGENTS.md §2.4 Gate 自验收强制）:
  - PASS 态: 期望行为命中
  - BLOCK 态: 期望被拒（反例）
  - 边界态: 边界情况

跑法: python -m pytest tests/test_deploy_ssh_resume.py -v
"""
from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest

_HERE = Path(__file__).resolve().parent
_SKILL_ROOT = _HERE.parent
sys.path.insert(0, str(_SKILL_ROOT))


def _load_deploy_ssh():
    """加载 scripts/deploy-ssh.py。

    paramiko 真装了就用真的；没装才打桩（测试机不一定装了 paramiko）。
    ⚠️ 打桩必须补齐 publish.ssh.client 要的符号，且只在真 import 失败时才替换 sys.modules
    —— 否则桩会污染同批次的其它测试模块（publish.ssh.client 导入 paramiko 的具名符号）。
    """
    try:
        import paramiko  # noqa: F401
    except ImportError:
        stub = types.ModuleType("paramiko")
        stub.SSHClient = object
        stub.AutoAddPolicy = object
        stub.SFTPError = type("SFTPError", (Exception,), {})
        stub.SSHException = type("SSHException", (Exception,), {})
        stub.AuthenticationException = type("AuthenticationException", (Exception,), {})
        stub.Transport = object
        sys.modules["paramiko"] = stub

    target = _SKILL_ROOT / "scripts" / "deploy-ssh.py"
    spec = importlib.util.spec_from_file_location("deploy_ssh", target)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_mod = _load_deploy_ssh()
_resume_plan = _mod._resume_plan


@pytest.fixture
def local_file(tmp_path):
    """写一个文件，返回其路径。每次调用必须是**不同文件**（同名会互相覆盖）。"""
    counter = {"n": 0}

    def _make(data: bytes):
        counter["n"] += 1
        p = tmp_path / f"f{counter['n']}.bin"
        p.write_bytes(data)
        return p

    return _make


def _reader(path):
    """模拟 SFTP 的**同一个**顺序读句柄（每次另开句柄会回到偏移 0）。"""
    fh = open(path, "rb")

    def _read(want):
        return fh.read(want)

    _read.close = fh.close  # type: ignore[attr-defined]
    return _read


class TestResumePlan:
    """_resume_plan 决策表：5 种远端/本地字节关系。"""

    def test_block_same_name_different_content_restarts(self, local_file):
        """BLOCK 态（事故形态）: 远端同名但内容不同 ⇒ restart(0)，不追加。"""
        local = local_file(b"A" * 1000 + b"NEW-VERSION-TAIL")
        remote = local_file(b"OLD" * 100 + b"OLD-TAIL")  # 同名不同内容
        reader = _reader(remote)
        try:
            plan, off = _resume_plan(reader, str(local), remote.stat().st_size,
                                     local.stat().st_size)
        finally:
            reader.close()
        assert (plan, off) == ("restart", 0)

    def test_pass_remote_is_true_prefix_resumes(self, local_file):
        """PASS 态: 远端确实是本地的真前缀 ⇒ resume(远端长度)。"""
        content = b"A" * 1000 + b"NEW-VERSION-TAIL"
        local = local_file(content)
        remote = local_file(content[:400])
        reader = _reader(remote)
        try:
            plan, off = _resume_plan(reader, str(local), 400, len(content))
        finally:
            reader.close()
        assert (plan, off) == ("resume", 400)

    def test_pass_identical_skips(self, local_file):
        """PASS 态: 远端与本地等长且逐字节相同 ⇒ skip。"""
        content = b"identical payload"
        local = local_file(content)
        remote = local_file(content)
        reader = _reader(remote)
        try:
            plan, _ = _resume_plan(reader, str(local), len(content), len(content))
        finally:
            reader.close()
        assert plan == "skip"

    def test_edge_remote_longer_truncates(self, local_file):
        """边界态: 远端比本地长（本地是远端的真前缀）⇒ truncate(本地大小)。"""
        content = b"A" * 1000 + b"TAIL"
        local = local_file(content)
        remote = local_file(content + b"EXTRA")
        reader = _reader(remote)
        try:
            plan, off = _resume_plan(reader, str(local), len(content) + 5, len(content))
        finally:
            reader.close()
        assert (plan, off) == ("truncate", len(content))

    def test_edge_remote_missing_restarts(self, local_file):
        """边界态: 远端不存在（0 字节）⇒ 从头传。"""
        local = local_file(b"payload")
        plan, off = _resume_plan(lambda want: b"", str(local), 0, local.stat().st_size)
        assert (plan, off) == ("restart", 0)


class TestRemoteCommandExitCode:
    """远端命令退出码必须被取回 —— 2026-10-31 事故的第二个半边。"""

    def test_run_returns_exit_code_and_stdout(self):
        """run() 返回 (退出码, stdout)：非 0 退出码不得被吞掉。"""
        import inspect

        src = inspect.getsource(_mod)
        assert "recv_exit_status" in src, "run() 必须取回远端退出码"
        # docker load 与 compose up 两处都要判 rc
        assert src.count("rc != 0") >= 2, "docker load / compose up 两处都必须判退出码"


# ───────────────── SFTP 级行为：上传后远端字节必须与本地一致 ─────────────────

REMOTE_PATH = "/remote/compose.yml"


class _FakeFile:
    """最小 SFTP 文件句柄，够 upload_resume 用。语义按真实 SFTP 对齐：
    'ab' 永远追加到末尾（不按本地位置），'wb' 打开即截断，'r+b' 可 truncate。"""

    def __init__(self, remote, path, mode):
        self.remote = remote
        self.path = path
        self.mode = mode
        self.buf = bytearray(remote.files.get(path, b""))
        self.pos = 0
        if "w" in mode and "a" not in mode:
            self.buf = bytearray()  # 'wb' 截断
        elif "a" in mode:
            self.pos = len(self.buf)

    def read(self, n=-1):
        if n < 0:
            n = len(self.buf) - self.pos
        chunk = bytes(self.buf[self.pos:self.pos + n])
        self.pos += len(chunk)
        return chunk

    def write(self, data):
        if "a" in self.mode:
            self.buf.extend(data)  # 追加：永远写到最后
            self.pos = len(self.buf)
            return len(data)
        self.buf[self.pos:self.pos + len(data)] = data
        self.pos += len(data)
        return len(data)

    def truncate(self, size=None):
        if size is None:
            size = self.pos
        del self.buf[size:]

    def close(self):
        if "+" in self.mode or "w" in self.mode or "a" in self.mode:
            self.remote.files[self.path] = bytes(self.buf)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


class _FakeRemote:
    """SFTPClient 存根：文件放内存字典，可模拟 remove 失败（权限/占用），
    并记录每次 open 的模式 —— 用来断言**走了哪条分支**。"""

    def __init__(self, files=None, remove_fails=False):
        self.files = dict(files or {})
        self.remove_fails = remove_fails
        self.opened = []  # 每次 open 的模式序列

    def stat(self, path):
        if path not in self.files:
            raise FileNotFoundError(path)
        return SimpleNamespace(st_size=len(self.files[path]))

    def open(self, path, mode="r"):
        self.opened.append(mode)
        return _FakeFile(self, path, mode)

    def remove(self, path):
        if self.remove_fails:
            raise PermissionError(f"cannot remove {path}")
        del self.files[path]

    def close(self):
        pass


class _FakeCli:
    def __init__(self, remote):
        self.remote = remote

    def open_sftp(self):
        return self.remote

    def close(self):
        pass

    def connect(self, **kw):
        pass

    def get_transport(self):
        return None


class TestUploadResumeEndState:
    """upload_resume 跑完后，远端文件的**最终字节**必须与本地一致。"""

    def _upload(self, remote, local_path):
        ok = _mod.upload_resume(
            _FakeCli(remote), {}, str(local_path), REMOTE_PATH,
            max_attempts=1, label="compose ",
        )
        assert ok
        return remote.files[REMOTE_PATH]

    def test_block_remove_fails_does_not_append(self, local_file):
        """BLOCK 态: 远端删不掉（权限）时也必须覆盖写，不能退回追加 ——
        追加就等于把「旧内容 + 新尾巴」又拼一遍，正是本次要修的 bug。"""
        content = b"NEW-VERSION" * 50
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: b"OLD-VERSION" * 50}, remove_fails=True)
        assert self._upload(remote, local) == content

    def test_block_same_name_different_content_replaced(self, local_file):
        """BLOCK 态（事故形态）: 远端同名但内容不同 ⇒ 远端被替换成本地那份。"""
        content = b"NEW-VERSION" * 50
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: b"OLD-VERSION" * 50})
        assert self._upload(remote, local) == content

    def test_pass_true_prefix_resumed_to_local(self, local_file):
        """PASS 态: 远端是本地真前缀 ⇒ 续传后远端 == 本地。"""
        content = b"A" * 1000 + b"NEW-VERSION-TAIL"
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: content[:400]})
        assert self._upload(remote, local) == content

    def test_edge_remote_longer_truncated_to_local(self, local_file):
        """边界态: 远端比本地长 ⇒ 截断后远端 == 本地（多出的尾巴不能留）。"""
        content = b"A" * 1000 + b"TAIL"
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: content + b"EXTRA"})
        assert self._upload(remote, local) == content

    def test_edge_identical_is_noop(self, local_file):
        """边界态: 远端已等于本地 ⇒ 不重传，远端内容不变。"""
        content = b"identical payload"
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: content})
        assert self._upload(remote, local) == content


class TestUploadResumeTakesTheRightBranch:
    """断言**走了哪条分支**。

    只断言「远端最终字节 == 本地」是不够的：决策表整张失效、每次都退化成
    restart+覆盖写时，那个断言照样成立（对的原因是错的）。
    这里断言每次 open 的模式序列 —— 它能区分四条分支。
    """

    def _upload(self, remote, local_path):
        ok = _mod.upload_resume(
            _FakeCli(remote), {}, str(local_path), REMOTE_PATH,
            max_attempts=1, label="compose ",
        )
        assert ok
        return remote.opened

    def test_true_prefix_resumes_by_append(self, local_file):
        """真前缀 ⇒ 读('rb') + 追加('ab')，不能覆盖写。"""
        content = b"A" * 1000 + b"TAIL"
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: content[:400]})
        opened = self._upload(remote, local)
        assert "rb" in opened, "必须先读远端前缀做校验"
        assert opened[-1] == "ab", "真前缀应续传追加，不是覆盖写"
        assert "wb" not in opened, "真前缀不该走覆盖写（那会丢掉已传部分）"

    def test_identical_is_skipped_without_writing(self, local_file):
        """远端已等于本地 ⇒ 只读校验，不写。"""
        content = b"identical payload"
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: content})
        opened = self._upload(remote, local)
        assert opened == ["rb"], f"skip 分支不该写任何东西，实得 {opened}"

    def test_remote_longer_truncates_without_overwrite(self, local_file):
        """远端比本地长 ⇒ 读 + 截断('r+b')，不该覆盖写。"""
        content = b"A" * 1000 + b"TAIL"
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: content + b"EXTRA"})
        opened = self._upload(remote, local)
        assert "r+b" in opened, "多出的尾巴应靠 truncate 处理"
        assert "wb" not in opened, "截断分支不该退化成覆盖写"

    def test_different_content_overwrites(self, local_file):
        """同名但内容不同 ⇒ 读 + 覆盖写('wb')。"""
        content = b"NEW-VERSION" * 50
        local = local_file(content)
        remote = _FakeRemote({REMOTE_PATH: b"OLD-VERSION" * 50})
        opened = self._upload(remote, local)
        assert opened == ["rb", "wb"], f"应是 校验+覆盖写，实得 {opened}"

    def test_missing_remote_uploads_with_write(self, local_file):
        """远端不存在 ⇒ 直接写，不该做前缀校验读取。"""
        content = b"brand new"
        local = local_file(content)
        remote = _FakeRemote({})
        opened = self._upload(remote, local)
        assert "rb" not in opened, "远端不存在时不该去读"
        assert opened[-1] in ("wb", "ab"), f"应走写入分支，实得 {opened}"

