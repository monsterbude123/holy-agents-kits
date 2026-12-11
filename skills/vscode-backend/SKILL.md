---
name: vscode-backend
description: 把 VS Code 与语言服务器当 agent 的语义后端，两条腿并行用。一条是「窗口开着时用 VS Code 自己的能力」——BifrostMCP 扩展的原生 MCP 通道（工程根 .mcp.json 指向，符号级 6 个工具）；另一条是「窗口关着也能查」——agent-lsp 直跑 LSP（引用/诊断/影响面，窗口无关）。装什么、怎么配、怎么调、能力到哪一档（实测数字，不是印象）、代价在哪（要开窗口/诊断 25 秒/扩展版本坏了哪两个工具），都写在本技能里。触发词：VS Code、vscode、符号、引用、 usages、find_references、诊断、diagnostics、改名、rename、影响面、blast_radius、LSP、agent-lsp、BifrostMCP、MCP 通道、.mcp.json、语言服务器、tsserver、档位、能力矩阵。
---

# vscode-backend —— 让 VS Code / 语言服务器成为 agent 的语义后端

> **定位**：agent 的语义后端**不只有一种**。本技能给出两条**互不依赖**的腿：一条借用 **VS Code 自己的**能力（要窗口开着），一条**不依赖窗口**（直跑语言服务器）。选哪条看任务与代价，见 `references/runtime.md`。
> **纪律**：**能力面以实测数字为准**（引用命中数 / 耗时 / 判据），表里每个数字都能在 `references/measurements/` 里对账；**没有的能力写清「无此能力 + 可核对的来源」**，不写印象。
> **机器事实只有一处**：端点、端口写在机器本地的 `config.json`（不入库、不分发），`.mcp.json` 由它生成 —— **别手抄 url**。

## 一、五条腿（各装什么、怎么调）

| 腿 | 干什么 | 装 | 怎么调 | 代价 |
|---|---|---|---|---|
| **① VS Code 自己的能力** | 定义 / 引用 / 工作区符号 / 文档符号 / 语义 token | `code --install-extension ConnorHallman.bifrost-mcp`；`bash [scripts/install-vscode-mcp.sh](scripts/install-vscode-mcp.sh) <工作区路径>` | 工程根 `.mcp.json` 指 `type:"sse"` ⇒ 宿主自带 MCP 客户端直接用 | **窗口必须常开**；诊断工具 0.0.14 实测不可用；改名（get_rename_locations）可用性随会话波动——用前先 dry-run 自检（见 `references/setup.md`） |
| **② 窗口外的语义后端** | 引用 / 单文件诊断 / 改名删除前的影响面 | `npm install -g @blackwell-systems/agent-lsp` + `npm install -g typescript-language-server` + 全局 `typescript@5` | `.mcp.json` 指 `{"command":"agent-lsp","args":["typescript:typescript-language-server,--stdio"]}` ⇒ MCP stdio | **server spec 必须带 `,--stdio`**（少了它 broker 自杀，报 `daemon: broker did not start`）；诊断单文件 25s、影响面 19s |
| **③ 跨语言代码图** | 跨语言符号图 / 影响面 | `npm install -g @colbymchenry/codegraph` | MCP 工具查符号与影响面 | 本技能**未测**它的档位 |
| **④ 直连语言服务器**（不经 MCP） | **抽方法**（TS，落盘）/ **单文件 pull 诊断**（Python） | 腿 ② 已装好服务器（`typescript-language-server` / `pyright`） | 抽方法走仓内脚本 `scripts/lsp-refactor.mjs`（客户端用微软官方 `vscode-jsonrpc`）；单文件诊断见 `references/setup.md` §6.6 | 抽方法这条路**没有现成 MCP 工具面** —— 腿 ② 的 `refactor`（tsserver 侧实测 30s 超时）与 `get_diagnostics`（实测恒返 0 条）封装不可用，服务器本身是好的 |
| **⑤ VS Code 宿主型 MCP（vsc-lsp-mcp）** | **全项目问题清单**（= Inspect Code 等价）/ **全局改名**（落盘） | `code --install-extension CJL.lsp-mcp` | `.mcp.json` 指 `{"type":"http","url":"http://127.0.0.1:9527/mcp"}` ⇒ 工具只有一个 `execute_lsp`，能力在 `operation` 枚举里（`workspace_diagnostics` / `prepare_rename` / `rename_preview` / `rename_apply` …） | **窗口必须常开**；清单只含 VS Code 已分析过的文件；TS 上它的 `code_actions` 会 ENOENT（抽方法别走它） |

> 腿 ② 的 `--stdio` 与「doctor 报 ok 不等于 daemon 链路可用」的坑，写在 `references/setup.md` 的 agent-lsp 段 —— **照抄命令前先读那一段**。

## 二、能做什么 / 不能做什么（事实陈述）

**能**（TS 实测，见 `references/runtime.md` 的档位表）：

- 找定义、找全仓引用、列工作区符号、列文档符号、拿语义 token（腿 ①）；
- 找引用、算改名/删除前的影响面（腿 ②，窗口无关）；
- **抽方法**（TS，落盘）：走仓内脚本 `scripts/lsp-refactor.mjs` ⇒ 实测返 **4 个** action，执行后**落盘成功**（语句抽成新函数、原处换成调用）（腿 ④）；
- **单文件诊断**（Python）：直连 pyright 的 LSP 3.17 `textDocument/diagnostic` 实测坏文件返 **7 条**，与同版本 pyright CLI 同数（腿 ④）；
- **全项目问题清单**（= Inspect Code 等价）：腿 ⑤ 的 `workspace_diagnostics` 实测返工作区级清单（Problems 面板同源，7 条 Pylance 错）；
- **全局改名并落盘**：腿 ⑤ 的 rename 三段式实测 **4 文件 / 8 处**、`savedToDisk: true`；腿 ② 的 `rename_symbol` 覆盖 247 文件 / 740 处；
- 档位口径（L0-L5）逐档可查，**每一格都有实测数字或可核对的缺口来源**。

**不能**（写清楚比含糊强）：

- **BifrostMCP 那 19 个工具面里没有独立的诊断入口**：诊断只挂在 `get_code_actions` 里，而该工具在 0.0.14 实测报错（根因已定位：`vscode.executeCodeActionProvider` 的 `rangeOrSelection` 必填，扩展传了 `undefined` ⇒ **补上 position 就能拿到动作列表**，但没有 edit）；
- **BifrostMCP 那 19 个工具面里的改名工具是坏的**：`get_rename_locations` 实测报错 ⇒ 改名/影响面走腿 ②（VS Code 编辑器自己的 F2 改名不受影响）；
- **TS 腿的诊断拿不到**（**分语言说，Python 腿是可以的** —— 直连 pyright 的 `textDocument/diagnostic` 实测 7 条）：TS 三条路都不通 —— BifrostMCP 坏、agent-lsp 的 `get_diagnostics` 恒 0 条、直连 `typescript-language-server` 既不实现 pull 诊断（-32601）也不推 `publishDiagnostics` ⇒ TS 的诊断只能走 `tsc --noEmit` / ESLint；
- **影响面会静默少报**：agent-lsp 的 `blast_radius` 在 daemon 索引不全时返回残缺图且**不给提示**（实测 ready 时也只给 11 符号）⇒ 用它当影响面前，先 `daemon-status` 报 ready **且**图的规模与预期量级相符；
- **全项目规范审查（Inspect Code）**：VS Code 没有同名命令，但腿 ⑤ 给的是**工作区级诊断清单**（= Problems 面板同源）⇒ 「一份全项目问题列表」agent 拿得到；**IDEA 独有的那层仍没有** —— inspection profile（规则集 + scope + 跨文件批量 quick fix）这套语义 LSP 从未定义，诊断侧的工作区级请求 `workspace/diagnostic`（LSP 3.17）协议层存在但实现缺席（TS 腿 -32601、Python 腿超时）⇒ 清单靠**客户端聚合**；
- **抽方法只在 TS/JS 这条腿成立**：TS 的抽方法是 **command 型** action（`_typescript.applyRefactoring`，不带 edit）⇒ 只收 edit 型动作的 MCP（BifrostMCP / vsc-lsp-mcp / agent-lsp）都给不了它 ⇒ 必须直连（腿 ④ 的脚本）；本机 Python 侧（pyright）不声明 refactor ⇒ 0 个（VS Code + Pylance 有 Extract method，但只活在编辑器里）；
- **跨语言统一符号空间没有**：LSP 规范原文 "The protocol currently assumes that one server serves one tool."；
- **VS Code 的 TS 跑 tsserver 自有协议，不跑 LSP** ⇒ 跨语言引用在 TS 上结构性不可能。

## 三、怎么用（调用顺序与硬规矩）

1. **先判腿**：要 VS Code 自己的视角（工作区符号、文档符号、语义 token）→ 腿 ①；要语义检索与影响面（尤其窗口关着）→ 腿 ②；要跨语言 → 腿 ③。
2. **腿 ① 的调用顺序**：`initialize` → `notifications/initialized` → `tools/list` / `tools/call`（宿主 MCP 客户端自动做；排障时的协议事实见 `references/setup.md` §4）。
3. **腿 ② 的调用顺序**：先 `start_lsp{root_dir, language_id}`，再调其它工具（没起就调会返回 `LSP client not initialized`）；`find_references` 要 `file_path` + `line`(1-based) + **`column`(1-based，必填)**。
4. **位置与 uri**：腿 ① 的 `position.line` 是**零基准**（扩展自己的 schema 文本写 One-based，与实现不符 —— 以实现为准）；uri 必须是 `file:///<小写盘符>/<正斜杠路径>`。
5. **只读优先**：分析类任务只调只读工具（`find_usages` / `find_references` / `get_diagnostics` / `blast_radius`）；写操作走工具自带的预览（腿 ② 的 `preview_edit` / `safe_apply_edit` 只在 `net_delta==0` 时落盘）。
6. **换机器/换版本要重测**：档位表里的数字是 2026-11-22 本机的实测，换语言/换版本按 `references/runtime.md` 的「怎么重测」重跑并更新凭证 —— **不要凭印象改表**。

## 四、事实与档位在哪

| 要查什么 | 去哪 |
|---|---|
| 现成方案清单（社区/官方有什么、许可、活跃度、为什么复用哪条） | `references/reuse-survey.md` |
| 装扩展、起服务、端点、工具面、协议事实、agent-lsp 的坑 | `references/setup.md` |
| 档位表（实测数字）、代价与边界、人工项、怎么重测、证据边界 | `references/runtime.md` |
| **跨后端选型决策表**（任务类型 × 语言 → 推荐后端 + 何时别选） | `references/runtime.md` §8（与另一技能 idea-backend 的 capability-matrix §7 逐字同源） |
| 档位口径（L0-L5 判据）与机器可读缺口清单 | `references/tiers.md` |
| **Markdown 引用层**（正文路径串三层口径：语法层指路 / 正文层判定内核四要件 / 围栏层不改；本技能无 markdown 符号档） | `references/markdown-refs.md` |
| **抽方法 / 全项目检视 / 全局改名怎么走**（装什么、调用形状、四个硬规矩） | `references/setup.md` §6.6 |
| 实测凭证（原始输出 + 调用参数 + 耗时口径） | `references/measurements/typescript.json` |

## 五、边界

- 本技能**只描述这条线能做什么**；「哪个后端更适合哪类任务」是**另一阶段**的选型结论，不在这里下。
- 表里的数字只覆盖**本机、本版本、TS**；别的语言/别的机器要重测。
- 装扩展、装语言服务器都要用户点头 —— **未经授权不自行下载安装**。


## 六、怎么测 VS Code 侧能力（**别手搓协议栈**）

现成轮子按这张表选 —— **不要自己写 JSON-RPC / 帧头 / MCP 客户端**（抽象的"不要手搓轮子"会被绕过，
所以仓级门禁 check-no-handrolled-protocol.mjs（仓根 scripts 目录）会把关：手写帧头或裸 JSON-RPC 报文会被拦）：

| 要做的事 | 用现成的 |
|---|---|
| 调 MCP 通道（BifrostMCP :8008 / vsc-lsp-mcp :9527） | 官方 **Python MCP SDK**（`mcp.client.stdio` / `mcp.client.streamable_http`） |
| 要 LSP 协议层（拿 refactor action / applyEdit） | 官方 **`vscode-jsonrpc`**（MIT、零依赖）—— 仓内 `scripts/lsp-refactor.mjs` 就是这么写的 |
| 引用 / 定义 / 改名 / 影响面 | **agent-lsp** 的 MCP 工具（`find_references` / `rename_symbol` / `blast_radius`） |
| 符号图 / 调用链 / 影响面 | **codegraph**（MCP + CLI） |
| lint 清单（要机器消费） | `ruff check --output-format=json` |
| 重复代码 | **jscpd**（npm, MIT） |
| 全项目问题清单（= Inspect Code 等价） | vsc-lsp-mcp 的 `workspace_diagnostics`（= Problems 面板同源） |
| 改名落盘（VS Code 原生 rename provider） | vsc-lsp-mcp 的 `prepare_rename` → `rename_preview` → `rename_apply` 三段式 |

⇒ 一次性探针/分析脚本放 `<workspace>/.tmp/` 或系统 Temp，**任务结束前删掉**（不留堆积）。

**官方立场与行为验证**（2026-11-25 联网核实，不是拍脑袋）：
- MCP 官方文档写 "Build MCP servers and clients using our **official SDKs**"、架构文档写
  "MCP SDKs **abstract away many concerns**"，build-server 文档还明确指出**手写接线只能服务老协议版本**
  （协议版本协商由 SDK 负责）⇒ 用 SDK 有官方依据，不只是"风格问题"。
- **行为层的官方验证**：`npx @modelcontextprotocol/conformance client --command "<启动命令>" --scenario initialize`
  与 `npx @modelcontextprotocol/inspector --cli <启动命令> --method tools/list`。
- 官方**没有**"检测手写协议栈"的 lint 规则（semgrep 全量 6308 条里 MCP 相关 168 条全是安全类）
  ⇒ 仓里的门禁只是**文本粗筛**，协议合规仍以 conformance / Inspector 为准。
- MCP 的 stdio framing 官方定义是**换行分隔**（不是 LSP 的 `Content-Length` 头）⇒ 查手写协议栈时两种都要查。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
