# 环境坑案例集（每条：当时以为 → 实际是 → 教训）

## 1 npm 测试链后台挂死 300 分钟

- **当时以为**：某套件死循环，反复重跑等它自己结束。
- **实际是**：Windows 下 npm 被放后台接 stdin 管道，链中子进程持有句柄等输入、后台永远等不到
  → 无限期挂。代码静态排查零死循环/零网络/零 stdin 读取——纯进程形态问题。
- **教训**：挂死先查进程形态（stdin/tty/管道），再查代码。定性动作 = `< /dev/null` + `timeout`：
  同一条链 4 分钟跑完 exit 0。

## 2 ugrep 静默假阴性

- **当时以为**：第一轮 `grep -P` 全仓扫描已把机器路径抓干净（三轮人工+代理交叉确认）。
- **实际是**：本机 `/usr/bin/grep` 是 ugrep（WIN64 构建），`-P` 语义有差异，静默漏了 9 处；
   后来用 node 原生正则写的检查器首扫全部抓出。
- **教训**：扫描结论依赖引擎风味。「换一个引擎复扫」应写进任何清理类任务的验收标准。

## 3 MSYS 参数折叠吃掉正则

- **当时以为**：`node -e 'const re=/\\d\\s/'` 会把正则原样交给 node。
- **实际是**：环境 `MSYS_NO_PATHCONV=1` 时 bash 参数折叠把 `\\` 吃成 `\`，node 收到残废正则
  直接语法错误；又因 stderr 被吞，表现为「静默零输出」，极具迷惑性。
- **教训**：含 `\` 的脚本一律落成文件（.mjs/.py），不经 bash 参数传递；「静默零输出」先查
  语法错误有没有被吞。

## 4 printf 吃 `\U`

- **当时以为**：`printf '路径 C:\\Users\\x\n'` 输出字面量。 <!-- doc-hygiene:allow -->
- **实际是**：格式串里 `\U` 被当 unicode 转义解析报错（missing unicode digit），夹具文件写空，
  后续整条链假失败。
- **教训**：printf 的数据永远走 `printf '%s\n' '…'`；写夹具后先 `cat` 一眼确认内容。

## 5 原生 git 不认 MSYS 虚拟路径

- **当时以为**：`git -C /tmp/xxx init` 与 bash 里 `cd /tmp/xxx` 等价。
- **实际是**：环境含 `MSYS_NO_PATHCONV=1` 时（PATH 里还有 WSL bash），原生 git 收到 `/tmp/…`
  报 `cannot change to '/tmp/xxx'`，selftest 直接 exit 2。
- **教训**：跨 MSYS→原生边界传路径，一律 `cygpath -m`（`D:/…` 形态兼容面最宽）； <!-- doc-hygiene:allow -->
  `cygpath` 不可用时回退原样。

## 6 selftest 的 `$0` 相对路径

- **当时以为**：`cygpath -m "$0"` 已把脚本路径处理成可用的绝对形式。
- **实际是**：调用方写 `bash skills/x/scripts/foo.sh --selftest` 时 `$0` 是相对路径，
  cygpath 不改相对路径；脚本 `cd` 进临时目录后再执行 `$0` 就找不到——stderr 又被吞，
  OUT 为空，表现为「期望 2 条 FAIL 实得 0」。
- **教训**：脚本内部引用自身一律 `SCRIPT="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"`；
  调试 selftest 先把 stderr 放出来看。

## 7 usage 是 sed 切片的脚本

- **当时以为**：改头注释只是改注释。
- **实际是**：脚本 usage() 用 `sed -n '2,20p' "$0"` 打印头注释——增删行会让 `--help`
  输出错位（截断或带出代码行）。仓内多脚本同款写法。
- **教训**：给这类脚本改头注释，同步改切片区间；或干脆把 usage 改成 here-doc 常量。

## 8 python 命令的三张脸

- **当时以为**：`python` 总在。
- **实际是**：某机器裸 `python` 不在 PATH（只有 anaconda 的 `python.exe` 与 `py -3` launcher，
  且 `py -3` 默认指向 3.9，跑含 `dict[str, Any]` 注解的脚本直接 TypeError）。
- **教训**：脚本写降级序列 `python → python3 → py -3`；类型注解语法按目标版本最低档写。

## 9 Windows 原生程序不认 MSYS 路径前缀（2026-11-07 实战）

- **当时以为**：ffmpeg 报 `No such file or directory` 是输入文件丢了或路径拼错。
- **实际是**：Git Bash 里 `pwd` 给的 `/d/…` 前缀 Windows 版 ffmpeg 不认，文件明明在；先改成绝对
  `/d/...` 仍失败——`concat` 清单里的路径是**相对清单文件所在目录**解析的，最后写清单同目录的
  相对文件名才通。
- **教训**：跨 MSYS→Windows 原生边界传路径：过 `cygpath -w` 或直接用相对路径；清单类
  「相对自身解析」的场景写同目录相对名最稳。 <!-- doc-hygiene:allow -->

## 10 二进制三段查找与空壳安装包（2026-11-07 实战）

- **当时以为**：容器里 ffmpeg 找不到 = 项目缺依赖，准备 `npm install` 装包。
- **实际是**：宿主装着 MSYS2 full build 的 ffmpeg（`which` 秒中，容器里反而没有）；容器里
  `node_modules/@ffmpeg-installer` 是空壳——只剩 `lib/` 与 manifest，没有二进制。
- **教训**：找不到二进制按 宿主 `which` → 容器 `command -v` → node_modules 安装包 三段判定；
  安装包必须验真身（有没有真二进制），别看到包名就以为有。

## 11 进程内 mock HTTP 与同步 spawn 双向死锁（2026-12-01 实测）

- **当时以为**：npm test 整批挂死是测试死循环或环境坏了。
- **实际是**：测试进程内起 mock HTTP 服务、又用同步 spawn（`execFileSync`/`spawnSync`）起子进程去访问它——
  同步 API 阻塞父进程事件循环，mock 无法应答；子进程等响应、父进程等子进程，双向死锁且零输出。
  对抗复核：进程内 mock + spawnSync 最小复现 8s 零输出被杀；改 `execFile`+await 170ms 通过。
  注：嫌疑文件单跑全过、整链真凶未定位（挂死间歇性）——本条沉淀的是机制，不是该次个案的定罪。
- **教训**：进程内 mock + 子进程访问 = 异步 `execFile`/`spawn` + await；收尾 kill 子进程并 close mock server
  （async 收尾写错会换成 listen handle 悬挂式「跑完不结束」）。「单文件能过、合批挂死」先查同类 API 组合，
  再查并发资源冲突。
- **存疑待证（旧环境实测、当前未复现）**：CLI fetch 完不 exit 进程不退出、归因 undici keep-alive——
  node v24.20.0 复核读/不读 body 都立即退出，归因不成立；遇到「跑完不结束」先查未关闭句柄/keep-alive，
  版本差异待测。
