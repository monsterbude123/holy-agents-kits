# 限制 / 已知短板

## 功能限制

| 限制 | 原因 | 临时方案 |
|------|------|---------|
| 只支持 A 记录（IPv4） | 当前 DNS API 只调 A | — |
| **DNSPod 未实现** | 缺 Tencent Cloud TC3-HMAC-SHA256 签名，构造即抛 `NotImplementedError`（否则请求只会 401） | 用 cloudflare 或 aliyun |
| 单云机器（IP 固定） | 不支持多机负载均衡 | 多子域用同一 IP |
| certbot 需 DNS 已传播 | Let's Encrypt 限制 | 等 5-30 分钟 |
| 不支持 IPv6（AAAA） | 未实现 | — |
| 不支持 CDN | 走直连 | 手动在 CDN 配回源 |
| Windows emoji 乱码 | cp1252 默认 | `chcp 65001`（`cli.py` 已有 UTF-8 reconfigure 兜底） |
| 大目录部署慢 | SSH SFTP 串行 | 未来改为 rsync |
| 发布历史按 CWD 存 | `cockpit/logger.py` 写 `<CWD>/docs/specs/.state-card.md` | 固定在项目根执行命令 |
| ~~`deploy --upstream --ssl` 在新域名上必然半途失败~~ **已修（2026-11-30）** | 旧版先写带 `ssl_certificate` 的 vhost 再签证书，`nginx -t` 必失败 | 现版自动两阶段：先 80 块 → certonly 签证书 → 切 443，一条命令到底；手工保底配方见 [field-notes.md](field-notes.md) §6.2/§6.3 |

## 安全限制

| 限制 | 原因 |
|------|------|
| SSH 密码明文存于 `.agents/.env` | 密钥认证更安全；`_parse_env_file` 只剥引号，不做加密 |
| AccessKey 轮换无提示 | 需用户自己监控 |
| `publish config show` 只掩码，不校验凭据有效性 | 校验要真实调 API，交给首次 deploy 暴露 |

## 测试

`tests/` 覆盖 pipeline、docker 探测、反代配置生成、`.env` 解析与 upstream 校验、SSH 断点续传、机器/域名池、certbot/vhost 流程回归（5 个文件，90 用例）。
跑法：`cd $SKILL_DIR && python -m pytest tests/ -q`，或 `node scripts/check-skill.mjs website-helper-skill`。
注意：pytest 目前只在单技能入口（check-skill）跑，`npm test` 链不含它（Python/pytest 依赖不宜进全量链）。
