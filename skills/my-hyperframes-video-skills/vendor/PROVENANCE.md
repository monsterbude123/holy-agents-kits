# vendor/：上游原件、追溯地址与同步方式

本目录是 **HyperFrames 官方技能包的逐字副本**，随本技能一起分发，使本技能**自包含**——不依赖机器上是否另外装了上游技能。

**机器可读的权威清单是 [`MANIFEST.json`](./MANIFEST.json)**：上游锚点、每个包的追溯地址、以及每个文件的双哈希（本地 sha256 + git blob sha1）。本文件是它的人类可读视图；两者冲突以 `MANIFEST.json` 为准。

## 上游锚点（追溯地址）

| 项 | 值 |
|---|---|
| 仓库 | <https://github.com/heygen-com/hyperframes> |
| 许可 | Apache-2.0 · [LICENSE](https://github.com/heygen-com/hyperframes/blob/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/LICENSE) |
| 锁定 tag | `v0.10.12` |
| 锁定 commit | `6672e8ed841b177cbe41c8282f1bfa61d9e068fc` |
| commit 永久链接 | <https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc> |
| 上游技能根目录 | [`skills/`](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills) |
| 装入方式 | `npx skills add heygen-com/hyperframes`（核心集 6 个） |

**追溯到单个文件**：清单里每个文件都记了 `blob_sha1`，它与 GitHub tree API 的 blob sha 同口径，所以能直接换算成永久链接：
`https://github.com/heygen-com/hyperframes/blob/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/<包名>/<文件路径>`

## 已 vendor 的包（核心集 6 个）

| 本地路径 | 上游路径 | 上游地址（锁定 commit） | 文件 | 体量 | 职责 |
|---|---|---|---:|---:|---|
| `vendor/hyperframes/` | `skills/hyperframes/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/hyperframes) | 87 | 1.17 MiB | **渲染契约与工作循环**（`data-*` 语义、`window.__timelines`、字体规则、故事/规格/审片流程）——任何 HyperFrames 合成问题先读它 |
| `vendor/hyperframes-cli/` | `skills/hyperframes-cli/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/hyperframes-cli) | 14 | 133 KiB | CLI 命令面：脚手架、查帧、改时间轴、预览、渲染、分享、失败恢复 |
| `vendor/hyperframes-registry/` | `skills/hyperframes-registry/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/hyperframes-registry) | 13 | 83 KiB | 450+ 现成 block：转场、叠层、标题、动效字幕、图表、地图、3D、镜头运动 |
| `vendor/media-use/` | `skills/media-use/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/media-use) | 139 | 2.10 MiB | 素材层：音乐、音效、图片、图标、logo、配音、头像、生成视频、转写、抠像、调色、混音（含 17 个音效资产） |
| `vendor/reverse-any-video/` | `skills/reverse-any-video/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/reverse-any-video) | 5 | 23 KiB | 把任意外部视频重建为可编辑工程，逐帧比对 |
| `vendor/style-sampling/` | `skills/style-sampling/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/style-sampling) | 2 | 16 KiB | 五种成片风格（Collage / Finance / Animated Science / 3D Brand / 3D True Crime） |

合计 **260 文件 / 3.51 MiB**（体量取自 `MANIFEST.json` 的 `bytes` 字段），与上游逐字节一致（`verify` 校验 0 差异）。

**发包通道的一处特殊处理**：上游 `media-use` 包里有一个 `.gitignore`（内容 `eval-report.html`）。
npm 发包会**强制剥离**这类文件名（实测 `.gitignore` / `.npmrc` / `.npmignore` / `.DS_Store` 一律不进 tarball，
`package.json` 的 `files` 点名也没用）—— 它在仓内（git）完整，但**装到用户机器上会缺**。
所以清单的 `npm_stripped_files` 段内联了它的内容，装机时由安装器**按声明还原**（内容与上游逐字节一致）。
装机后跑 `verify` 应为 **260 文件 / 0 差异**；若报缺件，说明装的是没带还原逻辑的旧版安装器。

## 上游有、但本技能没 vendor 的包

上游 `skills/` 共 9 个包，核心集 6 个已 vendor，另外 3 个是上游的**按需技能**，本技能不依赖，列在这里是为了**清单完整**（将来要用可一键补进来）：

| 上游包 | 上游地址 | 文件 | 未 vendor 的原因 |
|---|---|---:|---|
| `skills/figma/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/figma) | 4 | 需要 Figma 链接时才用 |
| `skills/remotion-to-hyperframes/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/remotion-to-hyperframes) | 77 | 迁移 Remotion 工程时才用 |
| `skills/slideshow/` | [查看](https://github.com/heygen-com/hyperframes/tree/6672e8ed841b177cbe41c8282f1bfa61d9e068fc/skills/slideshow) | 2 | 产出是可导航演示稿，不是 MP4 |

## 同步命令（后续改进跟着上游走）

工具：`scripts/sync-vendor.mjs`（零依赖 Node ESM）。**先看清单再动手，别手改 vendor。**

```bash
# 1. 看上游有没有新版本（2 次 API 调用，不下载整包）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/sync-vendor.mjs" check

# 2. 校验本地文件是否偏离清单（发现本机手改）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/sync-vendor.mjs" verify

# 3. 同步到新版本：先 dry-run 看计划，确认后加 --yes 落盘
#    vX.Y.Z 换成 check 报出来的最新 tag（当前锁定 v0.10.12）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/sync-vendor.mjs" update --ref vX.Y.Z
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/sync-vendor.mjs" update --ref vX.Y.Z --yes

# 4. 手工改动过 vendor 之后，重新生成清单（让清单反映当前内容）
node "$HOME/.agents/skills/my-hyperframes-video-skills/scripts/sync-vendor.mjs" generate
```

`update --yes` 做六件事：下载上游 tarball → 解出 `skills/<包名>` → 覆盖 `vendor/<包名>` → 重写 `MANIFEST.json` 的上游锚点（tag / commit / 永久链接）→ **刷新清单里所有带 commit 的链接**（LICENSE、每个包的 `upstream_url`、`not_vendored` 的 URL）与 `not_vendored` 的文件数 → 逐文件重算哈希（`blob_sha1` 取自上游 tree API，`sha256` 取本地字节）。

`--ref` 是规范写法，`--tag` 是等价别名（两者都接受 tag 或 commit sha）。

**同步后必须跑一遍本技能的端到端验收**（`check` + `render`），确认上游改动没有破坏教学流水线；`verify` 要回到 0 差异。

`check` 用的是 git blob sha 比对（清单里 `blob_sha1` ↔ GitHub tree API 的 blob sha），所以**上游改了哪些文件能精确到文件级**，不用把整包下载下来比对。

## 规则：vendor 是上游原件，不改

**本目录里的文件是上游原件的逐字副本。发现错误、缺步骤或命令跑不通：**

1. 先提 issue 到上游 <https://github.com/heygen-com/hyperframes/issues>
2. **不要在本机直接改这份副本**——改了就变成「上游缺陷私有化」：上游的修复永远到不了这里，这台机器上的副本还是旧的，而且失效的样子是「守卫不拦了、统计归零」，没有报错没人会发现
3. 本机只做**配置接线与验证**，改动通过上面的 `update` 流程从上游拉进来

例外只有一个：本技能自己的编排层（`SKILL.md`、`scripts/`、`references/`、`assets/`）是自产的，可以改。

## 上游 CLI 的调用约定

上游技能把每条 `npx hyperframes <命令>` 都转发到 `vendor/hyperframes/scripts/plugin-cli.mjs <命令>`，它会取 npm 上 `hyperframes@>=0.9.80` 的最新版。

本技能**不走这条路**：自己的 `scripts/lib/hf.mjs` 直接定位本机已装的 CLI（见 `references/upstream.md`），因为 HyperFrames 硬性要求 Node ≥ 22.19，而 npm 每次拉包与全局 node 版本都可能对不上。两条路都通，**本技能内部一律用自己的**。
