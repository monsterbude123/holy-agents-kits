# DooD 坑与 GitLab 集成

> 什么时候读这份：流水线里要操作宿主 docker（构建镜像、起容器）、接 GitLab 私有仓库或 webhook。

## 1 DooD（挂 docker.sock）必知的坑

| 坑 | 说明 |
|---|---|
| sock 权限 | sock 属 `root:docker` 660，靠 `group_add`（宿主 docker 组 gid）授权；**禁止 chmod 666** |
| `docker run -v` 是宿主路径 | daemon 在宿主侧，bind mount 指的是**宿主**路径；Jenkins workspace 在 named volume 里宿主并不存在 → 应用容器别 bind mount workspace，要挂载就用宿主真实路径 |
| 构建上下文没问题 | `docker build` 上下文经 API 传输，workspace 在 volume 里也能 build |
| 产物归属宿主 | 镜像 / 容器都出现在宿主 `docker images/ps`，pipeline 不清理就堆积；`post` 里 prune，临时容器 `docker rm -f` |
| workspace 属主 | 容器内 jenkins 用户（官方镜像 uid 1000）创建的文件宿主上显示陌生 UID，属正常；卷权限错配用一次性容器 `chown -R <uid>:<gid>` 修（本仓控制器为 110:114，见下行与 `jenkins-controller`） |
| 容器内跑构建工具链 | Jenkins 容器没装 node/maven 等工具时，用 `docker run --rm --volumes-from jenkins-190 -w "$WORKSPACE/<sub>" <tool-image> ...`：构建容器复用 jenkins_home 卷，`$WORKSPACE` 路径两边一致，产物直接落 workspace |
| 手工调试裸跑报 sock denied | compose 里配了 `group_add`，但**裸 `docker run` 调试时没带** → 补 `--group-add <gid>`（Docker Desktop 为 0，服务器为 .env 的 `DOCKER_GID`） |
| 控制器 uid 与宿主不一致 | 基础镜像 jenkins=1000:1000，宿主 jenkins 常是 110:114（www 1000:1000）；要以宿主身份（`sudo -u www`）在宿主目录落文件，须在 Dockerfile 里改 uid/gid 并 chown 卷内数据，见 `jenkins-controller` 技能的 `references/controller-container.md` §1 |

DOCKER_GID 怎么定：上目标机 `stat -c '%g' /var/run/docker.sock`，与 `.env` 里的 `DOCKER_GID`
不符就改 `.env` 后 `docker compose up -d --force-recreate`（group_add 只在创建容器时生效）。

## 2 GitLab 集成

- 拉私有仓库：Jenkins UI → Credentials → **Username with password**（GitLab 用户名 + PAT，
  scope `read_repository`；要触发 / 写回给 `api`）。优先 Project/Group Access Token，可单独吊销。
- webhook 自动触发：装 gitlab-plugin → 任务勾 "GitLab connection" + "Push Events"，
  GitLab 侧 webhook 指向 `http://<jenkins-host>/project/<job>`，Secret Token 用 Jenkins 生成的。
- 常见认证错误：401 = 凭据缺失 / 过期 / scope 不足；404 = 把 PAT 当 pipeline trigger token 用；
  403 = webhook secret 不符。**禁止** URL 里塞 `user:token@`（明文暴露）。
- SSH 拉取首连免交互：`ssh-keyscan <gitlab-host> >> /var/jenkins_home/.ssh/known_hosts`。
- REST API 写操作要 crumb：先带 cookie jar（`-c/-b`）取 crumb，再带 `Jenkins-Crumb` 头；
  **且 POST（`scriptText` / `config.xml` 等）还必须带 basic auth（`-u user:pass`）——
  只给 cookie+crumb 仍报 403 `No valid crumb`**。三坑与 PowerShell 注意见
  `references/troubleshooting.md` §4（这个 403 与 GitLab 403 不是一回事）。
- 容器里拉码报 503 且响应带 `Proxy-Connection` 头（宿主直连正常）= 内网 ACL 不认容器 NAT 网段，
  走宿主 TCP 转发器绕过；服务器内网直连无此问题。

## 3 构建产线四坑（190 实测：new-api Go+bun 双构建产线 build #4 SUCCESS，issue #121）

### 3.1 buildkit 下 `FROM image@digest` 不命中本地预载

- **症状**：CI 构建卡在拉基础镜像，`failed to resolve source metadata ... lookup <mirror 域名>: server misbehaving`——同 digest 镜像明明已 `docker load` 进 daemon。
- **真因**：buildkit 对 `image@digest` 引用走 **daemon 的 registry-mirrors 链**解析 blob，本地预载的同 digest 镜像不被命中；mirror 域名 DNS 挂即整链失败。
- **修法**：基础镜像引用参数化——Dockerfile 里 `ARG BUN_IMAGE=oven/bun:1.4.4@sha256:...`（默认保 digest 供开发机），CI `--build-arg BUN_IMAGE=oven/bun:1.4.4` 传裸 tag 命中本地预载。
- **附带**：`FROM` 可用的 `ARG` 必须声明在**第一个 FROM 之前**（全局作用域）——stage 之间声明的对后续 `FROM` 不可见，`${VAR}` 解析为空报 `base name should not be blank`。

### 3.2 一次性容器里 `compose up` 必带 `-p` 同名

- **症状**：`The container name "/xxx" is already in use` Conflict——宿主明明跑着同名栈。
- **真因**：不带 `-p` 时 compose 项目名 = **目录名**，与宿主既有 `-p <栈名>` 起的栈不是同一项目 → 视为全新创建，容器名撞车。
- **修法**：一次性容器里 `compose up` 必带 `-p` 与宿主栈同名。

### 3.3 换镜像 tag 走 compose 变量优先级，零文件覆盖

- **修法**：一次性容器 `docker run -e IMAGE_TAG=ci-$BUILD_NUMBER ... compose up`——compose 变量优先级 **shell env > .env 文件**，零文件覆盖宿主 `.env`；回滚 = 旧 tag 重跑一次。

### 3.4 构建期依赖源按目标机出网白名单实测选定

- **真因**：目标机出网白名单与开发机不同（190 实测：npmmirror / goproxy.io 可达，npmjs / goproxy.cn 不通，deb.debian.org 直连可达）。
- **修法**：Dockerfile 用 `ARG` 参数化 registry（bun 写 `bunfig.toml`），CI `--build-arg` 注入；基础镜像经可用 mirror（docker.1panel.live）拉取 retag 预载。
- **教训**：别照抄开发机的 registry 配置——按目标机实测可达性选定，白名单外一律走 mirror/retag。
