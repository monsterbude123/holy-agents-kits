# scripts

本目录存放固化的可执行程序：把「每次都要重写一遍」的代码固定下来。

要求（运行时协议全文见 skill-creator-v2 references/structure.md §5）：
- 技术栈三选一：Node ESM（分发默认）/ Python 标准库 / Python + uv（PEP 723）
- stdout 只输出一行 JSON（ok/错误信封），日志走 stderr，成功退出 0、失败退出 1
- .env 定位基于脚本自身路径，不依赖 CWD；不覆盖已有环境变量
