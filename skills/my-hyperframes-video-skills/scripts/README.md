# scripts

固化的可执行程序：把「每次都要重写一遍」的代码固定下来。

运行时协议（全文见 skill-creator-v2 `references/structure.md` §5）：
- Node ESM ≥ 20.12，零依赖；只用 Node 内置模块
- stdout 只出一行 JSON（`{"ok":true,"data":…}` / `{"ok":false,"error":…}`），日志走 stderr
- 成功退出 0、失败退出 1
- `.env` 定位基于脚本自身路径，不依赖 CWD；不覆盖已有环境变量

## 结构

| 文件 | 职责 |
|---|---|
| `run.mjs` | CLI 门面与子命令实现：`doctor` / `new` / `narrate` / `fonts` / `captions` / `points` / `check` / `render` |
| `lib/env.mjs` | `.env` 三级查找与键溯源 |
| `lib/hf.mjs` | 定位 Node ≥ 22.19 与 hyperframes CLI；派生渲染子进程 |
| `lib/fonts.mjs` | 按工程实际字符取 Noto Sans SC 分片、生成 `@font-face` |
| `lib/narrate.mjs` | 逐句 TTS、拼接含停顿的音轨、生成字幕时间轴 |
| `lib/project.mjs` | 由模板生成工程；字幕层与要点层的生成与重写 |

门面只做参数解析与转发，业务逻辑在 `lib/`；`lib/` 里的纯函数（时间轴推导、字符覆盖判定）不碰 I/O，便于单独测。
