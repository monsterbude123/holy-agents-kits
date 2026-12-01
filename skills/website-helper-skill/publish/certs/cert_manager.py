"""SSL certificate management via certbot on remote host."""

from dataclasses import dataclass
from datetime import datetime

from publish.ssh.client import SshClient


@dataclass
class CertInfo:
    status: str  # valid, expiring, expired, absent
    issuer: str
    not_before: str
    not_after: str
    days_remaining: int


def _ensure_certbot(ssh: SshClient) -> None:
    """Ensure certbot and nginx plugin are installed."""
    exit_code, _, _ = ssh.exec_command("which certbot")
    if exit_code != 0:
        ssh.exec_command("apt-get update -qq && apt-get install -y -qq certbot python3-certbot-nginx")


def request_cert(ssh: SshClient, subdomain: str, webroot: str) -> str:
    """签发证书：certbot certonly --webroot（issue #38a）。

    不用 ``certbot --nginx``：它会自行挑选要改写的 server 块——vhost 尚未加载时
    会挑中 ``server_name _`` 的共享 default 块并就地改写，殃及别的站点。
    前提：80 块已部署且含 ``/.well-known/acme-challenge/`` location（模板已内置），
    ``webroot`` 目录在盘上（本函数会建）。
    """
    _ensure_certbot(ssh)
    ssh.exec_command(f"mkdir -p {webroot}/.well-known/acme-challenge")

    exit_code, stdout, stderr = ssh.exec_command(
        f"certbot certonly --webroot -w {webroot} -d {subdomain} --non-interactive "
        f"--agree-tos --email admin@{subdomain.split('.', 1)[1]} 2>&1"
    )
    output = stdout + stderr

    if exit_code != 0:
        if "DNS problem" in output or "NXDOMAIN" in output or "no valid A records" in output:
            raise RuntimeError(
                f"证书申请失败：DNS 尚未解析到服务器 IP。"
                f"请确认 DNS 记录已生效后重跑 publish deploy … --ssl（站点已在 80 端口正常服务）"
            )
        raise RuntimeError(f"证书申请失败:\n{output}")

    return output


def get_cert_status(ssh: SshClient, subdomain: str) -> CertInfo:
    """Query certificate status on remote host."""
    exit_code, stdout, stderr = ssh.exec_command("certbot certificates 2>&1")
    output = stdout + stderr
    if exit_code != 0:
        return CertInfo(status="absent", issuer="", not_before="", not_after="", days_remaining=0)

    # Parse certbot output
    lines = output.split("\n")
    in_cert = False
    cert_data = {}

    for line in lines:
        if subdomain in line:
            in_cert = True
        elif in_cert and line.startswith("  Certificate Name:"):
            break
        elif in_cert:
            if "Domains:" in line:
                cert_data["domains"] = line.split(":", 1)[1].strip()
            elif "Expiry Date:" in line:
                date_str = line.split(":", 1)[1].strip().split(" ")[0]  # 2026-09-27
                cert_data["expiry"] = date_str
            elif "VALID:" in line:
                cert_data["status"] = "valid"

    if "expiry" not in cert_data:
        return CertInfo(status="absent", issuer="", not_before="", not_after="", days_remaining=0)

    try:
        expiry = datetime.strptime(cert_data["expiry"], "%Y-%m-%d")
        days_left = (expiry - datetime.now()).days
    except ValueError:
        days_left = 0

    status = "valid"
    if days_left <= 0:
        status = "expired"
    elif days_left <= 30:
        status = "expiring"

    return CertInfo(
        status=status,
        issuer="Let's Encrypt",
        not_before="",
        not_after=cert_data.get("expiry", ""),
        days_remaining=days_left,
    )


def renew_cert(ssh: SshClient, subdomain: str) -> str:
    """Force renew certificate for subdomain."""
    exit_code, stdout, stderr = ssh.exec_command(
        f"certbot renew --cert-name {subdomain} --force-renewal 2>&1"
    )
    output = stdout + stderr
    if exit_code != 0:
        raise RuntimeError(f"证书续期失败:\n{output}")
    return output
