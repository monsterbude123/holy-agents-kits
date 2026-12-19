#!/usr/bin/env bash
# batch-runner.sh — 批量收录自愈 runner 模板（github-kownledge-helper §1.1）
#
# 用法：复制到运维目录（不进技能目录、不进管理仓），改下面 CONFIG 块，
#       `bash batch-runner.sh` 后台启动（建议 persist + 完成通知）。
# 机制：核心循环 = 重调 add-batch <剩余仓> 直到 remaining=0；add-batch 天然
#       跳过已收录仓 → 循环即断点续跑；单轮失败下一轮自动重试；轮间退避；
#       每轮前清理未登记半成品；滞轮/总轮双兜底防死循环；日志落盘不接管道；
#       完成判定以 manifest + 日志为准，不盯进程。
# 清单文件每轮重读：运行中删行=跳过该仓、加行=追加收录（用户可边跑边筛）。
#
# ⚠️ 启动前铁律：先用清单中最小的仓人工跑一次 add 验证全链路
#    （clone → manifest → docs）。系统性故障（PATH/权限/环境，如 spawn EPERM）
#    会被本 runner 当瞬态网络波动反复重试、到滞轮上限才暴露；
#    单仓验证几分钟即可把系统性故障与瞬态故障分开。
#
# 坑 [015]（pitfalls.md）：PATH 首位若是宿主受保护目录（WindowsApps MSIX）里的
#    git，node spawn 派生它被 OS 拒（EPERM），bash 直接跑却正常。CONFIG 的
#    GIT_CMD_DIR 默认前置标准 Git for Windows 修复此问题；换机器先 `which git`
#    确认命中的是哪个版本再改。
set -u

# ─────────────── CONFIG（按机器/批次修改）───────────────
# SPACE / REPOS_DIR 取 ~/.agents/.env 的
# GITHUB_KNOWLEDGE_HELPER_SPACE / GITHUB_KNOWLEDGE_HELPER_REPOS_DIR
SPACE="<管理仓根，含 manifest.json>"
REPOS_DIR="<仓库本体根>"
GIT_CMD_DIR="/c/Program Files/Git/cmd"   # 坑 [015] 前置的标准 git；确认无 EPERM 可置空
GROUP="<--group 聚合目录名>"              # 不分组则置空，并删掉下方 --group 参数
REPOS_FILE="<运维目录>/repos.txt"        # 清单：每行一个 owner/repo，# 开头为注释
LOG="<运维目录>/batch.log"
CLONE_FLAGS="--shallow"                  # 慢速网络（实测 <1 MB/s）加 --shallow；快网置空走完整克隆
MAX_ROUNDS=30        # 总轮数兜底（防死循环）
MAX_STALLED=4        # 连续零进展轮数上限（防死循环）
BACKOFF_SEC=120      # 轮间退避秒数
# ────────────────────────────────────────────────────────

export MSYS2_ARG_CONV_EXCL='*'
[ -n "$GIT_CMD_DIR" ] && export PATH="$GIT_CMD_DIR:$PATH"

exec >>"$LOG" 2>&1

log() { echo "[$(date -Is)] $*"; }

# 未收录仓清单（每行一个）；manifest 不可读时视为全部未收录。
# 退出码语义铁律：非 0 = 计算失败（node 崩溃等），与「全部收录完」的空输出
# 严格区分 —— 混同会让 runner 在计算崩溃时误判 DONE 静默退出。
remaining_repos() {
  node -e '
    const fs = require("fs");
    let have = new Set();
    try {
      const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      have = new Set((m.repos || []).map(r => String(r.full_name || "").toLowerCase()));
    } catch { /* manifest 不可读 -> 全部视为未收录 */ }
    const repos = fs.readFileSync(process.argv[2], "utf8")
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(line => line && !line.startsWith("#"));
    console.log(repos.filter(r => !have.has(r.toLowerCase())).join("\n"));
  ' "$MANIFEST" "$REPOS_FILE"
}
MANIFEST="$SPACE/manifest.json"

# 清理 group 下未登记进 manifest 的 <owner>__<repo> 目录（本批半成品克隆）。
# 入参 = 未收录清单（单一事实源，不重复计算）；只删组内条目，不碰其他目录。
cleanup_halfbaked() {
  local full owner repo d
  [ -z "${1:-}" ] && return 0
  while IFS= read -r full; do
    [ -z "$full" ] && continue
    owner="${full%%/*}"; repo="${full##*/}"
    d="$REPOS_DIR/$GROUP/${owner}__${repo}"
    if [ -d "$d" ]; then
      rm -rf "$d"
      log "cleanup: removed unregistered half-baked clone $d"
    fi
  done <<<"$1"
}

cd "$SPACE" || { log "FATAL: cannot cd $SPACE"; exit 1; }

log "=== runner start | group=$GROUP | max_rounds=$MAX_ROUNDS | max_stalled=$MAX_STALLED ==="
round=0
stalled=0
prev_count=-1
while true; do
  round=$((round + 1))
  rem=$(remaining_repos) || { log "FATAL: remaining_repos computation failed"; exit 1; }
  if [ -z "$rem" ]; then
    log "DONE: all repos collected after $round round(s)"
    exit 0
  fi
  count=$(printf '%s\n' "$rem" | grep -c .)
  if [ "$count" -eq "$prev_count" ]; then stalled=$((stalled + 1)); else stalled=0; fi
  prev_count=$count
  if [ "$stalled" -ge "$MAX_STALLED" ]; then
    log "GIVEUP: no progress for $MAX_STALLED consecutive rounds, $count repo(s) still missing:"
    printf '%s\n' "$rem"
    exit 1
  fi
  if [ "$round" -gt "$MAX_ROUNDS" ]; then
    log "GIVEUP: max rounds ($MAX_ROUNDS) reached, $count repo(s) still missing"
    exit 1
  fi
  log "--- round $round start: remaining=$count ---"
  cleanup_halfbaked "$rem"
  # shellcheck disable=SC2086
  node scripts/cli.mjs add-batch $rem ${GROUP:+--group "$GROUP"} $CLONE_FLAGS
  log "--- round $round end ---"
  sleep "$BACKOFF_SEC"
done
