"""issue #38 回归测试 —— certbot/vhost 加载的四个坑。

对照 issue:
  (a) certbot --nginx 改写共享 default 块 → 改 certonly --webroot
  (b) 反代 --ssl 先写 ssl vhost 后签证书 → 两阶段(cli 已拆),模板带 ACME location
  (c) reload 失败静默 → _reload_nginx 校验退出码
  (d) 目录存在 ≠ 在跑 → vhost_probe 先认运行中的 master

跑法: pytest skills/website-helper-skill/tests/test_cert_vhost_flow.py -v
"""
from __future__ import annotations

import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_SKILL_ROOT = _HERE.parent
sys.path.insert(0, str(_SKILL_ROOT))

import pytest

from publish.certs.cert_manager import request_cert
from publish.nginx.config import (
    NGINX_SSL_TEMPLATE,
    NGINX_TEMPLATE,
    PROXY_SSL_TEMPLATE,
    PROXY_TEMPLATE,
    generate_proxy_server_block,
    generate_server_block,
)
from publish.nginx.deploy import _reload_nginx
from publish.nginx.vhost_probe import detect_vhost_target


class FakeSsh:
    """按「命令子串 → (rc, stdout)」应答的假 SSH;记录全部命令供断言。"""

    def __init__(self, responses=None):
        self.responses = responses or []
        self.commands: list[str] = []

    def exec_command(self, cmd):
        self.commands.append(cmd)
        for substr, rc, out in self.responses:
            if substr in cmd:
                return rc, out, ""
        return 0, "", ""


# ── 模板层:ACME location 与 301 位置 ──────────────────────────────


class TestTemplatesAcme:
    def test_all_four_templates_have_acme_location(self):
        for tpl in (NGINX_TEMPLATE, NGINX_SSL_TEMPLATE, PROXY_TEMPLATE, PROXY_SSL_TEMPLATE):
            assert "/.well-known/acme-challenge/" in tpl

    def test_ssl_templates_301_inside_location(self):
        """301 必须在 location / 里,不能是 server 级 return(server 级 return
        先于 location 匹配执行,会把 ACME 挑战重定向到没证书的 443)。
        注意:断言打在**原始模板串**上,花括号是 .format 转义的双写形态。"""
        for tpl in (NGINX_SSL_TEMPLATE, PROXY_SSL_TEMPLATE):
            assert "    return 301 https://$host$request_uri;\n}}" not in tpl
            assert "location / {{\n        return 301 https://$host$request_uri;\n    }}" in tpl

    def test_proxy_acme_root_is_site_webroot(self):
        cfg = generate_proxy_server_block(
            "x.example.com", "http://127.0.0.1:8088", with_ssl=False
        )
        assert "root /var/www/x.example.com;" in cfg

    def test_static_acme_uses_webroot(self):
        cfg = generate_server_block("blog.example.com", "/var/www/blog.example.com")
        acme = "location ^~ /.well-known/acme-challenge/ {"
        assert acme in cfg
        # ACME location 在 location / 之前出现(顺序不改变优先级,但保持可读)
        assert cfg.index(acme) < cfg.index("location /")


# ── cert_manager:certonly --webroot ──────────────────────────────


class TestRequestCert:
    def test_uses_certonly_webroot(self):
        ssh = FakeSsh()
        request_cert(ssh, "x.example.com", "/var/www/x.example.com")
        joined = "\n".join(ssh.commands)
        assert "certbot certonly --webroot -w /var/www/x.example.com -d x.example.com" in joined
        assert "certbot --nginx" not in joined  # (a) 不再让 certbot 挑 server 块
        assert "mkdir -p /var/www/x.example.com/.well-known/acme-challenge" in joined
        # mkdir 必须先于 certbot(webroot 不在盘上挑战必失败)
        assert ssh.commands.index("mkdir -p /var/www/x.example.com/.well-known/acme-challenge") < next(
            i for i, c in enumerate(ssh.commands) if "certbot certonly" in c
        )

    def test_dns_failure_points_to_redeploy(self):
        ssh = FakeSsh([("certbot certonly", 1, "Detail: DNS problem: NXDOMAIN looking up A")])
        with pytest.raises(RuntimeError, match="DNS 尚未解析"):
            request_cert(ssh, "x.example.com", "/var/www/x.example.com")

    def test_other_failure_raises_with_output(self):
        ssh = FakeSsh([("certbot certonly", 1, "some other error")])
        with pytest.raises(RuntimeError, match="证书申请失败"):
            request_cert(ssh, "x.example.com", "/var/www/x.example.com")


# ── deploy:_reload_nginx 退出码校验(c) ──────────────────────────


class TestReloadNginx:
    def test_systemctl_ok_short_circuits(self):
        ssh = FakeSsh([("systemctl reload nginx", 0, "")])
        _reload_nginx(ssh, "/usr/sbin/nginx")
        joined = "\n".join(ssh.commands)
        assert "-s reload" not in joined

    def test_falls_back_to_binary_s_reload(self):
        ssh = FakeSsh([("systemctl reload nginx", 1, ""), ("/usr/sbin/nginx -s reload", 0, "")])
        _reload_nginx(ssh, "/usr/sbin/nginx")
        assert "/usr/sbin/nginx -s reload" in ssh.commands

    def test_both_failed_raises_with_truth(self):
        ssh = FakeSsh([("systemctl reload nginx", 1, ""), ("-s reload", 1, "")])
        with pytest.raises(RuntimeError, match="旧配置仍在生效"):
            _reload_nginx(ssh, "/usr/sbin/nginx")


# ── vhost_probe:先认运行中的 master(d) ──────────────────────────

BAOTA_DIR = "test -d /www/server/panel/vhost/nginx"


class TestDetectVhostTarget:
    def test_running_debian_master_beats_baota_dir(self):
        """回归(issue #38d):机器装了宝塔但跑的是 Debian nginx——
        目录探测会误选 baota;必须按运行中的 master 认。"""
        ssh = FakeSsh([
            ("ps -eo cmd", 0, "nginx: master process /usr/sbin/nginx -g daemon on; master_process on;"),
            ("test -d /etc/nginx/sites-available", 0, ""),
            ("grep -F /etc/nginx/sites-enabled", 0, "/etc/nginx/sites-enabled;"),
        ])
        target = detect_vhost_target(ssh)
        assert target.family == "debian-native"
        assert target.nginx_bin == "/usr/sbin/nginx"
        assert target.include_dir == "/etc/nginx/sites-enabled"

    def test_running_baota_master_selects_baota(self):
        ssh = FakeSsh([
            ("ps -eo cmd", 0, "nginx: master process /www/server/nginx/sbin/nginx -g daemon on;"),
            (BAOTA_DIR, 0, ""),
            ("grep -F /www/server/panel/vhost/nginx", 0, "matched"),
        ])
        target = detect_vhost_target(ssh)
        assert target.family == "baota"
        assert target.nginx_bin.startswith("/www/server/nginx")

    def test_container_masters_excluded(self):
        """只剩容器 daemon off master 时:排除之,退化到目录猜测并注明。"""
        ssh = FakeSsh([
            ("ps -eo cmd", 0, "nginx: master process nginx -g daemon off;"),
            (BAOTA_DIR, 0, ""),
        ])
        target = detect_vhost_target(ssh)
        assert target.family == "baota"
        assert "未探测到运行中的 nginx master" in target.notes

    def test_warns_when_include_dir_not_in_loaded_tree(self):
        """活实例的 -T 加载树里没有目标目录时,notes 必须带警告(不静默)。"""
        ssh = FakeSsh([
            ("ps -eo cmd", 0, "nginx: master process /usr/sbin/nginx -g daemon on;"),
            ("test -d /etc/nginx/sites-available", 0, ""),
            ("grep -F /etc/nginx/sites-enabled", 1, ""),
        ])
        target = detect_vhost_target(ssh)
        assert "⚠️" in target.notes

    def test_no_master_at_all_falls_back_with_note(self):
        ssh = FakeSsh([
            ("ps -eo cmd", 1, ""),
            ("test -d /www/server/panel/vhost/nginx", 1, ""),
            ("test -d /usr/local/directadmin", 1, ""),
            ("test -d /usr/local/lsws", 1, ""),
            ("test -d /etc/nginx/sites-enabled", 0, ""),
        ])
        target = detect_vhost_target(ssh)
        assert target.family == "debian-native"
        assert "未探测到运行中的 nginx master" in target.notes
