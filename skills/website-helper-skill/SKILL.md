---
name: website-helper-skill
description: "把本地网页或已有后端发布到子域名（HTTPS 自动证书）——自带 publish CLI，DNS / Nginx / SSL 一条命令走完，也能给反代后端挂域名；支持多套 SSH 机器与多套主域（两个独立池，部署前问用户用哪套）。用户说发布、上线、部署子域名、加子域名、更新网站、回滚上一版、申请/续签证书、设计并部署页面、给 docker 服务挂域名、反向代理时用。凭据源：仓库根 .agents/.env 与 ~/.publish/config.yaml，绝不回显。"
---

# website-helper-skill — 子域名发布

`publish` CLI 随本技能一起发。装完、填完 `.env`，一件事就是一条命令：

```bash
publish deploy blog -d blog.example.com -w ./dist --ip 1.2.3.4      # 静态目录 → 子域名 + 证书
publish deploy app  -d app.example.com  --upstream http://127.0.0.1:8088  # 已有后端挂域名
publish rollback blog.example.com                                    # 退回上一版
```

`-w` 与 `--upstream` **必须且只能给一个**；首次部署用 `--ip` 指定 A 记录。

**三条岔路**（先看这里，别急着读文档）：

| 现象 | 先查 |
|---|---|
| 证书申请失败 | DNS 还没传播 → `nslookup <子域> 8.8.8.8`，生效后重跑 `publish deploy … --ssl`（站点已在 80 端口正常服务；`cert renew` 只用于已有证书的续期，首签用它必失败） |
| 域名 404 且 `server: nginx`、`content-length: 138` | 配置没被加载 → 面板机（宝塔等）不读 `sites-enabled`，见 [field-notes.md](references/field-notes.md) §1 |
| SSL 显示被跳过 / 握手拿到**别人的证书** | vhost 写错了树或没软链 → 见 [field-notes.md](references/field-notes.md) §6（先认机器上跑的是哪个 nginx） |
| 浏览器连不上 | 云厂商安全组没放行 80/443 |

---

## 首次使用（三步）

1. 装 CLI：`cd $SKILL_DIR && pip install -e .`（装完 `publish` 进 PATH）
2. 填配置：`cp $SKILL_DIR/.env.example <仓库根>/.agents/.env`，让用户自己填真值
3. 确认：`publish config init && publish config show`（密钥已掩码，字段齐就行）

**多套机器 / 多套域名**：再加两个池（每套一条命令，密钥由用户自己填/自己敲）：

```bash
publish config ssh --ssh-profile cn-prod --host 1.2.3.4 --user root --key ~/.ssh/id_rsa
publish config dns --dns-profile site-com --provider aliyun     # 交互式填凭据
publish profiles                                                 # 确认两池内容
```

也可以 `publish config init --ssh-profile X --dns-profile Y` 从 `.agents/.env` 灌一套进池。

`$SKILL_DIR` = 本技能安装目录的绝对路径（如 `~/.agents/skills/website-helper-skill`），执行前替换成真实值。

---

## 红线（做任何一步之前）

1. 绝不复述凭据源（`.agents/.env` 与 `~/.publish/config.yaml`）里 `*_KEY` / `*_SECRET` / `*_PASSWORD` / `*_TOKEN` 的值——回复、日志、截图都不行。
2. 只看字段名与是否存在；用户粘贴了真实 secret，立即提醒轮换。
3. 让用户自己编辑 `.agents/.env`，不要在对话里写或改凭据值。
4. 要展示配置状态就 `publish config show`，**不要 `cat .env`**。

---

## 命令速查

```bash
publish profiles                                          # 看有哪些套（SSH 池 + DNS 池）
publish config init | show
publish deploy NAME -d DOMAIN (-w DIR | --upstream URL) [--ip IP] [--no-ssl] [--force]
                     [--ssh-profile NAME] [--dns-profile NAME]
publish rollback DOMAIN [--ssh-profile NAME]
publish list
publish cert status | publish cert renew <DOMAIN> [--ssh-profile NAME]
```

---

## 多套机器 / 多套域名：先问用户，再带参数执行

用户往往有**好几台机器**和**好几个主域**。它们分成两个**独立池**（可自由组合，不绑定）：

- **SSH 池** —— 一条一套连接（机器 + 用户 + 端口 + 认证方式）
- **DNS 池** —— 一套一个主域（含该域的 DNS 凭据）

`deploy` / `rollback` / `cert` 都可以带 `--ssh-profile <名>` 与 `--dns-profile <名>`。

**执行顺序（不要跳）**：

1. 先跑 `publish profiles` —— 列出两个池的套名与摘要（密钥值永不回显）。
2. **池里多于一套时，必须先问用户用哪一套** —— 把 `publish profiles` 里的
   「机器 user@host:port」和「主域」报给用户认，让用户挑。**不要替用户猜**，
   部署到错的机器/域名比不部署严重得多。
3. 用户选定后，带 `--ssh-profile <名> --dns-profile <名>` 执行。
4. 池里只有一套时，CLI 会自动用它并打印「ℹ 使用 DNS 套「x」· SSH 套「y」」——
   这行输出要念给用户听，让对方知道发到哪了。

没指定而池里有多套时，CLI **不会替你选也不会交互提问**（agent 跑命令没有 TTY，
交互会卡住）—— 它会打印可选清单并以退出码 1 结束。看到这个输出就是「该去问用户了」。

`default` 是保留套名，指 `.agents/.env` / `~/.publish/config.yaml` 顶层那套默认配置；
池里的具名条目**自包含**，不会从默认套悄悄继承字段（多套并存时继承会指向错的机器）。

---

## 一次性的 SSH 编排（agent 临时用，不写进项目 CI）

- `python $SKILL_DIR/scripts/ssh-exec.py "<remote cmd>"` —— 远程跑命令，复用 `.agents/.env` 的 SSH 凭据
  （密钥优先、密码兜底；Windows 无 sshpass 也能用）。
- `python $SKILL_DIR/scripts/deploy-ssh.py --image X --compose Y --remote-dir Z [--env-file E] [--dry-run]`
  —— 绕开镜像仓库：推镜像 + 推 compose/.env → `compose up`，先 `--dry-run` 预演。

参数全部由调用方传入，技能不假设项目内容；**别把这两个脚本拷进某个项目的 `scripts/`**。

---

## 只改 DNS（不动 Nginx/SSL 时）

`publish deploy` 是 DNS + Nginx + SSL 一条龙。**当 Nginx/SSL 由别的体系管**
（比如 deploy-services 包的 vhost、已签好的证书），只改解析记录用：

```bash
python $SKILL_DIR/scripts/dns-add.py <域名> <子域> <IP>
# 例：python $SKILL_DIR/scripts/dns-add.py <你的主域> images <服务器IP>
```

幂等：记录已存在且指向同一 IP 就跳过。凭据取全局 `~/.agents/.env`；
**权限自证**用域级 `DescribeDomainRecords`（账号级 `DescribeDomains` 在域级策略下必然 403）。
域名不在 RAM 子账号策略里时，去 RAM 控制台**改自定义策略**的 `Resource`，
别挂系统策略 `AliyunDNSFullAccess`（会触发主账号短信/扫码安全验证）。

---

## 交付前检查

```
[ ] pip install -e $SKILL_DIR 成功，publish --help 有输出
[ ] <仓库根>/.agents/.env 存在、已填、在 .gitignore 里
[ ] publish config show 字段齐且密钥掩码
[ ] publish profiles 看过了；用了哪套机器 / 哪个主域，用户确认过（多套时必须问）
[ ] 用户给了：子域名 + （本地目录 或 后端 URL）
[ ] 首次部署给了 --ip；DNS_PROVIDER 不是 dnspod（未实现）
[ ] 目标机 nginx include 目录已确认（面板环境尤其）
```

按需深入 → [usage.md](references/usage.md)（含反代、幂等、批量）·
[troubleshooting.md](references/troubleshooting.md) · [credential-management.md](references/credential-management.md) ·
[design-deploy-workflow.md](references/design-deploy-workflow.md)（要顺便设计页面时）·
[limits.md](references/limits.md)（能做什么 / 不能做什么）。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
