"""VR-010: detect which nginx vhost include path is active on the remote host.

Different distros / panels install nginx in wildly different layouts. Before
we try to ``include`` or symlink a config we have to know where the active
``http { include }`` actually reads from. Falling back to /etc/nginx/sites-enabled
on a Baota install silently drops the config (returns 404 with a 138B body) — see
distill-2026-08-20.md §4 for the live failure mode.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

from publish.ssh.client import SshClient


@dataclass
class VhostTarget:
    """Where to drop the per-subdomain nginx config on the remote."""

    include_dir: str        # e.g. "/etc/nginx/sites-enabled"
    config_dir: str         # e.g. "/etc/nginx/sites-available"
    family: str             # canonical name: "debian-native" / "baota" / "cpanel" / ...
    nginx_bin: str = "nginx"  # 活实例的二进制(nginx -t / -s reload 用它,不用 PATH 猜)
    notes: str = ""         # free-form hint for the operator

    @property
    def config_path(self) -> str:
        return f"{self.config_dir}/$subdomain.conf"

    @property
    def enabled_path(self) -> str:
        return f"{self.include_dir}/$subdomain.conf"

    def paths_for(self, subdomain: str) -> tuple[str, str, str]:
        """Return (config_file, enabled_symlink, include_dir) for a given subdomain."""
        return (
            f"{self.config_dir}/{subdomain}.conf",
            f"{self.include_dir}/{subdomain}.conf",
            self.include_dir,
        )


# Ordered best-guess probes. The first match wins.
# conf.d 必须排最后：Debian 默认也带 conf.d 目录，排前面会让 debian-native 分支永远不可达。
_PROBES: list[tuple[str, str]] = [
    # (family, marker_path)
    ("baota",      "/www/server/panel/vhost/nginx"),          # Baota / 宝塔
    ("directadmin","/usr/local/directadmin/data/users"),       # DirectAdmin (parent dir)
    ("openlitespeed", "/usr/local/lsws/conf"),                 # OpenLiteSpeed
    ("debian-native", "/etc/nginx/sites-enabled"),             # Vanilla Debian/Ubuntu
    ("conf.d",     "/etc/nginx/conf.d"),                       # cPanel / RHEL / Debian fallback
]


def _running_nginx_master(ssh: SshClient) -> Optional[str]:
    """返回运行中 nginx master 的二进制路径；探不到返回 None。

    issue #36/#38 的教训：一台机器上可能同时有宝塔/Debian/容器三套 nginx——
    **目录存在 ≠ 在跑**。容器实例（daemon off）与 openresty/kong 一律排除，
    它们不是宿主 vhost 的主人。
    """
    rc, out, _ = ssh.exec_command("ps -eo cmd | grep '[n]ginx: master process'")
    if rc != 0:
        return None
    for line in out.splitlines():
        line = line.strip()
        if not line or "daemon off" in line or "openresty" in line or "kong" in line:
            continue
        m = re.match(r"nginx: master process (\S+)", line)
        if m:
            return m.group(1)
    return None


def _target_for_running(ssh: SshClient, binary: str) -> Optional[VhostTarget]:
    """按运行中 master 的二进制认家族；认不出（自编译到未知路径等）返回 None。"""
    if binary.startswith("/www/server/"):
        rc, _, _ = ssh.exec_command("test -d /www/server/panel/vhost/nginx")
        if rc != 0:
            return None
        return VhostTarget(
            include_dir="/www/server/panel/vhost/nginx",
            config_dir="/www/server/panel/vhost/nginx",
            family="baota",
            nginx_bin=binary,
            notes=f"运行中 master: {binary} —— 面板 vhost 目录",
        )

    rc_a, _, _ = ssh.exec_command("test -d /etc/nginx/sites-available")
    if rc_a == 0:
        target = VhostTarget(
            include_dir="/etc/nginx/sites-enabled",
            config_dir="/etc/nginx/sites-available",
            family="debian-native",
            nginx_bin=binary,
            notes=f"运行中 master: {binary}",
        )
    else:
        rc_c, _, _ = ssh.exec_command("test -d /etc/nginx/conf.d")
        if rc_c != 0:
            return None
        target = VhostTarget(
            include_dir="/etc/nginx/conf.d",
            config_dir="/etc/nginx/conf.d",
            family="rhel-native",
            nginx_bin=binary,
            notes=f"运行中 master: {binary}",
        )
    # include 校验（issue #38a：机器上两棵配置树可能并存，写错树 = 配置永不生效）
    rc_i, _, _ = ssh.exec_command(f"{binary} -T 2>/dev/null | grep -F {target.include_dir}")
    if rc_i != 0:
        target.notes += (
            f" ⚠️ {binary} -T 的加载树里没有 {target.include_dir}——先确认这是活实例用的配置"
            f"（systemctl show nginx -p ExecStart --value）再继续"
        )
    return target


def detect_vhost_target(ssh: SshClient) -> VhostTarget:
    """Probe the remote to find the right nginx vhost path.

    先认**运行中的 master**（ps），按其二进制认家族，并用它的 ``-T`` 验证目标
    include 目录确实在加载树里；认不出运行实例时才退化到目录猜测（_PROBES，
    notes 会注明是猜测）。Falls back to ``/etc/nginx/conf.d`` (RHEL-style)。
    """
    running = _running_nginx_master(ssh)
    if running:
        target = _target_for_running(ssh, running)
        if target is not None:
            return target

    # ── 兜底：目录猜测（原逻辑；notes 注明没找到运行实例） ──
    # Read nginx.conf once and probe existence in parallel-ish manner
    rc, conf, _ = ssh.exec_command("cat /www/server/nginx/conf/nginx.conf 2>&1 | head -200")
    baota_conf = rc == 0 and conf.strip()

    rc2, conf2, _ = ssh.exec_command("cat /etc/nginx/nginx.conf 2>&1 | head -200")
    std_conf = rc2 == 0 and conf2.strip()

    for family, path in _PROBES:
        rc, _, _ = ssh.exec_command(f"test -d {path}")
        if rc != 0:
            continue
        notes = "⚠️ 未探测到运行中的 nginx master（ps），按目录存在性猜测"
        if family == "baota" and baota_conf and "include /www/server/panel/vhost/nginx" in conf:
            notes += ";Baota nginx — site MUST be placed here, not sites-enabled."
        return VhostTarget(
            include_dir=path,
            config_dir=path,                 # Baota/cPanel flat directories
            family=family,
            notes=notes,
        )

    # Vanilla Debian: sites-available + sites-enabled
    rc_a, _, _ = ssh.exec_command("test -d /etc/nginx/sites-available")
    if rc_a == 0:
        return VhostTarget(
            include_dir="/etc/nginx/sites-enabled",
            config_dir="/etc/nginx/sites-available",
            family="debian-native",
            notes=(std_conf or "vanilla sites-enabled layout")
            + " ⚠️ 未探测到运行中的 nginx master（ps），按目录存在性猜测",
        )

    # Final fallback: conf.d (RHEL)
    return VhostTarget(
        include_dir="/etc/nginx/conf.d",
        config_dir="/etc/nginx/conf.d",
        family="rhel-native",
        notes="fallback conf.d — vanilla deployment ⚠️ 未探测到运行中的 nginx master（ps）",
    )


def detect_ssl_cert_path(ssh: SshClient, subdomain: str) -> Optional[str]:
    """Return the live cert directory on the remote, or None."""
    standard = f"/etc/letsencrypt/live/{subdomain}"
    rc, _, _ = ssh.exec_command(f"test -d {standard}")
    if rc == 0:
        return standard
    # Some Baota configs use /www/server/panel/letsencrypt paths
    alt = "/www/server/letsencrypt/live"
    rc, _, _ = ssh.exec_command(f"test -d {alt}")
    if rc == 0:
        return alt
    return None
