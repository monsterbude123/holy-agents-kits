# scripts —— 判断栈的适配层与工具

这是**适配层实体**（把类型化判断工具接到 OpenAI 兼容后端）+ **围绕它的运维与评测脚本**。
`SKILL.md` 讲方法与判据，这里是可执行的那一半。

**两种语言，没有别的**：`.mjs` 是运行时（适配层 + MCP 入口 + hook），`.py` 是运维与评测（只用标准库）。跨平台：Windows / macOS / Linux 都跑得起来。

## 里面是什么

| 文件 | 作用 |
|---|---|
| `jev-shim.mjs` | 适配层：System One 契约 ↔ OpenAI chat-completions。答案规范化（等级名→三档分布、yes/no→二值）、语境模式判定、丢弃留痕、`/diag` 自描述（含代码哈希） |
| `jev-local-launcher.mjs` | MCP 入口：适配层不在时自动拉起，再启动 `jev-mcp` |
| `hooks/jev-webfetch-screen.mjs` | 抓取分诊 hook：外部内容进上下文前先过一道判断——注入则拦截，并回答「这页值不值得深读」；`--self-test` 纯本地断言路由分支 |
| `jev-freeze-check.py` | 门禁：配置 ↔ 运行态 ↔ 驻留的一致性与健康；`--restore` 按配置对齐并重启；`--gpu` 只打显存读数 |
| `jev-shim-selftest.py` | 适配层零 GPU 自测（假上游回放固定答案） |
| `jev-bench.py` | `smoke` 固定题集冒烟（13 题）；`ds200` 公开数据集 200 题评测（准确率 / 延迟 / 逐题留档） |
| `jev-exp-shim.py` | `start` `stop` `status` 实验端口（8920–8929）起停，换裁判时比对，不碰生产；`probe` 逐工具探针 |
| `jev-telemetry.py` | `audit` 交叉复核遥测；`diag` 结构诊断报告 |
| `jev_hostops.py` | 共享模块：端口监听 / 进程名 / 结束进程 / 显存读数。**不是入口脚本**，被上面两个 import |

## 怎么装配

**没有一键安装脚本**——装配要改宿主配置与全局目录，按 `../SKILL.md` 的「工具没装怎么办」三步来（注册 MCP → 注册 hook → 重开会话），每步的内容都能人眼核对。

要点：MCP 注册在 `~/.zcode/cli/config.json` 的 `mcp.servers`；hook 注册在同一文件的 `hooks.events.PostToolUse`，matcher 必须是**大小写敏感的真实工具名**；key 只走本地文件，不进命令行、不进仓库、不进会话。

**装完要重开宿主会话**（配置改动会让当前会话的 MCP 连接断开，连接会自行重连）。

前置条件：一个 OpenAI 兼容的 chat-completions 端点 + 一个模型。

## 改完适配层怎么验

```text
1. python jev-shim-selftest.py                                    # 零 GPU，自测
2. python jev-exp-shim.py start --port 8920 --model "<模型>" ...  # 实验端口换裁判
3. python jev-bench.py smoke --endpoint http://127.0.0.1:8920/ --label "<标签>"
4. python jev-exp-shim.py probe --tool jev_screen --shim-port 8920
5. python jev-exp-shim.py stop --port 8920
6. python jev-freeze-check.py                                     # 相对实验前没有新增 FAIL 才算收尾
```

**实验端口的收尾会检查生产是否还活着**（生产掉线时给查法与恢复命令）——见 `../references/operations.md` 的门禁语义。

## 改脚本时的三个坑

- **脚本之间靠 `__file__` 定位彼此**（`HERE = dirname(abspath(__file__))`），所以整个目录要一起搬、不能只拿单个文件。
- **宿主相关的逻辑只写在 `jev_hostops.py` 里**：端口监听（Windows `netstat` / POSIX `ss`、退 `lsof`）、进程名（`tasklist`+CIM / `ps`）、结束进程（`taskkill`→`Stop-Process` / `kill -TERM`→`-KILL`）——别在别的脚本里再写一份。
- **读不到就是 `None`，不是 `0`**：显存计数器、进程启动时间读不到时，结论是「无法核对」，不是「健康」。

## 两条纪律

- **生产面变更只由人明示触发**：改配置、装裁判、跑 `--restore` 之前先说清楚要改什么。
- **凭据只走本地文件**：key 放文件里由脚本读，不写命令行、不进仓库、不进会话。
