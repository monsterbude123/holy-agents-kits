# Markdown 引用层口径 —— 行内代码路径串不是符号（2026-12-11 收口，issue #127）

> 本文回答一个具体问题：「能不能改写 markdown 正文里的路径引用」。本技能的 L0-L5 全部按
> **符号身份**定义（判据见 tiers.md），markdown 正文行内代码里的路径串不是符号 ⇒ **任何一档都不落**。
> 五条腿（BifrostMCP / agent-lsp / codegraph / 直连 LSP / vsc-lsp-mcp）均无 markdown 语言服务器
> ——按纪律写清「无此能力 + 可核对的来源」，不写印象。缺口行在 runtime.md 档位表（`L2@markdown`）。

## 三层形态与判定

| 层 | 形态 | 口径 |
|---|---|---|
| A 语法层 | `[x](./runtime.md)` 形态的链接 / wiki-link | **指路现成轮子，不自建**：Marksman（markdown LSP，README 明写提供 rename refactoring / find references / diagnostics，支持 wiki-link 与 reference link）、lychee（死链；`--include-verbatim` 只在 pre/code 段找链接，`--include-wikilinks` 需 `--base-url`）、remark-validate-links（AST 校验，mdast 有 `InlineCode` 节点）。**未穷举其它 markdown LSP**，不宣称「唯一」 |
| B 正文层 | 行内代码里的裸路径 + `:NN` 行号坐标 | 本技能可收**判定内核**（判断某个 token 到底该不该改——无现成轮子，ast-grep 这类工具是改写层不是判定层）；改写层指路 ast-grep（源码树含 Markdown 语言模块，feature `tree-sitter-md`）/ mdast `InlineCode` |
| C 围栏层 | 围栏代码块内的示意性举例 | **不应改**：这是举例不是引用；存在性探测兜底 ≠ 逻辑上排除 |

## B 层判定内核（四要件，缺一不可）

1. **只改写真实移动过的目标**：有本次搬迁的移动清单（旧→新），不做全仓猜测式替换；
2. **目标存在性探测**：改写后目标不存在即跳过并记 UNRESOLVED（防把引用改坏）；
3. **幂等**：同一输入第二遍跑必须 0 改动；
4. **UNRESOLVED 清单**：改不动 / 存疑的逐条列出交人裁决，禁静默吞掉。

> 工具化分批：判定内核四要件先落口径；脚本化收编（或接 ast-grep 这类改写层工具）另立 issue 逐件做，不一次做全。

## 证据边界

- 判据不覆盖 markdown：本笔修复前 `references/tiers.md` 全文 markdown 零命中（2026-12-11 实测，复现方式 = 对 91679be^（即 dba2789）的 tiers.md 跑 `grep -ci markdown`；本笔已加 `L2@markdown` 缺口行，现文含该字样属预期）；
- 脚手架不含 markdown：agent-lsp 上游 README 全文 30781 字节中 `markdown` / `marksman` 零命中，语言覆盖矩阵在其 `docs/reference/language-support.md`；
- 现成轮子能力口径按上游 README 原文切片核验（Marksman / lychee / remark-validate-links 13.1.0 / @ast-grep/cli 0.51.3，2026-12-11）；
- comby 上游本轮取不到（接口与 `git ls-remote` 均 Not Found），版本与发布节奏**未核**，正文不点名它（补审发现：原先两处顺带点名与自证「未核不提」矛盾，已按证据边界清出）。
