# vendor 集成：把第三方技能装进技能里

本文件是**仓级约定**：技能要依赖**我们维护之外**的第三方技能包时，按这里的规矩集成。
自产的技能不适用——自产代码直接写进本仓 `skills/`，没有"上游/本地"之分。

## 0 适用与不适用

同时满足才用 vendor：

1. 依赖对象是**别人维护**的技能包或工具（我们不改它的代码）
2. 技能要**自包含**：装完即用，不依赖目标机器是否另装过那个包
3. 需要能**跟着上游更新**，且更新过程可追溯

**三种不适用的情况**（别硬套，套了就是假的可追溯）：

| 情况 | 为什么不适 | 怎么办 |
|---|---|---|
| 来源是**本机目录拷贝**、无可锁定的上游仓库/版本 | 清单里的 `pinned_commit` / `license_url` 只能靠编造 → 「可追溯」变成「看起来可追溯」；且没有上游可比对，`check` 无从判断新旧 | 留在 `references/vendor/`，用手写 `README.md` 登记**来源 / 版本 / 体积 / 更新步骤**（本仓 `fy-new-api-app-framework` 就是这种，见它的 `references/vendor/README.md`） |
| 只是**参考资料**，运行时不加载 | 能力依赖才需要「跟着上游更新」；参考资料要的是「抄的时候说清抄自哪」 | 同上，手工登记 |
| 上游**我们自己维护** | 没有「上游/本地」之分，改了直接改 | 直接写进本仓 `skills/`，不走 vendor |

## 1 目录规范

```
skills/<你的技能>/
├── SKILL.md                 自产正文
├── references/              自产细节
├── scripts/                 自产脚本（含 vendor 薄壳）
└── vendor/                  ← 上游原件，一个字节都不改
    ├── MANIFEST.json        机器可读权威清单（schema: vendor-manifest@1）
    ├── PROVENANCE.md        人类可读视图（来源 / 许可 / 锁定版本 / 追溯地址 / 同步流程）
    └── <包名>/…             上游包的逐字副本
```

两条硬规矩：

- **`vendor/` 放技能根，不放 `references/`**。`references/` 下每个 `.md` 都会被
  `validate_skill.py` 当成自产文档（孤立引用、行数预算、盘符路径都会命中）；
  技能根下的 `vendor/` 不进那套扫描，但它自己会被 `check-vendor.mjs` 管住。
- **`vendor/` 里不放本机路径、密钥、机器名**。上游原件该是什么样就什么样。

## 2 清单契约（`vendor/MANIFEST.json`）

```jsonc
{
  "schema": "vendor-manifest@1",
  "generated_at": "…",
  "upstream": {
    "repo": "owner/repo",
    "repo_url": "https://github.com/owner/repo",
    "license": "Apache-2.0",
    "license_url": "https://github.com/owner/repo/blob/<commit>/LICENSE",
    "pinned_tag": "v1.2.3",
    "pinned_commit": "<40 位 sha>",
    "pinned_ref_url": "https://github.com/owner/repo/tree/<commit>",
    "skills_root": "skills/",          // 上游包里技能所在的目录
    "installed_at": "…"
  },
  "not_vendored": [                    // 上游有、本技能不装的包，每条都要写理由
    { "name": "figma", "upstream_path": "skills/figma", "reason": "按需技能，本技能不依赖" }
  ],
  "npm_stripped_files": [              // npm 发包强制剥离的文件，内容内联，装机时还原（见 §6）
    { "package": "pkg", "path": ".gitignore", "size": 17, "sha256": "…", "blob_sha1": "…",
      "content_b64": "…", "reason": "npm 会剥掉该文件名（.gitignore/.npmrc/.npmignore/.DS_Store）" }
  ],
  "packages": [
    {
      "name": "pkg",
      "local_path": "vendor/pkg",      // 相对技能根
      "upstream_path": "skills/pkg",   // 相对上游仓库根
      "upstream_url": "https://github.com/owner/repo/tree/<commit>/skills/pkg",
      "files": 87,
      "bytes": 1222436,
      "contents": {                    // 每个文件两个哈希
        "SKILL.md": { "size": 1234, "sha256": "…", "blob_sha1": "…" }
      }
    }
  ]
}
```

**为什么记两个哈希**：`sha256` 只能证明"本地和清单一致"；`blob_sha1` 是 git blob 哈希，
与上游 GitHub tree API 的 `blob.sha` **同口径**，所以"上游改了哪些文件"两次 API 调用就能
精确到文件级，不必下载整包再 diff。

**★ `blob_sha1` 必须取自上游，不能本地算**：本地算的值会被"篡改载荷 → 重算清单"洗白
（详见 §3 与 §7 第 1 条）。清单里的 `blob_sha1` 是**上游 tree API 的权威值**，
`generate` 会逐文件核对本地字节与它是否一致，不一致就拒绝改写清单。

## 3 只读铁律

**不要改 `vendor/` 里的任何文件。**

上游有错、缺步骤、命令跑不通：**去上游提 issue**，不要在本机改副本。改了就变成
"上游缺陷私有化"——上游的修复永远到不了这里，本机副本还会随时间越来越旧，
而且失效的样子是"守卫不拦了、统计归零"，没有报错没人会发现。

真要临时绕过，用自己的旁路文件（自产的 `scripts/` 里），别动上游原件。

**"只读"要有机器判据，不能靠自觉**：门禁的 V2 比对"载荷 ↔ 清单"，
而清单里的 `blob_sha1` 又来自上游 —— 三段合起来才是"载荷 == 上游"，
缺一段就会变成自证（详见 §5 的分层说明）。

## 4 工具：薄壳 + 通用引擎

通用引擎住在 `skill-creator-v2/scripts/vendor-tool.mjs`（清单驱动、零依赖、任何技能都能用）。
**不要把引擎抄一份到自己的技能里**——抄了就是两份实现各自漂移。技能侧只放薄壳：

```js
// skills/<你的技能>/scripts/sync-vendor.mjs
// 职责只有两件：找到引擎 + 把参数透传过去（补上默认 --vendor <技能根>/vendor）
```

引擎放在 `skill-creator-v2` 里，所以用它要先装 `skill-creator-v2`（在技能 frontmatter 里
声明 `requires-optional: [skill-creator-v2]`：软依赖，缺了只影响"更新 vendor"，不影响"用技能"）。

### 前置依赖

| 需要 | 为什么 | 没有怎么办 |
|---|---|---|
| Node ≥ 18 | 引擎用顶层 `await` + 内置 `fetch` | 换高版本 Node |
| 网络 + GitHub API | `init` / `generate` / `check` / `update` 都要问上游 | `verify` 是**纯离线**的，可用于断网时校验本地与清单 |
| `GITHUB_TOKEN`（可选） | 未认证配额 60 次/小时；一次全量对账要多次 API 调用 | 设 `GITHUB_TOKEN` 走认证额度；配额用尽会明确报错，不会静默 |
| `tar` | `update` 解上游 tarball | Windows 自带 `tar`（bsdtar）；Linux/macOS 一般都有 |
| git | 只有**门禁**（V5/V7）需要，引擎本身不需要 | 门禁会如实说"该项跳过"，不会报通过 |

### 命令（可直接复制）

引擎在 `skill-creator-v2` 技能目录下；`<技能根>` 指你的技能目录。

```bash
# 引擎路径：仓内检出 = skills/skill-creator-v2/scripts/vendor-tool.mjs
#           装机布局 = ~/.agents/skills/skill-creator-v2/scripts/vendor-tool.mjs
TOOL=~/.agents/skills/skill-creator-v2/scripts/vendor-tool.mjs
VENDOR=<技能根>/vendor

# ① 建清单骨架（只写清单，**不落载荷**）
node "$TOOL" init --vendor "$VENDOR" --upstream owner/repo --ref v1.2.3 --package pkg-a --package pkg-b

# ② 从上游同步载荷（先 dry-run 看计划，确认后 --yes 落盘）
node "$TOOL" update --vendor "$VENDOR" --ref v1.2.3            # 出计划，不落盘
node "$TOOL" update --vendor "$VENDOR" --ref v1.2.3 --yes      # 落盘 + 重写清单

# ③ 联网对账：载荷 vs 上游 pinned commit（逐文件）+ 上游有没有新版
node "$TOOL" check --vendor "$VENDOR"

# ④ 离线校验：载荷有没有偏离清单
node "$TOOL" verify --vendor "$VENDOR"

# ⑤ 重新生成清单（**必须与上游逐文件对账通过**，否则拒绝改写）
node "$TOOL" generate --vendor "$VENDOR"
```

> **顺序不能反**：`init` 不落载荷，`update --yes` 才落。
> 只想刷新清单时用 `generate`，但它会先检查「载荷是否偏离现有清单」——
> 有漂移就报错退出（那说明有人动过载荷，不该由 generate 掩盖）。

### 子命令一览

| 子命令 | 作用 | 要网络 | 会不会写文件 |
|---|---|---|---|
| `init` | 新建清单骨架（上游坐标 + 包清单） | 是 | 写清单 |
| `update` | 从上游同步（`--yes` 才落盘，默认出计划） | 是 | 载荷 + 清单 |
| `check` | 载荷 vs pinned commit（文件级）+ 上游有没有新版 | 是 | 否 |
| `generate` | 与上游逐文件对账后重算清单 | 是 | 清单 |
| `verify` | 离线校验：载荷有没有偏离清单 | 否 | 否 |

**退出码与 `ok` 字段永远一致**——否则调用方一 `&&` 就把失败串过去了：

| 命令 | 退出 0 | 退出 1 |
|---|---|---|
| `verify` | 无漂移 | 有漂移（`ok:false`） |
| `check` | 载荷与 pinned commit 一致 | 不一致（`ok:false`） |
| `generate` | 与上游逐文件对账通过并已重写清单 | 有漂移或与上游不一致 → **拒绝改写清单** |
| `update` | 落盘成功 | 下载 / 解包 / 对账失败 |

`check` 的 `up_to_date` 是**三态**：`false` = 确定不是最新、`true` = 确定是最新、`null` = **问不到**（上游没有 GitHub Releases 时 `/releases/latest` 恒 404——没问到不能报「已是最新」）。`newer_available` 同理，问不到时是 `null`。

## 5 门禁：不可变性下沉机器判定

仓级门禁 `scripts/check-vendor.mjs`（已挂 `npm run check`）判八项：

| 编号 | 判什么 | 命中说明 |
|---|---|---|
| V1 | 清单合规 | schema、必填字段；**双哈希齐全且格式合法**（sha256 64 位、blob_sha1 40 位、size 非负整数） |
| V2 | 载荷只读 | 文件重算 sha256 与清单不符 = 上游原件被手改 |
| V3 | 无未登记私货 | 包目录里出现清单外的文件；**vendor 根层只允许 MANIFEST.json / PROVENANCE.md 与清单登记的包目录**——根层的**文件与目录都要查**：只查文件的话，一个未登记目录连同里面全部内容对八项检查完全隐形 |
| V4 | 漏记有据 | `not_vendored` 每条都要写「为什么不 vendor」 |
| V5 | 不被忽略 | 载荷文件命中 `.gitignore` → 克隆后缺件、本机却正常 |
| V6 | 路径不逃逸 | `local_path` 必须落在 vendor 目录内 |
| V7 | 入库字节不变 | 清单里的 `blob_sha1` ≠ git 实际入库的 blob sha = 入库时被行尾归一改过 |
| V8 | 人类视图在场 | `vendor/PROVENANCE.md` 必须存在 |
| V9 | 剥离文件已声明 | 载荷里出现 npm 发包会剥掉的文件名（`.gitignore`/`.npmrc`/`.npmignore`/`.DS_Store`）而清单 `npm_stripped_files` 没声明，或声明的内联内容与载荷不一致 → **装完必然缺件** |

**三层分工，别混**（这一层是整个机制的关键）：

| 层 | 回答什么 | 谁负责 | 要网络 |
|---|---|---|---|
| 门禁 V2/V7 | 载荷 == 清单、清单 == 入库字节 | `check-vendor.mjs` | 否 |
| 引擎 `generate`/`check` | 清单 == 上游 pinned commit | `vendor-tool.mjs` | 是 |
| 门禁 V5/V7 依赖 git | 克隆后会不会缺件 / 会不会被改写 | `check-vendor.mjs` | 否（要 git） |

**只有三层合起来才是「载荷 == 上游」**。少一层就退化成自证：只做 V2 时，
「篡改载荷 → 重算清单 → V2 全绿」——守卫被自己生产的数据解除。
所以 `generate` 必须联网对账后才肯改写清单。

自己改完 vendor 相关的东西，也要能一条命令自证：

```bash
node scripts/check-vendor.mjs             # 全仓
node scripts/check-vendor.mjs --selftest  # 门禁自身夹具（含真 git 仓端到端子用例）
```

### V7 与 `.gitattributes`：载荷必须逐字节入库

仓根 `.gitattributes` 里有一条**硬规则**：

```
skills/*/vendor/** -text
skills/*/references/vendor/** -text
```

`-text` = 不做任何行尾归一/转码，git 按字节存。**必须有它**：否则 `* text=auto eol=lf`
会在入库时把上游的 CRLF 文本文件归一成 LF，提交出去的字节 ≠ 上游字节 →
克隆后 `verify` 报「被改过」，而本机一直是绿的 —— 载荷从「上游原件」退化成
「上游的近似物」，且只有克隆后才发现。V7 就是这条规则的机器兜底：
它比对的是**清单里的 blob_sha1**与**git 实际入库的 blob sha**，
两者不等就说明中间被谁改写了（未提交的文件跳过，等提交后再判）。

### V5 的两个坑（Windows 上尤其）

1. `git check-ignore --stdin` 对含反斜杠的路径输出 **C 风格带引号**的
   `"D:\\workspace\\..."` <!-- doc-hygiene:allow --> —— 直接当路径用，成员判定恒 false，V5 从不可能触发。
   解法：`-z`（NUL 分隔、不加引号）。
2. `-z` 会**同时**把 `--stdin` 的输入分隔符从换行改成 NUL —— 喂换行的话
   git 会把整段当成一个路径，于是「一个都没被忽略」，退出码 1，看着像正常态。
   解法：输入也用 NUL 分隔。
3. 退出码语义：0 = 有路径被忽略，1 = 一个都没有（**正常态**），≥2 = 环境错误。
   把 128 当 0 处理 = 「静默降级报成通过」。

## 6 打包与安装

- `vendor/` 在 `skills/` 下，**跟着 npm 包一起分发**（`package.json` 的 `files` 白名单含 `skills/`）——
  所以装机后技能自包含、离线可用。
- 安装仍走仓内既有机制：`npx holy-agents-kits@latest install <技能> --force`，
  装完逐文件 sha256 核对。**禁止从工作树手工 cp**。
- 载荷体积计入技能体积。自己心里有个数：**单技能 vendor 载荷建议 < 10 MB**；
  超了就先问"这个包真的需要进仓吗"，能按需拉取就别整坨入库。

### npm 发包会剥掉的文件（V9 管的就是这件事）

npm 发包（`npm pack` / `npm publish`）会**强制剥离**若干文件名，**在 `package.json` 的
`files` 里点名也没用**。实测（2026-12-04）：

| 文件名 | 进 tarball？ |
|---|---|
| `.gitignore` | ❌ 被剥 |
| `.npmrc` | ❌ 被剥 |
| `.npmignore` | ❌ 被剥 |
| `.DS_Store` | ❌ 被剥 |
| `.gitattributes` | ✅ 保留（名字像但没被剥） |

上游包里只要有一个 `.gitignore`，它就**进不了 npm 包** → 装完必然缺件 → 清单说它在、
磁盘上没有 → `verify` 报漂移、`check` 报 `added` → **「装完即用 + 与上游一致」两条承诺同时失真**，
而且失效的样子是"一切照跑，只是那个文件不见了"。

**约定**：这类文件在清单的 `npm_stripped_files` 里**内联内容**声明：

```json
"npm_stripped_files": [
  { "package": "media-use", "path": ".gitignore", "size": 17,
    "sha256": "…", "blob_sha1": "…", "content_b64": "…",
    "reason": "npm 发包强制剥离该文件名，内容内联在清单里，装机时还原" }
]
```

- **仓内安装器**（`bin/cli.js`）装完技能后，会按声明把这些文件**还原**到
  `<技能>/vendor/<包>/<路径>`——还原内容就是上游原件，sha256 与清单一致。
- **`update --yes`** 会自动维护这份声明：上游改了内容就重算内联内容，上游新出现这类文件就自动补声明。
- **门禁 V9** 兜底：载荷里出现会被剥掉的文件名而没声明、或声明内容与载荷不一致 → 命中。
  规则进机器，不靠人记。

> 注意：`npm pack` 的剥离只影响 **npm 通道**。仓内（git）是完整的——
> 所以「仓内 verify 通过」不等于「装机后 verify 通过」，**两条通道都要验**。

## 7 已知坑（每条：当时以为 → 实际是 → 教训）

| 当时以为 | 实际是 | 教训 / 处置 |
|---|---|---|
| `generate` 是"刷新清单"的日常动作 | 它是**从载荷反推清单** ⇒ 篡改载荷后跑一次 generate，门禁就全绿（守卫被自己生产的数据解除） | `generate` 必须与上游 pinned commit 逐文件对账，不一致就**报错退出**；门禁 V2 只是三段中的一段 |
| `check` 看到"上游 tag 没变"就等于"载荷是好的" | 同 tag 短路让「载荷是否还对」整个盲掉 —— 载荷被改了也报 up_to_date | `check` 永远比 pinned commit 的文件级差异，tag 比较只是附带信息 |
| `git check-ignore --stdin` 的输出就是路径 | 含反斜杠时是 **C 风格带引号**的串；`-z` 还会把**输入**分隔符改成 NUL | 用 `-z` + NUL 分隔输入 + 仓库相对正斜杠路径；退出码 0/1/≥2 分别对待 |
| git 不可用时 V5 会自动跳过 | 退出码 128 穿透，集合为空，**结论行照样写"未被 gitignore"** | 结论行只陈述**实际跑了**的检查；跳过的项必须写"跳过"，不许报 OK（gate-craft 铁律 5） |
| selftest 注入假 ctx 就等于测了 V5 | 坏掉的正是 `collectIgnored` 那一层，selftest 一次都没调它 → "夹具全过"是假绿 | selftest 必须含**真 git 仓**端到端子用例 |
| 工具在入口无条件 `mkdir` 目标目录 | 会在**当前工作目录**凭空造出空 `vendor/`；空目录 git 看不见 → 提交内容看着没问题，死引用门禁却因「首段目录存在」放行后续判定、对不存在的文件报**假红** | 读命令不许碰文件系统，只有 `init`/`update` 建目录；其余子命令要求目录已存在 |
| 上游包里带 `.gitignore`（如忽略某个生成物） | 提交时若该生成物在载荷里就会被 git 吞掉 → V5 会抓；真需要保留就在仓根加例外规则 | V5 是机器兜底，但例外要显式登记 |
| 上游包里带盘符路径示例 | 那是上游文档的一部分，留在 `vendor/` 里没问题（自产文档才受盘符门禁约束） | 仓根 `standards.json` 的 `doc_hygiene.exclude_globs` 已排除 `skills/*/vendor/*` 与 `skills/*/references/vendor/*` |
| `references/` 下塞 vendor 也能用 | 它会被 `validate_skill.py` 当自产文档扫：孤立引用 + 行数预算（实测 `fy-new-api-app-framework` 76 条 warn） | 载荷放技能根 `vendor/`，自产文档才放 `references/` |
| 上游改了包内文件名 | `check` 会报 `added`/`removed` | `update --yes` 会连同清单一起重写（**不用再跑 `generate`** —— 载荷换新、清单还是旧时的漂移闸会把它拒掉）；之后跑端到端验收 |
| 用 commit sha 同步也能写 `pinned_tag` | 留旧 tag + 换新 commit ⇒ 清单自相矛盾，`check` 会误报 up_to_date | 只有 ref 确实是 tag 时才更新 `pinned_tag`，否则置空 |
| 清单里的 `local_path` 指向 vendor 之外 | 会被路径穿越利用 | V6 会抓；引擎侧也有真包含判定兜底 |
| `update` 落盘后回调 `generate` 重算清单 | `generate` 的第一道闸正是「载荷 vs 现有清单」的漂移检查，而此刻载荷已是上游新版、清单还是旧版 → 必然误报漂移并拒绝写盘；用户还被指向一条**刚失败过的**补救命令 | `update` 直接调 `buildPackages`（与 generate 同一份合成逻辑，只是不含漂移闸），并**一次性刷新所有带 commit 的链接**（LICENSE、每个包的 `upstream_url`、`not_vendored` 的 URL）与 `not_vendored` 的文件数 |
| V3 根层只列文件不列目录 | 往 `vendor/` 根层塞一个目录（连同里面的私货）→ 门禁 exit 0，仍宣称「无未登记私货」；文档写「根层只允许两个文件」而实现只管文件 = **口径强于实现** | 根层检查列出**文件 + 目录**，目录白名单 = 清单登记的包目录；自检补「未登记目录」用例 +「登记包目录放行」反向用例 |
| `check` 取上游最新 release 失败时 | `newerAvailable` 初值 false → 问不到却报 `up_to_date: true`（「已是最新」） | 问不到就是**未知**：`newer_available` / `up_to_date` 置 `null`，不报 OK |
| `resolveRef` 只认 tag | `update --ref <commit sha>` 打 `/git/ref/tags/<sha>` → 404，连带 `tarballUrl` 的 sha 分支永远走不到（死代码），而文档还写着「用 commit sha 同步」 | `resolveRef` 认 40 位十六进制的裸 sha，直接当 commit 用 |
| 工具 `ok:false` 却退出 0 | `verify` 发现漂移、`check` 发现载荷不符都退 0 → 调用方 `cmd && next` 把失败串过去了 | `ok` 字段与退出码绑定：ok=false 必须退非零 |
| 上游包里的 `.gitignore` 跟着 vendor 进了仓，装完也在 | npm 发包**强制剥离** `.gitignore`（还有 `.npmrc`/`.npmignore`/`.DS_Store`），`files` 白名单点名也没用 → tarball 里没有它 → 装完缺件 → `verify` 报漂移、`check` 报 `added`；而**仓内 verify 是绿的**（git 不剥）—— 只验仓内等于没验装机通道 | 这类文件在清单 `npm_stripped_files` 里内联内容声明，装机时按声明还原；门禁 V9 兜底（未声明 / 内容不符即命中）；`update` 自动维护声明。**npm 通道与 git 通道都要验** |

## 8 选型留痕（复用优先，AGENTS.md 明文要求）

动手自建前先出一份**现成方案清单**（能干什么 / 许可 / 活跃度 / 代价），再决定
「复用 / 组合 / 自建」，并把理由写进工件。本仓的实例（教学视频技能）：

| 候选 | 能干什么 | 许可 | 活跃度 | 代价 | 结论 |
|---|---|---|---|---|---|
| `nexu-io/html-video`（4,978★） | html2Video 元层 | Apache-2.0 | 有维护 | 它只是**元层**，底层仍要另找引擎 | 不用 |
| `heygen-com/hyperframes`（95,405★） | HTML 原生、确定性渲染的**引擎**；同仓带 9 个官方技能包 | Apache-2.0 | 2026-12 仍在推代码，topics 含 `agent-skills` / `html-to-video` / `gsap` / `mcp` | Node ≥ 22.19 硬门槛；中文字体要自带 `@font-face`；官方包按需取 | **采用**：自包含 + agent 原生 + 可进 CI |

**留痕要落在哪**：选型结论进「选型决策表」类的单一权威文档；本仓这类的表在
`idea-backend` / `vscode-backend` 的 `references/` 里。**不要**在每个技能里各写一份。
