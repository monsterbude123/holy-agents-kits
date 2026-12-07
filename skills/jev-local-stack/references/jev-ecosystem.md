# 候选池怎么查（基准、公开榜、模型卡、数据集）

> 这里只放**怎么查、怎么读**——可复用的方法与判据。
> **具体的榜单快照、模型体积、下载量会过期**，别写进长期文档；要引用时带上查阅日期与版次，或者存成一次性的工件。

## 检索纪律

- **否定结论要带证据**：写"没有/找不到 X"时同句必须带三态之一——**有**（条数）/ **无**（站点 + 接口或关键词 + 条数 + 翻页到底 + 排除理由）/ **不可读**（原因）。卡不存在或站点不通时记"不可读"，不是"无"。
- **一次 GET 能拿到的事实不得写"未读"**。
- **逐条打开的范围要写清**：按下载量前 N、按命名空间去重——读者才知道你覆盖了什么、漏了什么。

## 检索命令（直接可用）

| 目标 | 命令 |
|---|---|
| 魔搭数据集 | `GET https://modelscope.cn/api/v1/datasets?Query=<词>&PageSize=50&PageNumber=<页>` → 看 `TotalCount`，翻页到底；详情 `GET /api/v1/datasets/<ns>/<name>`（`ReadmeContent`）；文件 `GET /api/v1/datasets/<ns>/<name>/repo/tree?Revision=master&Root=` |
| 魔搭模型 | `GET https://modelscope.cn/api/v1/models/<ns>/<name>`（详情可用）；**模型搜索接口未找到**（`/api/v1/models?Query=` 返回 404）——是"没接口"，不是"没有模型" |
| 领域公开榜 | `GET https://benchmarkheaven.com/api/decision-results/<榜名>/<版次>/json`（一次返回整张榜；图文榜是同一路径下的 `imagejevbench/...`） |
| HF 模型/数据集 | `GET https://huggingface.co/api/models?search=<词>&limit=100`、`/api/datasets?search=<词>`；详情 `/api/models/<id>` → `cardData.base_model` / `cardData.license` / `cardData.datasets`；模型卡正文 `GET /<repo>/raw/main/README.md`（路径里的斜杠不要编码） |
| HF 数据集行 | datasets-server 的 `/splits` `/first-rows` `/rows`（单次 ≤100 行，会 429 限流，退避 30s×次数） |
| GitHub | README 走 `gh api repos/<org>/<repo>/readme`（base64，比 raw 稳）；raw 备用 `https://raw.githubusercontent.com/<org>/<repo>/<main|master>/README.md`，两个分支名都试 |

直连超时用镜像 `https://hf-mirror.com`（API 与 raw 可用，个别 README 会 502/503/401）。

## 读模型卡：先找读出方式，再看别的

**读出方式决定这个候选能不能接**，比分数更早筛：

| 卡上写了什么 | 含义 | 能不能接生成式工具层 |
|---|---|---|
| "一次前向，不生成文本" / "首 token logprob" / "answer read right after `</think>`" | 非自回归决策 | **不能**——要先给适配层加 logprob 模式 |
| "LoRA + 决策头" / "candidate-logit 打分" | 专用决策头 | **不能**——要用各自的原生 runtime |
| 输出 JSON（含 choice / probabilities / confidence） | 生成式 | **能**，直接用 chat-completions |

卡里没写读出方式 = **未查**（不是"能"）。卡 401 / README 404 = **不可读 + 原因**，按未满足处理。

**顺便记下卡里最容易被漏的两件事**：许可与训练数据（很多模型卡根本没有）。

## 榜怎么读

- **引用必须带版次**：榜单在更新，模型卡引用的版次常比公开榜更新。
- **延迟不可跨机器比**：榜单上的延迟是榜单机器上的调整后中位延迟，跟你自己的机器没有可比性。
- **"榜上有名"≠"本栈候选"**：头部常常整族都不是生成式读出（实测某个 ≤9.5B 前 14 名的榜里，12 个自述非生成式、2 个未写明，**没有一个确认是生成 JSON**）；反过来生成式、本栈能直接用的模型往往**不在榜上**。
- **分数含"自己的训练集 + 自己的评测集"**：卡上 0.766 与跨数据集实测 0.650 可以同时成立。宣传分数只能当线索。

## 数据集怎么用

- **出题只取数据集字段**：题目内容与金标只能取数据集字段；题面模板与选项说明由 agent 编写时必须在报告里披露。
- **新建题集只用 test / validation 分片**（train 分片会污染评测）。
- **注意题集自带的金标争议**：有的对照题两句话可以同时为真（金标要求"矛盾"），模型判"不同事实"反而合理——这类题要单独标注，否则会把题库问题算成模型问题。

## 候选要登记的字段

每个候选一行，缺项写"未查"（不许留空）：

| 字段 | 说明 |
|---|---|
| 名称 / 仓库 | 含版本或 commit |
| 读出方式 | 生成式 / logprob / 决策头 / 未查 |
| 模型卡 | 有（要点摘录）/ 无 / 不可读 + 原因 |
| 许可 | 商用与否 |
| 训练数据 | 卡里声明的；没声明写"未声明" |
| 本机实测 | 准确率 + 区间 + 校准 + 命中/误拦/漏放 + 出处文件 |

> 实测数字的写法与口径（同一题集、同一并发、每题多行怎么取、ECE 怎么分桶）见 `operations.md`；三个候选的横向对比见 `decision-model-guide.md`。
