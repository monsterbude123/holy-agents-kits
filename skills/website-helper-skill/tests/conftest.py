"""tests/ 目录级测试隔离（issue #166）。

隔离从「每用例自觉挂 isolated fixture」改为「结构性保证」——test_profiles.py 实测在
npm 批处理模式 5 败、单跑全绿（本机真实 ~/.publish/config.yaml 与 _PROJECT_ROOT/.agents/.env
泄入），根因是隔离靠用例自觉，漏挂 fixture 的用例直接读真实配置。本文件两层兜底：

1. **导入期**（本文件先于任何测试模块导入执行）：设 PUBLISH_ENV_FILE 指向不存在的临时
   路径——store.py 在**模块导入时**读该环境变量决定 ENV_FILE，test 进程里必须抢在
   `publish.config.store` 首次导入前设置，事后 monkeypatch 改不回导入期已经定值的常量；
2. **每用例**（autouse fixture）：monkeypatch 把 store 的三个路径常量统一改指本用例的
   临时目录，**并删掉 store 回退链读的 SSH/DNS 环境键**（`_STORE_ENV_KEYS`，issue #194
   的同进程污染源）——就算某个用例忘了挂 isolated，也读不到真实用户配置；别的模块导入期
   把 `.agents/.env` 灌进 os.environ 也漏不进来。
"""
from __future__ import annotations

import os
import tempfile

from pathlib import Path

# 导入期兜底：PUBLISH_ENV_FILE 必须在 store 首次导入前设好（见 docstring 第 1 层）。
if "PUBLISH_ENV_FILE" not in os.environ:
    _tmp_env = Path(tempfile.mkdtemp(prefix="whs-test-env-")) / "nonexistent.env"
    os.environ["PUBLISH_ENV_FILE"] = str(_tmp_env)


# store.py 的 SSH/DNS 回退链（publish/config/store.py:99-147）读的是这些键：
# 任何同进程污染（如别的模块导入期把 .agents/.env 灌进 os.environ）都会在这里漏进用例。
_STORE_ENV_KEYS = (
    "SSH_HOST", "SSH_USER", "SSH_PORT", "SSH_KEY_PATH", "SSH_PASSWORD",
    "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ZONE_ID",
    "ALIYUN_DOMAIN", "ALIYUN_ACCESS_KEY_ID", "ALIYUN_ACCESS_KEY_SECRET",
    "DNSPOD_DOMAIN", "DNSPOD_SECRET_ID", "DNSPOD_SECRET_KEY",
)


def _isolate_store(monkeypatch, tmp_path):
    """把 store 的配置路径全部改指本用例临时目录（store 未导入时跳过——没用到的测试不打扰）。"""
    for key in _STORE_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    try:
        from publish.config import store
    except ImportError:
        return
    monkeypatch.setattr(store, "DEFAULT_CONFIG_DIR", tmp_path)
    monkeypatch.setattr(store, "DEFAULT_CONFIG_PATH", tmp_path / "config.yaml")
    monkeypatch.setattr(store, "ENV_FILE", tmp_path / "nonexistent.env")


import pytest


@pytest.fixture(autouse=True)
def _structural_isolation(tmp_path, monkeypatch):
    """目录级 autouse：本目录每个用例（含漏挂 isolated 的）都在隔离态跑。"""
    _isolate_store(monkeypatch, tmp_path)
    yield
