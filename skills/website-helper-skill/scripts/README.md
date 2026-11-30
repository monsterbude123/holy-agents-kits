# scripts/

所有脚本通过 `$SKILL_DIR`（脚本自身目录的父目录）自发现 skill 资源。

---

## install-server.sh

一次性在**云机器**上安装 nginx + certbot + python3-certbot-nginx。

```bash
cd <你的项目目录>    # 仓库根（.agents/.env 所在）
bash $SKILL_DIR/scripts/install-server.sh
```

- 从 **仓库根 .agents/.env** 读取 SSH_HOST / SSH_USER / SSH_PORT / SSH_PASSWORD / SSH_KEY_PATH
- 支持 Ubuntu / Debian / CentOS / RHEL / Rocky / AlmaLinux / Alinux
- 不打印凭据

---

## init-publish.sh

环境检查 + `publish config init` 包装。

```bash
bash $SKILL_DIR/scripts/init-publish.sh [.env所在目录，默认=仓库根 .agents/.env]
```

检查项：
- .agents/.env 存在
- .gitignore 含 .env
- .env.example 无真实 secret 模式
- publish 已安装（否则自动 pip install -e $SKILL_DIR）

---

## 不暴露的秘密

所有脚本**不打印** `*_PASSWORD`、`*_SECRET`、`*_KEY` 字段值，只显示字段名和是否存在。

---

## dns-add.py

给阿里云域名加 / 改 A 记录（幂等）。**publish CLI 只有 "deploy(DNS+Nginx+SSL)" 一条路，
当 Nginx/SSL 由别的体系管（比如 deploy-services 包的 vhost）时，用这个脚本单独改 DNS。**

```bash
python $SKILL_DIR/scripts/dns-add.py <域名> <子域> <IP>
# 例：python $SKILL_DIR/scripts/dns-add.py <你的主域> images <服务器IP>
# 期望：记录已存在且指向 <服务器IP>（RecordId=...）——幂等，不会重复建
```

- 凭据来自**全局 SSOT** `~/.agents/.env`（`ALIYUN_ACCESS_KEY_ID` / `_SECRET`，同名环境变量优先）
- **权限自证**：逐把钥匙用域级只读 API `DescribeDomainRecords` 探测目标域名，
  403 = 该钥匙策略不覆盖此域名 → 换下一把；全部不覆盖就报错，绝不跨账号动域名
  （不能用 `DescribeDomains` 自证——账号级 API 在域级策略下必然 403）
- 域名不在 RAM 子账号策略里时：去 RAM 控制台**改自定义策略**的 `Resource` 加该域名，
  不要挂系统策略 `AliyunDNSFullAccess`（挂系统策略会触发主账号短信/扫码安全验证）

---

## 不暴露的秘密

所有脚本**不打印** `*_PASSWORD`、`**_SECRET`、`*_KEY` 字段值，只显示字段名和是否存在。
