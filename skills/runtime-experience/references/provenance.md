# 来源与许可追溯

## Kits 所有权

RX-A 在 Kits 登记的状态为 `adopted`，仅指本阶段登记的所有权、来源追溯和阶段边界材料。Runtime Experience 能力及其检查由 Kits 拥有和维护；上游仓库与参考 commit 仅用于来源归属和历史追溯，不是运行时依赖、验证基准或检查权威。此状态不表示来源仓的全部行为已被采用或验证。

## 来源

- 来源仓：https://github.com/monsterbude123/self-improving-like-systems
- 参考 commit：`e106b5744d06ef441ad02190b87c0d0af6ab3ca0`
- 来源的 `package.json` 在该 commit 声明 `MIT` 许可；来源仓没有独立 `LICENSE` 文件。
- 该 commit 只用于追溯来源，不是 Kits 运行时 SHA 锁。

## 许可

本目录的 [LICENSE](../LICENSE) 保留 MIT 许可正文与来源归属。来源仓的 `package.json` 在参考 commit 声明 MIT 许可；该许可和归属记录不表示来源仓的全部行为已被移植或验证。

## 差异说明

RX-A 仅建立 `skills/runtime-experience/` 的 Kits-owned Skill 登记、来源追溯和阶段边界。没有复制或调用来源仓运行时代码、测试入口或 validator。Kits Harness 的 opt-in checker 调用本仓 `scripts/check-skill.mjs runtime-experience`，该检查由 Kits 维护。

事件捕获、Entry/Event 契约、项目身份与隔离、Guard 与晋升、项目初始化和启用、来源仓退役及真实项目迁移均不属于 RX-A，也未在本批实现。
