# 使用指南

> 一键把本地网页发布到子域名（HTTPS 自动证书）

---

## 1. 一次性配置

### 1.1 安装 publish 工具

```powershell
cd $SKILL_DIR
pip install -e .    # 安装 publish 命令到 PATH
```

### 1.2 创建配置

```powershell
# 模板在技能根目录；目标是仓库根的 .agents/.env（store.py 从这里读）
cp $SKILL_DIR/.env.example <仓库根>/.agents/.env
# 让用户自己编辑 .agents/.env 填入真实值
```

```env
DNS_PROVIDER=aliyun    # cloudflare / aliyun（dnspod 未实现）
ALIYUN_ACCESS_KEY_ID=<你的 AccessKey ID>
ALIYUN_ACCESS_KEY_SECRET=<你的 AccessKey Secret>
ALIYUN_DOMAIN=<你的主域>          # 如 example.com

SSH_HOST=<你的云机器 IP>
SSH_USER=root
SSH_PORT=22
SSH_PASSWORD=<你的 SSH 密码>       # 或 SSH_KEY_PATH
```

> ⚠️ **安全**：`.agents/.env` 必须在 `.gitignore` 中，绝不要提交。

### 1.3 加载配置

```powershell
publish config init
```

成功看到：
```
📄 读取 .env ...
✅ DNS: aliyun 已配置
✅ SSH: root@<IP>
```

---

## 2. 日常使用

### 2.1 发布一个新子域名

```powershell
publish deploy <name> -d <sub>.<domain> -w <本地目录> --ip <云机器IP>
```

**自动执行 4 步**：
1. **DNS** — 在阿里云/Cloudflare/DNSPod 创建 A 记录
2. **Nginx** — 上传文件到 `/var/www/<domain>/`，写站点配置（仅 80 块）
3. **SSL** — 签发 Let's Encrypt 证书（certonly --webroot），再切带 80→443 跳转的配置
4. **驾驶舱** — 写入发布历史

> partial 语义：SSL 步失败（常见为 DNS 未传播）时整次记为「部分成功」，站点仍以
> http 正常服务；DNS 生效后**重跑同一条 deploy --ssl** 即可只补 SSL（Nginx 步幂等）。

**示例**：

```powershell
publish deploy blog -d blog.example.com -w ./dist --ip 1.2.3.4
```

完成后访问 `https://blog.example.com`。

### 2.2 部署 Vite / React / Vue 项目

```powershell
npm run build
publish deploy myapp -d myapp.example.com -w ./dist --ip 1.2.3.4
```

SPA history 路由 fallback 自动生效。

### 2.3 幂等更新

重复运行同样命令即可：

```powershell
publish deploy blog -d blog.example.com -w ./dist --ip 1.2.3.4
```

- DNS 已存在 → 跳过
- Nginx 已存在 → 备份后覆盖
- SSL 已签发 → 跳过

### 2.4 回滚

```powershell
publish rollback blog.example.com
```

每个子域名最多保留 **5 个备份**，超量自动删最旧。

### 2.5 证书管理

```powershell
publish cert status                    # 列表 + 到期日
publish cert renew blog.example.com    # 强制续签
```

certbot systemd timer 每 12h 自动续期 < 30 天的证书。

### 2.6 批量部署

```powershell
1..3 | ForEach-Object {
  publish deploy "site$_" -d "site$_.example.com" -w "dist$_" --ip 1.2.3.4
}
```

### 2.7 反代模式（给已有后端挂域名）

后端已经在跑（docker 服务、`127.0.0.1:8088`、内网服务名）时，不传 `-w`，传 `--upstream`：

```powershell
publish deploy zentao -d zentao.example.com --upstream http://127.0.0.1:8088 --ip 1.2.3.4
```

生成的 nginx 配置带 `proxy_pass`、WebSocket upgrade 头、`client_max_body_size 100M`、300s 读超时。
`-w` 与 `--upstream` 互斥，两个都给或都不给会直接拒绝。目标机不是原生 nginx 时先看
[field-notes.md](field-notes.md) §1（面板环境常不读 sites-enabled）。

带 `--ssl` 时内部是**两阶段**：先部署 80 块 → `certbot certonly --webroot` 签证书 →
再切带 443 的最终配置（旧版「先写 ssl vhost 再签证书」必翻车的坑已修，见
[field-notes.md](field-notes.md) §6）。手工保底路径（极特殊面板机）按同序四步：
DNS → 按 §6 认准的 include 目录写 80 反代块 → 签证书 → 切 443。

---

## 3. 管理命令

| 命令 | 作用 |
|------|------|
| `publish list` | 列出所有已发布子域名 |
| `publish profiles` | 列出 SSH 池与 DNS 池（套名 + 摘要，密钥值永不回显） |
| `publish cert status` | 证书状态 + 到期日 |
| `publish cert renew <域名>` | 强制续签某证书 |
| `publish rollback <域名>` | 回滚到上一版 |
| `publish config init` | 从仓库根 .agents/.env 重新加载 |
| `publish config show` | 显示当前配置（密码掩码） |

---

## 3.1 多套机器 / 多套域名（两个独立池）

有**好几台机器**和**好几个主域**时，把它们拆成两个**独立池**——不绑定，可自由组合：

```yaml
# ~/.publish/config.yaml
ssh_profiles:              # SSH 池：一套 = 一台机器
  cn-prod:
    host: 158.220.110.225
    user: root
    port: 22
    key_path: ~/.ssh/baota_deploy
  hk-bastion:
    host: 203.0.113.9
    user: ubuntu
    port: 2222
    key_path: ~/.ssh/hk_key

dns_profiles:              # DNS 池：一套 = 一个主域（含该域的凭据）
  site-com:
    provider: aliyun
    domain: example.com
    access_key_id: LTAI...
    access_key_secret: ...
  site-org:
    provider: cloudflare
    domain: example.org
    api_token: ...
    zone_id: ...
```

顶层 `ssh:` / `dns:` 保留为 **`default` 套**（走 `.agents/.env` 回退链，向后兼容）。

### 建套

```bash
publish config ssh --ssh-profile cn-prod --host 158.220.110.225 --user root --key ~/.ssh/baota_deploy
publish config dns --dns-profile site-com --provider aliyun     # 交互式填凭据（不回显）
publish config init --ssh-profile cn-prod --dns-profile site-com  # 从 .agents/.env 灌一套进池
publish profiles                                                 # 看两池现状
```

### 选套规则

| 情况 | 行为 |
|------|------|
| 给了 `--ssh-profile` / `--dns-profile`，名字存在 | 用它 |
| 池里**只有一套**，没给名字 | 自动用它，并打印 `ℹ 使用 DNS 套「x」· SSH 套「y」」 |
| 池里**多于一套**，没给名字 | **不猜、不交互提问** —— 打印可选清单，退出码 1（agent 据此去问用户） |
| 给了名字但不存在 | 报错并列出可选清单，退出码 1 |

### 用

```bash
publish deploy app -d app.example.com -w ./dist --ssh-profile cn-prod --dns-profile site-com
publish rollback app.example.com --ssh-profile cn-prod
publish cert renew app.example.com --ssh-profile cn-prod
```

**部署前会先校验子域属于所选 DNS 套的主域** —— `app.other.com` 配 `--dns-profile site-com`
（主域 example.com）会在动 SSH 之前就被拦下，避免「DNS 建在 A 域、nginx 配在 B 域」。

### 池条目是自包含的

具名条目**不从默认套或 `.agents/.env` 继承字段** —— 多套凭据并存时，悄悄继承会指向
错的机器/域名。缺必需字段（SSH 的 host/user、对应 provider 的凭据）的条目不会进池。

**凭据红线不变**：池里也是明文（与 `.agents/.env` 同等对待），`publish profiles` 与
`publish config show` 一律掩码，**不要 `cat ~/.publish/config.yaml`**。

---

## 4. publish CLI 模块清单

> `SKILL.md` §1 的目录树只留指针，逐个模块的职责以本表为准（改动 publish 子树的代码后同步本表）。

| 模块 | 职责 |
|------|------|
| `cli.py` | 入口 / 路由（typer 命令定义，含 `config` / `cert` / `deploy` / `rollback` / `list` / `profiles`） |
| `cli_helpers.py` | 纯函数（DNS provider 分发、套的摘要 `describe_ssh` / `describe_dns`） |
| `actions/` | 每件事一个 action（dns / nginx / ssl），返回 Step，不抛异常 |
| `pipeline.py` | Step + Pipeline：失败短路、计时、监听 |
| `dns/base.py` | DNS 提供商（Aliyun / Cloudflare；DNSPod 构造即抛 NotImplementedError） |
| `docker/` | compose / probe / install 的 SSH 包装 |
| `ssh/client.py` | SSH 客户端 |
| `nginx/config.py` | server block 生成（静态 root / 反代 proxy_pass） |
| `nginx/deploy.py` | Nginx 部署、备份、回滚 |
| `certs/cert_manager.py` | SSL 证书管理 |
| `cockpit/logger.py` | 发布历史（写 `` CWD/docs/specs/.state-card.md ``） |
| `config/store.py` | 配置存储（从仓库根 .agents/.env 加载，剥成对引号）；**SSH 池 / DNS 池**（`ssh_profiles` / `dns_profiles`）与选套规则 |
| `utils/validators.py` | 入参校验（子域名 / IPv4 / webroot / upstream / 名称） |

---

## 5. 完整路由（意图 → 文档）

> `SKILL.md` §2 只留最常用的 6 条；本表是全部 11 条意图的路由。

| 意图 | 跳到 |
|------|------|
| 帮我发布 / 上线 / 部署到 xxx.<domain> | 本文件 §2.1 发布一个新子域名 |
| 给已有后端（docker / 端口）挂域名 | 本文件 §2.7 反代模式 |
| 帮我做个页面 / 图站 / UI / 设计并部署 | [design-deploy-workflow.md](design-deploy-workflow.md) |
| 更新一下 / 重新发一下 | 本文件 §2.3 幂等更新 |
| 回滚 / 退回上一版 | 本文件 §2.4 回滚 |
| 证书 / SSL / 续签 | 本文件 §2.5 证书管理 |
| publish 命令不工作 / 报错 | [troubleshooting.md](troubleshooting.md) |
| 我要修改密钥 / 改密码 | [credential-management.md](credential-management.md) |
| 能做什么 / 不支持什么 | [limits.md](limits.md) |
| 装 nginx / 装 certbot | [../scripts/install-server.sh](../scripts/install-server.sh) |
| SSH 连目标机 / 跑远程命令 / 查看远端 docker / 部署目录 | [../scripts/ssh-exec.py](../scripts/ssh-exec.py) |
| 把镜像+compose 推过去 up / 绕开 registry 直推部署 / hermes 罢工部署 | [../scripts/deploy-ssh.py](../scripts/deploy-ssh.py) |
