"""SSH 池 / DNS 池 —— 多套机器 + 多套域名的选套行为。

覆盖：
  - 池条目的存/取往返
  - 选套规则：指定名字 / 只有一套自动选 / 多套报错并列出 / 名字不存在报错
  - 池条目自包含（不回退默认套或 .env 的字段）
  - 掩码：profiles 列表与 config show 都不回显密钥值

跑法：python -m pytest tests/test_profiles.py -v
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

_HERE = Path(__file__).resolve().parent
_SKILL_ROOT = _HERE.parent
sys.path.insert(0, str(_SKILL_ROOT))

from publish.config import store
from publish.models import DnsProvider, SshConfig, DnsConfig


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    """把配置目录指向临时目录，测试不碰真实的 ~/.publish/config.yaml。"""
    cfg = tmp_path / "config.yaml"
    monkeypatch.setattr(store, "DEFAULT_CONFIG_PATH", cfg)
    monkeypatch.setattr(store, "DEFAULT_CONFIG_DIR", tmp_path)
    # 默认套（.env 回退）也隔离掉，避免读到本机真实凭据
    monkeypatch.setattr(store, "ENV_FILE", tmp_path / "nonexistent.env")
    return cfg


def _write_ssh(name, host, user="root", port=22, key=None, password=None):
    store.save_ssh_profile(name, SshConfig(
        host=host, user=user, port=port,
        key_path=Path(key) if key else None, password=password,
    ))


def _write_dns(name, domain, provider=DnsProvider.ALIYUN, **creds):
    store.save_dns_profile(name, DnsConfig(
        provider=provider, api_token=creds.get("api_token", ""),
        zone_id=creds.get("zone_id"), domain=domain,
        access_key_id=creds.get("access_key_id"), access_key_secret=creds.get("access_key_secret"),
        secret_id=creds.get("secret_id"), secret_key=creds.get("secret_key"),
    ))


class TestPoolRoundTrip:
    """池条目的存/取往返。"""

    def test_ssh_profile_roundtrip(self, isolated):
        _write_ssh("hk-bastion", "1.2.3.4", user="ubuntu", port=2222, key="~/.ssh/id_rsa")
        cfg, name = store.resolve_ssh_profile("hk-bastion")
        assert name == "hk-bastion"
        assert cfg.host == "1.2.3.4"
        assert cfg.user == "ubuntu"
        assert cfg.port == 2222
        assert cfg.key_path is not None

    def test_dns_profile_roundtrip(self, isolated):
        _write_dns("site-com", "example.com", access_key_id="AKID", access_key_secret="SECRET")
        cfg, name = store.resolve_dns_profile("site-com")
        assert name == "site-com"
        assert cfg.provider == DnsProvider.ALIYUN
        assert cfg.domain == "example.com"
        assert cfg.access_key_id == "AKID"

    def test_two_pools_are_independent(self, isolated):
        """SSH 与域名是两个独立池 —— 可以自由组合，不绑定。"""
        _write_ssh("machine-a", "1.1.1.1")
        _write_ssh("machine-b", "2.2.2.2")
        _write_dns("domain-x", "x.com", access_key_id="a", access_key_secret="b")
        _write_dns("domain-y", "y.com", access_key_id="c", access_key_secret="d")
        ssh, _ = store.resolve_ssh_profile("machine-b")
        dns, _ = store.resolve_dns_profile("domain-x")
        assert ssh.host == "2.2.2.2"
        assert dns.domain == "x.com"


class TestSelectionRules:
    """选套规则。"""

    def test_single_entry_auto_selected(self, isolated):
        """池里只有一套时，没给名字就自动用这一套。"""
        _write_ssh("only", "1.2.3.4")
        cfg, name = store.resolve_ssh_profile(None)
        assert name == "only"
        assert cfg.host == "1.2.3.4"

    def test_multiple_entries_without_name_raises(self, isolated):
        """多于一套且没指定 ⇒ 报错并列出可选（调用方去问用户），不猜。"""
        _write_ssh("a", "1.1.1.1")
        _write_ssh("b", "2.2.2.2")
        with pytest.raises(store.ProfileError) as exc:
            store.resolve_ssh_profile(None)
        assert exc.value.choices == ["a", "b"]
        assert "多套" in exc.value.message

    def test_unknown_name_raises_with_choices(self, isolated):
        """给了不存在的名字 ⇒ 报错并列出可选。"""
        _write_ssh("a", "1.1.1.1")
        _write_ssh("b", "2.2.2.2")
        with pytest.raises(store.ProfileError) as exc:
            store.resolve_ssh_profile("nope")
        assert "nope" in exc.value.message
        assert exc.value.choices == ["a", "b"]

    def test_empty_pool_raises(self, isolated):
        """池为空 ⇒ 报错并告诉怎么建。"""
        with pytest.raises(store.ProfileError) as exc:
            store.resolve_ssh_profile(None)
        assert "空" in exc.value.message

    def test_dns_pool_ambiguous_raises(self, isolated):
        _write_dns("x", "x.com", access_key_id="a", access_key_secret="b")
        _write_dns("y", "y.com", access_key_id="c", access_key_secret="d")
        with pytest.raises(store.ProfileError) as exc:
            store.resolve_dns_profile(None)
        assert exc.value.choices == ["x", "y"]


class TestPoolIsSelfContained:
    """池条目自包含 —— 不从默认套或 .env 悄悄继承字段。

    多套凭据并存时，从默认套继承字段会指向错的机器/域名，必须显式。
    """

    def test_named_entry_does_not_inherit_default(self, isolated):
        store.save_ssh_config(SshConfig(host="default-host", user="default-user"))
        _write_ssh("other", "other-host", user="other-user")
        cfg, name = store.resolve_ssh_profile("other")
        assert name == "other"
        assert cfg.host == "other-host"
        assert cfg.user == "other-user"

    def test_default_profile_is_top_level_config(self, isolated):
        """顶层 ssh/dns 仍然作为 default 套可用（向后兼容）。"""
        store.save_ssh_config(SshConfig(host="legacy-host", user="legacy"))
        pool = store.list_ssh_profiles()
        assert "default" in pool
        assert pool["default"].host == "legacy-host"

    def test_incomplete_entry_is_not_listed(self, isolated):
        """缺 host/user 的条目不进池（避免选到半套配置）。"""
        store.save_config({"ssh_profiles": {"broken": {"user": "nobody"}}})
        assert "broken" not in store.list_ssh_profiles()

    def test_dns_entry_missing_creds_is_not_listed(self, isolated):
        """缺该 provider 必需凭据的条目不进池。"""
        store.save_config({"dns_profiles": {"noak": {"provider": "aliyun", "domain": "x.com"}}})
        assert "noak" not in store.list_dns_profiles()


class TestNoSecretLeak:
    """掩码：列表与摘要都不回显密钥值。"""

    def test_describe_ssh_has_no_password(self):
        from publish.cli_helpers import describe_ssh
        cfg = SshConfig(host="1.2.3.4", user="root", password="SUPERSECRET")
        text = describe_ssh(cfg)
        assert "SUPERSECRET" not in text
        assert "1.2.3.4" in text

    def test_describe_dns_has_no_secret(self):
        from publish.cli_helpers import describe_dns
        cfg = DnsConfig(
            provider=DnsProvider.ALIYUN, api_token="",
            domain="example.com", access_key_id="AKIDREAL", access_key_secret="SECRETREAL",
        )
        text = describe_dns(cfg)
        assert "AKIDREAL" not in text
        assert "SECRETREAL" not in text
        assert "example.com" in text
