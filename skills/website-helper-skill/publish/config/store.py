"""Configuration store — read/write ~/.publish/config.yaml + .env fallback."""

import os
from pathlib import Path
from typing import Optional

import yaml

from publish.models import SshConfig, DnsConfig, DnsProvider

DEFAULT_CONFIG_DIR = Path.home() / ".publish"
DEFAULT_CONFIG_PATH = DEFAULT_CONFIG_DIR / "config.yaml"

# 技能根目录（.../website-helper-skill/）——模板 .env.example 只保留在根一份。
SKILL_ROOT = Path(__file__).resolve().parents[2]
ENV_EXAMPLE_FILE = SKILL_ROOT / ".env.example"

# 环境变量文件统一指向仓库根的 .agents/.env（SSH / DNS 凭据 SSOT），
# 不再用 cwd 下的 .env。若需要指向别处，可用 PUBLISH_ENV_FILE 环境变量覆盖。
_ENV_FILE_OVERRIDE = os.environ.get("PUBLISH_ENV_FILE")
if _ENV_FILE_OVERRIDE:
    ENV_FILE = Path(_ENV_FILE_OVERRIDE)
else:
    # 兼容两种布局：<repo>/skills/<skill>/（源码 checkout）与 <repo>/.agents/skills/<skill>/（安装）。
    # 向上找第一个含 .agents/ 子目录的祖先目录 = 项目根（凭据红线：只读项目根 .agents/.env）。
    _PROJECT_ROOT = next(
        (p for p in (SKILL_ROOT, *SKILL_ROOT.parents) if (p / ".agents").is_dir()),
        SKILL_ROOT.parents[2],  # 兜底：旧安装布局口径
    )
    ENV_FILE = _PROJECT_ROOT / ".agents" / ".env"


def _parse_env_file(path: Path) -> dict:
    """Minimal .env parser: KEY=VALUE, ignore comments and blank lines.

    VR-008: PowerShell 的 Out-File 会给值加引号；只剥「成对包裹」的外层引号，
    不匹配的引号原样保留（Windows 路径里的合法单引号不能被吃掉）。
    """
    env = {}
    if not path.exists():
        return env
    with open(path, "r", encoding="utf-8-sig") as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if "=" not in line:
                continue
            key, _, value = line.partition("=")
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                value = value[1:-1]
            env[key.strip()] = value
    return env


def _get_env_value(key: str) -> Optional[str]:
    """Get value from .env file in current dir, fallback to os.environ."""
    env = _parse_env_file(ENV_FILE)
    if key in env and env[key]:
        return env[key]
    return os.environ.get(key)


def _ensure_dir() -> None:
    DEFAULT_CONFIG_DIR.mkdir(parents=True, exist_ok=True)


def load_config() -> dict:
    """Load config from ~/.publish/config.yaml. Returns empty dict if not exists.

    Note: .env is NOT auto-loaded into YAML config — it only fills missing values
    when loading SshConfig/DnsConfig via dedicated helpers.
    """
    if not DEFAULT_CONFIG_PATH.exists():
        return {}
    with open(DEFAULT_CONFIG_PATH, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    return data


def save_config(data: dict) -> None:
    """Save config to ~/.publish/config.yaml."""
    _ensure_dir()
    with open(DEFAULT_CONFIG_PATH, "w", encoding="utf-8") as f:
        yaml.safe_dump(data, f, allow_unicode=True, default_flow_style=False)
    # Set secure permissions (Unix only)
    if os.name != "nt":
        os.chmod(DEFAULT_CONFIG_PATH, 0o600)


def load_ssh_config() -> Optional[SshConfig]:
    """Load SSH config from .env (.agents/.env), fallback to YAML.

    Priority: .env (ENV_FILE) > ~/.publish/config.yaml > os.environ.
    .env 是 SSOT，把 SSH_HOST/SSH_USER/SSH_PASSWORD 放在 .agents/.env 即可直接生效。
    """
    data = load_config().get("ssh") or {}
    host = _get_env_value("SSH_HOST") or (data or {}).get("host")
    user = _get_env_value("SSH_USER") or (data or {}).get("user")
    if not host or not user:
        return None
    port_str = _get_env_value("SSH_PORT") or (data or {}).get("port")
    key_path = _get_env_value("SSH_KEY_PATH") or (data or {}).get("key_path")
    password = _get_env_value("SSH_PASSWORD") or (data or {}).get("password")
    return SshConfig(
        host=host,
        user=user,
        port=int(port_str) if port_str else 22,
        key_path=Path(key_path) if key_path else None,
        password=password if password else None,
    )


def save_ssh_config(config: SshConfig) -> None:
    """Save SSH config to file."""
    data = load_config()
    data["ssh"] = {
        "host": config.host,
        "user": config.user,
        "port": config.port,
    }
    if config.key_path:
        data["ssh"]["key_path"] = str(config.key_path)
    if config.password:
        data["ssh"]["password"] = config.password
    save_config(data)


def load_dns_config() -> Optional[DnsConfig]:
    """Load DNS config from YAML, fallback to .env (only for aliyun fields).

    Priority: ~/.publish/config.yaml > .env (project root) > os.environ
    """
    data = load_config().get("dns")
    if not data:
        return None
    provider = DnsProvider(data["provider"])

    # Fallback fields from .env (only for aliyun currently; cloudflare/dnspod need interactive)
    api_token = data.get("api_token") or _get_env_value("CLOUDFLARE_API_TOKEN")
    zone_id = data.get("zone_id") or _get_env_value("CLOUDFLARE_ZONE_ID")
    domain = data.get("domain") or _get_env_value("ALIYUN_DOMAIN") or _get_env_value("DNSPOD_DOMAIN")
    access_key_id = data.get("access_key_id") or _get_env_value("ALIYUN_ACCESS_KEY_ID")
    access_key_secret = data.get("access_key_secret") or _get_env_value("ALIYUN_ACCESS_KEY_SECRET")
    secret_id = data.get("secret_id") or _get_env_value("DNSPOD_SECRET_ID")
    secret_key = data.get("secret_key") or _get_env_value("DNSPOD_SECRET_KEY")

    return DnsConfig(
        provider=provider,
        api_token=api_token or "",
        zone_id=zone_id,
        domain=domain,
        access_key_id=access_key_id,
        access_key_secret=access_key_secret,
        secret_id=secret_id,
        secret_key=secret_key,
    )


def save_dns_config(config: DnsConfig) -> None:
    """Save DNS config to file."""
    data = load_config()
    dns_data = {"provider": config.provider.value}
    if config.api_token:
        dns_data["api_token"] = config.api_token
    if config.zone_id:
        dns_data["zone_id"] = config.zone_id
    if config.domain:
        dns_data["domain"] = config.domain
    if config.access_key_id:
        dns_data["access_key_id"] = config.access_key_id
    if config.access_key_secret:
        dns_data["access_key_secret"] = config.access_key_secret
    if config.secret_id:
        dns_data["secret_id"] = config.secret_id
    if config.secret_key:
        dns_data["secret_key"] = config.secret_key
    data["dns"] = dns_data
    save_config(data)


# ─────────────────────────── 池（多套 SSH / 多套域名）───────────────────────────
# 顶层 ssh: / dns: 仍是「默认套」，走 .env 回退链（向后兼容）；
# ssh_profiles: / dns_profiles: 是命名池条目 —— 自包含（不回退 .env），
# 因为多套凭据并存时，从默认套悄悄继承字段会指向错的机器/域名。

SSH_POOL_KEY = "ssh_profiles"
DNS_POOL_KEY = "dns_profiles"
DEFAULT_PROFILE = "default"


class ProfileError(Exception):
    """选套失败。choices = 可选套名（有序），供调用方列清单。"""

    def __init__(self, message: str, choices: Optional[list[str]] = None):
        super().__init__(message)
        self.message = message
        self.choices = choices or []


def _ssh_from_dict(raw: dict) -> Optional[SshConfig]:
    """从 YAML 字典还原 SSH 配置；缺 host/user 返回 None。"""
    if not isinstance(raw, dict):
        return None
    host = raw.get("host")
    user = raw.get("user")
    if not host or not user:
        return None
    port = raw.get("port") or 22
    key_path = raw.get("key_path")
    return SshConfig(
        host=host,
        user=user,
        port=int(port),
        key_path=Path(key_path) if key_path else None,
        password=raw.get("password") or None,
    )


def _dns_from_dict(raw: dict) -> Optional[DnsConfig]:
    """从 YAML 字典还原 DNS 配置；缺 provider 或缺该 provider 必需字段返回 None。"""
    if not isinstance(raw, dict) or not raw.get("provider"):
        return None
    try:
        provider = DnsProvider(raw["provider"])
    except ValueError:
        return None
    domain = raw.get("domain")
    api_token = raw.get("api_token") or ""
    zone_id = raw.get("zone_id")
    if provider == DnsProvider.CLOUDFLARE:
        if not api_token or not zone_id:
            return None
    else:
        if not domain:
            return None
        if provider == DnsProvider.ALIYUN and not (raw.get("access_key_id") and raw.get("access_key_secret")):
            return None
        if provider == DnsProvider.DNSPOD and not (raw.get("secret_id") and raw.get("secret_key")):
            return None
    return DnsConfig(
        provider=provider,
        api_token=api_token,
        zone_id=zone_id,
        domain=domain,
        access_key_id=raw.get("access_key_id"),
        access_key_secret=raw.get("access_key_secret"),
        secret_id=raw.get("secret_id"),
        secret_key=raw.get("secret_key"),
    )


def list_ssh_profiles() -> dict[str, SshConfig]:
    """SSH 池：默认套 + 命名条目。键是套名。"""
    pool: dict[str, SshConfig] = {}
    default = load_ssh_config()
    if default:
        pool[DEFAULT_PROFILE] = default
    for name, raw in (load_config().get(SSH_POOL_KEY) or {}).items():
        cfg = _ssh_from_dict(raw)
        if cfg:
            pool[name] = cfg
    return pool


def list_dns_profiles() -> dict[str, DnsConfig]:
    """DNS 池：默认套 + 命名条目。键是套名。"""
    pool: dict[str, DnsConfig] = {}
    default = load_dns_config()
    if default:
        pool[DEFAULT_PROFILE] = default
    for name, raw in (load_config().get(DNS_POOL_KEY) or {}).items():
        cfg = _dns_from_dict(raw)
        if cfg:
            pool[name] = cfg
    return pool


def save_ssh_profile(name: str, config: SshConfig) -> None:
    """把 SSH 配置写进池的具名条目。"""
    data = load_config()
    entry = {"host": config.host, "user": config.user, "port": config.port}
    if config.key_path:
        entry["key_path"] = str(config.key_path)
    if config.password:
        entry["password"] = config.password
    data.setdefault(SSH_POOL_KEY, {})[name] = entry
    save_config(data)


def save_dns_profile(name: str, config: DnsConfig) -> None:
    """把 DNS 配置写进池的具名条目。"""
    data = load_config()
    entry = {"provider": config.provider.value}
    for key, value in (
        ("api_token", config.api_token),
        ("zone_id", config.zone_id),
        ("domain", config.domain),
        ("access_key_id", config.access_key_id),
        ("access_key_secret", config.access_key_secret),
        ("secret_id", config.secret_id),
        ("secret_key", config.secret_key),
    ):
        if value:
            entry[key] = value
    data.setdefault(DNS_POOL_KEY, {})[name] = entry
    save_config(data)


def resolve_ssh_profile(name: Optional[str] = None) -> tuple[SshConfig, str]:
    """选一套 SSH 配置，返回 (配置, 实际套名)。

    规则：
      - 指定了名字 → 必须存在；不存在则报错并列出可选
      - 没指定 → 池里只有一套就自动用；多套则报错并列出（调用方去问用户）
    """
    pool = list_ssh_profiles()
    if not pool:
        raise ProfileError(
            "SSH 池为空：请先执行 publish config ssh --ssh-profile <名字>"
        )
    if name:
        if name not in pool:
            raise ProfileError(f"未知 SSH 套「{name}」", list(pool))
        return pool[name], name
    if len(pool) == 1:
        only = next(iter(pool))
        return pool[only], only
    raise ProfileError("SSH 池有多套，请指定 --ssh-profile", list(pool))


def resolve_dns_profile(name: Optional[str] = None) -> tuple[DnsConfig, str]:
    """选一套 DNS 配置，返回 (配置, 实际套名)。规则同 resolve_ssh_profile。"""
    pool = list_dns_profiles()
    if not pool:
        raise ProfileError(
            "DNS 池为空：请先执行 publish config dns --dns-profile <名字>"
        )
    if name:
        if name not in pool:
            raise ProfileError(f"未知 DNS 套「{name}」", list(pool))
        return pool[name], name
    if len(pool) == 1:
        only = next(iter(pool))
        return pool[only], only
    raise ProfileError("DNS 池有多套，请指定 --dns-profile", list(pool))
