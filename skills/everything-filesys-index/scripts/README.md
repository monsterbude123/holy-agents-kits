# scripts

本目录存放固化的可执行程序：把「每次都要重写一遍」的代码固定下来。

要求（运行时协议全文见 skill-creator-v2 references/structure.md §5）：
- 技术栈三选一：Node ESM（分发默认）/ Python 标准库 / Python + uv（PEP 723）
- stdout 只输出一行 JSON（ok/错误信封），日志走 stderr，成功退出 0、失败退出 1
- .env 定位基于脚本自身路径，不依赖 CWD；不覆盖已有环境变量

## 入口（直接执行，不要先读源码）

| 脚本 | 用途 |
|---|---|
| `health.mjs` | 健康闸门：9 项检查 + 卷元数据；exit 0 放行 / 2 阻塞 |
| `query.mjs` | 单条查询 |
| `auth.mjs` | 凭据写入 / 查看 / 删除（DPAPI） |
| `collect-tree.mjs` | 按体积阈值下钻采集目录树；exit 3 = 树结构自检失败 |

## 库层（可被上层技能 import）

| 模块 | 内容 |
|---|---|
| `lib/query.mjs` | HTTP 查询、HTML 解析、单位换算、查询串构造、目录体积取数 |
| `lib/auth.mjs` | 凭据解析（env > DPAPI）、DPAPI 加解密、Basic 认证头 |
| `lib/env.mjs` | `.env` 三级查找（系统环境变量 > 项目 `.agents/.env` > 技能 `.env`） |

## 测试

`node --test scripts/test/*.test.mjs` —— 改解析、换算或查询串构造后必跑。
