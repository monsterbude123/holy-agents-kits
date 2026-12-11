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
- **安装器对已存在目录默认跳过**：输出「跳过 xxx：已存在（加 --force 覆盖）」并返回码 1。看到「跳过」就是没装，补 `--force`。

## 失败模式速查

| 症状 | 根因 | 修法 |
| --- | --- | --- |
| npx list / install 跑出来还是旧技能集 | 裸包名命中旧副本（全局包 / _npx 缓存），不追 latest | `@<明确版本>`（或用户显式要求的 `@latest`）强制解析；`npm i -g <pkg>@latest` 或卸掉全局旧包 |
| install 提示没生效，输出里有「跳过」 | 目标已存在、未带 --force | 补 `--force` |
| GitHub 上看不到新版本 | publish 不等于 push | `git push`，验 `origin/main..HEAD` 为空 |
| 刚 publish 完 `npm view` 还是旧版 | CDN 传播延迟 | 等几分钟重验，别重复 publish |
| 装完 sha256 与发布包不一致 | 装错来源（工作树复制 / npx 树被 `file:` 链接污染 / install 与 pack 版本不同） | 查 npx 树是否 registry 来源 → 清掉污染树 → 用 `npx <pkg>@<同一版本>` 重装，对同一 tarball 重新核对（多出的 npm 剥离还原件不算差异，权威口径见 §npx 语义） |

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

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
