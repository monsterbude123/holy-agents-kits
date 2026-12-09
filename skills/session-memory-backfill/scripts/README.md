# scripts

本目录存放固化的可执行程序：把「每次都要重写一遍」的操作固定下来。

## run.py

会话记忆回填的三个确定性环节。Python 标准库，零依赖，无密钥配置。

| 子命令 | 作用 | 输出 |
|---|---|---|
| `inventory` | 盘点记忆库现状：索引/摘要大小、运行时已捕获的会话、未捕获的会话清单 | 单行 JSON |
| `write` | 筛查候选条目（准入字段 + 隐私红线 + 批内去重），输出待写入清单 | 单行 JSON |
| `verify` | 回读校验：`--note-id` 按 note id 查、`--keyword` 按关键词查；都不给则输出索引结构 | 单行 JSON |

## 关键约束

- **stdout 只输出一行 JSON**（`{"ok":true,"data":...}` 或 `{"ok":false,"error":...}`），日志走 stderr，成功退出 0、失败退出 1
- **stdout 强制 UTF-8**（入口处 `reconfigure`，issue #116）：Windows cp1252/gbk 控制台直跑不崩——
  无兑底时中文一打即崩（实测）。冒烟：`PYTHONIOENCODING=cp1252 python scripts/run.py inventory`
  应输出单行 JSON 而非 traceback
- **只读打开运行时数据库**（`mode=ro`），脚本绝不写运行时自己的 SQLite
- 记忆库根目录从 `MINIMAX_HOME` 环境变量推导，默认 `%USERPROFILE%\.minimax`

## `write` 的输入格式

JSONL，一行一个 JSON 对象；空行与 `//` 开头的行跳过：

```jsonl
{"text":"一句可执行判断","evidence":"可定位的证据","scope":"全局","type":"用户偏好"}
```

`text` / `evidence` / `scope` 三个键必填，缺一个被拒。markdown 格式会报
「第 N 行不是合法 JSON」。字段含义见 `references/admission-rules.md` §三。

有被拒条目时默认 exit 1 且不输出清单；`--partial` 只输出通过的条目
（被拒条目仍被丢弃——`--partial` 不是「强制写入」）。

## `write` 不落盘

它只筛查并输出待写入清单。真正写入必须走宿主工具 `memories_add_ad_hoc_note`——
直接写 `memories/` 目录的文件不会被运行时登记，归并任务认不出，条目永远进不了
`MEMORY.md`（实测）。

## `verify` 怎么读

- **确认写入成功** → 用 `memories_search`（工具），不是本脚本
- **确认已归并** → `verify --note-id <note-id>`；归并会改写条目正文，
  按原文取词会假阴性，按 note id 查才稳
- 归并任务有冷却期，冷却期内 `MEMORY.md` 不更新，0 命中是正常状态
