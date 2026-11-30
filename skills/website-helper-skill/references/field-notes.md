# 实战踩坑笔记（部署前先读这张）

> 来源：2026-08-20 一次真实首次部署（阿里云 + 宝塔 nginx + 反向代理）、
> 2026-11-29 一次宝塔机挂子域名反代实测（§6）。只留可复用的坑，
> 项目专属内容不入库（真实域名一律脱敏）。排查具体报错时配合 [troubleshooting.md](troubleshooting.md) 读。

## 1 代理后端之前：先确认 nginx 的 include 目录

把 `sites-available` 写到 `/etc/nginx/` 是**原生 nginx 习惯**，很多面板不读它。现象：域名 404，
响应头 `server: nginx` + `content-length: 138`（默认 server 的占位页），而后端直连正常。

```bash
nginx -T 2>&1 | grep -E 'server_name\s+<子域名>'   # 没结果 = 配置没被加载
```

| 环境 | 实际 include 路径 |
|------|------------------|
| 原生 nginx（Debian/Ubuntu） | `/etc/nginx/sites-enabled/` |
| 宝塔 | `/www/server/panel/vhost/nginx/*.conf` |
| cPanel nginx | `/etc/nginx/conf.d/` |
| DirectAdmin | `/usr/local/directadmin/data/users/<user>/nginx.conf` |
| OpenLiteSpeed | `/usr/local/lsws/conf/vhosts/<vhost>/vhost.conf` |

部署前先 `nginx -T | head -40` 看 include 行，别默认 sites-enabled。

## 2 `.env` 的三个坑

**引号**：PowerShell 的 `Out-File` 会给值加双引号，paramiko 把带引号的路径当文件名打开
→ `OSError [Errno 22]`。`store._parse_env_file` 已剥成对外层引号（只剥成对的，不匹配的原样保留）。

**字段优先级**：`load_ssh_config` 是 `key_path > password`——只要 `SSH_KEY_PATH` 非空就走密钥，
不会 fallback 到密码。想临时改用密码，要把 `SSH_KEY_PATH=` **整行注释掉**（清空成 `""` 仍非 None）。

**跨项目污染**：仓库根的 `.agents/.env` 是多个工具共用的，字段前缀可能混。只看 key 不看值：

```bash
grep -E '^[A-Z]' .agents/.env | cut -d= -f1
```

## 3 反代部署别走 `deploy` 的一体化流程？

现在可以走：`publish deploy NAME -d DOMAIN --upstream http://127.0.0.1:8088`。历史教训是——
当目标机不是原生 nginx（见 §1）时，`deploy` 写的配置不会被加载，此时应拆成三步手工做：
DNS 记录 → 按正确 include 目录写 `proxy_pass` 配置 → `publish cert renew`。

## 4 凭据三条（不可破）

1. 绝不打 `.env` 字段值，即使只为诊断。
2. 绝不把 SSH 密码回显到对话。
3. 绝不"自动续用"上一轮密码，即使同一项目。

用户一旦把 secret 贴进对话：视为已泄露 → 让其在控制台 disable/reset → 自己改 `.env`（不要贴回聊天）→
必要时清理 git 历史。

## 5 首次部署的顺序

`install-server.sh` 装机 → `.agents/.env` 填值 → `publish config init` → `publish deploy`（A 记录）→
等 DNS 传播（`nslookup <sub>.<domain> 8.8.8.8`）→ `publish cert renew <sub>.<domain>`。
证书申请失败九成是 DNS 还没传播，不是配置错。

## 6 certbot 与 vhost 加载：四个实测坑（2026-11-29）

> 场景：给一台既跑宝塔、又装了 Debian nginx 的机器挂子域名反代。

### 6.1 跑的是哪个 nginx，决定 vhost 写哪

```bash
systemctl show nginx -p ExecStart --value   # 真实可执行文件
ps -eo pid,cmd | grep '[n]ginx: master'     # 实际在跑的 master
nginx -T 2>&1 | grep -oE "include [^;]+;" | grep -E "sites-enabled|vhost/nginx" | sort -u
```

实测这台机器跑的是 **`/usr/sbin/nginx`（Debian 版，配置 `/etc/nginx/nginx.conf`）**，
它只 include `/etc/nginx/{sites-enabled,conf.d}`，**不读宝塔的
`/www/server/panel/vhost/nginx/`**。宝塔目录里那份必须再软链一份过去才生效：

```bash
ln -sfn /www/server/panel/vhost/nginx/<sub>.conf /etc/nginx/sites-enabled/<sub>.conf
```

漏了这一步的后果很隐蔽：域名会落到 `/etc/nginx/conf.d/` 里某个 `default_server` 上，
**握手拿到别人的证书**，浏览器报证书错误，curl 直接返回 000。

### 6.2 `certbot --nginx` 会挑中共享的 `default` 块

`/etc/nginx/sites-enabled/default`（`server_name _`）常被 certbot 选为目标，
于是它**改写的是那个共享块**——本次实测把原本服务 `<另一站点域名>`
的段替换成了新域名，等于动了别人的站点。还原：
`cp /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default`。

稳妥做法：绕开 nginx 插件，用 webroot 自己签，并让续期不再碰 nginx 配置：

```bash
mkdir -p /www/wwwroot/<sub>
certbot certonly --webroot -w /www/wwwroot/<sub> -d <sub> \
  --cert-name <sub> --force-renewal --non-interactive --agree-tos --email admin@<domain>
```

配套要在 vhost 里留一条 ACME 路径（且必须在 301 之前）：

```nginx
location ^~ /.well-known/acme-challenge/ { root /www/wwwroot/<sub>; }
```

### 6.3 `publish deploy --upstream --ssl` 在新域名上必然半途失败（反代路径专属）

反代路径 `generate_proxy_server_block(..., with_ssl=True)` 会**先写带 `ssl_certificate`
的 vhost**，再去申请证书——证书这会儿还不存在，`nginx -t` 直接失败，于是 nginx 步骤报错、
SSL 步骤被跳过（`partial` 置位后 Step 3 不再执行）。

静态 webroot 路径不受影响：它写的是 `generate_server_block(..., with_ssl=False)`，
由 `certbot --nginx` 事后自己把 443 与跳转补上。

反代场景新域名要分两步：

1. `publish deploy <name> -d <domain> --upstream <url> --ip <ip> --no-ssl`（DNS + HTTP vhost）
2. 单独签证书（§6.2），再把 vhost 换成带 443 的最终版

### 6.4 备份文件别留在通配 include 目录里

`/etc/nginx/sites-enabled/*` 是 `include *`，**放进去的任何文件都会被当配置读**。
把 `default.bak-<ts>` 留在那儿 → `nginx -t` 报 `duplicate default server` → reload 失败。
（reload 失败不会杀掉正在跑的 nginx，旧配置继续生效，但新配置上不去。）

备份一律放 `/var/backups/`。宝塔 vhost 目录的 glob 是 `*.conf`，
`xxx.conf.bak-<ts>` 这种后缀反而安全——但别赌，换个目录最省事。

## 7 阿里云 DNS：403 不是账号不对，是策略的 Resource 没覆盖这个域名

RAM 子账号挂自定义策略时，策略的 `Resource` 往往只列了**一个**域名。拿这把钥匙去动
别的域名，域级 API 直接返回 **403 Forbidden.RAM**。账号归属对、密钥也对，就是策略范围没到。

```json
{
  "Version": "1",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["alidns:DescribeDomainRecords", "alidns:AddDomainRecord",
               "alidns:UpdateDomainRecord", "alidns:DeleteDomainRecord"],
    "Resource": "acs:alidns:*:*:domain/<你的主域>"
  }]
}
```

**权限自证用域级只读 API**（`DescribeDomainRecords` 读目标域名，读得通即有权限）。
**不能用账号级 `DescribeDomains` 自证**——它在域级策略下必然 403，会把「有权限」误判成「没权限」。

**解法**：去 RAM 控制台**改自定义策略**的 `Resource`，把目标域名加进去（不用 MFA）。
**别挂系统策略 `AliyunDNSFullAccess`**——挂系统策略会触发主账号的短信/扫码安全验证。

`scripts/dns-add.py` 按这套逻辑实现：逐把候选钥匙用域级 API 自证，403 就换下一把，
全部不覆盖就报错，绝不跨账号动域名。
