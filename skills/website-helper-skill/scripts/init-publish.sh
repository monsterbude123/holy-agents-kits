#!/bin/bash
# scripts/init-publish.sh
# 环境检查 + publish config init 包装
# 用法：bash init-publish.sh [可选：.env 所在目录，默认 cwd]

set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_DIR="${1:-$(pwd)}"

cd "$TARGET_DIR"

# ── 检查 .env ─
if [[ ! -f .env ]]; then
  echo "❌ 未找到 .env（当前目录：$TARGET_DIR）"
  echo ""
  echo "   cp $SKILL_DIR/.env.example .env"
  echo "   # 然后编辑 .env 填入你的真实值"
  exit 1
fi

# ── 检查 .gitignore ─
if [[ ! -f .gitignore ]] || ! grep -qE "^\.env$" .gitignore 2>/dev/null; then
  echo "⚠️  .gitignore 未包含 .env，强烈建议加入"
fi

# ── 检查 .env.example 是否还是模板 ─
# 两类形态都要挡住：
#   ① 阿里云 AccessKey ID（LTAI5 前缀，任意键名下都会命中）
#   ② 密钥型字段带 16 位以上实值（SECRET / TOKEN / PASSWORD / ACCESS_KEY_ID 结尾或含这些词的键名，
#      覆盖 Cloudflare token、阿里云 secret、DNSPod secret、SSH 密码）
# 两条可移植性约束（都是踩过的坑）：
#   - 字符类只用 POSIX 写法 [:blank:]：GNU grep 不认 \t / \047 这类转义，
#     写成 \t 会被当成字面的字母 t，于是含 t 的密钥整段漏检。
#   - 不写 `.*` + `{n,}` 的嵌套重复：ugrep 会对它报复杂度错误（退出码 2），
#     而 `if grep -qE` 只看退出码非 0 ⇒ 守卫静默放行，等于没有。
# 值里带尖括号（<...>）的当占位符放过；引号不放进排除集 —— 带引号的真值照样要抓到
# （PowerShell Out-File 会给 .env 值加引号，见 references/field-notes.md §2）。
EXAMPLE="$SKILL_DIR/.env.example"
if [[ -f "$EXAMPLE" ]]; then
  SECRET_RE='(LTAI5[A-Za-z0-9]{12,}|(AccessKeyId|[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|ACCESS_KEY_ID)[A-Z0-9_]*)=[^[:blank:]<>]{16,})'
  if grep -qE "$SECRET_RE" "$EXAMPLE" 2>/dev/null; then
    echo "❌ $EXAMPLE 里检测到疑似真实密钥值"
    echo "   .env.example 必须是模板，不允许有真实值"
    exit 1
  fi
fi

# ── 确保 publish 已安装 ─
if ! command -v publish &>/dev/null; then
  echo "⏳ publish 未安装，正在 pip install -e $SKILL_DIR ..."
  pip install -e "$SKILL_DIR" --quiet
fi

# ── 跑 publish config init ─
echo "📄 运行 publish config init..."
publish config init

echo ""
echo "🎉 初始化完成！"
echo "   下一步：publish deploy <name> -d <sub>.<domain> -w <dir> --ip <IP>"
