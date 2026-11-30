# Changelog — website-helper-skill

## v0.5.0 (2026-11-30)

> 抢救：全局安装副本里独有、母本没有的一段能力。

### 新增

* **`scripts/dns-add.py` —— 只改 DNS（不动 Nginx / SSL）** —— `publish deploy` 是
  DNS + Nginx + SSL 一条龙；当 Nginx 与 SSL 由别的体系管时（如 deploy-services 包的
  vhost、已签好的证书），用这个脚本单独加 / 改 A 记录，幂等。
* 凭据取全局 `~/.agents/.env`，支持第二把钥匙（`ALIYUN_ACCESS_KEY_ID_2`）。
* **权限自证**：逐把候选钥匙用域级只读 API `DescribeDomainRecords` 探测目标域名，
  403 就是该钥匙策略不覆盖此域，换下一把；全部不覆盖就报错，绝不跨账号动域名。
  （不能用账号级 `DescribeDomains` 自证，域级策略下它必然 403。）
* `references/field-notes.md` 补 §7：403 Forbidden.RAM 的真因是 RAM 子账号自定义策略的
  `Resource` 没覆盖目标域名，解法是改自定义策略而不是挂系统策略。

### 说明

这段能力原先只存在于全局安装副本（`~/.agents/skills/website-helper-skill/`）里，母本从未有过 ——
下一次 `npx holy-agents-kits@latest install <技能> --force` 就会把它冲掉。
已搬进母本，示例里的真实域名与 IP 换成占位符。

---

## v0.4.0 (2026-11-29)

> 多套机器 / 多套域名：拆成 **SSH 池** 与 **DNS 池** 两个独立池（可自由组合），
> 部署前由 agent 问用户选哪套，CLI 不猜也不交互提问。

### 新增

* **两个独立池** —— `~/.publish/config.yaml` 增加 `ssh_profiles:` 与 `dns_profiles:`。
  一套 SSH = 一台机器，一套 DNS = 一个主域；两池**不绑定**，部署时自由组合。
  顶层 `ssh:` / `dns:` 保留为 `default` 套（仍走 `.agents/.env` 回退链，向后兼容）。
* **选套参数** —— `deploy` / `rollback` / `cert status` / `cert renew` / `config init|show`
  支持 `--ssh-profile` 与 `--dns-profile`。
* **`publish profiles`** —— 列出两池的套名与摘要（机器 `user@host:port`、主域、凭据是否已设），
  **密钥值永不回显**。
* **选套规则** —— 指定了名字就用它；池里只有一套就自动用并打印用了哪套；
  **多于一套而没指定时，CLI 打印可选清单并以退出码 1 结束**（不猜、不交互提问 ——
  agent 跑命令没有 TTY，交互会卡住）；名字不存在则报错并列出可选。
* **池条目自包含** —— 具名条目不从默认套或 `.agents/.env` 继承字段（多套并存时悄悄继承
  会指向错的机器/域名）；缺必需字段的条目不进池。
* **主域归属前置校验** —— `deploy` 时若子域不属于所选 DNS 套的主域，在动 SSH 之前就拦下，
  避免「DNS 建在 A 域、nginx 配在 B 域」。
* **用法报错收成一行** —— `deploy` 的入参校验异常原先冒泡成裸 traceback，现在是一行提示。

### 清理

* **删掉 `publish/commands/`（255 行死代码）** —— `config` / `cert` / `list` 的真实现一直在
  `cli.py` 里，`commands/` 那份从未被 import（v0.3.0 的拆分没做完，留下了平行副本）。
  留着它是给下一个人埋坑：改 `commands/config.py` 不生效。`references/usage.md` §4
  的模块表同步更新。

### 测试

* **新增 `tests/test_profiles.py`**（19 例）—— 池条目往返、两池互相独立、选套四种分支、
  自包含性、掩码不回显密钥。

---

## v0.3.3 (2026-11-29)

> SSOT 收敛：把散落在项目副本里、**从未进过仓库**的两处真实事故修复并入母本；补死引用；把 pytest 接进门禁。

### 修复（原本只存在于项目副本，母本与已发布包都缺）

* **`deploy-ssh.py` 断点续传前缀校验** — 抽出 `_prefix_matches()` / `_resume_plan()` 两个纯函数，续传前逐字节确认
  「远端已写部分 = 本地同一前缀」再决策 `restart` / `truncate` / `skip` / `resume`。
  旧逻辑直接取远端字节数当续传起点并以追加模式写入 ⇒ 上传**同名但内容已变**的文件时，远端被拼成
  「旧内容 + 新内容尾巴」的拼接产物（2026-10-31 实测：远端 compose 变成「旧版前 2228 字节 + 新版 434 字节尾巴」，
  compose 报 `yaml: line 58, column 27: mapping values are not allowed in this context`）；
  且 `off >= size` 会把「远端比本地大」误判成「已传完」而静默跳过上传。
* **`deploy-ssh.py` 取回远端退出码** — `run()` 改为返回 `(退出码, stdout)`；`docker load` 与 `compose up`
  两处都判 `rc != 0` 并以退出码 2 失败退出。
  旧实现只读 stdout、忽略退出码 ⇒ compose up 因 yaml 解析错失败时脚本照样打印「[PASS] compose up 完成」，
  **失败的部署被报成成功**（远端仍在跑旧镜像，从输出看不出失败）。`mkdir -p` 也补上退出码检查。

* **`deploy-ssh.py` 重传时改覆盖写** — `restart` 分支里 `sftp.remove(remote)` 的异常原先被吞掉，
  随后仍以 `"ab"` 追加写 ⇒ 远端文件删不掉时（权限/占用）会**重新拼出「旧内容 + 新尾巴」**，
  正是本次要修的那个 bug。现在删除失败也走 `"wb"` 覆盖写，远端旧内容必被清掉。
* **`deploy-ssh.py` 决策表曾经整张是死代码**（自审 + 独立复核各查出一遍）—
  上一行 `plan, off = ("restart", 0)` 把 `sftp.stat()` 取到的 `off` **覆盖成 0**，
  于是 `if off > 0:` 恒假 ⇒ 远端前缀永远读不到 ⇒ `_resume_plan` 永远收到
  `remote_size=0` ⇒ 只剩 `restart` 一条路，续传 / 截断 / 跳过全部失效，
  且「远端内容不一致」的告警在**每次**上传时都误报（含远端根本不存在时）。
  该缺陷是从来源副本原样继承的（副本自己有同样的 bug 与同样的测试盲区）。
  已改为保留 `off`，只在该分支内部才置 0。
* **`deploy-ssh.py` 截断失败不再静默留尾巴** — `truncate` 分支的 `rfd.truncate(size)`
  失败原先被 `except: pass` 吞掉，随后落到 `"ab"` 追加写；而此时 `off` 已是本地长度，
  追加是空操作 ⇒ 远端保留多出来的尾巴，函数却返回成功。
  现在截断失败会升级为 `"wb"` 覆盖写并打印告警。

### 已知残留（有意不改）

* **`docker load` 的管道会掩盖 `gzip` 侧的失败** — `gzip -dc x | docker load` 的 `$?`
  取的是管道最后一段（`docker load`）的状态。现实中这条路被两道闸门挡住：
  `scp` 的退出码已校验（失败会重传 5 次），且 gzip 失败时 `docker load` 读到截断的 tar
  也会非零退出。剩下的理论缺口（gzip 失败而 docker load 仍成功）需要「截断但恰好合法」的
  tar，代价是引入新的失败模式（先解包到文件 ⇒ 远端多占一份镜像大小的磁盘），
  故保留现状，在此登记。

### 修复（死引用）

* **`references/.env.example` 悬空路径**（v0.3.1 删掉重复模板时留下的 4 处引用没跟上）：
  `scripts/init-publish.sh` ×2、`scripts/install-server.sh` ×1、`publish/cli.py` ×1。
  后果之一：`init-publish.sh` 的「模板里混入真实 AccessKey」守卫被 `if [[ -f ]]` 静默跳过 ⇒ **从未执行过**。
  模板本就只在技能根一份（`.env.example`），全部改为指向根；`publish/config/store.py` 导出
  `SKILL_ROOT` / `ENV_EXAMPLE_FILE`，让 CLI 报错时打印真实绝对路径。

### 修复（模板密钥守卫）

* **`init-publish.sh` 的模板守卫改成真能拦住** — 旧正则 `AccessKeyId.*=.{20,}` 在 ugrep 下会触发
  复杂度错误（退出码 2），而 `if grep -qE` 只看退出码非 0 ⇒ **守卫静默放行，等于没有**；
  且旧正则只认阿里云 AK ID 的 `LTAI5` 前缀，Cloudflare token / SSH 密码 / DNSPod secret 一律漏。
  新正则：`(LTAI5[A-Za-z0-9]{12,}|(AccessKeyId|[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|ACCESS_KEY_ID)[A-Z0-9_]*)=[^[:blank:]<>]{16,})`。
  字符类只用 POSIX 写法 `[:blank:]` —— `\t` / `\047` 这类转义在 POSIX 字符类里不是转义
  （`\t` 会被当成字面的字母 t，于是含 t 的密钥整段漏检）。带引号的真值照样能抓到。

### 测试与门禁

* **新增 `tests/test_deploy_ssh_resume.py`** — 断点续传决策表 5 种字节关系（含事故形态）全覆盖；
  另有 SFTP 级行为用例（存根模拟 remove 失败）：上传完成后**远端字节必须等于本地**，
  覆盖 restart / resume / truncate / skip 四条路径；
  再加一组**断言走了哪条分支**的用例（记录每次 open 的模式）——
  只断言「最终字节 == 本地」在决策表整张失效时照样会绿（对的原因是错的），
  这组用例专门堵这个盲区。跑法：`python -m pytest tests/ -q`（61 passed）。
* **`check-skill.mjs` 接入 pytest** — 此前单元测试门禁只跑 `scripts/test/*.test.mjs`（node），
  python 技能的用例在 `tests/` 下**根本没人跑**。现在 `check-skill.mjs <skill>` 会跑 `tests/test_*.py`。

---

## v0.3.2 (2026-11-25)

> SKILL.md 按「第一屏 = 主轴」重写（skill-creator-v2 §2.2 新规）。

* 开头直接给三条命令（静态 / 反代 / 回滚）+ `-w` 与 `--upstream` 的互斥约束。
* 紧接着一张「三条岔路」表：证书失败 / 域名 404 且 138B / 连不上，各自先查什么。
* 原来的 `§1 目录结构` 删除（目录树不是指引，模块职责已在 references/usage.md §4）。
* 安全守则从开场移到主轴之后，仍保留全部 5 条（含 `config show` 掩码、面板 nginx 探测）。
* 版本 0.3.1 → 0.3.2（仅文档结构，代码未变）。

---

## v0.3.1 (2026-11-25)

> 重构：把「文档声称有、代码里没有」的部分补齐或说清，并让技能符合本仓结构规范。

### 修复（原先声称已实现，实为缺失）

* **VR-007 `validate_upstream()`** — 补齐。缺协议头/空值/中间空白/端口越界/缺主机名全部拒绝，尾随空白静默剥离。
* **VR-009 `generate_proxy_server_block()`** — 补齐。含 WebSocket upgrade 头、`client_max_body_size 100M`、300s 读超时。
* **VR-008 `.env` 引号剥离** — 补齐。只剥成对外层引号，不匹配的原样保留（Windows 路径里的合法引号不被吃掉）。
* **`deploy_proxy()`** — 补齐。此前 `publish.actions.nginx` 导入它失败，整个 Actions 层不可导入。
* **VR-010 vhost 探测接入 CLI 路径** — `_install_config()` 改用 `detect_vhost_target()`，不再硬编码 `sites-enabled`；
  探测顺序修正（`conf.d` 排最后，否则 Debian 分支永远不可达）。
* **`publish config show`** — 补齐。密钥字段掩码，不再需要 `cat .env`。
* **`publish deploy --upstream URL`** — 接入 CLI（与 `-w/--webroot` 互斥）。此前 CLI 只有静态模式。

### 明确降级（不再假装支持）

* **DNSPod** — 原实现无 TC3-HMAC-SHA256 签名（请求只会 401），现改为构造即 `NotImplementedError` 并提示改用 cloudflare/aliyun。
* **VR-011 certbot standalone 降级** — 实际只有 `certbot --nginx`，`--standalone` fallback 从未实现；本条从文档撤回。
* **`--proxy` 开关** — 从未存在；反代用 `--upstream URL` 表达（有 upstream 即反代），参数校验保证与 `-w` 互斥。

### 结构

* `docs/` → `references/`（本仓 references 才算「按需加载的细节」）；6 个文件，均 ≤ 300 行。
* 删除重复的 `references/.env.example`：只保留技能根一份，内容改为真实语义（`<仓库根>/.agents/.env`）。
* 删除 `distill-2026-08-20.md`（含本机绝对路径、项目专属内容）；可复用的坑沉淀为 `references/field-notes.md`。
* 删除 `README.md`（自称「只读镜像、禁止 Edit」，与技能自身定位矛盾且指向已删文件）。
* 删除 `publish.egg-info/`、`__pycache__/`、`.pytest_cache/`、`.ruff_cache/` 等机器本地产物。
* SKILL.md 重写：章节编号连续（原缺 §5）、目录树与真实结构一致、路由指向拆分后的 references。
* `publish/` 全量 ruff 0 问题（原 21 条）；`publish/cli.py` 里重复的 `_get_dns_provider` 删除，统一用 `cli_helpers.get_dns_provider`。

### Tests

* `tests/test_proxy_and_env.py` 恢复可运行（原先连导入都失败）：19 例。
* 合计 **45 passed**。

---

## v0.3.0 (2026-08-20)

### Architecture — 4-layer decomposition

* **Layer 1 (IO)** — `publish/docker/{compose,probe,install}.py` — typed wrappers
  around `ssh.exec_command("docker …")` / `docker-compose` / `certbot`. 2-way
  composable for any compose project (zentao / wordpress / nextcloud / gitlab).
* **Layer 2 (Actions)** — `publish/actions/{dns,nginx,ssl}.py` — one action per
  concern, returns `Step` dataclass, never raises. Trivially sub-agent-friendly.
* **Layer 3 (Pipeline)** — `publish/pipeline.py` — `Step` dataclass + `Pipeline`
  with listener fan-out, short-circuit on hard failure, structured timing.
* **Layer 4 (Router)** — `publish/cli.py` — typer commands only; `publish/commands/`
  houses per-command bodies (config / cert / list).

### File moves

* `cli.py` 443 → **191 lines** (-57%) — now router-only
* new `cli_helpers.py` — promoted `_get_dns_provider` to testable module
* new `commands/{config,cert,list}.py` — extracted non-deploy command bodies

### Tests

* `tests/test_pipeline_and_docker.py` — 26 cases covering Layer 1 + Layer 3
* uses `FakeSsh` to script `exec_command` responses without a real docker daemon
* **45 passed total** (was 19 in v0.2)

### Backwards compatibility

* `publish deploy` (CLI surface) unchanged; users see the same options
* `publish deploy --proxy` (added v0.2) unchanged
* `SshClient` API unchanged — all new helpers compose on top of it

---

## v0.2.0 (2026-08-20)

### New Features

- **VR-009 反代模式**：`publish deploy --proxy --upstream URL` 落地反向代理部署
  - 新增 `publish/nginx/config.py::generate_proxy_server_block()` — 含 WebSocket
    upgrade header、`client_max_body_size 100M`、proxy buffering 优化
  - `cli.deploy` 增加 mutex 校验：`--webroot` 与 `--proxy` 互斥
- **VR-010 vhost 路径自动探测**：`publish/nginx/vhost_probe.py::detect_vhost_target()`
  - 支持宝塔 / cPanel / OpenLiteSpeed / Debian 原生 / RHEL 5 种布局
  - 解决 2026-08-20 实战最大翻车点：**写到错目录 nginx 静默吞配置 → 138B 404**
- **VR-011 certbot 自动降级**：`publish/certs/cert_manager.py::request_cert()`
  - 检测 `certbot_nginx` 插件存在性，缺失时自动用 `--standalone` fallback
  - 自动启停 nginx + iptables 锁 80 端口以完成 HTTP-01 challenge
- **VR-007 upstream URL 校验**：`publish/utils/validators.py::validate_upstream()`
- **VR-008 .env 引号剥离**：`publish/config/store.py::_parse_env_file()`
  - 修 2026-08-20 PowerShell 写 `"C:\..."` 给 paramiko 报 `OSError [Errno 22]` 的根因 <!-- doc-hygiene:allow -->

### Bug Fixes

- `validate_webroot` 强校验现在仅在 **未指定 `--proxy`** 时触发（脱离 `typer.Option(..., required)` 强制）

### Tests

- `tests/test_proxy_and_env.py` — 19 cases 覆盖三态（PASS / BLOCK / 边界）

### Docs

- `SKILL.md §4.5` 增加反代模式说明
- 仓库内 sink [README.md + distill-2026-08-20.md](skill-markets/website-helper-skill/) — 蒸馏原始踩坑
