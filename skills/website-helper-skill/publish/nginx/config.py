"""Nginx server block config generator."""

NGINX_TEMPLATE = """server {{
    listen 80;
    listen [::]:80;

    server_name {server_name};

    root {webroot};
    index index.html index.htm;

    # ACME 挑战必须原地应答（issue #38:certbot certonly --webroot 依赖它）
    location ^~ /.well-known/acme-challenge/ {{
        root {webroot};
    }}

    location / {{
        try_files $uri $uri/ =404;
    }}

    # Logs
    access_log /var/log/nginx/{server_name}-access.log;
    error_log /var/log/nginx/{server_name}-error.log;
}}
"""

NGINX_SSL_TEMPLATE = """server {{
    listen 80;
    listen [::]:80;
    server_name {server_name};

    # ACME location 必须保留（certbot 续期走 webroot）;301 不能写在 server 级——
    # server 级 return 先于 location 匹配执行,会把挑战请求重定向到没有证书的 443
    location ^~ /.well-known/acme-challenge/ {{
        root {webroot};
    }}

    location / {{
        return 301 https://$host$request_uri;
    }}

    access_log /var/log/nginx/{server_name}-access.log;
    error_log /var/log/nginx/{server_name}-error.log;
}}

server {{
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name {server_name};

    ssl_certificate     /etc/letsencrypt/live/{server_name}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/{server_name}/privkey.pem;
    # 内联 TLS 参数（等效 certbot options-ssl-nginx.conf）：certonly 不生成
    # /etc/letsencrypt/options-ssl-nginx.conf 与 ssl-dhparams.pem（只有 nginx 安装器插件才写它们），
    # 模板引用它们在全新机器上必 nginx -t emerg；内联后 certonly 即可独立走到 443 块启用。
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers "ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305";
    ssl_prefer_server_ciphers off;

    root {webroot};
    index index.html index.htm;

    location / {{
        try_files $uri $uri/ =404;
    }}

    access_log /var/log/nginx/{server_name}-access.log;
    error_log /var/log/nginx/{server_name}-error.log;
}}
"""


def generate_server_block(subdomain: str, webroot: str, with_ssl: bool = False) -> str:
    """Generate Nginx server block configuration."""
    template = NGINX_SSL_TEMPLATE if with_ssl else NGINX_TEMPLATE
    return template.format(server_name=subdomain, webroot=webroot)


# VR-009: 反代模式。WebSocket upgrade 头与 100M body 来自禅道实战（附件上传 + 实时终端）。
PROXY_LOCATION = """    location / {{
        proxy_pass {upstream};
        proxy_http_version 1.1;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        client_max_body_size 100M;
    }}
"""

PROXY_TEMPLATE = """server {{
    listen 80;
    listen [::]:80;

    server_name {server_name};

    # ACME 挑战:反代没有 webroot,固定指向 /var/www/<域名>(deploy 前会 mkdir);
    # ^~ 前缀比 location / 长,优先级天然更高
    location ^~ /.well-known/acme-challenge/ {{
        root /var/www/{server_name};
    }}

{location}
    access_log /var/log/nginx/{server_name}-access.log;
    error_log /var/log/nginx/{server_name}-error.log;
}}
"""

PROXY_SSL_TEMPLATE = """server {{
    listen 80;
    listen [::]:80;
    server_name {server_name};

    # ACME location 必须保留(certbot 续期走 webroot);301 在 location / 里,
    # 不能写在 server 级——server 级 return 先于 location 匹配执行
    location ^~ /.well-known/acme-challenge/ {{
        root /var/www/{server_name};
    }}

    location / {{
        return 301 https://$host$request_uri;
    }}

    access_log /var/log/nginx/{server_name}-access.log;
    error_log /var/log/nginx/{server_name}-error.log;
}}

server {{
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name {server_name};

    ssl_certificate     /etc/letsencrypt/live/{server_name}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/{server_name}/privkey.pem;
    # 内联 TLS 参数，理由同上：certonly 不生成被引用的两个 letsencrypt 配置文件
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers "ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305";
    ssl_prefer_server_ciphers off;

{location}
    access_log /var/log/nginx/{server_name}-access.log;
    error_log /var/log/nginx/{server_name}-error.log;
}}
"""


def generate_proxy_server_block(
    subdomain: str, upstream: str, with_ssl: bool = False
) -> str:
    """VR-009: Generate reverse-proxy server block (upstream must be pre-validated)."""
    template = PROXY_SSL_TEMPLATE if with_ssl else PROXY_TEMPLATE
    return template.format(
        server_name=subdomain, location=PROXY_LOCATION.format(upstream=upstream)
    )


def validate_nginx_config(ssh_client, binary: str = "nginx") -> tuple[bool, str]:
    """Run 'nginx -t' on the remote host. Returns (ok, output).

    binary 由探测给出（issue #36/#38 教训:机器上可能同时存在宝塔/Debian 两套
    nginx,PATH 里的 nginx 校验的可能不是活实例加载的那棵配置树）。
    """
    exit_code, stdout, stderr = ssh_client.exec_command(f"{binary} -t")
    output = stdout + stderr
    return exit_code == 0, output
