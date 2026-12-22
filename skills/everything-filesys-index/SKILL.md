---
name: everything-filesys-index
description: >-
  Everything 文件系统索引数据源层——用 Everything 的 HTTP 索引做零磁盘 IO 的文件/目录体积与计数查询：
  健康闸门（服务可达、认证生效、目录体积可算、索引新鲜度、卷元数据；exit 0 放行、exit 2 阻塞）、
  凭据管理（系统环境变量优先于 DPAPI 加密文件，明文不落盘）、
  查询语法封装（引号与前缀语义、尾反斜杠严格前缀、原始精度累加不做逐项舍入）、
  目录树采集（节点体积用索引上报值，不用子目录求和）、
  索引新鲜度判定与 Everything 进程/ini/DB 运维事实。
  当要「查某目录多大」「目录体积统计」「文件计数」「Everything 索引还能用吗」「索引是不是过期了」
  「Everything 认证失败」「改了 ini 不生效」「Everything.db 什么时候落盘」「取文件清单和大文件排行」
  「Everything 查询超时」「超时是并发打满还是磁盘重 I/O」时使用本技能。
  只管只读取数与只读运维事实，不做清理分级、报告渲染与基线管理。
license: MIT
owns: [everything-filesys-index]
requires-skills: []
requires-optional: [skill-creator-v2]
---

# Everything 文件系统索引数据源

使命：把 Everything 的 HTTP 索引变成**可编程的只读数据源** —— 目录多大、有多少文件、
哪些刚变过，全部从索引直接读，零磁盘 IO、不递归遍历。

## 第一屏：先过闸门，再取数

- **确认索引能用** = `node ~/.agents/skills/everything-filesys-index/scripts/health.mjs`
  —— exit 0 才继续；exit 2 **停手**，只报阻塞原因，不要降级成递归扫描
- **查一批路径的体积/文件数** = `node ~/.agents/skills/everything-filesys-index/scripts/query.mjs "<搜索串>"`
  —— stdout 一行 JSON
- **要一棵目录树** = `node ~/.agents/skills/everything-filesys-index/scripts/collect-tree.mjs <阈值GB> <深度> <根> out.json`
- **认证失败 / 401** → `node ~/.agents/skills/everything-filesys-index/scripts/auth.mjs --set`
  （先把 `EV_USER`、`EV_PASS` 设进环境变量）
- **索引疑似陈旧、改了 ini 不生效** → 读 `references/operations.md`

## 步骤

1. **过闸门** —— 9 项检查（凭据、认证生效、服务可达、索引可查、体积可算、索引活性、db 快照时点、暴露面、卷元数据）；完成判据：exit 0 且报告 `verdict=HEALTHY`
2. **取数** —— 所有查询**串行**跑完，逐条记录命中数与截断标记；批量采集输出 **ok / timeout / missing** 三计数（timeout 既不算 ok 也不算 missing，见 `references/query-syntax.md` 第十节）；完成判据：每条查询的 `total` 非 0，且需要总量的那条未被截断
3. **落盘原始精度** —— 存整数 KB 或未舍入 GB；完成判据：汇总之后才做一次舍入
4. **核对** —— 命中为 0 或量级反常，先按 `references/query-syntax.md` 逐条排除静默失效

## 判断依据（挂在步骤上）

- **Step 1 的阻塞判据** —— 任一 `level=block` 项失败即 exit 2。索引不可用时唯一正确的动作是
  **停手上报**：降级到递归遍历会得到又慢又不准的结果，而且事后看不出降级过。
- **Step 2 的串行要求** —— Everything 的 HTTP 服务是单线程，并发查询会大量超时，
  看起来像「索引坏了」。判据是**三岔**：① 超时只出现在并发批次里、单独重跑就正常 ⇒ 并发打满（串行化/重试退避）；
  ② **串行查询也超时、但重 I/O 结束后同一条查询正常 ⇒ 磁盘重 I/O 期**（2026-12-21 实测：盘被占满时 17/59 超时，
  任务结束后同一条查询 59/59 成功）——超时是「负载读数」不是数据错误，等重 I/O 结束后重跑，不改语法、不重建索引；
  ③ 都不是 ⇒ 才按索引问题查（健康闸门 + `operations.md`）。证据与处置细节 → `references/query-syntax.md` 第十节。
- **Step 3 的精度要求** —— 逐项 `toFixed(2)` 会把大量小条目的体积整体抹掉
  （实测某容器 21,893 个直属文件，从 14.46 GB 掉到 0.69 GB），而且**不报任何错**。
- **Step 4 的引号要求** —— 含空格或括号的路径漏引号会**静默返回 0 行**，
  看起来像「该目录没内容」，实际是查询没生效。
- **体积取「索引上报值」** —— 目录体积用「子目录之和」重算会丢掉目录里的直属文件
  （实测 NAS 上丢 27.4% 总量）。

## 边界（不归本技能管）

- 只做**只读取数**与只读运维事实：不改 ini、不重启服务、不触发索引重建、不删任何文件
- 清理分级、报告渲染、基线管理、增量归因属于**上层编排技能**，本技能不产出这些
- 索引不可用时**阻塞上报**，绝不静默降级到命令行扫描

## §4 脚本

**直接执行下面的命令，不要先读脚本源码**；命令报错或输出不符合预期时才读源码，
参数不确定先跑 `--help`，不要靠读源码猜参数。

```bash
# 健康闸门：exit 0 放行 / exit 2 阻塞；stdout 一行 JSON 报告
node ~/.agents/skills/everything-filesys-index/scripts/health.mjs --json-out gate.json
# 单条查询：搜索串 / 条数 / 排序列 / 升序
node ~/.agents/skills/everything-filesys-index/scripts/query.mjs "parent:C: folder:" 50 size desc
# 目录树：阈值GB / 最大深度 / 根路径 / 输出文件
node ~/.agents/skills/everything-filesys-index/scripts/collect-tree.mjs 3 5 "C:" tree.json
# 凭据：写入 / 查看 / 删除
node ~/.agents/skills/everything-filesys-index/scripts/auth.mjs --set
```

- 库层（可被上层技能 import）：`scripts/lib/query.mjs`（查询、解析、单位换算、查询串构造）、
  `scripts/lib/auth.mjs`（凭据解析与 DPAPI 加解密）、`scripts/lib/env.mjs`（`.env` 三级查找）
- 单元测试：`scripts/test/query.test.mjs`、`scripts/test/units.test.mjs`
  （改解析或换算逻辑后必跑：`node --test scripts/test/*.test.mjs`）
- 运行时：Node ESM ≥ 20.12，零依赖；stdout 单行 JSON、日志走 stderr、退出码 0/1
- 需要凭据时把值写进本技能目录的 `.env`（对照 `.env.example`），缺端口/路径用同名环境变量覆盖

## §5 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/query-syntax.md` | 写查询串时；结果为 0、量级反常、总数被截断时排查 |
| `references/operations.md` | 排查索引不更新、改 ini 不生效、认证失败、暴露面告警 |
| `references/api.md` | 调脚本参数、接自己的程序、查环境变量与退出码 |

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
