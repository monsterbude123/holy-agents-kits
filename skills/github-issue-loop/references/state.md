# 状态与幂等语义

状态目录默认 `<仓库根>/.tasks/github-issue-loop/`，可用 `--state-dir` 改。这些文件是**本机过程产物**：
目标仓库没有忽略 `.tasks/` 时，自行把该目录加进其 .gitignore，状态不入库。

## 文件清单

| 文件 | 写者 | 内容 |
|---|---|---|
| `issues-state.json` | `--mark-done`（唯一写者） | `{ "processed": [编号…] }` —— 已解决并闭环的 issue 编号，唯一事实源 |
| `pending-issues.json` | 每次检测（整文件重写） | 当前「open 且未记账」明细：number / title / url / updated_at / body（≤50k 截断） |
| `last-reviewed-commit.txt` | 审核轮（覆写） | 已审核到的完整 commit id（审核基线） |
| `review-reports/` | 审核轮 | 每轮报告 `<日期>-<HEAD短hash>.md` |

## 幂等语义

- **检测只读**：不改 `issues-state.json`，重复运行输出一致（测试保证）。
- **记账是唯一写入口**：只有 commit 且 push 成功后才 `--mark-done`；记账后该 issue 不再出现在检测输出，下轮不重做。
- **记账去重**：重复 `--mark-done 47` 无副作用（processed 集合语义）。

## 失败判据

| 情形 | 动作 |
|---|---|
| 检测脚本 exit≠0（API/网络） | 本轮中止、如实报告；不得记账、不得推进审核基线 |
| push 失败 | 该 issue 不记账（commit 已在本地，push 成功后补记账），写明现状 |
| 评论/关闭失败（gh 无凭据且无 GITHUB_TOKEN） | 可记账，但报告必须写明遗留「issue 未关闭」，配好凭据后单独补关 |
| 审核轮中断 | `last-reviewed-commit.txt` 未覆写 = 基线未推进，下轮重审同一批（报告按文件名去重可辨） |

## 迁移与对账

- **换状态目录**：`--state-dir` 直接指向旧目录即可复用 processed 与审核基线；或只拷 `issues-state.json`、`last-reviewed-commit.txt` 两个文件。
- **对账**：某 issue 是否已闭环 = 读 `issues-state.json` 查编号（当数据库对待，勿手改）；检测输出与 processed 有出入时以 `issues-state.json` 为准。
