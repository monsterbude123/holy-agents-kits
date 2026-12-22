# 跨仓漂移协调清单（issue #158）

> 本清单是 kits 仓与 npm 打包侧技能双源 SHA256 漂移的**本地侧**协调记录。
> 2026-12-22 立（issues #156 / #158）。fork 仓（854771076/new-api）侧本轮**未动**，
> 下列 fork 侧动作是待办清单，转交 fork 维护者执行。

## 1. 跨仓重复的文件

| 文件 | kits 仓（事实源） | npm 包分发的安装副本 |
|------|------------------|---------------------|
| `skills/fy-newapi-cli/SKILL.md` | 同名路径 | 消费项目 `.agents/skills/fy-newapi-cli/SKILL.md` |
| `skills/fy-newapi-cli/references/*.md` | 同名目录 | 同名副本 |
| `skills/fy-new-api-app-framework/SKILL.md` | 同名路径 | 消费项目 `.agents/skills/fy-new-api-app-framework/SKILL.md` |
| `skills/fy-new-api-app-framework/references/**`、`scripts/**` | 同名目录 | 同名副本 |

分发机制：npm 包 `@aswless_854771076/fy-newapi-cli`（fork 仓打包侧）经
`cmd/fy-newapi-cli/npm/scripts/prepare-skill.js`（`SKILLS` 数组
`['fy-newapi-cli', 'fy-new-api-app-framework']`）把安装副本写入消费项目的
`.agents/skills/`，每次 CLI 变更都会重写。两源之间没有同步机制，且已实际漂移
（issue #158 记录过两侧 SHA256 不一致；该处数值随本轮修订已过期，按 §4 命令重算）。

## 2. 权威方（SSOT）

**holy-agents-kits 仓 `skills/` 目录是技能文档唯一事实源**。fork 仓打包侧是消费方：
发布时应从本仓取技能正文（钉明确 commit/tag）打包，不得在 fork 仓内维护第二份正文，
也不得把安装侧的手改回写权威。

## 3. fork 仓侧需执行的动作（本轮未做）

1. 改造 `prepare-skill.js`（或发布流程）：打包时从 holy-agents-kits 仓的钉定
   commit 拉取技能正文，替代仓内自带副本。
2. 过渡期替代方案（§3.1 落地前）：任何技能修订必须与 prepare-skill.js / 打包在
   同一变更内落地，两侧同步。
3. 每次发布前跑 §4 校验命令；同一文件两侧 SHA 不一致即漂移，阻断发布。
4. 发现安装副本被手改：一律以 kits 仓为准重打包覆盖；真实修订改 kits 仓源头。

## 4. 校验命令（SHA256 对账）

kits 仓侧（事实源，仓根执行）：

```bash
sha256sum skills/fy-newapi-cli/SKILL.md
sha256sum skills/fy-new-api-app-framework/SKILL.md
```

npm 包 / 安装副本侧（安装 `@aswless_854771076/fy-newapi-cli` 后，消费项目根执行）：

```bash
sha256sum .agents/skills/fy-newapi-cli/SKILL.md
sha256sum .agents/skills/fy-new-api-app-framework/SKILL.md
```

Windows PowerShell 等价：`Get-FileHash <path> -Algorithm SHA256`。
同一文件两侧输出不一致 = 漂移。

## 5. 本轮本地已做的口径落地（kits 仓侧，2026-12-22）

- SSOT 口径成文：`SKILL.md` § Documentation Boundaries (SSOT)（哪个事实住哪、谁引用谁）。
- fy-newapi-cli 通用面收口（issue #155）：正文与 references 摘除 fork 私有命令面
  （plan/product/oauth-app、billing:* scope）、fork 仓路径与 fork-only 说明，
  跨仓漂移面随之缩小；fork 私有细节保留在本仓 git 历史（fy-newapi-cli references
  收口前最后完整版本 = commit `462c5652f3078323d5c514caed5088bd4ac3636a`）。
- outfit-demo 参考实例外迁改为 git 历史档案（issue #157）：133 文件子树移出工作树，完整快照
  保留在本仓 git 历史（最后完整版本 = commit `62b4231efe82709d90d42a09005f9d15bd0bb1e0`），
  原位置仅留指针（`../web/outfit-demo/README.md`，含恢复命令）；零新增维护面，不建 tag 或 ref。
- 事实源侧当前 SHA256（2026-12-22 修订后，fork 侧对账基准）：

| 文件 | SHA256（kits 仓） |
|------|-------------------|
| `skills/fy-newapi-cli/SKILL.md` | `9bd335cb98319b824368f95bc80d66b81c89936cfa73abba38366e1584f6a6e6` |
| `skills/fy-new-api-app-framework/SKILL.md` | `b30d126ae55aaf07c717135ac0b0c29c748c11b609f2947445804468a1bf44ba` |

## 6. 状态

- issue #158 保持**开放**（PR 只 Refs 不关闭）：§3 的 fork 仓侧动作待转交 fork 维护者。
- 本清单落技能 references；口径变化时随 `SKILL.md` § Documentation Boundaries 同步更新。