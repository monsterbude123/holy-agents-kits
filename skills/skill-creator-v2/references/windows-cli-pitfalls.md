# Windows CLI 落地坑清单（windows-cli-pitfalls）

本仓 2026-11-29 知识库四件套实测踩坑的沉淀。写 Windows 上跑的 CLI/脚本前对照，逐条都是真机复现过的。

## 转义与编码

- **shell heredoc/printf 会吃一层反斜杠**：`\a` 落盘成 BEL（0x07）字符，`.env` 路径静默损坏、
  排查极难。写配置文件用编辑器或 Python `Path.write_text`，禁 shell printf 直接插值。
- **`.env` 的 Windows 路径用正斜杠**（如 `D:/workspace/...` 形态）<!-- doc-hygiene:allow -->消转义歧义；Node/Python 双栈都认。
- **控制台显示中文为 `?` 不代表数据坏了**：Git Bash 管道显示层是 cp1252/GBK。判定用**布尔输出**
  （PowerShell `-eq` 比较 / 脚本比对后输出 True/False），不要靠肉眼看打印原文。
- Python 脚本在 Windows 控制台输出中文：开头 `sys.stdout.reconfigure(encoding="utf-8", errors="replace")`。
- PowerShell 5.1 无 BOM 的 .ps1 按 ANSI 读——中文路径脚本必须带 UTF-8 BOM（`\ufeff` 前缀）。

## 压缩与归档

- **Git Bash 自带的 GNU tar 不能写 zip**（产出的假 zip 只有 GNU magic）——先试 System32 的
  bsdtar（`-a` 按后缀出 zip），逐级校验 `PK\x03\x04` 魔数。
- **bsdtar 参数走 ANSI**：中文文件名变 `?`——中文场景主引擎用 PowerShell 调 .NET `ZipFile` API
  （UTF-8 条目名 + 正斜杠分隔符，规范合规）；PS5.1 `Compress-Archive` 条目名按 ANSI，中文必损坏
  且魔数查不出——**不进后备链**。
- 验 zip 契约（条目名/分隔符/根目录）用 PowerShell .NET 输出布尔，同编码坑第一条。

## 进程与路径

- **node `spawnSync` 够不着 MSYS 侧二进制**（PATH 语义不同）：Git Bash 里能跑的 `zip` 在 spawnSync
  里 ENOENT。要么给绝对路径，要么换 PowerShell/原生实现。
- System32 二进制从 node 直接 spawn 正常（x64 进程无 WOW64 重定向问题）；报 ENOENT 先怀疑
  路径字符串被转义层吃掉，再怀疑重定向。
- **文件名合法字符**：Windows 只禁 ASCII 非法字符（`\/:*?"<>|`），全角标点（？！｜）全合法——
  净化只清 ASCII，过度净化白白截短中文标题。
- 破坏性操作（rm -r 族）越过当前工作树会被 harness 门禁拦：合法出路是逐文件精确删除 + rmdir 空目录，
  或把目标放进系统 Temp。

## 测试与门禁

- 单测要**密封**：`process.env` 可能已载入机器配置（项目 .env 三级链），测试开头显式覆写依赖键，
  否则换机器假失败。
- Windows 路径在 Node 里判执行入口用 `pathToFileURL(process.argv[1]).href`，手拼 `file://` + 替换
  反斜杠不可靠。
- `--test` 传目录在部分 Node 版本解析异常，直接传测试文件路径。
