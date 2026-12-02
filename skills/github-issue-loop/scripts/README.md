# scripts

`check-new-issues.mjs` —— 检测与记账（本技能唯一固化脚本）。测试：`node --test scripts/test/`（本地 mock GitHub API，不出网）。

运行时协议（一处约定偏差，接口为用户指定）：

- stdout 单行 `res <n>`（检测）/ `res done <编号…>`（记账）——不采用 JSON 信封；日志走 stderr
- 退出码 0=成功（含 res 0）、1=API/环境失败、2=用法错误
- .env 定位基于脚本自身路径（外加 CWD 向上搜 `.agents/.env`），不覆盖已有环境变量
