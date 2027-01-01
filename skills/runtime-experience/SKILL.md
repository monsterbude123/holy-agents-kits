---
name: runtime-experience
description: "Kits 自有 Runtime Experience 可选能力的所有权与阶段边界说明。讨论其来源、许可或后续能力批次时使用。"
license: MIT
owns: [runtime-event-capture]
requires-skills: []
requires-optional: []
---

# runtime-experience

Runtime Experience 是由 Kits 持有和维护的可选能力。当前包含 RX-D Kits-owned Event capture，实现位于本技能的 `scripts/` 中；真实项目 hook 与启用流程尚未接入，跨进程并发及非 Windows 或网络文件系统上的原子性尚未验证。

## 当前阶段

RX-D 已实现并独立验证可选的 Event capture，默认关闭且调用方需显式启用。读-合并-写只在单个 JavaScript event loop 内同步串行，跨进程和 worker thread 并发协调未实现；非 Windows 和网络文件系统上的原子替换尚未验证。

后续批次已裁定的方向如下，不能据此声称功能已存在：

- Guard 只有经过人工批准后才可转为阻断。
- Guard 自身失败时统一 fail-open。
- 项目身份与数据隔离由本能力负责，并按项目本地生成和验证。

## 来源与许可

来源、参考 commit、许可和差异记录在 [references/provenance.md](references/provenance.md)。该能力及其检查由 Kits 拥有和维护；上游仓库与参考 commit 仅用于来源归属和历史追溯，不是运行时依赖或检查权威。

## 验证

在仓库根运行现有的单技能校验入口；它会校验本技能并运行 [scripts/test/ownership.test.mjs](scripts/test/ownership.test.mjs)。

## 变更边界

实现后续阶段前，先按该阶段的文件清单、验收和回滚条件工作。修改字段契约时，同批更新对应判据；本阶段没有字段契约或项目数据。

> 反馈：本技能来自 [holy-agents-kits](https://github.com/monsterbude123/holy-agents-kits)。发现错误、缺步骤或命令跑不通，直接开 issue：https://github.com/monsterbude123/holy-agents-kits/issues/new
