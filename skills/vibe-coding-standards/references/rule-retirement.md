# Rule 文件退役迁移指南

> 触发：仓库里发现 rules/*.mdc、.cursorrules、CLAUDE.md 规则堆、rules/ 目录，或用户说「规则太乱」「规则收敛」。
> 结论一句话：Rule 作为独立**层**退役；每条旧规则按归宿判定表分流到四归宿之一，原文件删除、语义不丢。

---

## 一、为什么退役（一句话版）

- Rule 文件把**领域规则、通用铁律、机器可验证规则、参考资料**混在同一层，归宿不清 → 复制蔓延、改一处漏三处。
- always-on 加载的 Rule 堆叠吃掉指令预算（模型可靠遵循约 150–200 条，框架已占约 50），领域规则本可按需加载。
- prose 写了没人机器验证 →「AGENTS.md is guidance, not enforcement」，可验证的必须进门禁。

---

## 二、分流判定表（逐条过）

对存量 Rule 的每一**规则文本单元**（口径裁定 → [legislation-protocol.md](legislation-protocol.md) §二）依次问：

```
1. 机器可验证吗？（计数 / 文件存在性 / 配对约束）
   → 是：写成门禁脚本（骨架 → [gate-authoring.md](gate-authoring.md)），prose 删除、原位留一行指针

2. linter / formatter / hook 已经在管吗？
   → 是：不迁移 prose，直接删（机器已有抓手，重复治理必漂移）

3. 跨领域 + always-on + 不可逆/安全类？
   → 是：进 AGENTS.md Non-negotiables（≤5 条；已满时合并措辞或降级到领域 skill，不超编）

4. 只在某个领域生效？
   → 是：迁入对应 skill 的 Constraints 节（MUST/NEVER 成对，工艺 → [rule-craft.md](rule-craft.md)；
        该 skill 不存在且值得建 → 按 skill-creator-v2 建，触发词写穷举）

5. 纯参考示例 / 长代码？
   → 是：迁 references/，原位留指针

6. 以上都不是（描述性文字、历史说明）？
   → 不是规则，删除或并入对应文档的叙事部分
```

---

## 三、迁移步骤（6 步）

| 步 | 动作 | 卡点 |
| --- | --- | --- |
| 1 | 盘点：列全 Rule 文件 + 每文件规则条数 + 行数基线 | 冻结基线，只对比不重估 |
| 2 | 逐条判归宿：按 §二判定表产出「条目 → 去向」清单 | 清单须人过目后才动手（提议权） |
| 3 | 迁移：写门禁的写门禁、进 skill 的进 skill、进 AGENTS.md 的进 Non-negotiables | 语义保真三向校验（→ [verification.md](verification.md)），只迁移不增删语义 |
| 4 | 删原文件：整个 rules/ 目录、.cursorrules 等 | 删除前确认清单与迁移产物对得上；git 可回滚 |
| 5 | 复核：三向校验 + 门禁回归 + 死引用扫描 | 不采信执行方自检 |
| 6 | 记账：CHANGELOG 记破坏性变更；README/索引里的 Rule 引用同步更新 | 引用旧路径的地方全部改指新归宿 |

---

## 四、.mdc frontmatter 特有内容的处置（归档）

| 旧字段 | 新体系的对应物 |
| --- | --- |
| `alwaysApply: true` | 归宿决定加载：通用铁律 → AGENTS.md（天然 always-on）；领域 → skill description 触发词 |
| `alwaysApply: false`（按需） | skill 的按需加载天然覆盖；触发词写穷举 |
| `description`（触发描述） | skill frontmatter 的 description；AGENTS.md 铁律不需要 |
| globs / 路径限定 | 工具原生层机制（如 `.claude/rules` paths、`.cursor/rules` globs）——仓库不维护，工具层只做指向 AGENTS.md 的转发指针 |
| `enabled` / `updatedAt` / `provider` | 无对应物，迁移时丢弃（git 历史即台账） |
| Manual（@mention） | 用户手动调 skill / 读文件，无需配置 |

---

## 五、口径与红线

1. **只迁移，不增删语义**——例外仅「新旧格式永久互斥」的接替改写，且必须向人披露。
2. **出处字段随迁**——旧规则的来源括注整段迁到新位置的「出处:」字段，不是复制。
3. **≤5 铁律不超编**——AGENTS.md Non-negotiables 满员时：合并同类、或把候选降级到领域 skill，不许挤占。
4. **退役 ≠ 丢工艺**——规则编写工艺继续有效（→ [rule-craft.md](rule-craft.md)），门禁下沉工艺继续有效（→ [gate-authoring.md](gate-authoring.md)）。
5. **工具原生规则层不归仓库管**——`.cursor/rules`、`.claude/rules` 是工具机制；仓库口径是「不维护 Rule 工件」，工具层文件保持为一层指向 AGENTS.md 的转发指针即可。
