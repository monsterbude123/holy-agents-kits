#!/usr/bin/env bash
# =============================================================================
# lib/pkg.sh —— 技能脚本公用：定位「部署包」目录
#
# 归属：本文件属于 jenkins-controller 技能，被 scripts/ 下所有 shell 脚本 source。
# 布局：两级目录 <部署仓>/<服务器IP>/<应用名>/（例 158.220.110.225/jenkins/，
#       一级目录 = 机器，不要把具体 IP 写死——机器会加、布局会调）。
#       脚本住在 <repo>/.agents/skills/jenkins-controller/scripts/，
#       部署包住在 <repo>/<服务器IP>/jenkins/；
#       服务器上二者同根：/opt/deploy-services/{.agents/skills/jenkins-controller,<服务器IP>/jenkins}
#
# 解析顺序（先到先得）：
#   1) 调用方已设的 PKG_DIR 环境变量
#   2) 仓库内 <repo>/*/jenkins/ glob 扫描（本地开发；恰一个候选才采用，
#      多候选列出清单报错——绝不静默选错机器）
#   3) 服务器 /opt/deploy-services/*/jenkins/ 同款扫描（技能被单独拷贝时的兜底）
# =============================================================================

# 在 $1 基目录下扫 <*/jenkins/docker-compose.yml>。
# 退出码：0 = 恰一个候选（打印目录）；1 = 零候选；2 = 多候选（清单已打 stderr）。
_scan_pkg_candidates() {
    local base="$1" d
    local -a found=()
    for d in "$base"/*/jenkins; do
        [ -f "$d/docker-compose.yml" ] && found+=("$d")
    done
    if [ "${#found[@]}" -eq 1 ]; then
        printf '%s' "${found[0]}"
        return 0
    fi
    if [ "${#found[@]}" -gt 1 ]; then
        echo "ERROR: 部署包候选多于一个，请用 PKG_DIR 环境变量显式指定：" >&2
        local c
        for c in "${found[@]}"; do echo "       $c" >&2; done
        return 2
    fi
    return 1
}

# 解析并打印部署包目录；找不到返回 1
resolve_pkg_dir() {
    if [ -n "${PKG_DIR:-}" ]; then
        printf '%s' "$PKG_DIR"
        return 0
    fi

    local lib_dir scripts_dir skill_dir repo_root
    lib_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
    scripts_dir="$(dirname -- "$lib_dir")"
    skill_dir="$(dirname -- "$scripts_dir")"
    # skill_dir = <repo>/.agents/skills/jenkins-controller → 上三级 = <repo>
    repo_root="$(cd -- "$skill_dir/../../.." && pwd)"

    local rc=0 cand
    cand="$(_scan_pkg_candidates "$repo_root")" || rc=$?
    case "$rc" in
        0) printf '%s' "$cand"; return 0 ;;
        2) return 1 ;;   # 多候选已报错——直接失败，不再扫服务器路径混淆视听
    esac

    cand="$(_scan_pkg_candidates "/opt/deploy-services")" || rc=$?
    if [ "$rc" -eq 0 ]; then
        printf '%s' "$cand"
        return 0
    fi
    return 1
}

# 解析失败就直接退出（用法：PKG_DIR="$(require_pkg_dir)"）
require_pkg_dir() {
    local dir
    dir="$(resolve_pkg_dir)" || {
        echo "ERROR: 无法确定部署包目录（两级布局:<repo>/<服务器IP>/jenkins；" >&2
        echo "       服务器侧 /opt/deploy-services/<服务器IP>/jenkins；零候选或多候选见上方输出）" >&2
        echo "       设置 PKG_DIR 环境变量指定；verify-controller.sh 另支持 --package-dir <path>" >&2
        return 2
    }
    printf '%s' "$dir"
}
