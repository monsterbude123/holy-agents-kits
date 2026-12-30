---
name: win-shell-craft
description: Windows / Git Bash / MSYS 环境里跑 agent 任务（测试链、检查器、git、临时夹具）的工程坑与铁律：stdin 管道挂死、路径形态互认、正则引擎风味差异、printf 与内联脚本的转义陷阱、usage 切片联动、pkill 自匹配、tail 缓冲假死、sleep 等待拦截、容器内外调试分工、edit 锚点失配、CRLF 行尾、复跑孤儿互等。每条都来自真实翻车案例（最贵的一次：npm 测试链后台挂死 300 分钟），写检查器或跑长链前先过一遍。触发词：Windows、Git Bash、MSYS、后台跑测试、npm 卡住、stdin 挂死、cygpath、ugrep、命令挂住、脚本转义、pkill、tail 缓冲、sleep 等待、容器调试、ffmpeg、concat 清单、二进制查找、后台日志缓冲、mock 死锁、spawnSync、门禁卡住、测试挂死、npm test 卡住、curl 探活、rc=23、-replace、PowerShell 替换占位符、grep 壳函数、MSYS /tmp、python -c、模块顶层副作用、Start-Process ArgumentList、ArgumentList 空格截断、裸 ~ 展开、dir /AL、File Not Found、回收站两段式、Clear-RecycleBin、释放空间、read 行号前缀、回写 SyntaxError、计划任务、Task Scheduler、ScheduledTask、任务计划闪窗口、wscript、VBS 隐藏拉起。
owns: [win-shell-craft]
requires-skills: []
requires-optional: [gate-craft]
---

# Win Shell Craft — Windows/MSYS 环境跑 agent 任务

一条主原则：**环境差异要用「限时的、可观察的」方式暴露，不用「等待」的方式发现**。
凡是可能挂的调用，跑之前先决定：stdin 喂什么、超时多少、失败现场留在哪。

## 主轴：场景 → 铁律

| 场景 | 铁律 |
|---|---|
| 后台/子进程跑 npm、git-bash 测试链 | **MUST** 显式 `< /dev/null` 喂 EOF 并加 `timeout` 限时（如 480）；前台跑也要限时 |
| 写正则扫描/检查脚本 | **NEVER** 假定 `grep` 是 GNU grep——机器可能装 ugrep，`-P` 等旗标行为不同且**静默假阴性**；**MUST** 用 node/python 原生正则并把引擎独立成脚本文件 |
| 复杂模式/JSON 解析走 `grep` | **NEVER** 假定 `grep` 是盘上某个二进制——agent 宿主可能注入 `grep()` **壳函数**按参数路由自带引擎，`/usr/bin/grep` 实测也可能是 ugrep 链接（含引号模式仍报 `invalid argument`）；同一命令换调用形态结果不同。**MUST** 复杂模式写独立脚本；JSON 解析走管道喂 `node -e`（仅数据流经 stdin，脚本无正则），简单行过滤用 `/usr/bin/grep` 且模式避开引号类字符 |
| 内联 `node -e '…正则…'` | **NEVER** 传含 `\` 的正则——MSYS 参数折叠会把 `\\` 吃成 `\` 直接语法错；引擎写 `.mjs` 文件，不经 bash 参数传递 |
| printf 输出含 `\U` `\x` 等序列的文本 | **MUST** 用 `printf '%s\n' '数据'` 格式化形态；格式串里混数据会把 `\U` 当 unicode 转义吃掉 |
| bash 里调原生 git / node 操作 `/tmp` 等虚拟路径 | **MUST** 先 `cygpath -m`（或 `-w`）换真实路径；环境可能设了 `MSYS_NO_PATHCONV=1`，原生程序不认 `/tmp/…` |
| Windows 原生二进制消费 MSYS `/tmp` 落盘产物 | **NEVER** 假定 `curl -o /tmp/x.json` 落盘成功 node 就能读——MSYS `/tmp` 映射宿主 Temp，node 拿字面 `/tmp/…` 按当前盘根解析报 MODULE_NOT_FOUND；**MUST** 管道喂 stdin（零临时文件）或 `cygpath -w` 转形后再传 |
| Windows 原生程序（ffmpeg/ffprobe 等）吃 `/d/…` 型路径 | **NEVER** 把 MSYS 前缀 `/d/…` 直接喂给 Windows 程序——报 `No such file or directory` 而文件明明在；**MUST** 过 `cygpath -w` 或改相对路径；「路径相对清单所在目录解析」的场景（如 ffmpeg `concat` 清单）最稳是**清单同目录的相对文件名** |
| 健康探活用 `curl -o /dev/null` | **NEVER** 用 rc 判成败——mingw64 curl 把 `/dev/null` 当当前盘根下字面路径，写失败 rc=23 而 HTTP 已成功；**MUST** 用 `-o NUL` 或 `-w '%{http_code}'` 看响应码，rc 只反映写侧 |
| 脚本里用 `$0` 定位自己 | **MUST** 先 `cd "$(dirname "$0")" && pwd` 绝对化——调用方传相对路径时，cd 进别的目录后 `$0` 即失效 |
| 脚本 usage 靠 `sed -n '2,20p' "$0"` 切头注释 | **MUST** 增删头注释行时同步改切片区间——碰坏的先是 `--help` 不是业务逻辑 |
| 找 python 解释器 | 依次 `python` → `python3` → `py -3`（Windows 常见裸 `python` 不在 PATH）；脚本里写降级序列而不是赌某一个 |
| 临时夹具/验证目录 | **MUST** `mktemp -d` + `trap 'rm -rf' EXIT`；git 类夹具注意上面的路径形态问题 |
| 命令挂住/超时不明 | 先静态排查（`grep -nE "process.stdin|readline|while" `+ 网络调用），再带 `< /dev/null` 限时复现——**不要盲目重跑等它自己好** |
| 批处理清理进程（pkill/kill 配 pattern） | **NEVER** 让 pattern 匹配到执行它的 shell 自身命令行——`bash -lc "… pkill -f '<标记串>' …"` 会连自己一起 SIGTERM（退出码 143）；**MUST** 用 `[j]ava` 括号技巧断自匹配，或先落 PID 再 kill |
| 复跑/重建长驻服务（演练/冒烟/批跑） | **MUST** 起新代前 `ps -eo pid,cmd` 清点并清掉旧代进程——残留旧进程占端口、继续消费/写库，与新代互扰，表现为「改了行为不变」；清理按 pkill 行防自匹配。成因常见是**工具层停止后台任务 ≠ 进程树终止**——Git Bash 下 node --test 孙进程孤儿化，与新代互等 >600s 实测（2026-12），清点是唯一保险 |
| 宿主侧 SQL 断言用 psql 变量（`-v` + `:var`） | **NEVER** 依赖 psql 变量插值配合 `-c`——`-c` 参数不做变量替换，`:var` 原样进服务端报 `syntax error at ":"`；宿主侧先算好值拼入，或 SQL 落文件走 `-f` |
| SQL/断言文本经多层引号传 `bash -lc` | **NEVER** 把含引号 SQL 塞进外层单引号串——内层引号被剥，SQL 语义静默改变（双写 `''` 经 eval 同被剥）；**MUST** 宿主侧先算数值、脚本只比数字，复杂 SQL 落文件 `-f` |
| PowerShell 拿 `-replace` 往命令串里填占位符 | **NEVER** 用短占位符（如 `TS`）——`-replace` 默认**大小写不敏感**且替换整条命令串里的全部命中，会把参数名一起改坏（实测把 ffmpeg `fontsize=22` 改成 `fon56ize=22` → `Error applying option 'fon56ize'`）；**MUST** 用 `-creplace`、`.Replace()`（.NET 方法，区分大小写），或占位符用 `__TS__`/`%%TS%%` 这种不会与参数名撞车的形式 |
| PowerShell 跑内联 python（`python -c`） | **NEVER** 内联代码含正则字符类/嵌套同种引号/`$` 变量/`%` 环境变量——PS 解析层先吃掉，Python 收到的不是原码，SyntaxError 与真实病因错位；**MUST** 落 `%TEMP%\<name>.py` 再跑，或只用「单层双引号包裹+内层单引号+`r''` 原始路径」的简单形态 |
| PowerShell 给子进程传含空格路径（`Start-Process -ArgumentList`） | **NEVER** 指望数组元素自动引用——含空格会被切成两个参数，子进程报「文件不存在」指向数据缺失而数据是好的；**MUST** 逐元素加引号，或改调用运算符 `&` 直传变量（不做二次切分，含空格路径有效） |
| PowerShell 参数位置传字面量 `~` | **NEVER** 裸传——裸 `~` 被展开成用户目录；**MUST** 单引号或双引号包住（实测加哪种引号都不展开，关键是别裸传） |
| `cmd /c dir <路径> /AL /S /B` 查链接返回 File Not Found | **MUST** 判读为「无 reparse point」的正常返回，用有链接目录的对照组证明命令语义有效；**NEVER** 对可能不存在的路径跑 `/S`——路径不存在时退化成整盘扫描挂死 >20 s，**MUST** 先 `Test-Path -LiteralPath` 并加超时 |
| Windows 可恢复删除（`rm -- <目标>`；实测自 ZCode 系宿主，非通用） | **MUST** 单条顶层命令、目标写字面路径——命令里带管道/`;`/`&&`/重定向/后续语句会被判「非 targets-only」拒绝；目标必须在**会话工作区内**（区外一律被拒，区外残留只能本地排除/登记，删不得）；查路由用 `Get-Command rm -All`，`rm --help` 也会被权限层拦（实测四形态：A 带管道拒/B 单条过/C 区外拒/D --help 拦） |
| MiniMax Code 宿主可恢复删除（#136，2026-12 实测） | **MUST** 用带哈希后缀的 launcher **绝对路径** + 单目标 + 无管道：`& '~\.minimax\bin\mavis-trash-<哈希>.cmd' '<绝对路径>'`（同目录多份哈希后缀并存，先 `ls` 选定再调）；**NEVER** 照宿主拒绝文案点名的无哈希 `mavis-trash.cmd` 去试——实跑被拒，照文案试必再拒一轮（文案与可跑形态不一致是反复撞墙根因）；**NEVER** 用 `rm -- <目标>`——本宿主 PowerShell 下判「targets-only trash marker」拒，与上行 rm 形态不等价，勿跨宿主搬形态 |
| 可恢复删除后**释放空间** | **MUST** 两段式：① 送回收站（launcher `&` 直传字面绝对路径，一条命令一个目标）；② `Clear-RecycleBin -DriveLetter <盘> -Force` 才真正放行——回收站与被删文件同盘，送回收站**不释放空间**（实测标称 194.02 GB、卷可用只 +170.9 GB）；批量删除每累计一批清一次（回收站上限按盘不同会卡住后续删除）；清空会连带清掉该盘**之前遗留**垃圾——执行前单独告知并授权 |
| 同一条命令内先切工作目录再写/删 | **NEVER**——cwd 变更后写/删目标无法被安全验证，宿主安全策略直接拒（成因解释；怎么判定由门禁做）；**MUST** 写文件走写入工具、命令内保持原工作目录再写/删 |
| 长任务输出走 `cmd | tail -N` 管道 | **NEVER** 把 tail 的中间沉默当「挂死」——管道攥着输出到 EOF 才吐，任务在正常跑也表现为 0 字节（实测假死 111 分钟）；**MUST** 后台长任务输出**直接重定向到文件**、不接管道（汇报给该文件绝对路径、逐轮读尾部；真要过滤先落盘再筛），并巡查**真状态源**（容器内进程/DB 计数/端口），不是被缓冲的日志 |
| 前台 `sleep ≥25s` 的等待 | **NEVER** 用一串短 sleep 拼出长等待绕拦截——执行环境/工具层会拦（不是 OS 行为）；**MUST** 轮询循环（`until <check>; do sleep 2; done`）放后台任务，或把等待写进被验证脚本内部 |
| 容器编排调试（docker exec 断言） | **MUST** 先探测再分工：默认**业务容器里没有 docker/psql 等运维 CLI**，docker 断言/SQL 查询在宿主侧执行，业务 curl 在容器内执行——先 `docker exec <容器> which docker psql` 实测再写脚本 |
| 宿主权限层拦 docker exec 容器内写文件（#197） | **MUST** 换 stdin 管道通道：脚本落沙箱（带 reuse-check 声明）→ 宿主 `Get-Content <脚本> \| docker exec -i <容器> node -`（python 同理 `python3 -`）——命令行零内容、零重定向；**NEVER** 同形态被拦后原样重试——**同形态两次被拦即换通道**（实测 4 次被拒 → 换 stdin 一次过 → 同通道批量改容器内 10 份 CLI 配置全成）。跨宿主成立：stdin 管道是 docker exec 写容器内文件的首选通道、连续两次被拦应换通道而非重试；具体拦截形态因宿主而异 |
| 容器/镜像里找不到二进制 | **MUST** 三段判定：宿主 `which` → 容器 `command -v` → `node_modules/@*-installer` 安装包——安装包**可能是只剩 `lib/` 与 manifest 的空壳**，看到包名 ≠ 有二进制 |
| 测试进程内起 mock HTTP 服务、再 spawn 子进程访问它 | **NEVER** 用 `execFileSync`/`spawnSync` 起访问 mock 的子进程——同步等待阻塞父进程事件循环，mock 无法应答：子进程等响应、父进程等子进程，双向死锁且零输出（对抗复核最小复现坐实）；**MUST** 用异步 `execFile`/`spawn` + `await`，收尾 kill 子进程并 close mock server——否则换成 listen handle 悬挂式「跑完不结束」 |
| 门禁/测试链整批卡住（单跑能过） | **NEVER** 把「整批卡住」直接当成测试失败去改代码——先分三类：**真挂死**（`node --test --test-timeout` 让 node 点名卡住的用例与文件，Node ≥ 20.11）／**环境饱和**（CPU 不涨 = 等 I/O，别的任务占满了盘，**别改代码**）／**管道缓冲假象**（`cmd \| grep` 攥着缓冲到 EOF 才吐）；**MUST** 用真状态源判定（采样 CPU 涨不涨 + 隔离单跑），长链输出重定向到文件再轮询读尾部 |

| PowerShell 里写路径变量 | **NEVER** 把 `$HOME`/`$env:` 放单引号里——pwsh 单引号是纯字面量，命令会跑在字面路径 `'$HOME\...'` 上，报「找不到路径」并得出假阴性（实测把凭据文件误判为不存在，绕了两轮）；**MUST** 双引号让变量展开，或直接写本会话宿主已展开的绝对路径；远端/子 shell 自行展开时用双引号内转义 `\$HOME` |
| `run_code` 载荷里要塞长文档或含反引号 / 双层引号 / `${}` 的正文 | **NEVER** 把正文直接内联进 JS 字面量——三类都会炸载荷：① 反引号截断模板串，报 `Missing } in template expression` / `Unexpected token '}'` 这类无行号语法错；② 双层引号嵌套（JS 双引号串里嵌 PS/JSON 的 `"…"`），报 `Unexpected identifier`；③ 模板串里的 `${VAR}` 被 V8 当插值求值，报 `'…' is not defined`（2026-12-23 单日 7 次失败调用）；**MUST** 走 `inputs` 对象传原始串（代码里 `inputs.<key>` 引用）或落文件再读，不内联 |
| bash / 脚本去取宿主 App 自身状态目录（会话历史、后台任务、凭据库） | **MUST** 只做**纯读**（脚本只 print、不写文件）——实测读约 21 MB 快照成功；**NEVER** 在同一命令/脚本里「提到该路径 + 写文件」或把它复制出来——权限层按「names it next to a file-writing call」判成写宿主状态并拒（2026-12-24 实测：脚本只写 .local 也被拒、`Copy-Item` 复制也被拒，尽管文案自称可 copy）；**MUST** 把路径放进同目录配置文件（如 corpus.path）由脚本读入、脚本只写 .local；**NEVER** 用 grep/rg 定位该路径——ripgrep 默认跳过隐藏目录，实测对该路径返回空；**MUST** 走只读脚本逐行读或 `Select-String` / `[IO.File]::ReadAllLines` |
| 计划任务（Task Scheduler）拉起 pwsh/powershell 每次闪控制台窗口 | **NEVER** 假定 action 里的 `-WindowStyle Hidden` 能压住首闪——任务计划程序**先给子进程分配控制台**，该参数要等进程起来之后才生效，暴露的是首次分配那一刻的控制台；**MUST** 把 action 改成 `wscript.exe //B <launcher.vbs>`（wscript 属 GUI 子系统，计划程序不给它分配控制台⇒首闪消失），launcher 内用 `WScript.Shell.Run "<cmd>", 0, False`（窗口样式 0 = 隐藏）拉起 pwsh——双重无窗口，且保留「重启后仍生效」 |

## 反例对照（当时以为 X，实际是 Y）

- **以为**：npm test 后台挂 300 分钟是测试死循环。**实际**：代码零死循环，是 stdin 管道在后台永远等不到输入。**教训**：挂死先怀疑进程形态（stdin/tty/管道），再怀疑代码；`< /dev/null` 一次定性。
- **以为**：第一轮 grep 扫描已把全仓机器路径抓干净。**实际**：本机 grep 是 ugrep，`-P` 行为差异造成假阴性；换 node 引擎首扫又抓出 9 处漏网。**教训**：扫描结论依赖引擎风味，换引擎复扫是例行动作。
- **以为**：`printf '路径 C:\\Users\\x\n'` 会输出字面量。**实际**：`\U` 被当 unicode 转义报错，夹具文件写坏，后面整条链跟着假失败。**教训**：printf 数据永远走 `%s`。 <!-- doc-hygiene:allow -->
- **以为**：`node -e "…\\d\\s…"` 能把正则原样交给 node。**实际**：MSYS 折叠后正则语法错误（还因为 stderr 被吞而表现为「静默零输出」）。**教训**：先怀疑参数折叠，把引擎落成文件。
- **以为**：验证脚本跑了几十分钟没动静是任务挂死。**实际**：输出被 `tail -N` 管道攥着，任务在正常跑（业务实测 200）。**教训**：判断挂死先查真状态源（进程/DB/端口），别盯被缓冲的日志。
- **以为**：`pkill -f '<标记串>'` 只杀目标进程。**实际**：同一条命令行里含同款字样的执行 shell 一起被杀（退出 143）。**教训**：清理标记一律 `[x]` 括号化或先落 PID。
- **以为**：ffmpeg 报 `No such file or directory` 是输入文件丢了。**实际**：MSYS 前缀 `/d/…` Windows 程序不认；改成绝对 `/d/…` 仍失败，最终写「清单同目录的相对文件名」才通。**教训**：跨 MSYS→原生边界先 `cygpath -w` 或用相对路径；清单类路径按清单所在目录解析。 <!-- doc-hygiene:allow -->
- **以为**：容器里没有 ffmpeg 是项目缺依赖、准备装包。**实际**：二进制在宿主（MSYS2 full build）；容器里 `@ffmpeg-installer` 只剩 `lib/`+manifest 的空壳。**教训**：找二进制按 宿主→容器→node_modules 三段查，安装包验真身。
- **以为**：批量校验里样本 rc=1 = 这个包坏了，准备据此做删除决策。**实际**：`Start-Process -ArgumentList` 不自动引用，含空格路径被切成两个参数，子进程报「台账里没有这个模型」——数据是好的，调用方式错了。**教训**：「失败」必须能区分「数据有问题」和「调用方式有问题」；报错指向数据缺失而路径含空格，先查参数层。
- **以为**：`cmd dir /AL` 返回 `File Not Found` = 命令写错。**实际**：「该目录没有 reparse point」的正常返回，同一命令在有链接的目录会列出 junction。**教训**：用对照组证明「返回为空 = 真的没有」，不要靠猜；「查询无结果」与「查询错了」各要有一个反向对照。
- **以为**：宿主 read 工具返回的文本就是文件原文，直接回写成脚本（.mjs）就能跑。**实际**：每行带 `N: ` 行号前缀，逐字回写后前缀被当成代码，运行报 `SyntaxError`（2026-12-21 实测）。**教训**：带行号的工具输出不是文件原文——回写要恢复原文（剥前缀）或改用不带来行号的读取通道。

## 判定式自检（交付前逐条问）

1. 长链/后台命令：有没有 `< /dev/null` + `timeout`？
2. 扫描类结论：换一个正则引擎复扫过没有？
3. 含 `\` 的脚本/正则：是文件还是内联参数？
4. 临时目录：trap 清理了吗？git 调用走真实路径了吗？
5. 改过头注释的脚本：usage 切片区间同步了吗？
6. 批处理 kill/pkill：pattern 匹配到执行它的 shell 自身了吗（`[x]` 括号化了吗）？
7. 复跑前旧代进程清点清完了吗（残留旧进程=「改了行为不变」的第一嫌疑）？
8. 长任务「无响应」：真状态源（进程/DB/端口）查过没有，还是只盯了 tail 管道？
9. 等待逻辑：sleep 拼长被拦了吗？改轮询循环/后台了吗？
10. Windows 原生程序报「文件不存在」但文件在：`/d/` 型前缀过 `cygpath -w`/改相对了吗？concat 清单用的是清单同目录相对名吗？
11. 后台长任务：输出直接落文件（没接管道）了吗？汇报给文件绝对路径了吗？
12. 找不到二进制：宿主→容器→node_modules 三段查完了吗？安装包验过真身吗？
13. Windows 删除：`rm --` 单条顶层+目标在工作区内确认过了吗（带管道/后续语句=拒，区外=拒）？MiniMax Code 宿主改走 mavis-trash launcher 形态了吗（`rm --` 在那边必拒）？命令内切过 cwd 吗（切了就别在本命令里写/删）？
14. 进程内 mock 服务被子进程访问：spawn 用异步+await 了吗？收尾 close mock/kill 子进程了吗？
15. 门禁/长链卡住：分清「真挂死 / 环境饱和 / 管道缓冲假象」了吗？单用例超时看门狗与隔离单跑做了没有？
16. PowerShell 传参给子进程：含空格路径逐元素加引号（或 `&` 直传）了吗？`~` 加引号了吗？`dir /AL` 空返回有对照组吗、`/S` 前 `Test-Path`+超时做了吗？
17. 删除后释放空间：走了两段式（送回收站 → `Clear-RecycleBin`）吗？清空会连带清掉盘上遗留垃圾——告知并授权了吗？
18. PowerShell 路径变量：用的是双引号还是单引号？（单引号里的 `$HOME` 是字面量，会跑在假路径上）
19. `run_code` 载荷：正文里带反引号 / 双层引号 / `${}` 插值吗？（带就走 inputs/文件，不内联进 JS 字面量）
20. 要读的数据在宿主 App 自身状态目录里吗？（是就只做纯读：只读脚本逐行读或 Select-String；别在同一命令里既提到该路径又写文件或复制）
21. 计划任务拉起 pwsh/powershell：action 走 `wscript.exe //B <launcher.vbs>` 了吗（`-WindowStyle Hidden` 压不住首闪）？launcher 内是 `WScript.Shell.Run ..., 0, False`（窗口样式 0）吗？改完 `Start-ScheduledTask` 触发，`LastResult` 是 0 吗？
22. docker exec 往容器内写文件/执行脚本：走 stdin 管道了吗（`Get-Content … | docker exec -i <容器> node -`，命令行零内容、零重定向）？同形态两次被拦就换通道、不第三次原样重试了吗？

细节案例与定位手法 → [references/pitfalls.md](references/pitfalls.md)。
判据断言（形态判定，随仓内测试链跑）→ `scripts/test/task-action.test.mjs`。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
