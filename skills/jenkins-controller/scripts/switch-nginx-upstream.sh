#!/usr/bin/env bash
# =============================================================================
# switch-nginx-upstream.sh —— 把 jenkins.0xfiang.com 的 nginx 反代指向切到/切回
#
#   切换:  proxy_pass http://127.0.0.1:8080   ->   http://127.0.0.1:28080
#   回滚:  proxy_pass http://127.0.0.1:28080  ->   http://127.0.0.1:8080
#
#   * 自动探测正在运行的 nginx master（ps）——机器上可能同时有宝塔/Debian/容器三套
#   * nginx -t 用活实例二进制校验，并确认 CONF 在其加载树里（-T），不通过自动还原
#   * reload 三级降级：systemctl → nginx -s reload → kill -HUP 探测到的 master
#   * 支持 --dry-run（只看计划不改文件）和 --rollback（还原最近一次备份）
#   * 脚本不碰任何密钥
#
#   用法（需要 root）:
#     sudo bash scripts/switch-nginx-upstream.sh --dry-run
#     sudo bash scripts/switch-nginx-upstream.sh            # 切到容器 28080
#     sudo bash scripts/switch-nginx-upstream.sh --rollback  # 切回宿主 8080
# =============================================================================
set -euo pipefail

# 环境变量可覆盖；下面的默认值是宝塔布局兜底——若机器上跑的是别的 nginx
# （如 systemd 的 /usr/sbin/nginx），探测逻辑会自动改用活实例，无需改这里。
NGINX_SERVICE="${NGINX_SERVICE:-nginx}"
NGINX_BIN_EXPLICIT=0
[ -n "${NGINX_BIN:-}" ] && NGINX_BIN_EXPLICIT=1
CONF="${NGINX_VHOST_CONF:-/www/server/panel/vhost/nginx/jenkins.0xfiang.com.conf}"
NGINX_BIN="${NGINX_BIN:-/www/server/nginx/sbin/nginx}"
BACKUP_DIR="${NGINX_BACKUP_DIR:-/www/server/panel/vhost/nginx/.jenkins-190-backup}"
OLD_UPSTREAM="http://127.0.0.1:8080"
NEW_UPSTREAM="http://127.0.0.1:28080"

DRY_RUN=0
ROLLBACK=0

usage() {
    sed -n '2,20p' "$0"
}

for arg in "$@"; do
    case "$arg" in
        --dry-run)  DRY_RUN=1 ;;
        --rollback) ROLLBACK=1 ;;
        -h|--help)  usage; exit 0 ;;
        *) echo "未知参数: $arg" >&2; usage >&2; exit 2 ;;
    esac
done

# 活实例探测（issue #36：默认值只是兜底，机器上真正在跑的 nginx 才是目标——
# 同机可能并存宝塔/Debian/容器三套；排除容器 daemon off 与 openresty/kong）
LIVE_BIN="$(ps -eo cmd 2>/dev/null | grep '[n]ginx: master process' \
    | grep -v 'daemon off' | grep -vE 'openresty|kong' | head -n 1 || true)"
if [ -n "$LIVE_BIN" ]; then
    LIVE_BIN="${LIVE_BIN#nginx: master process }"
    LIVE_BIN="${LIVE_BIN%% *}"
    if [ "$NGINX_BIN_EXPLICIT" -eq 1 ]; then
        echo "INFO: 用户显式指定 NGINX_BIN=$NGINX_BIN（探测到运行实例 $LIVE_BIN，若不符请自查）"
    elif [ "${LIVE_BIN#/}" != "$LIVE_BIN" ] && [ "$LIVE_BIN" != "$NGINX_BIN" ]; then
        echo "INFO: 探测到运行中的 nginx: $LIVE_BIN（默认值 $NGINX_BIN 未在运行，改用探测结果）"
        NGINX_BIN="$LIVE_BIN"
    elif [ -n "$LIVE_BIN" ]; then
        echo "INFO: 探测到运行中的 nginx 以相对路径启动（$LIVE_BIN），无法定位二进制，沿用默认 $NGINX_BIN"
    fi
fi

[ "$(id -u)" -eq 0 ] || { echo "ERROR: 需要 root 权限（改 nginx 配置并 reload）" >&2; exit 1; }
[ -f "$CONF" ] || { echo "ERROR: 找不到 nginx 站点配置: $CONF" >&2; exit 1; }
[ -x "$NGINX_BIN" ] || { echo "ERROR: 找不到 nginx 可执行文件: $NGINX_BIN" >&2; exit 1; }

stamp() { date +%Y%m%d-%H%M%S; }

# --- nginx 重载（三级降级，issue #36）------------------------------------------
# ①systemctl reload $NGINX_SERVICE（发行版标准路径，ExecReload 自带正确参数）
# ②$NGINX_BIN -s reload——注意 pid 文件可能过期（宝塔常见）:
#     nginx: [alert] kill(<old pid>, 1) failed (3: No such process)
# ③kill -HUP 探测到的 master。探测排除容器实例（daemon off）与 openresty/kong；
#   不再兜底「任意 master」——那正是把 HUP 发进容器、真实例没重载还报 OK 的根源。
reload_nginx() {
    local err_file master
    if systemctl reload "$NGINX_SERVICE" 2>/dev/null; then
        echo "OK: systemctl reload $NGINX_SERVICE 成功"
        return 0
    fi
    err_file="$(mktemp "${TMPDIR:-/tmp}/nginx-reload.XXXXXX")"
    if "$NGINX_BIN" -s reload 2>"$err_file"; then
        rm -f "$err_file"
        echo "OK: nginx -s reload 成功"
        return 0
    fi
    echo "WARN: nginx -s reload 失败 -> $(tr '\n' ' ' < "$err_file")"
    rm -f "$err_file"
    master="$(ps -eo pid,cmd | grep '[n]ginx: master process' \
        | grep -v 'daemon off' | grep -vE 'openresty|kong' \
        | awk '{print $1}' | head -n 1)"
    if [ -z "$master" ]; then
        echo "ERROR: 找不到宿主 nginx master 进程（已排除容器/openresty），无法重载" >&2
        return 1
    fi
    echo "INFO: 改用 kill -HUP $master 重载 nginx"
    kill -HUP "$master"
    sleep 2
    echo "OK: nginx 已重载 (master pid=$master)"
}

# CONF 是否真被活实例加载（issue #36 期望④：改了没生效也报 OK = 最危险的假成功）。
# nginx -T 会给每个加载的文件打 "# configuration file <path>:" 标注，grep CONF 即可；
# -T 本身失败（别处配置坏/权限）时单报原因，不与「CONF 不在树里」混为一谈。
verify_conf_loaded() {
    local out rc
    out="$("$NGINX_BIN" -T 2>&1)" && rc=0 || rc=$?
    if [ "$rc" -ne 0 ]; then
        echo "ERROR: nginx -T 本身失败（退出码 $rc）——先修配置/权限再谈加载树，输出尾部：" >&2
        printf '%s\n' "$(printf '%s' "$out" | tail -n 5)" >&2
        return 2
    fi
    printf '%s\n' "$out" | grep -F "# configuration file $CONF" >/dev/null
}

count_matches() {
    local port="$1"
    grep -c -E "proxy_pass[[:space:]]+http://127\.0\.0\.1:${port}" "$CONF" 2>/dev/null || true
}

latest_backup() {
    ls -1t "$BACKUP_DIR"/"$(basename "$CONF")".*.bak 2>/dev/null | head -n 1 || true
}

# --- 回滚模式 ----------------------------------------------------------------
if [ "$ROLLBACK" -eq 1 ]; then
    bak="$(latest_backup)"
    [ -n "$bak" ] || { echo "ERROR: 备份目录里没有可用的备份: $BACKUP_DIR" >&2; exit 1; }
    echo "INFO: 回滚，使用备份 $bak"
    if [ "$DRY_RUN" -eq 1 ]; then
        echo "DRY-RUN: cp -f $bak $CONF"
        echo "DRY-RUN: $NGINX_BIN -t/-T 校验 && systemctl reload $NGINX_SERVICE（或 $NGINX_BIN -s reload）"
        exit 0
    fi
    cp -f "$bak" "$CONF"
    if ! "$NGINX_BIN" -t; then
        echo "ERROR: nginx -t 未通过，已保留还原后的配置，请人工检查 $CONF" >&2
        exit 1
    fi
    if ! verify_conf_loaded; then
        echo "ERROR: $CONF 不在 $NGINX_BIN 的加载树里（nginx -T 无此文件）——还原的配置不会被生效，请人工确认 NGINX_VHOST_CONF / 软链" >&2
        exit 1
    fi
    reload_nginx
    echo "OK: 已回滚到备份版本并 reload"
    grep -n "proxy_pass" "$CONF" | sed 's/^/    /'
    exit 0
fi

# --- 切换模式 ----------------------------------------------------------------
old_count="$(count_matches 8080)"
new_count="$(count_matches 28080)"

echo "INFO: 配置文件: $CONF"
echo "INFO: 当前 proxy_pass 指向 8080 的行数 = $old_count，指向 28080 的行数 = $new_count"

if [ "$old_count" -eq 0 ]; then
    if [ "$new_count" -gt 0 ]; then
        echo "INFO: 已经是容器上游（28080），无需修改"
        if [ "$DRY_RUN" -eq 1 ]; then
            echo "DRY-RUN: $NGINX_BIN -t/-T 校验 && systemctl reload $NGINX_SERVICE（或 $NGINX_BIN -s reload）"
        else
            if ! "$NGINX_BIN" -t; then
                echo "ERROR: nginx -t 未通过，请人工检查 $CONF" >&2
                exit 1
            fi
            if ! verify_conf_loaded; then
                echo "ERROR: $CONF 不在 $NGINX_BIN 的加载树里（nginx -T 无此文件）——reload 也不会生效，请人工确认 NGINX_VHOST_CONF / 软链" >&2
                exit 1
            fi
            reload_nginx
            echo "OK: 已重新加载 nginx"
        fi
        exit 0
    fi
    echo "ERROR: 配置里既没有 8080 也没有 28080 的 proxy_pass，请人工确认 $CONF" >&2
    exit 1
fi

if [ "$DRY_RUN" -eq 1 ]; then
    tmp="$(mktemp "${TMPDIR:-/tmp}/nginx-conf.XXXXXX")"
    trap 'rm -f "$tmp"' EXIT
    cp "$CONF" "$tmp"
    # 两步替换：先用占位符避免 "\1" 后紧跟数字被误解析成 \12 这样的多位数反向引用
    sed -i "s#\(proxy_pass[[:space:]]\{1,\}http://127\.0\.0\.1:\)8080#\1@@JENKINS_PORT@@#g" "$tmp"
    sed -i "s#@@JENKINS_PORT@@#28080#g" "$tmp"
    echo "DRY-RUN: 备份 -> $BACKUP_DIR/$(basename "$CONF").$(stamp).bak"
    echo "DRY-RUN: diff -u $CONF $tmp"
    diff -u "$CONF" "$tmp" || true
    echo "DRY-RUN: $NGINX_BIN -t/-T 校验 && systemctl reload $NGINX_SERVICE（或 $NGINX_BIN -s reload）"
    exit 0
fi

# --- 备份 → 改写 → 校验 → reload -------------------------------------------
mkdir -p "$BACKUP_DIR"
BACKUP_FILE="$BACKUP_DIR/$(basename "$CONF").$(stamp).bak"
cp -p "$CONF" "$BACKUP_FILE"
echo "INFO: 已备份到 $BACKUP_FILE"

sed -i "s#\(proxy_pass[[:space:]]\{1,\}http://127\.0\.0\.1:\)8080#\1@@JENKINS_PORT@@#g" "$CONF"
sed -i "s#@@JENKINS_PORT@@#28080#g" "$CONF"

if ! grep -q -E "proxy_pass[[:space:]]+http://127\.0\.0\.1:28080" "$CONF"; then
    echo "ERROR: 改写后没有找到 28080 的 proxy_pass，已还原备份" >&2
    cp -p "$BACKUP_FILE" "$CONF"
    exit 1
fi

echo "INFO: nginx -t 校验中 ..."
if ! "$NGINX_BIN" -t; then
    echo "ERROR: nginx -t 未通过，已自动还原 $BACKUP_FILE" >&2
    cp -p "$BACKUP_FILE" "$CONF"
    exit 1
fi
echo "OK: nginx -t 通过"

# CONF 必须在活实例的加载树里（issue #36 期望④）——否则改了也不生效，宁可不 reload
if ! verify_conf_loaded; then
    echo "ERROR: $CONF 不在 $NGINX_BIN 的加载树里（nginx -T 无此文件），已还原 $BACKUP_FILE" >&2
    echo "       这台机器的活 nginx 加载的是别的配置树；确认 NGINX_VHOST_CONF 指向的路径，" >&2
    echo "       或把面板目录的 vhost 软链进活实例的 include 目录（如 /etc/nginx/sites-enabled/）" >&2
    cp -p "$BACKUP_FILE" "$CONF"
    exit 1
fi

reload_nginx
echo "OK: 已 reload nginx，jenkins.0xfiang.com 现在指向 $NEW_UPSTREAM"
grep -n "proxy_pass" "$CONF" | sed 's/^/    /'
echo "INFO: 回滚命令: sudo bash $0 --rollback"
