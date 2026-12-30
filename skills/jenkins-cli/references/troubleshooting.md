# 流水线排障速查

> 什么时候读这份：流水线报错、构建失败、拉码失败、插件装不上、构建上下文不对。
> **控制器容器本身的问题**（起不来 / 匿名可读 / sudo / systemd / nginx 502）→ `jenkins-controller` 技能的 `references/troubleshooting.md`。

## 1 症状对照表

| 症状 | 根因 | 处理 |
|---|---|---|
| `permission denied` on `/var/run/docker.sock` | DOCKER_GID 与宿主不符 | `stat -c '%g' /var/run/docker.sock` → 改 .env → `up -d --force-recreate` |
| `could not read Username for 'http://...'` | 私有仓库且无凭据 | 配 Credentials 并在 checkout 引用 credentialsId |
| `COPY failed: file not found` | 构建上下文选错 / .dockerignore 误排 | `-f` 显式指定 Dockerfile，上下文给项目根 |
| `docker run -v` 挂出来是空目录 | bind 路径是宿主路径，容器内路径宿主不存在 | 用宿主真实路径，或改 named volume |
| 构建 / 日志时间差 8 小时 | 容器时区 | 挂 `/etc/localtime:ro` + `TZ`（AGENTS.md §3.2） |
| 插件装不上 / 向导卡住 | Update Center 不可达（离线） | 预装进镜像或用内网插件镜像源 |
| pipeline 卡死不结束 | 无 timeout / input 占节点 | 补 `options { timeout(...) }`，`input` 移出 steps |
| 401 / 404 / 403（拉码 / webhook） | 见 `references/dood-and-gitlab.md` §2 | 对照处理 |
| node 容器构建报 workspace 无权限 | 构建容器用户与 workspace 属主不符 | `docker run --user <uid>:<gid>` 对齐容器内 jenkins 用户（官方镜像默认 1000:1000；本仓控制器 110:114，见 `jenkins-controller`） |
| 拉码 503 且带 `Proxy-Connection` 头 | 内网 ACL 不认容器 NAT 网段 | 走宿主 TCP 转发器；服务器内网直连无此问题 |
| REST API 写操作 403（`No valid crumb`） | 只给 cookie+crumb，缺 basic auth；或 crumb 提取失败 | 见 §4 三坑：cookie jar + `Jenkins-Crumb` 头 **+ `-u user:pass`**，缺一不可 |
| 登录后弹"新手入门"插件引导页 | InstallState 未标记完成 | Script Console：`Jenkins.get().setInstallState(InstallState.INITIAL_SETUP_COMPLETED)`；或重打镜像让 InstallState 从根上跳过 |
| 验证/调试裸 `docker run` 起容器报 sock `permission denied` | 漏了 compose 里的 `group_add` | 裸跑补 `--group-add <gid>`（Docker Desktop 为 0，服务器为 .env 的 `DOCKER_GID`） |
| `exec: java: not found` | Dockerfile 里 `ENV PATH=...` 覆盖基础镜像 PATH，丢掉 `$JAVA_HOME/bin` | `ENV JAVA_HOME=/opt/java/openjdk PATH="/usr/local/bin:/opt/java/openjdk/bin:..."`，构建期断言 `java -version` |

## 2 构建卡住（无报错、超基线）怎么判

卡死与失败不同——**没有报错就没有排障入口，唯一抓手是基线时间对比**。硬规则：

1. **记住每个步骤的历史时长基线**（如本仓库 `npm ci + build` 约 1 分钟）。轮询构建时**远超基线必须主动介入，禁止盲等**。
2. 定位三板斧（在宿主上）：
   - `docker top <container>` → 看卡在哪个进程；
   - `netstat -tn` / `ss -tnp` → 看该进程 ESTABLISHED 连接的对端；
   - **对端零进展 = 上游 registry / 网络挂起，不是代码问题**（实战：与内网 npm registry 建连 ESTABLISHED 后长期无数据）。
3. 反证法：**同代码的上一次构建正常 → 立即排除本次代码改动**，把怀疑对象转向环境。
4. 处理：停掉卡死构建 → 验证上游连通性 → 重跑。别改代码碰运气。

## 3 触发构建的幂等纪律

- **POST `/job/<n>/build` 返回空 / 异常 exit ≠ 未入队**——请求可能已生效。
- 触发后先查 `GET /job/<n>/lastBuild/api/json` 的 `number` 是否已 +1，**再决定要不要重试**。
- 不核对就重试会产生冗余构建；冗余构建与卡死构建混在一起会污染因果证据（实战教训：重复触发产生 #6/#7，#7 恰好卡死，一度误判为代码改动导致）。

## 4 Jenkins REST API 与 Script Console 实战

**触发已有 job = 环境变更动作，先核对真源再触发（job 文案 ≠ 部署真源）**：

- job 的描述与命名可能和真实部署目标（端口、环境属性）不一致——实战：job 描述自称「测试环境」，实际部署的是下游业务正在消费的业务端口。
- 触发前先读**部署配置管理的权威源**（对应应用包 compose 注释的端口矩阵与环境属性），确认该 job 部署端口对应的环境，**经用户确认环境属性**后再触发；job 文案不作数。
- 触发配方按 §4.1 三坑；触发后是否入队按 §3 幂等纪律核对，不核对就重试会产生冗余构建。

### 4.1 REST 三坑（缺一不可，且报错文案会带偏排查）

1. **写操作必须带 basic auth**：POST `/scriptText`、`/config.xml` 等**即使带了 cookie + crumb 头，仍需 `-u user:pass`**，否则依旧 403 `No valid crumb`——报错只提 crumb，实际缺的是 basic auth，别在 crumb 上反复折腾。
2. **crumb 用原始 XML 正则提取**：`curl -c jar -b jar -u user:pass http://host/crumbIssuer/api/xml` → 正则 `<crumb>([^<]+)</crumb>`。Jenkins 默认安全策略**禁用 xpath 的 `concat()` 等函数**，按网上文档用 xpath 提取会失败。
3. **PowerShell 走内网 HTTP basic auth**：`Invoke-WebRequest` 必须加 `-AllowUnencryptedAuthentication`；crumb 与 session 必须复用同一个 `WebRequestSession`。
4. **`-c jar` 落盘形态有适用边界**：curl ≥ 8.12（mingw64 构建）**不把会话 cookie 写进 `-c` 文件**（cookie 到了、jar 是空的）⇒ 下一步 POST 不带会话 cookie ⇒ 403 `No valid crumb`。这类环境**必须走手动 `Set-Cookie` 直传**（见 §4.1.1）。

标准动作（curl）—— 适用边界：**curl < 8.12 或非 mingw64 构建**（jar 会话 cookie 正常落盘）时用它：

```
curl -c jar -b jar -u user:pass http://<host>/crumbIssuer/api/xml        # 取 crumb（存 cookie）
CRUMB=$(curl -s -c jar -b jar -u user:pass http://<host>/crumbIssuer/api/xml | grep -oP '(?<=<crumb>)[^<]+')
curl -c jar -b jar -u user:pass -X POST -H "Jenkins-Crumb: $CRUMB" \
     --data-urlencode "script@$f" http://<host>/scriptText
```

### 4.1.1 会话 cookie 手动直传（curl ≥ 8.12 mingw64 + IP/域名直连）

**触发条件**：客户端 = mingw64 构建的 curl **≥ 8.12**（本机 8.12.1）＋ 访问形态 = **IP 直连**（域名直连同族，
见 issue #176 原文口径）⇒ jar 形态不落盘，本节配方必用。

**症状**：crumbIssuer GET 响应正常（`Set-Cookie: JSESSIONID.<suffix>=…` 到了），curl verbose 显示
`Added cookie ... in memory`，但 `-c jar` 出来的 jar 文件**是空的**（连 Netscape 头都没有）⇒ POST 带 crumb
不带会话 cookie ⇒ 403 `No valid crumb`。成因是 Jenkins 下发的 **host-only cookie**（`Set-Cookie` 不带 `Domain`
属性）+ `SameSite=Lax` 在该构建下不落盘。

**判据**：**先看 jar 里有没有 cookie 行**——`head -3 jar`（空文件 / 无 Netscape 头 = 落盘失败），
别看 curl 的 `Added cookie` 日志（那说的是**内存**里有）。

**正解**（手动 `Set-Cookie` 捕获 + `Cookie:` 头直传，不依赖 jar 落盘）：

```bash
SESS=$(curl -s -D - -o /dev/null -u user:pass $URL/crumbIssuer/api/xml | grep -i '^set-cookie' | head -1 | sed 's/^[Ss]et-[Cc]ookie: //' | tr -d '\r' | cut -d';' -f1)
CRUMB=$(curl -s -u user:pass -H "Cookie: $SESS" $URL/crumbIssuer/api/xml | grep -oP '(?<=<crumb>)[^<]+')
curl -u user:pass -H "Cookie: $SESS" -H "Jenkins-Crumb: $CRUMB" -X POST $URL/job/<n>/build
```

- 三条命令**必须同一个 `$SESS`**：crumb 是**签发它那次会话**的凭证，换会话就得换 crumb ⇒ 取 crumb 的请求与用 crumb 的
  请求要带同一个 cookie。
- `-o /dev/null` 在 mingw64 curl 上是**假失败 rc=23**（写侧把 `/dev/null` 当当前盘根的字面路径）——判据看
  `$SESS` 非空与响应码，**不看 rc**（同款坑见 `win-shell-craft` 的 curl 条目）。
- 两种形态**二选一**：jar 形态在本机环境不落盘，别一边 `-b jar` 一边手动直传——判据永远是「jar 里有没有 cookie 行」。

### 4.2 Script Console 执行 shell 的可靠模板

```groovy
def p = new ProcessBuilder("bash", "-c", c).redirectErrorStream(true).start()
p.inputStream.withReader { it.eachLine { println it } }
p.waitFor()
```

- **不要** `p.text + p.err.text`：两个流要先于 `waitFor()` 读完，否则抛 `java.io.IOException: Stream closed`。
- Groovy 双引号字符串里的 `$` 必须转义（`\$`）或改单引号，否则被当作 Groovy 插值，命令语义被静默改写。

### 4.3 Script Console 自动化可用性判定与兜底（2026-12-03 实测，Jenkins 2.541.3 经 nginx 入口）

1. **crumb 绑定 web 会话**：GET crumbIssuer 与 POST scriptText 必须同一 cookie jar（§4.1 标准动作的
   `-c jar -b jar` 两侧都不能省）——只带 `-u` basic auth 不带会话 cookie，crumb 签发成功但 POST 仍
   403 `No valid crumb`。
2. **GET 豁免不覆盖执行**：`GET /scriptText?script=…` 返回的是表单页，**不执行**；执行必须 POST + crumb。
3. **CLI-over-HTTP 的前提**：报 `X-CLI-Error: Jenkins URL is not configured` = 控制器未配置 Jenkins
   Location（URL）；未配置前 CLI 路彻底不可用，即便 `-auth` 正确——先去系统配置补 URL，别在命令行反复试。
4. **浏览器 UI 兜底（无 CLI/无 token 时）**：登录表单 → `/manage/script`；脚本输入框是 **CodeMirror**
   （底层 textarea 隐藏，fill 报 'not visible'）→ 正解 eval
   `document.querySelector('.CodeMirror').CodeMirror.setValue(script)` 后**点击 Run 按钮**——
   `form.submit()` 会跳过 CodeMirror 同步钩子，提交空脚本。
5. **受限环境 groovy**：`println` 可能报 MissingPropertyException → 改用 `return ...` 返回值，从结果 `<pre>` 读。
6. **读宿主文件**（jenkins 容器看不到宿主 /data）：groovy 里
   `["bash","-c","docker run --rm -v /data:/mnt alpine cat /mnt/…"].execute().text`
   （需 docker.sock，jenkins-190 形态自带）。

### 4.4 大 JSON 断言截断、构建输出落盘纪律与 docker 层级（190 实战，2026-12）

1. **校验类断言别对大 JSON 端点做 grep 计数**：Prometheus `/api/v1/targets` 响应体很大（30+ target ×
   discoveredLabels），`wget -qO- -T 10 … | grep -o '"health":"up"' | wc -l` 在总超时下偶发**截断**，
   恒差 1（build#13 连续 120s 都 20/21，但同期 `up==0` 历史查询空集 = 根本没有真 down）。修复：校验类
   断言一律换**小体量聚合查询**——`count(up==0)` 空集断言体量恒小，语义还更准（"无 down" 比
   "恰好 N 个 up" 抗拓扑变化）。通用规则：CI 里对大 JSON 端点的 grep 计数断言，先估响应体大小；
   能换聚合查询就换。
2. **Script Console ProcessBuilder 嵌套 docker 的层级机**：jenkins 容器内（bash -c）有 docker CLI
   （pipeline sh 能 build 就是证据）；但再往里套一层容器（alpine 里跑 docker logs）就是
   `sh: docker: not found`——容器内无 docker CLI。排查/运维命令要么在 jenkins 容器层直接 bash -c，
   要么显式 `docker exec` 进业务容器；**先定死层级再写命令**（与 §4.3 第 6 条互补：那条讲读宿主文件，
   这条讲嵌套容器里没有 docker）。
3. **构建/测试输出一律落盘再分析，`| tail -N` 直读会吞失败明细**（2026-12 实测 ×5）：`mvn -q test 2>&1 | tail -4`
   把 `[ERROR] COMPILATION ERROR` 的明细截掉；演练脚本 `| tail -45` 丢全部诊断行；容器里**根本没跑到测试**
   （挂载 target 写失败）却引用**隔夜旧报告**（stale XML 50 个全 0 失败）误判「全绿」——**输出截断破坏校验**
   （与本节第 1 条的大 JSON 截断同类）。**MUST** 重定向到文件再筛：
   `mvn -q test > .scratch/build.log 2>&1; grep -E "ERROR|FAIL" .scratch/build.log`。
   **判据**：① 日志文件是**本轮**生成的（读 surefire 报告前先核对文件时间戳——stale 报告 ≠ 本轮结果）：
   先跑 `ls -l --time-style=full-iso target/surefire-reports/` 核对报告文件时间戳（早于本次构建 = stale 报告，不读）；
   ② 失败明细在文件里 grep 得到（`grep -c "COMPILATION ERROR" .scratch/build.log` 大于 0），不是只看最后几行。
