#!/usr/bin/env bash
# reuse-check: skills/pyramid-orchestration/references/regression-diff.md
# regression-diff.sh —— 回归失败集合差分管道固化版（pyramid-orchestration 技能）
#
# 出处声明：本脚本不是新发明——它是同技能 references/regression-diff.md 里已成文、
# 可复制运行的失败集合差分管道（抓唯一失败测试名集合 → sort -u → comm -13）的固化版，
# 任务书明确要求把它固化为随技能分发的脚本（全技能唯一可机械执行能力）。
# 仓内 grep 无现成可执行 diff 脚本（能力只以文档形态存在），故指回文档出处。
#
# 既存失败噪音大（cgo/sqlite stub、平台限制）时，失败的「数量」没有信号，
# 只有「集合差分」有：差分非空 = 真回归。
#
# 输入：两个文件都是「唯一失败测试名」集合，一行一名。
#       归一化由脚本负责：去 CR（Windows 行尾）、去首尾空白、去空行、LC_ALL=C sort -u——
#       乱序/含重复/CRLF 的输入都能比。基线与当前必须同口径抓取（-run 口径、测试命令一致），
#       口径不符的差分全假（纪律详见 references/regression-diff.md）。
#
# 用法：
#   bash regression-diff.sh <基线.txt> <当前.txt>                       # 存在新增失败 → exit 1；无新增 → exit 0
#   bash regression-diff.sh <基线.txt> <当前.txt> --check-disappeared   # 另报「消失项」——消失也要解释（修复或截断）
#   bash regression-diff.sh --selftest                                  # 内置双向自检（全过 → exit 0）
#
# 退出码（gate-craft 三态契约）：0 = 无新增失败 / 1 = 存在新增失败 / 2 = 用法或 IO 错误
# 输出契约：stdout 逐行打新增失败（NEW: 前缀）；--check-disappeared 时另打消失项（GONE: 前缀，
#           供人解释，不影响退出码）；差分结论摘要走 stderr。
set -u

usage() {
  echo "用法：bash regression-diff.sh <基线.txt> <当前.txt> [--check-disappeared]" >&2
  echo "      bash regression-diff.sh --selftest" >&2
  exit 2
}

# 归一化：去 CR → 去首尾空白 → 去空行 → LC_ALL=C sort -u（comm 的前提：两侧同排序口径）
normalize() {
  sed 's/\r$//; s/^[[:space:]]*//; s/[[:space:]]*$//' -- "$1" |
    grep -v '^[[:space:]]*$' |
    LC_ALL=C sort -u
}

# ── selftest：双向样本（坏形态必须被拦、好形态必须放行）+ 归一化 + 三态退出码 ──
# 阳性注入在子用例内以子进程断言，退出码不外泄；$0 先绝对化再进临时目录（gate-craft 契约）。
if [ "${1:-}" = "--selftest" ]; then
  T="$(mktemp -d)" || exit 2
  trap 'rm -rf "$T"' EXIT
  SCRIPT="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  FAILURES=0

  check() { # $1=用例名 $2=期望退出码 $3=实际退出码 $4=输出必含模式(空=不查) $5=输出文件
    if [ "$2" != "$3" ]; then
      echo "  ✗ $1：期望 exit $2，实得 $3"; FAILURES=$((FAILURES + 1)); return
    fi
    if [ -n "$4" ] && ! grep -q "$4" "$5"; then
      echo "  ✗ $1：输出缺「$4」"; FAILURES=$((FAILURES + 1)); return
    fi
    echo "  ✓ $1（exit $3）"
  }

  # 好形态 1：集合相同 → 放行（exit 0，无新增）
  printf '%s\n' 'TestA' 'TestB' 'TestC' > "$T/base1.txt"
  printf '%s\n' 'TestA' 'TestB' 'TestC' > "$T/now1.txt"
  bash "$SCRIPT" "$T/base1.txt" "$T/now1.txt" > "$T/out1.txt" 2>&1; rc=$?
  check "相同集合应放行" 0 "$rc" '' "$T/out1.txt"

  # 坏形态：当前新增 1 个失败 → 必须抓到（exit 1 + 点名）
  printf '%s\n' 'TestA' 'TestB' > "$T/base2.txt"
  printf '%s\n' 'TestA' 'TestB' 'TestNew' > "$T/now2.txt"
  bash "$SCRIPT" "$T/base2.txt" "$T/now2.txt" > "$T/out2.txt" 2>&1; rc=$?
  check "新增失败必须被拦" 1 "$rc" 'NEW: TestNew' "$T/out2.txt"

  # 归一化：乱序 + 重复 + CRLF + 空行 + 首尾空白的基线 ≡ 排序去重 → 应放行
  printf 'TestC\r\n TestA \r\n\r\nTestA\r\nTestB\n' > "$T/base3.txt"
  printf '%s\n' 'TestA' 'TestB' 'TestC' > "$T/now3.txt"
  bash "$SCRIPT" "$T/base3.txt" "$T/now3.txt" > "$T/out3.txt" 2>&1; rc=$?
  check "乱序重复CRLF归一化" 0 "$rc" '' "$T/out3.txt"

  # 消失项：--check-disappeared 必须点名，且不影响退出码（消失的解释是人的判断）
  printf '%s\n' 'TestA' 'TestB' 'TestGone' > "$T/base4.txt"
  printf '%s\n' 'TestA' 'TestB' > "$T/now4.txt"
  bash "$SCRIPT" "$T/base4.txt" "$T/now4.txt" --check-disappeared > "$T/out4.txt" 2>&1; rc=$?
  check "消失项必须上报" 0 "$rc" 'GONE: TestGone' "$T/out4.txt"

  # 三态：缺参数 → exit 2
  bash "$SCRIPT" > "$T/out5.txt" 2>&1; rc=$?
  check "缺参数应 exit 2" 2 "$rc" '' "$T/out5.txt"

  # 三态：文件不存在 → exit 2
  bash "$SCRIPT" "$T/nope.txt" "$T/now4.txt" > "$T/out6.txt" 2>&1; rc=$?
  check "文件不存在应 exit 2" 2 "$rc" '' "$T/out6.txt"

  if [ "$FAILURES" -eq 0 ]; then
    echo "selftest OK：6/6 子用例通过（双向样本：放行 ×2、拦回归 ×1、归一化 ×1、消失上报 ×1、用法/IO 错误 ×2）"
    exit 0
  fi
  echo "selftest FAIL：$FAILURES 个子用例未过"
  exit 1
fi

# ── 主流程 ──
BASE=""; NOW=""; CHECK_GONE="no"
for a in "$@"; do
  case "$a" in
    --check-disappeared) CHECK_GONE="yes" ;;
    -h|--help) usage ;;
    *)
      if [ -z "$BASE" ]; then BASE="$a"
      elif [ -z "$NOW" ]; then NOW="$a"
      else usage
      fi ;;
  esac
done
[ -n "$BASE" ] && [ -n "$NOW" ] || usage

for f in "$BASE" "$NOW"; do
  if [ ! -f "$f" ] || [ ! -r "$f" ]; then
    echo "错误：无法读取失败集合文件：$f" >&2
    exit 2
  fi
done

T="$(mktemp -d)" || exit 2
trap 'rm -rf "$T"' EXIT

normalize "$BASE" > "$T/base.txt" || exit 2
normalize "$NOW" > "$T/now.txt" || exit 2

# comm -13：只在「当前」出现的 = 新增失败；comm -23：只在「基线」出现的 = 消失项
NEW="$(LC_ALL=C comm -13 "$T/base.txt" "$T/now.txt")"

if [ -n "$NEW" ]; then
  printf '%s\n' "$NEW" | sed 's/^/NEW: /'
fi
if [ "$CHECK_GONE" = "yes" ]; then
  GONE="$(LC_ALL=C comm -23 "$T/base.txt" "$T/now.txt")"
  if [ -n "$GONE" ]; then
    printf '%s\n' "$GONE" | sed 's/^/GONE: /'
  fi
fi

N_BASE="$(wc -l < "$T/base.txt" | tr -d ' ')"
N_NOW="$(wc -l < "$T/now.txt" | tr -d ' ')"
if [ -n "$NEW" ]; then
  N_NEW="$(printf '%s\n' "$NEW" | grep -c '' || true)"
  echo "—— 差分结论：新增失败 $N_NEW 条（回归成立）；基线 $N_BASE 条 vs 当前 $N_NOW 条" >&2
  exit 1
fi
echo "—— 差分结论：无新增失败；基线 $N_BASE 条 vs 当前 $N_NOW 条" >&2
exit 0