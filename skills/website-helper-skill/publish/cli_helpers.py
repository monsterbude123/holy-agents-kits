"""Layer 4 helpers — pure functions used by typer commands but not in actions.

Things here are CLI-shape utilities (formatting, dispatch tables) that don't
fit the Pipeline/Action layer. They stay separate from ``cli.py`` to keep the
router file readable.

This module is intentionally thin (~40 lines).
"""
from __future__ import annotations

from publish.dns.base import (
    AbstractDnsProvider,
    AliyunProvider,
    CloudflareProvider,
    DnspodProvider,
)
from publish.models import DnsConfig, DnsProvider, SshConfig


def get_dns_provider(config: DnsConfig) -> AbstractDnsProvider:
    """Dispatch table from DnsConfig to concrete provider instance.

    Was a private function ``_get_dns_provider`` inside cli.py — promoted
    here so actions/ can also resolve providers in tests.
    """
    if config.provider == DnsProvider.CLOUDFLARE:
        if not config.zone_id:
            raise ValueError("Cloudflare 需要 zone_id")
        return CloudflareProvider(api_token=config.api_token, zone_id=config.zone_id)
    if config.provider == DnsProvider.ALIYUN:
        return AliyunProvider(
            access_key_id=config.access_key_id or "",
            access_key_secret=config.access_key_secret or "",
            domain=config.domain or "",
        )
    if config.provider == DnsProvider.DNSPOD:
        return DnspodProvider(
            secret_id=config.secret_id or "",
            secret_key=config.secret_key or "",
            domain=config.domain or "",
        )
    raise ValueError(f"未知 DNS 提供商: {config.provider}")


def describe_ssh(config: SshConfig) -> str:
    """SSH 套的一行摘要（不含任何密钥值）。"""
    auth = "密钥" if config.key_path else ("密码" if config.password else "无认证")
    return f"{config.user}@{config.host}:{config.port}  [{auth}]"


def describe_dns(config: DnsConfig) -> str:
    """DNS 套的一行摘要（不含任何密钥值）。"""
    parts = [config.provider.value]
    parts.append(config.domain or "-")
    if config.provider == DnsProvider.CLOUDFLARE:
        parts.append("token" if config.api_token else "缺 token")
    elif config.provider == DnsProvider.ALIYUN:
        parts.append("AK" if config.access_key_id else "缺 AK")
    else:
        parts.append("Secret" if config.secret_id else "缺 Secret")
    return "  ".join(parts)
