---
name: win-shell-craft
description: Windows / Git Bash / MSYS 环境里跑 agent 任务（测试链、检查器、git、临时夹具）的工程坑与铁律：stdin 管道挂死、路径形态互认、正则引擎风味差异、printf 与内联脚本的转义陷阱、usage 切片联动。每条都来自真实翻车案例（最贵的一次：npm 测试链后台挂死 300 分钟），写检查器或跑长链前先过一遍。触发词：Windows、Git Bash、MSYS、后台跑测试、npm 卡住、stdin 挂死、cygpath、ugrep、命令挂住、脚本转义。
owns: [win-shell-env-craft]
requires-skills: []
requires-optional: []
---

# Win Shell Craft — Windows/MSYS 环境跑 agent 任务

一条主原则：**环境差异要用「限时的、可观察的」方式暴露，不用「等待」的方式发现**。
凡是可能挂的调用，跑之前先决定：stdin 喂什么、超时多少、失败现场留在哪。

## 主轴：场景 → 铁律

| 场景 | 铁律 |
|---|---|
| 后台/子进程跑 npm、git-bash 测试链 | **MUST** 显式 `< /dev/null` 喂 EOF 并加 `timeout` 限时（如 480）；前台跑也要限时 |
| 写正则扫描/检查脚本 | **NEVER** 假定 `grep` 是 GNU grep——机器可能装 ugrep，`-P` 等旗标行为不同且**静默假阴性**；**MUST** 用 node/python 原生正则并把引擎独立成脚本文件 |
| 内联 `node -e '…正则…'` | **NEVER** 传含 `\` 的正则——MSYS 参数折叠会把 `\\` 吃成 `\` 直接语法错；引擎写 `.mjs` 文件，不经 bash 参数传递 |
| printf 输出含 `\U` `\x` 等序列的文本 | **MUST** 用 `printf '%s\n' '数据'` 格式化形态；格式串里混数据会把 `\U` 当 unicode 转义吃掉 |
| bash 里调原生 git / node 操作 `/tmp` 等虚拟路径 | **MUST** 先 `cygpath -m`（或 `-w`）换真实路径；环境可能设了 `MSYS_NO_PATHCONV=1`，原生程序不认 `/tmp/…` |
| 脚本里用 `$0` 定位自己 | **MUST** 先 `cd "$(dirname "$0")" && pwd` 绝对化——调用方传相对路径时，cd 进别的目录后 `$0` 即失效 |
| 脚本 usage 靠 `sed -n '2,20p' "$0"` 切头注释 | **MUST** 增删头注释行时同步改切片区间——碰坏的先是 `--help` 不是业务逻辑 |
| 找 python 解释器 | 依次 `python` → `python3` → `py -3`（Windows 常见裸 `python` 不在 PATH）；脚本里写降级序列而不是赌某一个 |
| 临时夹具/验证目录 | **MUST** `mktemp -d` + `trap 'rm -rf' EXIT`；git 类夹具注意上面的路径形态问题 |
| 命令挂住/超时不明 | 先静态排查（`grep -nE "process.stdin|readline|while" `+ 网络调用），再带 `< /dev/null` 限时复现——**不要盲目重跑等它自己好** |

## 反例对照（当时以为 X，实际是 Y）

- **以为**：npm test 后台挂 300 分钟是测试死循环。**实际**：代码零死循环，是 stdin 管道在后台永远等不到输入。**教训**：挂死先怀疑进程形态（stdin/tty/管道），再怀疑代码；`< /dev/null` 一次定性。
- **以为**：第一轮 grep 扫描已把全仓机器路径抓干净。**实际**：本机 grep 是 ugrep，`-P` 行为差异造成假阴性；换 node 引擎首扫又抓出 9 处漏网。**教训**：扫描结论依赖引擎风味，换引擎复扫是例行动作。
- **以为**：`printf '路径 C:\\Users\\x\n'` 会输出字面量。**实际**：`\U` 被当 unicode 转义报错，夹具文件写坏，后面整条链跟着假失败。**教训**：printf 数据永远走 `%s`。 <!-- doc-hygiene:allow -->
- **以为**：`node -e "…\\d\\s…"` 能把正则原样交给 node。**实际**：MSYS 折叠后正则语法错误（还因为 stderr 被吞而表现为「静默零输出」）。**教训**：先怀疑参数折叠，把引擎落成文件。

## 判定式自检（交付前逐条问）

1. 长链/后台命令：有没有 `< /dev/null` + `timeout`？
2. 扫描类结论：换一个正则引擎复扫过没有？
3. 含 `\` 的脚本/正则：是文件还是内联参数？
4. 临时目录：trap 清理了吗？git 调用走真实路径了吗？
5. 改过头注释的脚本：usage 切片区间同步了吗？

细节案例与定位手法 → [references/pitfalls.md](references/pitfalls.md)。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
