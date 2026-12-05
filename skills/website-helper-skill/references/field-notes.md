# 实战踩坑笔记（部署前先读这张）

> 来源：2026-08-20 一次真实首次部署（阿里云 + 宝塔 nginx + 反向代理）、
> 2026-11-29 一次宝塔机挂子域名反代实测（§6）、
> 2026-12-03 一次「只有云 API 凭据、无任何 SSH 凭据/控制台」的静态站部署实测（§8–§10）。只留可复用的坑，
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
面板目录存在 ≠ 面板的 nginx 在跑（§6 的机器上宝塔目录齐全但 systemd 跑的是 Debian nginx）——
以运行中的 master 进程为准，publish 已按此探测。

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

`deploy --ssl` 现在是**两阶段实现**（先部署 80 块 → certonly 签证书 → 再切带 443 的 vhost），
一体化安全。历史教训仍是有效的排障入口：目标机不是原生 nginx（见 §1 与 §6）时，配置写错树
就不会被加载；旧版技能里 `--ssl` 先写带证书路径的 vhost 再签证书，必然半途失败——遇到
「Nginx ok 但 SSL 被跳过」先查技能版本。手工三步（DNS 记录 → 按正确 include 目录写
`proxy_pass` 配置 → 签证书切 443）仍是保底路径，见 [usage.md](usage.md) §2.7。

## 4 凭据三条（不可破）

1. 绝不打 `.env` 字段值，即使只为诊断。
2. 绝不把 SSH 密码回显到对话。
3. 绝不"自动续用"上一轮密码，即使同一项目。

用户一旦把 secret 贴进对话：视为已泄露 → 让其在控制台 disable/reset → 自己改 `.env`（不要贴回聊天）→
必要时清理 git 历史。

## 5 首次部署的顺序

`install-server.sh` 装机 → `.agents/.env` 填值 → `publish config init` →
`publish deploy --ssl`（DNS + 80 块 + 签证书 + 切 443，一条命令两阶段内部自动走）→
等 DNS 传播（`nslookup <sub>.<domain> 8.8.8.8`）。
证书申请失败九成是 DNS 还没传播，不是配置错。
`publish cert renew` 只用于**已有证书的续期**——证书从未签出过时它必然失败（先签发再谈续期）。

## 6 certbot 与 vhost 加载：先认机器，再签证书（2026-11-29 宝塔+Debian 双 nginx 实战）

一台机器可以同时存在宝塔 nginx 和 systemd 管的 Debian nginx，**目录存在 ≠ 在跑**。
`publish deploy` 已按运行中的 master 探测（`ps` → 二进制路径 → `-T` 验证 include 树），
反代 `--ssl` 也是两阶段（先 80 块 → certonly 签证书 → 切 443）。手工操作或排查时，
先跑这三条确认「跑的是哪个 nginx、include 哪些目录」：

```bash
systemctl show nginx -p ExecStart --value          # systemd 到底拉起哪个二进制
ps -eo pid,cmd | grep '[n]ginx: master'            # 实际在跑的 master
nginx -T 2>&1 | grep -oE "include [^;]+;" | grep -E "sites-enabled|vhost/nginx" | sort -u
```

### 6.1 跑的是哪个 nginx，决定 vhost 写哪

实测（宝塔 + Debian 并存机）跑的是 **`/usr/sbin/nginx`（Debian 版，配置 `/etc/nginx/nginx.conf`）**，
它只 include `/etc/nginx/{sites-enabled,conf.d}`，**不读宝塔的 `/www/server/panel/vhost/nginx/`**。
漏软链的后果很隐蔽：域名落到 `conf.d/` 的 `default_server`，**握手拿到别人的证书**，
浏览器报证书错误，curl 直接 000。补救：

```bash
ln -sfn /www/server/panel/vhost/nginx/<sub>.conf /etc/nginx/sites-enabled/<sub>.conf
```

### 6.2 `certbot --nginx` 会挑中共享的 `default` 块

`/etc/nginx/sites-enabled/default`（`server_name _`）常被 certbot 选为目标并**就地改写**——
实测把原本服务另一站点的段替换成了新域名。技能已改 `certbot certonly --webroot`
（模板内置 ACME location），手工签发照此形态：

```bash
certbot certonly --webroot -w /var/www/<sub> -d <sub> --cert-name <sub> \
  --non-interactive --agree-tos --email admin@<domain>
```

配套在 vhost 里留 ACME 路径（**必须在 301 之前**）：

```nginx
location ^~ /.well-known/acme-challenge/ { root /var/www/<sub>; }
```

### 6.3 反代 `--ssl` 在旧版上必然半途失败（已修，留排障入口）

旧版先写带 `ssl_certificate` 的 vhost 再签证书 → `nginx -t` 必失败 → SSL 步被 partial 跳过。
现版 deploy 已自动化两阶段。手工保底仍按序两步：

1. `publish deploy <name> -d <domain> --upstream <url> --ip <ip> --no-ssl`（DNS + HTTP vhost）
2. 单独签证书（§6.2），再把 vhost 换成带 443 的最终版

### 6.4 备份文件别留在通配 include 目录里

`/etc/nginx/sites-enabled/*` 是 `include *`，放进去的任何文件都会被当配置读——
`default.bak-<ts>` 留在那儿 → `nginx -t` 报 `duplicate default server` → reload 失败。
reload 失败**不会**杀运行中的 nginx（旧配置继续生效），别把静默误判成成功。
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


## 8 只有云 API 凭据时：用密钥对 API 换到 SSH 权限（2026-12-03 实测）

场景：只有云 API 凭据（AccessKey），没有任何 SSH 凭据（本机密钥全被拒、无实例密码、
无控制台登录态）。主流云厂商都有「密钥对」API 链路，纯 API 就能换到 SSH：

```
ImportKeyPair(KeyPairName, PublicKeyBody)    # 导入本机公钥
AttachKeyPair(InstanceIds.1, KeyPairName)    # 绑到实例
RebootInstance(InstanceId, RegionId)         # 必须重启才生效
→ ssh -i <私钥> root@<ip>                    # 之后免密
```

- 绑定前先查实例已绑密钥对，有旧的先确认可否覆盖（Attach 会覆盖）。
- 绑定后**必须重启**才生效，否则 SSH 仍 Permission denied；重启有业务中断，先与用户确认。
- 密钥对名已存在时 `ImportKeyPair` 报 `KeyPairNameAlreadyExist`——不要重复导入，直接 Attach。

### 8.1 轻量应用服务器 OpenAPI 调用坑（实测五连）

| 坑 | 现象 | 正解 |
|---|---|---|
| endpoint 域名 | `lighthouse.aliyuncs.com` DNS NXDOMAIN | 轻量是 **`swas.<region>.aliyuncs.com`**（区域制），产品代码 `SWAS-OPEN`，版本 `2020-06-01` |
| Action 名 | `InvalidAction.NotFound` | 取实例列表是 **`ListInstances`**（不是 `DescribeInstances`） |
| RPC 签名 | `SignatureDoesNotMatch` | StringToSign = `POST` + `&` + **percent-encode 的 `/`**（`POST&%2F&...`）+ `&` + encode(qs)；写字面 `&/&` 必败 |
| 数组参数 | `InvalidInstanceId` / `MissingInstanceIds` | 数组型参数用 `InstanceIds.1=xxx` 形式；`InstanceId=xxx` 只对单值 Action 有效 |
| HTTP 方法 | `UnsupportedHTTPMethod` | 某些只读 Action（如 `ListKeyPairs`）**只吃 GET**——换 GET + query string 重试 |

### 8.2 云助手（RunCommand）当备选，不当首选

预装的云助手能免 SSH 执行命令，但实测不稳：`DescribeCloudAssistantStatus` 用
`InstanceIds.1` 仍报 `InvalidInstanceId`；`RunCommand` 拿到的是 **`InvokeId`（不是 CommandId）**，
执行状态 `Failed` 且无 Output。优先走 §8 密钥对路径，别在这里浪费轮次。

## 9 DNS-01 签证书：绕开 80 端口、不动现网证书

机器已有 certbot（**常在 `/opt/certbot/bin/certbot`，不在 PATH**）+ `dns-aliyun` 插件时，
给新子域签证书完全绕开 80 端口验证，也不动现有 vhost：

```bash
/opt/certbot/bin/certbot certonly \
  --authenticator dns-aliyun \
  --dns-aliyun-credentials /etc/letsencrypt/credentials/<provider>-<domain>.ini \
  --dns-aliyun-propagation-seconds 60 \
  -d <子域> --cert-name <子域> \
  --agree-tos --register-unsafely-without-email --non-interactive
```

- 独立 `--cert-name` = 独立证书，**不动现网证书**（现网多域共用一张时尤其重要）。
- `--dns-aliyun-propagation-seconds 60` 意味着运行 **>60 秒**：SSH 会话超时是正常现象 →
  `setsid nohup ... > /tmp/certbot.log 2>&1 < /dev/null &` 后台跑，再轮询日志。
- 报 `Another instance of Certbot is already running` 是上次超时留下的锁：删
  `/var/run/letsencrypt.pid` 再跑，别一直重试。
- 凭据 ini 里的 key 不回显、不外传（同 §4）。

## 10 TLS 握手失败：先分「部署问题」还是「链路问题」（2026-12-03 实测）

现象：`SSLEOFError: UNEXPECTED_EOF_WHILE_READING`、curl 报 `schannel: failed to receive handshake`，
但服务器本地完全正常。判定顺序写死：

```bash
# 服务器侧自测（唯一可信的「服务是否正常」判据）
curl -sk -o /dev/null -w '%{http_code}\n' --resolve <域名>:443:127.0.0.1 https://<域名>/
```

- 服务器本地通 + 本机**所有**域名（现网域名一起）都不通 → 本机到该服务器的 TLS 被中间设备
  干扰（跨境/需代理）。用浏览器（走代理路径）实测往往正常；交付时如实说明
  「服务器侧 200，客户端验证用浏览器」——**别去改 nginx**。
- 只有新域名失败、现网正常 → 才是 vhost/证书问题，回去查 nginx（§6）。

### 10.1 静态站中文文件名改 ASCII

中文文件名（如 `02-路演Deck.html`）会在 URL 编码与 `index` 指令上踩坑。部署前改
`index.html` / `roadshow-material.md` 这类 ASCII 名，中文标题留在页面内容里。
