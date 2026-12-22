# 回归失败集合差分（完整版）

## 适用场景
既存失败噪音大（cgo/sqlite stub、平台限制）时，失败数量没有信号，只有集合差分有。

## 固化脚本（随技能分发，优先用这个）

下面的标准流程已固化为 `scripts/regression-diff.sh`（相对本技能安装目录；带 `--selftest` 双向自检）：

```bash
bash scripts/regression-diff.sh <基线.txt> <当前.txt>                        # 新增失败非空 → exit 1；无新增 → exit 0
bash scripts/regression-diff.sh <基线.txt> <当前.txt> --check-disappeared    # 另报「消失项」——消失也要解释（修复或截断）
```

输入都是「唯一失败测试名」集合（一行一名；排序与去重由脚本内部负责，乱序/含重复/CRLF 也能比）。
退出码契约（gate-craft 三态）：0 = 无新增失败 / 1 = 存在新增失败 / 2 = 用法或 IO 错误。
输出契约：stdout 逐行打新增失败（`NEW:` 前缀）；`--check-disappeared` 时另打消失项（`GONE:` 前缀，
供人解释、不影响退出码）；差分结论摘要走 stderr。`--selftest` 六个子用例（放行 ×2、拦回归 ×1、
归一化 ×1、消失上报 ×1、用法/IO 错误 ×2），全过 exit 0。

## 标准流程（手工形态，便于理解口径）

```bash
# 改动前基线（唯一测试名集合）——下行是 Go 源例栈；其它栈换对应测试命令，
# 口径只要抽出「唯一失败测试名集合」即可（TS/JS：node --test / vitest run；Python：pytest -q）
go test ./pkg/ 2>&1 | grep -oE '^\s*--- FAIL: [A-Za-z0-9_/]+' | sed 's/.*FAIL: //' | sort -u > /tmp/base.txt
# 改动后同口径再抓，然后
comm -13 /tmp/base.txt /tmp/now.txt   # 非空 = 新增失败（真回归）；空 = 通过
```

## 纪律
- 口径统一：`sort -u`（唯一名）与不去重（含子测试行）数字会不同（轶事：实测 959 vs 1000）——只比集合不比数。
- 基线必须改动前抓；拿叶子中途产物当基线 = 污染数据。
- **基线的 `-run` 口径必须与验证命令完全一致**——口径不符的差分全假（轶事：167 条 Ark/Drama 基线 vs 13 条 security 验证命令）。
- 多方对拍先统一口径；纯净基线树用 `git archive <commit> | tar -x -C <Temp新目录>` 导出，比工作树快照干净。
- 双向差分更严：`comm -13`（新增）与 `comm -23`（消失）都检查，消失项也要解释（可能是修复或截断）——脚本里对应 `--check-disappeared`。