# scripts —— 判断栈的适配层与工具

这是**适配层实体**（把类型化判断工具接到 OpenAI 兼容后端）+ **围绕它的运维与评测脚本**。
`SKILL.md` 讲方法与判据，这里是可执行的那一半。

## 里面是什么

| 文件 | 作用 |
|---|---|
| `jev-shim.mjs` | 适配层：System One 契约 ↔ OpenAI chat-completions。答案规范化（等级名→三档分布、yes/no→二值）、语境模式判定、丢弃留痕、`/diag` 自描述（含代码哈希） |
| `jev-local-launcher.mjs` | MCP 入口：适配层不在时自动拉起，再启动 `jev-mcp` |
| `install.ps1` | **装配脚本**：注册 MCP + 抓取安检 hook + 复制脚本。**不带 `-Auto` 是 dry-run**（只打印将执行的改动） |
| `jev-freeze-check.py` | 门禁：配置 ↔ 运行态 ↔ 驻留的一致性与健康；`--restore` 按配置对齐并重启 |
| `jev-shim-selftest.py` | 适配层零 GPU 自测（假上游回放固定答案） |
| `jev-probe.py` | 逐工具探针（12 个工具各一条内置样例） |
| `jev-bench.py` | 冒烟题集（连接是否正常） |
| `jev-ds200.py` | 公开数据集 200 题评测（准确率 / 延迟 / 逐题留档） |
| `jev-exp-shim.py` | 实验端口起停：换裁判时在独立端口上比对，不碰生产 |
| `jev-audit.py` / `jev-diag.py` | 遥测：交叉复核、结构诊断报告 |
| `jev_gpuinfo.py` | 显存读数（整卡占用；模型引擎的专用 / 共享内存） |
| `hooks/jev-webfetch-screen.mjs` | 抓取安检 hook：外部内容进上下文前先过一道判断，检出注入则拦截 |
| `hooks/pre-commit-scan.py` + `hooks/pre-commit` | 入库门禁：扫私有 token、本机路径、机器名 |

## 怎么装配

**先 dry-run，看清楚它要改什么，再决定要不要执行**：

```powershell
powershell -ExecutionPolicy Bypass -File <技能目录>\scripts\install.ps1 `
  -BackendUrl "http://127.0.0.1:1234/v1/chat/completions" `
  -Model "<模型名>" -TokenFile "$env:USERPROFILE\.agents\.env" -TokenVar "key"
```

确认输出无误后加 `-Auto` 才真正执行。它会：备份配置（带时间戳）→ 注册 MCP server 与 hook → 复制脚本到 `~/.agents/skills/jev-local-stack/`。
**装完要重开宿主会话**（配置改动会让当前会话的 MCP 连接断开，连接会自行重连）。

前置条件：一个 OpenAI 兼容的 chat-completions 端点 + 一个模型 + 一份本地 key 文件（key 只走文件，不进命令行、不进仓库）。

## 改完适配层怎么验

```text
1. python jev-shim-selftest.py                       # 零 GPU，自测
2. python jev-exp-shim.py start --port 8920 --model "<模型>" ...   # 实验端口换裁判
3. python jev-bench.py --endpoint http://127.0.0.1:8920/ --label "<标签>"
4. python jev-probe.py --tool jev_screen --shim-port 8920
5. python jev-exp-shim.py stop --port 8920
6. python jev-freeze-check.py                          # 相对实验前没有新增 FAIL 才算收尾
```

**实验端口的收尾会检查生产是否还活着**（生产掉线时给查法与恢复命令）——见 `operations.md` 的门禁语义。

## 改脚本时的两个坑

- **`install.ps1` 必须保持 UTF-8 with BOM**：Windows 自带的 PowerShell 5.1 用 `-File` 读无 BOM 的 UTF-8 时按 ANSI 解码，中文注释会被拆成乱码——其中可能凭空冒出引号，把字符串提前终止，报 `The string is missing the terminator`。改它时别把 BOM 弄丢了。
- **脚本之间靠 `__file__` 定位彼此**（`HERE = dirname(abspath(__file__))`），所以整个目录要一起搬、不能只拿单个文件。

## 两条纪律

- **生产面变更只由人明示触发**：改配置、装裁判、跑 `--restore` 之前先说清楚要改什么。
- **凭据只走本地文件**：key 放文件里由脚本读，不写命令行、不进仓库、不进会话。

> `README.local-shim.md` 是这段脚本的历史说明（来自上游 fork 的工作目录），细节以本文与 `../references/operations.md` 为准。
