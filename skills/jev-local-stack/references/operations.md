## 0. 工具目录（12 个；枚举值与上限取自 jev-mcp 0.15.0 源码）

| 工具 | 干什么 | 关键输入 → 输出 |
| --- | --- | --- |
| verify | 逐条声明对证据裁决 | claims[] + evidence[] → 每条关系 supports / contradicts / says_nothing（另有 subject 概率 ≥0.5 才算"证据在说这条声明"） |
| screen | 外部内容进上下文前判注入 | content + purpose → 注入/实质/相关三个概率 → 动作 pass / review / block / skip（阈值 block_at、review_at） |
| noul | 每个命题一个校准概率 | propositions[] + context? → 每命题 0..1（context 为空 = 凭知识模式） |
| find | 自然语言查询排序候选（无 embeddings） | query + candidates[]（≤250，单条 ≤2000 字符）→ 排序 |
| rerank | 逐候选独立相关性概率 | query + candidates[]（≤64）→ 每候选 0..1（要设"够相关"阈值时用它） |
| classify | 共享类目批量归类 | classes[]（≤250，类目带判据）+ items[] → 每项一类 |
| decide | ≤6 候选的单点有界决策 | decision + candidates[] + requirements → 选择与理由 |
| compare | 两段关系三选一 | passage_a / passage_b + aspects → same_fact / contradicts / different_facts |
| extract | 字段值挑选器（不是生成器） | document + fields（含 regex / 候选）→ 每字段取值 |
| audit | 抽取值回查原文 | source + records[] → 每值 matches / mismatches / not_found |
| review | diff 对请求打分（宣告完成前） | request + diff / files + tests → 分数与结论 |
| gate | 完成声明门禁 | request + claims + evidence + tests → 每声明 verified / contradicted / unsupported + 动作 auto / review / escalate |

## 1. 架构与契约

```
ZCode 会话
 └─ jev-local (MCP stdio, config.json → launcher)
     ├─ jev-shim.mjs  http://127.0.0.1:8917   System One 契约 ↔ OpenAI chat-completions（端口是本栈约定，可用 JEV_SHIM_PORT 改）
     └─ jev-mcp 内核（安装源 @monsterbude/jev-mcp，本地 local-shim 随包；内核与上游 jkudish/jev-mcp 0.15.0 逐字一致；
         入口由 launcher 解析：env → 包内 dist → 全局 @monsterbude → 全局 @jkudish，可用 JEV_MCP_ENTRY 覆盖）
         └─ 12 工具：verify/screen/noul/find/rerank/classify/decide/compare/extract/review/gate/audit
后端：由 config.json → mcp.servers.jev-local.env 决定（本文档不记录"谁是生产"，见 SKILL 铁律「单一真相源」）。两类上游的接法：
  网关      <config 的 JEV_SHIM_UPSTREAM>（key 文件与变量名由 config 的 JEV_SHIM_TOKEN_FILE / JEV_SHIM_TOKEN_VAR 指定；**带思考的模型要加 JEV_SHIM_REASONING_EFFORT=none**——JEV_SHIM_NO_THINK=1 只往 system 注入 /no_think，不是通用开关）
  LM Studio http://127.0.0.1:1234/v1/chat/completions（token 见 config；模型须先 lms load。JIT 开启时 /v1/models
            列出全部已下载模型，不能据此判断驻留——驻留看 `lms ps --json`）
```

**System One 契约**（逆向自 `@jkudish/jev-mcp/dist/provider.js`，兼容传输分支）：
- 请求：`POST {JEV_API_BASE_URL}`（URL 逐字使用），body `{model, state, questions}`
- 响应：`{answers: {qid: answer}, usage?: {input_tokens, output_tokens}, model?: string}`
- 问题类型与答案格式（以 jev-mcp `dist/server.js` 的校验器为准）：
  - `choice`：`{choice: <key>, probabilities: {全部 keys 且和=1 且 argmax=choice}, confidence?: 0..1}`
  - `noul`：`{noul: 0..1}`
  - `score`：`{score: 0..2, confidence?: 0..1}`；**若带 `probabilities`，必须是恰三键 "0"/"1"/"2" 且和为 1、期望值等于 score**（score 题固定三档，`dist/server.js` 1266–1299）。无分布也合法。
- 校验失败的答案缺失 → 工具层 invalid_response（fail-closed）；shim 策略：只放行规范化通过的答案

**shim 内置规范化**（保证过校验；由 `jev-shim-selftest.py` 做零 GPU 回归，31 项）：
- choice：概率补小值后精确归一、choice 强制与 argmax 一致、confidence 缺省取 max(probabilities)
- noul：接受 `{noul: 数值}`（数字或数字字符串）；模型用 yes/no 选择形式作答（`{"choice":"yes","probabilities":{"yes":1,"no":0}}`）时取 yes 的概率
- score：接受数值 `score`（数字或数字字符串）；模型按**等级名**作答（评分标准是有序的等级文本列表，模型答 `{"choice":"looks correct","probabilities":{…}}`）时，把标签按词面匹配映射回等级，输出三档分布与其期望值。匹配阈值 = 标签 60% 以上的词（中文按单字）出现在等级文本里；**同义改写匹配不上会被丢弃并留痕**（如中文"答案正确"对"看起来正确"）
- **丢弃必留痕**：不合规且无法恢复的答案被丢弃时计 `dropped_answers` 并写 JEVS-2003（含模型原始答案）——此前丢弃无任何计数（parse_failures 0、fallback 0），工具层却报 invalid_response
- 兜底默认值计 `fallback_defaults`（如 score 的 confidence 补 0.5）

**语境模式按请求判定**（不看字段名白名单——白名单写法连续两轮漏字段）。知识模式（"凭自己的知识判断"）只用于 state 里除了命题没有任何材料的请求；其余一律"严格基于材料"。各工具实际落点（用实验端口的 audit.jsonl 核对）：

| 工具 | jev-mcp 发的 state 字段 | 模式 |
| --- | --- | --- |
| verify | purpose, claims, evidence | 严格基于材料 |
| screen | content, purpose | 严格基于材料 |
| noul | propositions, context | context 为空 → 凭知识；有 context → 严格基于材料 |
| find | query, candidates | 严格基于材料 |
| rerank | query（候选写在题面里） | 严格基于材料 |
| classify（工具） | purpose, context, classes | 严格基于材料 |
| decide | decision, evidence?, priorities, candidates, requirements | 严格基于材料 |
| compare | purpose, passage_a, passage_b, aspects | 严格基于材料 |
| extract | purpose, document, fields | 严格基于材料 |
| review / gate | purpose, request, diff 或 files, tests（gate 另有 claims, evidence） | 严格基于材料 |
| audit | purpose, source, records | 严格基于材料 |
| bench 里的 classify 题 | 只有 purpose（条目写在题面里） | 凭知识 |

**读出方式边界**：本栈只有"chat-completions 生成 JSON"一种读出。决策头模型（Unsloth `FastDecisionModel` 导出，GGUF 架构显示 clef）在 LM Studio 上加载会 502；按"首 token logprob"读出的模型权重能加载，但与本 shim 的读出方式不匹配，要评测需先给 shim 加 logprob 模式。

**shim 前处理与端点**：上游的思考内容在独立字段（reasoning_content），content 即纯 JSON；shim 剥 ```json fence、按平衡括号提取首个 JSON 对象、逐答案规范化。noul 每题单发调用（批量混题型时模型会给占位值），choice/score 可批量，并发 `JEV_SHIM_CONCURRENCY`（默认 2）。端点：`GET /health`（存活探针）、`GET /diag`（model + upstream + 计数器）、`POST /`（System One 入口）。启动失败（缺 `JEV_SHIM_MODEL`、端口被占）以退出码 2 退出，不回落到别的模型、不残留进程。上游超时 `JEV_SHIM_UPSTREAM_TIMEOUT_MS`：生产默认 240 s；实验 shim（`jev-exp-shim.py`）默认 60 s。

**日志字段的归因能力**：`audit.jsonl` 每条判断带 `upstream_model`（实际裁判）、`mode`、`shim_meta`（fallback_defaults / parse_failures；dropped_answers 为 2026-12-05 新代码新增，此前的记录没有该字段）；不存模型原始输出（要看丢弃原因查 `shim.jsonl` 的 JEVS-2003 行）。`errors.jsonl` 只收 error/fatal 级且**不带模型名**——补 `upstream_model` 字段是待办。

**本栈不测的东西（报告时必须声明）**：①校准——**bench 与 13 题冒烟不测**（题太少，测出来没有意义）；**ds200 已补测**（200 题，10 等宽桶，留档 `bench/ece_*.json`，算法见 §2 记分板下方）；工具阈值（auto_accept、block_at 等）直接吃这些数，而 JevBench 的 Capability 把校准算作一半，所以报告里**凡是用了阈值的结论都要带上 ECE**。②语言代表性——ds200 是中文题面 + 英文材料，13 题 bench 全中文。③freeze-check 按模型 key 字符串比对，同名 GGUF 被替换、量化或加载配置变化时仍判一致——驻留详情（路径 / 量化 / 上下文 / 并行槽位）以 INFO 行打印，供人工比对；上下文 ≥65536 给 WARN。④门禁管不到的：显存行只看第一块 GPU；不报 `code_sha256` 的旧版 shim 才退回按修改时间判断新旧（git 操作 touch 了文件也会命中——只有内容没变时 `--restore` 才无害，内容变了必须先回归）；「代码版本」行只能发现"与上次 `--restore` 不同"，那次 `--restore` 之前有没有回归仍靠人。代码两行不依赖运行态：shim 不可达时「代码版本」照样报（那正是 launcher 会用工作区文件把它拉起的场景），「代码新旧」因为读不到监听进程记 `??`。⑤退出码：FAIL → 1（类别按工具输出：config / runtime / protocol / leftover / residency / memory / code，结论里逐类给下一步）；WARN（多驻留、软残留端口监听、上下文很大、余量不足而无溢出、没有批准记录）→ 不阻断，退出 0；无法核对 → 记 `??`（含 GPU 计数器读不到且整卡已满——无法判断是否溢出，不冒充 FAIL），没有 FAIL 时退出 2，有 FAIL 时先按 FAIL 退出 1。

**驻留上下文与显存（一次实测的量级，运行环境相关；四档模型、量化 Q4_K_M、上下文设成模型上限、并行槽位 4）**：空闲时 `nvidia-smi` 整卡已用 23,900 / 24,564 MiB（约 97%）；模型引擎 llama-server 专用显存 21,856 MiB + **共享内存 18,410 MiB**（Windows GPU 计数器；`nvidia-smi` 在 WDDM 下看不到共享部分）。也就是说缓存放不进显存、约 18 GiB 在系统内存里，引擎空闲时就占着这个量。对照数据：LM Studio 对 `--estimate-only` 报默认上下文 2.33 GiB（置信度 LOW，没计 KV 缓存）、`-c 8192` 2.97 GiB。量法在 `scripts/jev_hostops.py`（`python scripts/jev-freeze-check.py --gpu` 可单独打读数），门禁的显存行用它判定（引擎共享内存 > 1024 MiB 判 FAIL = 溢出；没有溢出但整卡已用 ≥ 95% 只判 WARN = 余量不足；GPU 计数器读不到时无法判断是否溢出：整卡未满判 WARN，整卡已满记 `??`（无法核对；没有 FAIL 时退出 2）；其它进程的共享内存实测最高只有几十 MiB（远低于引擎那 18 GiB））。**没做的**：它与延迟、卡死的因果没有对照实验——ds200 的 p50 3.4s / p95 9.3s 测自这个状态，限上下文之后要重测才知道差多少。**限上下文的路径（实测过一次，取值 32768）**：在 config 设 `JEV_LMS_CONTEXT_LENGTH=32768` 后 `--restore --allow-untested-context`——它按 key 卸载生产驻留再带 `-c` 重载；卸载没完成就中止，限上下文加载失败则退回默认加载并中止，引擎上报的上下文与请求不一致也中止（止损，不再重复卸载重载）；`--restore` 在设了该值而没有放行标志时拒绝执行；值不是正整数时门禁直接判 FAIL，不会被静默忽略。实测结果：卸载→重载→引擎上报 32768 与请求一致→门禁 9 项全 OK（退出 0）；同一模型整卡 23,674 → 约 10,200–11,000 MiB（96% → 41–45%），引擎专用 21,153 → 约 7,370 MiB、共享 19,114 → 134 MiB；13 题 bench 13/13（兜底 0）、12 工具 probe 全通（0.6–2.2 s）、同一套 6 道编码题总耗时快约 3 倍（输出逐字相同）。其它上下文取值、其它模型、以及并行槽位与 `-c` 的关系（总数还是每槽）仍未核实。

**loopback 请求必须绕过系统代理**：在系统代理（Windows 注册表 / 多数发行版的代理设置）里配了代理时，它会把 `127.0.0.1` 的请求也路由到代理端口，Python 的 `urllib` 默认会读它——对适配层 / 本机推理服务的 loopback 请求因此失败或超时。写法：`urllib.request.build_opener(urllib.request.ProxyHandler({}))`（各脚本里的 `OPENER`），不读环境变量与注册表里的代理；`curl` 加 `--noproxy '*'`。
