# skills运行时
> 目的是为了不污染项目或者全局的环境变量，方便只在agents工作的时候skills的工作环境；

- skills需要一下环境变量配置的时候，留一个.env.example在skills目录做示范；
- skills运行时新增 `.agents/.env` 的优先级的概念,解析脚步去读取对应的配置；
- 本机技能覆盖一律走 `npx holy-agents-kits@<明确版本> install <技能> --force`（禁止从仓库工作树复制或手工 cp；安装一律钉明确版本，`@latest` 仅限用户显式要求——旧副本与 npx 树陷阱的完整判据见 kit-release 技能），装完用 sha256（或 b2sum/md5sum）逐文件核对；授权标记见 `.agents/.env`（本机生效、不入库）。
  - **核对基准 = 发布包**（`npm pack holy-agents-kits@<装时解析到的版本>` 解开比对）。唯一例外（vendor 载荷被 npm 剥离的文件由安装器按 MANIFEST 声明还原、装机副本比发布包多这些文件）属设计——**权威口径只在 kit-release 技能**，别按本行自行判断该不该删。
  - **覆盖前确认 npx 的树来自 registry**：`%LOCALAPPDATA%\npm-cache\_npx\*\package-lock.json` 里若是
    `"link": true` + `"resolved": "<本地路径>"`，那棵树指向**工作树**，装进去的是未发布内容。
    清掉那棵树（移出 `_npx` 再删）让 npx 回落到全局的 registry 安装。
  - 装机副本的版本标记与更新检测（`check-update` / `update` / `.kits-state.json`）→ **kit-release** §更新检测与自动更新（口径唯一，别在别处复制）。
- **技能只装一处：`~/.agents/skills/`（全局唯一）**。仓库里那份是母本，不算安装。
  项目内（`<项目>/.agents/skills/`、git worktree、市场目录、备份目录）**不留技能副本** ——
  项目副本会遮蔽全局版，agent 在那个项目里加载到的是旧版。发现副本先 diff 确认无独有内容再删。
  需要技能时按上面那条 npx 装。
- 禁止一个commit就发一次release！需要同用户确认工作收敛了，再发release!

# 验证入口（改一个技能只跑相关的）
- 改一个技能：`node scripts/check-skill.mjs <技能名>` —— 只跑该技能自己的规范校验与用例；
  死引用/文档底线是跨技能检查，加 `--full`；提交/发布前再跑一次全量 `npm test`。

# 复用优先（造轮子的代价很高）
- **凡事先查是否已有可复用的组件**：平台自带能力（如 IDE/agent 宿主原生支持的协议通道）、
  已在用的成熟件（本仓/本机既有脚本与配置）、社区现成方案（GitHub / 官方文档 / 技术社区）。
  查清"没有现成的、且自造确实更划算"之前，**不要自己写**。
- 调查与复用优先于自建：动手前先出一份**现成方案清单**（能干什么、许可、活跃度、代价），
  再决定「复用 / 组合 / 自建」，并把理由写进工件。
- 自建时**只写缺口那部分**，不重造上游已有的能力层；能用一行命令/一个现成客户端解决的，不写脚本。

# 技能职责隔离与依赖方向
- 每个技能职责唯一；同一领域能力只允许一个权威实现，依赖方向单向（上层编排可调下层，下层不反向依赖）。
  新增能力前先过 skill-creator-v2 §2.4 的四问；同粒度重叠必须收敛，或一句话划清边界写进双方 SKILL.md。
- 机械对账不靠自觉，由门禁强制（owns/requires 登记唯一、提及即声明、硬依赖无环、未登记棘轮）：
  `node scripts/check-skill-graph.mjs`（已接 `npm run check`，提交即拦）。

# 第三方技能集成（vendor）
- 只对**我们维护之外**的第三方技能/工具适用；自产能力直接写进 `skills/`，没有「上游/本地」之分。
- 按 `skills/skill-creator-v2/references/vendor-integration.md` 集成：上游原件逐字放进 `<技能>/vendor/`，
  机器可读清单 `vendor/MANIFEST.json`（schema: `vendor-manifest@1`），自产侧只放薄壳
  `skills/<技能名>/scripts/sync-vendor.mjs`，通用引擎只有一份、住 skill-creator-v2 的 `vendor-tool.mjs`（不许抄）。
- `vendor/` 里的文件**只读**：上游有错去上游提 issue，不在本机改副本——改了就变成「上游缺陷私有化」，
  上游的修复永远到不了本机，本机副本还是旧的。
- 机械对账由门禁强制（清单合规 / 载荷只读 / 无未登记私货 / 漏记有据 / 不被 gitignore / 路径不逃逸 /
  入库字节不变）：
  `node scripts/check-vendor.mjs`（已接 `npm run check`，提交即拦）。

