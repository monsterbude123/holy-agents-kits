# 接口面：HTTP 形态、环境变量、脚本参数与退出码

> 什么时候读：调脚本参数、接自己的程序、排查「连不上/401/索引陈旧」时。
> 查询语法见 `query-syntax.md`；运维事实见 `operations.md`。

## 一、HTTP 形态

Everything 的 HTTP 服务返回的是 **HTML 表格**（不是 JSON）。请求形如：

```
GET /?search=<URL 编码的查询串>&count=<返回条数>&sort=<列名>&ascending=<0|1>
```

- `search` 里的 Everything 查询语言**必须 URL 编码**（空格、`#`、`&`、中文都要编）。
- `count` 是返回条数上限；**命中总数在响应体的 `numresults` 里**，不是 HTTP 头。
- `sort` 取列名（`size` / `dm` / `name` …），`ascending=1` 升序。
- 响应体里每行是 `<tr class="trdataN">`，体积在 `sizedata` 单元格，形如 `1,234.56 MB`。

本技能的 `scripts/lib/query.mjs` 已经把 HTML 解析、单位换算、认证头、
以及「按 Buffer 收齐再解码」这四件事封好了 —— **不要自己重写**。

## 二、环境变量

优先级：系统环境变量 > `<项目根>/.agents/.env` > `<技能目录>/.env`（`<技能目录>/.env` 不入库）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `EV_HOST` | `127.0.0.1` | Everything HTTP 服务地址 |
| `EV_PORT` | `12380` | Everything HTTP 服务端口 |
| `EV_DB` | 自动探测 | `Everything.db` 路径；不设时闸门从运行中的 `Everything.exe` 同目录定位 |
| `EV_STALE_HOURS` | `72` | 仅展示参考（进 `report.gate.stale_threshold_h` 与 `db_snapshot_age` detail），不参与判定 |
| `EV_DRIVES` | `C,D,E,F` | 闸门采集哪些盘的卷元数据 |
| `EV_CRED_FILE` | `~/.everything-cred.dat` | DPAPI 凭据文件位置 |
| `EV_PS` | 自动探测 | 用来做 DPAPI 加解密的 PowerShell 可执行文件 |
| `EV_TIMEOUT_MS` | `30000` | 单次 HTTP 查询超时 |
| `EV_USER` / `EV_PASS` | — | HTTP 凭据；**只从环境变量读**，不进 argv、不落明文 |

## 三、脚本清单

四个入口都在本技能 `scripts/` 下，**直接执行，不要先读源码**；参数不确定先跑 `--help`。

| 脚本 | 用途 | 退出码 |
|---|---|---|
| `health.mjs` | 健康闸门：9 项检查 + 卷元数据 | 0 = HEALTHY / 2 = BLOCKED / 1 = 闸门自身崩了 |
| `query.mjs` | 单条查询 | 0 = 成功 / 1 = 失败 |
| `auth.mjs` | 凭据写入 / 查看 / 删除 | 0 = 成功 / 1 = 失败 |
| `collect-tree.mjs` | 按阈值下钻采集目录树 | 0 = 正常 / 1 = 运行失败 / 3 = 树结构自检失败 |

### `health.mjs`

```
node ~/.agents/skills/everything-filesys-index/scripts/health.mjs [--json-out <路径>]
```

stdout 输出一行 JSON 闸门报告；人读的检查清单走 stderr。
`--json-out` 会把同一份 JSON 另外落盘（下游流水线用它当输入）。

报告结构：

```json
{
  "verdict": "HEALTHY | BLOCKED",
  "gate": { "host": "...", "port": 12380, "stale_threshold_h": 72, "auth": "user via dpapi" },
  "checks": [{ "name": "...", "ok": true, "level": "info | warn | block", "detail": "..." }],
  "drives": [{ "drive": "C", "total_gb": 0, "free_gb": 0, "used_gb": 0 }],
  "rows": []
}
```

9 项检查的固定顺序：`auth_credentials` → `auth_enforced` → `everything_http` →
`index_query` → `size_computable` → `index_liveness` → `db_snapshot_age` → `service_binding` → `drive_meta`。
判据：`index_liveness` 是唯一 warn 闸门（`dm:>1d` 命中总数，>0 = info / =0 = warn）；`db_snapshot_age` 恒 info（仅展示磁盘快照时点）。
`level=block` 且 `ok=false` 即阻塞，退出码 2。

### `query.mjs`

```
node ~/.agents/skills/everything-filesys-index/scripts/query.mjs "<搜索串>" [count] [sort] [asc] [--out <路径>]
```

stdout 输出一行 JSON：`{ok, data:{search, total, count, truncated, rows[]}}`；
每行含 `name / full / path / folder / mod / size_gb / size_kb`。
`truncated=true` 表示命中总数被 `count` 截断，**此时 total 不可当总量用**。

### `auth.mjs`

```
node ~/.agents/skills/everything-filesys-index/scripts/auth.mjs --set
node ~/.agents/skills/everything-filesys-index/scripts/auth.mjs --show
node ~/.agents/skills/everything-filesys-index/scripts/auth.mjs --delete
```

`--set` 从 `EV_USER` / `EV_PASS` 读取，写成 DPAPI 加密文件并立刻验一次往返；
`--show` 只显示用户名与来源，**不打印密码**。

### `collect-tree.mjs`

```
node ~/.agents/skills/everything-filesys-index/scripts/collect-tree.mjs <阈值GB> <最大深度> <根路径> <输出json>
```

根路径传盘符或 UNC。产出 `{name, path, size, children[]}` 树；
节点体积取**索引上报值**（不用子目录求和），根节点体积取顶层求和。
子项之和超过父节点上报体积即视为结构异常，退出码 3。

## 四、作为库用

上层技能可以直接 import 库函数，不必走 CLI：

```js
import { query, childrenOf, sizeOfDir, toGB, toKB } from './lib/query.mjs';
import { resolve, requireCred, header } from './lib/auth.mjs';
```

| 函数 | 用途 |
|---|---|
| `query(search, count, sort, asc)` | 发一条查询并解析，返回 `{search, total, count, truncated, rows}` |
| `childrenOf(dir, opts)` | 取直接子项（已排除目录自身），按体积倒序 |
| `sizeOfDir(dir)` | 取目录**自身**体积（走父目录 `parent:` 列表） |
| `parentFrag(dir, type)` / `pathFrag(dir, type)` | 构造查询片段（自动处理引号与尾反斜杠） |
| `parseTotal(raw)` | 解析命中总数字符串 → `{raw, count, truncated}` |
| `toGB(txt)` / `toKB(txt)` | 体积文本换算（**不预先舍入**） |

导入 `lib/query.mjs` 会连带加载 `.env` 三级链 —— 读 `process.env` 的时机要对。
