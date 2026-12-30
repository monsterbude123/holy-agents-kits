---
name: kit-release
owns: [kit-release-flow]
requires-optional: [session-distiller]
description: "holy-agents-kits 仓库的发版与发布流程。核心语义：npm publish ≠ git push ≠ npx 更新，三者各自独立、互不触发。凡涉及「发布 / 发新版 / npm publish / npx 装的还是旧版 / install 没生效 / GitHub 上看不到」时先读本技能。触发词：发布、release、npm publish、npx 缓存、版本没生效、push。"
---

# kit-release · 本仓库的发版流程

发布 = **三条独立通道全部打通**，只通一条都叫「没生效」：

| 通道 | 动作 | 不做的后果 |
|---|---|---|
| npm registry | `npm publish` | npx / npm 装不到新版 |
| GitHub 仓库 | `git push` | README、反馈入口指向的仓库永远是旧代码 |
| 本机全局 skills | `npx holy-agents-kits@<明确版本> install <skills> --force` + sha256 核对（安装一律钉明确版本，`@latest` 仅限用户显式要求） | 本机 agent 用不上新版 |

**npm publish 不会触发 push，push 也不会刷新 npx 缓存。** 每条通道单独验证，缺一不可。

## 发版 8 步（每步带判据）

| 步 | 动作 | 判据 |
| --- | --- | --- |
| 1 | 改技能 + 同步门面：README（导语 / mindmap / 技能表 / 详解 / 仓库结构）、package.json（version / description / keywords） | 三处技能数一致（门禁 check-readme-sync 六面对账） |
| 2 | `npm test`（= 规范校验 `--all` + cli.js list + run-tests 全技能测试） | 「全部通过」，且 list 里看得到新技能 |
| 3 | **冷上下文审查**：大 diff 发版前（经验判据 ≥10 文件或跨 ≥3 技能）开独立上下文审查——**只给材料不给自审结论**（自审全绿 ≠ 无缺陷：实测 26 文件两轮自审零检出，冷上下文单轮审出 2 个数据丢失级缺陷，9ffa404→304394f）。审出缺陷清零或结论性接受才算过；报告落 `review-reports/` 或会话留痕。会话经验蒸馏的对抗审批归 session-distiller，此处只管发版 diff | 审查在案且缺陷清零 |
| 4 | commit：只 `git add` 相关文件；工作区常有 `.v2c/` `.video_agent/` `.zcode/` 等无关目录，**不要整目录 add** | `git status` 里 staged 清单逐个核对 |
| 5 | `npm publish`（prepublishOnly 自动再跑一遍门禁） | `+ holy-agents-kits@x.y.z` |
| 6 | 等 registry 传播后再验证：`npm view holy-agents-kits version` | 显示新版本才许宣布「已发布」 |
| 7 | `git push` 后 `git log origin/main..HEAD` | **必须为空**（不为空 = 还有 commit 没上去） |
| 8 | 全局覆盖：先升全局包（`npm i -g holy-agents-kits@<新版本> --prefer-online`），再 `npx holy-agents-kits@<新版本> install <skills> --force`（授权长期有效，标记 `.agents/.env`）；核对 = `npm pack holy-agents-kits@<同一版本>` 解开 tarball，对安装目录逐文件 `sha256sum` 比对（排除 config.json / .env / node_modules / 各缓存目录）。**禁止**从仓库工作树复制或 `diff -r` 文字比对——工作树可能含未发布改动。装机副本多出的 npm 剥离还原件 = 已知例外，权威口径见下节 | 哈希逐文件一致（install 与 pack 必须同一版本） |

## npx / 旧副本语义（「装了没生效」的头号根因）

- **npx 裸包名不追 latest**：`npx <pkg>` 解析时优先命中**已存在的同名旧副本**——两类藏身处：
  1. **全局 npm 包**（本机实测真因）：很久前 `npm i -g` 装过 0.3.3，registry 已是 0.5.0 时裸名 npx 仍跑 0.3.3（只列 7 个技能）。查：`npm ls -g <pkg>`。
  2. **npx 缓存**：`%LOCALAPPDATA%\npm-cache\_npx\`（Windows）/ `~/.npm/_npx/`（mac/linux）里满足 spec 的旧树会被复用。
  - 强制新版：`npx <pkg>@<明确版本> …`（带版本 spec 才强制重新解析，实测立即生效；安装口径一律钉明确版本，`@latest` 仅限用户显式要求）
  - 治本：`npm i -g <pkg>@latest` 更新全局旧包，或卸掉它让 npx 走 registry
  - 判别方法：`npm view <pkg> version`（registry 真值）vs npx 实际行为，两者不一致 = 有旧副本
- **npx 缓存树被本地链接污染 → 装的是工作树，不是发布包**（2026-12-09 实测）：
  `%LOCALAPPDATA%\npm-cache\_npx\*\package-lock.json` 里若是 `"link": true` + `"resolved": "<本地路径>"`，
  那棵树指向**仓库工作树**，此时 `npx <pkg> install` 装进去的是**未发布**内容（skill 源 = 工作树的 skills/）。
  处置：把那棵树**移出** `_npx` 再删（越树递归删会被门禁拦），npx 随即回落到全局的 registry 安装。
  判据：装机副本比发布包多出**非** vendor 清单声明的文件 → 多半是这棵树带来的。
- **vendor 载荷的 npm 剥离文件是设计，不是漂移**（本例外唯一权威表述，他处提及均指路到这里）：npm 发包必剥 `.gitignore` / `.npmrc` / `.npmignore` / `.DS_Store`，
  仓里用 `vendor/MANIFEST.json` 的 `npm_stripped_files` 内联声明 + 装机还原，让载荷在装机副本上同样成立。
  所以装机副本**比发布包多这些文件**——核对时别去删它们（安装器输出「已还原 npm 发包剥离的文件：…」即为证据）。
- **registry CDN 传播延迟**：`npm publish` 成功后几十秒到几分钟内，`npm view` / npx 可能仍解析到旧版。这是传播，不是失败——等，再验。
- **安装器对已存在目录默认跳过**：stdout 记 `skipped=xxx reason=already-exists`、stderr 记「跳过 xxx：已存在（加 --force 覆盖）」，返回码 `1`。看到「跳过」就是没装，补 `--force`。
  **跳过 ≠ 装不上**：stdout 里 `skipped=`（没覆盖）与 `failed=`（复制失败）分开记，运维一眼分得清；
  但两者同样意味着「该技能没装到本版本」⇒ 同样**不许推进状态里的 version**、同样**不许缩小 skills 集合**（见 §部分失败怎么办）。

## 失败模式速查

| 症状 | 根因 | 修法 |
| --- | --- | --- |
| npx list / install 跑出来还是旧技能集 | 裸包名命中旧副本（全局包 / _npx 缓存），不追 latest | `@<明确版本>`（或用户显式要求的 `@latest`）强制解析；`npm i -g <pkg>@latest` 或卸掉全局旧包 |
| install 提示没生效，输出里有「跳过」（stdout 里记的是 `skipped=` 不是 `failed=`） | 目标已存在、未带 --force（跳过 ≠ 复制失败，但同样没装到本版本） | 补 `--force` 重装；补上之前状态里的 version 不会推进 |
| GitHub 上看不到新版本 | publish 不等于 push | `git push`，验 `origin/main..HEAD` 为空 |
| 刚 publish 完 `npm view` 还是旧版 | CDN 传播延迟 | 等几分钟重验，别重复 publish |
| 装完 sha256 与发布包不一致 | 装错来源（工作树复制 / npx 树被 `file:` 链接污染 / install 与 pack 版本不同） | 查 npx 树是否 registry 来源 → 清掉污染树 → 用 `npx <pkg>@<同一版本>` 重装，对同一 tarball 重新核对（多出的 npm 剥离还原件不算差异，权威口径见 §npx 语义） |
| 不知道本机装的是哪个版本 / 不知道有没有新版 | 装机副本无版本标记（根因） | `check-update`（§更新检测与自动更新）；老机器先 `update --all` bootstrap |
| 每天该有的更新提醒没发出来 | 通知命令自己挂了（`check-update` 只记 stderr，不改退出码） | 看 `check-update` 的 stderr 里的「通知命令失败」；退出码仍是 `10` ⇒ 新版确实在，只是通知通道坏了 |

## 一键复检

```bash
npm view holy-agents-kits version        # registry 真值 = package.json 版本
git log --oneline origin/main..HEAD      # 必须为空
npx holy-agents-kits@latest list         # 技能数与内容 = 本仓库 skills/
# 本机覆盖核对（第 7 步展开，授权标记 .agents/.env: SKILL_INSTALL_AUTH=npx@latest+sha256）：
#   V=<装时解析到的版本>
#   npm pack holy-agents-kits@$V && tar -xzf holy-agents-kits-$V.tgz
#   (cd package/skills/<s> && find . -type f ! -name config.json ! -name .env | sort | xargs sha256sum)
#   (cd ~/.agents/skills/<s> && 同上)   # 两份哈希 diff 为空 = 一致
```

四条全绿，发布才算完成。任何一条红，按上表对号入座，不要宣布完成。

## 更新检测与自动更新（装机副本的版本标记 · `check-update` · `update`）

**根因（为什么这套机制以前做不完）**：装机副本 `~/.agents/skills/<技能>/` 此前**不带任何版本标记**——
「本机装的是哪个版本」这个事实压根不存在，于是「有没有新版」这个问题连问都问不出来。
现在 `install` / `update` 成功后会在**安装目录根**写一个状态文件，更新检测才有事实可依。

### 状态文件 `<安装目录>/.kits-state.json`

| 字段 | 含义 |
| --- | --- |
| `package` | 包名（从本包 package.json 读，不硬编码，便于 fork） |
| `version` | **地板值**：`state.skills` 里记录的技能**全部装到了这一版**时的版本（= 本包 package.json 的 version）。只要有一个没装到本版本（复制失败 `failed=` 或 已存在被跳过 `skipped=`）⇒ **不推进**（取 `min(旧版本, 本包版本)`；旧状态缺失 ⇒ 干脆不写状态文件）⇒ 状态不许谎报「已装到新版本」 |
| `installedAt` | ISO8601 时间戳 |
| `skills` | **并集**：旧状态记录的技能 ∪ 本次意图安装/更新的技能（都限本包提供的）——不含安装目录里其它来源的技能（那是别的来源的）。**一个成员都不许因为「这次没装上」而消失**（否则下次 `update` 不再重试它，状态却说「都装好了」） |

写入是**原子**的（先写同目录临时文件再 rename）：写到一半断电会留下半截 JSON，
状态损坏 = 「已装版本」这个事实直接消失，比没有还糟。
本次一个技能都没装上时**不覆盖旧状态**（不把别人的事实写糊）；状态文件里的 `package` 与本包名不一致（= 这个安装目录里装的是别的 kits 派生物）⇒ `install` **拒绝覆写**并 `exit 2`（同一安装目录不支持装多个 kits 派生物），`check-update` / `update` 按「状态损坏」处理（`exit 2`），**绝不**把别家的版本号当成本机已装版本。

### `check-update`（只读，不写任何文件）

```bash
holy-agents-kits check-update [--dir <path>] [--registry <url>] [--json] [--notify-cmd <cmd>]
```

- 读 `<安装目录>/.kits-state.json`（缺文件 ⇒ `installed=unknown`）。
- 查 registry 最新版：包名取自本包 package.json，根地址默认 `https://registry.npmjs.org`；
  `--registry` 可覆盖（**测试用**本地假 registry，不许覆盖真实 registry 的用法）。
- 查 registry 的超时是**整条命令的总预算**（10s），**重定向链共享同一预算**（每跳不重置）
  ⇒ 重定向链再长，等待时间也不会累加成 N×10s；超时一律 `exit 2`（查不到 ≠ 无更新）。
- stdout 一行一个 `key=value`（`--json` 输出同一组字段的 JSON 对象）：
  `installed` / `latest` / `relation` / `update_available` / `skills` / `package`。

**退出码契约（硬约定，调用方脚本依赖它，不许改）**：

| 退出码 | 含义 | 判据 |
| --- | --- | --- |
| `0` | 无需更新 | `relation=equal`（同版）或 `relation=newer`（本机比 registry 新） |
| `10` | 有可装的新版本 | `relation=older`（本机更旧）；或 `installed=unknown`（状态缺失 ⇒ 有内容可装，走 bootstrap） |
| `2` | **检查失败** | 查不到 registry 最新版本（不可达 / 超时 / 404 / 响应非 JSON / 缺 version 字段） / state 文件损坏 / 参数非法 / --notify-cmd 为空串 / 读不到本包 package.json / state 里的 version 不是可比较的版本号（registry 查询预算 10s） |

`relation` = **已装版本相对 registry 最新版的立场**：
`older` 本机更旧（该更新）｜`equal` 同版｜`newer` 本机更新｜`unknown` 状态缺失无法比较。

> **查不到 ≠ 无更新**：registry 不可达 / 超时 / 404 一律 `exit 2` 并给出具体原因。
> 把它当成「无更新」静默放过 = 更新检测形同虚设（这正是本机制要消灭的那类静默失败）。

### 通知钩子（`check-update --notify-cmd`）

检测逻辑只有一份，通知通道各接各的——宿主（Windows toast / hermes / slack / 邮件…）
自己写通知命令即可，不必各写一套「有没有新版」的判断。

```bash
holy-agents-kits check-update [--dir <path>] [--registry <url>] [--json] [--notify-cmd <cmd>]
```

- **触发时机**：判定「有东西可装」时（`update_available=true`：`relation=older` 本机更旧，
  或 `installed=unknown` 状态缺失）才执行 `<cmd>`；`relation=equal` / `relation=newer`
  ⇒ **不执行**（无需更新就别打扰人）。
- **stdin 契约**：把检测结果以 `key=value` 行喂给它的 **stdin**，内容与 `check-update`
  自己的 stdout **逐字相同**（同一份文本，`--json` 时就是那份 JSON）：

  ```
  installed=0.30.6
  latest=0.30.7
  relation=older
  update_available=true
  skills=39
  package=holy-agents-kits
  ```

- **退出码不受通知失败影响**：通知命令退出码非 0、或根本起不来，**都只记 stderr**，
  `check-update` 的退出码照旧（`0` / `10` / `2`）。通知是副业，检测才是主业——
  通知挂了不许把「有新版」这个事实吞掉。
- `--notify-cmd` 传空串 / 纯空格 ⇒ `exit 2`（参数非法），且**不执行任何外部命令**。
- 通知命令**不许改动安装目录里的任何文件**（我们不把安装目录路径喂给它，也不代它写）。
- 不给 `--notify-cmd` ⇒ 行为与从前完全一致（不执行任何外部命令）。

### `update`（覆盖更新）

```bash
holy-agents-kits update [--dir <path>] [--all] [--dry-run]
```

- 默认**只更新状态文件里记录的**本包技能——安装目录里其它来源的技能一个都不碰。
- `--all` = 更新本包提供的全部技能（首次装机 / 状态丢失后的 bootstrap）。
- 复制语义与 `install --force` **完全一致**（镜像式：源里删掉的文件会清掉，
  `config.json` / `.env` / `node_modules` / `.venv` 等机器本地状态保留）。
- 状态缺失且没给 `--all` ⇒ `exit 2`，并提示改用 `--all`。
- `--dry-run` 只打印计划（`plan:updated=<名称>` 等），不落盘。
- stdout 每技能一行：`updated=<名称>` / `skipped=<名称> reason=...` / `failed=<名称> reason=...`。
  `update` 的 `skipped=… reason=not-in-package` 意思是「本包不再供应它」⇒ **不算失败**，不阻挡版本推进。
- 退出码：`0` 全部成功；`1` 有技能失败（部分成功：已成功的照常生效，**状态版本不推进** ⇒ 见下节「部分失败怎么办」）；`2` 致命错误（读不到本包 package.json / 读不到本包 skills/ 源 / 找不到装机状态文件且未给 --all / state 损坏且未给 --all / 状态写入失败 / 参数非法）。

### 部分失败怎么办（`install` / `update` 退出码 `1`）

`install` 或 `update` 有技能**没装到本版本**时（复制失败 `failed=` 或已存在被跳过 `skipped=`）**不推进状态里的 version**：
有旧状态就取地板值 `min(旧版本, 本包版本)`；没有旧状态就干脆不写状态文件。

- 状态文件是「已装版本」的唯一机器可读事实源——把未达成的版本写进去会让 `check-update`
  报 `relation=equal` ⇒ 每日闭环**永远不再重试**那个坏掉的技能（状态说谎比没状态更危险）。
- `skills` 集合是**并集**（旧状态 ∪ 本次意图集合）：没装上的技能**不许从集合里消失**——
  消失了，下次 `update` 根本不碰它，却因「本次没失败」把版本推上去 ⇒ 状态重新说谎。
- 此时的 `check-update` 有**三种**真实结果，**都不许当成「今天无需更新」**：
  - registry 最新版比状态版本新 ⇒ `relation=older` + `exit 10`（必须重试）；
  - registry 最新版 **== 状态版本**（地板值恰好等于 registry 最新版）⇒ `relation=equal` + `exit 0`
    ——版本确实相同，但那个坏技能仍未修好 ⇒ **仍要**重试或人工介入；
  - 状态文件损坏 ⇒ `exit 2`（检查失败，不等于「无需更新」）。
- 失败 / 跳过的名单在 stdout（`failed=<名称> reason=...` / `skipped=<名称> reason=...`）与 stderr 汇总里。
- **处置（可执行，照做不会必然 exit 2）**：先排障（修好源文件 / 已存在的补 `--force`），再
  `update --all` 重试——**必须带 `--all`**：状态文件缺失时，`update` 不带 `--all` 会因「状态缺失」`exit 2`。

### 每日自动更新的正确用法（兜底）

```bash
# 1) 先查（只读）；有新版时顺带通知宿主（通知失败不影响退出码）
npx holy-agents-kits@latest check-update --json --notify-cmd "my-notify.sh"
#    exit 0 / 10 / 2 —— 10 = 有可装的新版本（通知命令已拿到 key=value 的 stdin）
# 2) 有新版才更（钉明确版本）
V=<registry 上的最新版本>
npx holy-agents-kits@$V update
# 3) exit 2 = 检查失败 → 报出来并重试，不许静默记成「今天无需更新」
```

- **先 check 再 update**：`update` 不知道 registry 上的新版本，它只把**当前这个包**的技能覆盖到安装目录；
  不先 check 就 update = 拿旧包覆盖新装，把机器按回旧版。
- **update 必须钉明确版本**：`npx holy-agents-kits@<明确版本> update`——
  裸包名会命中旧副本（见 §npx 语义），拿旧包执行 update = 把机器按回旧版。
- **exit 2 不许静默**：检查失败要报出来（重试 / 人工介入），不许记成「无更新」。
- **exit 1 也不许静默**：`install` / `update` 部分失败（有技能没更新成功）⇒ 必须重试或人工介入；
  此时状态版本未推进，但 `check-update` 的结果**取决于 registry 与状态版本的真实对比**
  （`relation=older` ⇒ `exit 10`；`relation=equal` ⇒ `exit 0`，版本确实相同但坏技能仍未修好 ⇒ 仍要重试；
  状态文件损坏 ⇒ `exit 2`）——三种都不等于「今天无需更新」，详见 §部分失败怎么办。
- **通知走 `--notify-cmd`**：每日任务把 `--notify-cmd` 指向自己的通知脚本，
  脚本从 stdin 读 `key=value` 行（`installed` / `latest` / `relation` / `update_available`…）
  决定发什么通知——检测逻辑只留一份（`check-update`），通知通道各接各的。
  通知脚本挂了不影响 `check-update` 的退出码，但**退出码非 0 仍要有人看**（那是通知通道坏了）。
- 老机器（状态文件缺失）⇒ `check-update` 给 `installed=unknown` + `exit 10`，
  走一次 `update --all` bootstrap（装齐本包技能并写状态）。

### 与「发版 8 步」第 8 步（手动覆盖）的关系

| | 发版 8 步第 8 步（手动覆盖） | 每日自动更新（兜底） |
| --- | --- | --- |
| 时机 | 发版后**立即**收敛 | 每日巡检 |
| 手段 | `npx holy-agents-kits@<新版本> install <技能> --force` + 逐文件 sha256 核对 | `check-update` → `update` |
| 判据 | 哈希逐文件一致 | `check-update` exit 10 → `update` exit 0（**或 exit 1 ⇒ 有技能没更新，必须重试或人工介入**） |
| 职责 | 发版人当场做 | 定时任务做（本机定时任务不在本技能范围） |

不是二选一：**手动覆盖负责「刚发完就收敛」，每日任务负责「没发版的日子别掉队」**；
手动那次的逐文件 sha256 核对仍是最终权威（`update` 只保证内容来自指定版本的包）。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
