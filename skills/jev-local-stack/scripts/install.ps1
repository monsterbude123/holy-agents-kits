# jev-local 判断栈安装脚本（Windows）
# 装配三件事：① MCP server 注册 ② 抓取安检 hook 注册 ③ 复制技能与脚本
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File <技能目录>\scripts\install.ps1 `
#     -BackendUrl "http://127.0.0.1:1234/v1/chat/completions" `
#     -Model "<模型名>" -TokenFile "$env:USERPROFILE\.agents\.env" -TokenVar "key" -Auto
#
# **不带 -Auto 是 dry-run**：只打印将执行的改动，不动任何文件。

# 编码注意：**本文件必须是 UTF-8 with BOM**。Windows 自带的 PowerShell 5.1 用 -File 读
# 无 BOM 的 UTF-8 时按 ANSI 解码，中文注释的字节会被拆成乱码——其中可能凭空出现引号，
# 把字符串提前终止，报 "The string is missing the terminator"。改这个文件时别把 BOM 弄丢了。
# 装完重开宿主会话才生效（配置改动会让当前会话的 MCP 连接断开并自行重连）。
param(
  [Parameter(Mandatory = $true)][string]$BackendUrl,
  [Parameter(Mandatory = $true)][string]$Model,
  [Parameter(Mandatory = $true)][string]$TokenFile,
  [string]$TokenVar = "key",
  [string]$InstallDir = "",          # 脚本装到哪；默认 ~/.agents/skills/jev-local-stack
  [switch]$Auto
)
$ErrorActionPreference = "Stop"

# 脚本目录 = 本文件所在目录（kit 里是 skills/<技能名>/scripts/）
$shimDir = $PSScriptRoot
$homeDir = $env:USERPROFILE
$agentsSkills = Join-Path $homeDir ".agents\skills"
$agentsHooks = Join-Path $homeDir ".agents\hooks"
$configPath = Join-Path $homeDir ".zcode\cli\config.json"
if (-not $InstallDir) { $InstallDir = Join-Path $agentsSkills "jev-local-stack" }
$stackSrc = $InstallDir

function Info($m) { Write-Host "[install] $m" }

# 1) 技能与脚本（本技能已在 ~/.agents/skills 时才需要复制；从仓库直接跑时补上）
New-Item $stackSrc -ItemType Directory -Force | Out-Null
Info "skill dir -> $stackSrc $(if($Auto){'(copy)'}else{'(dry-run)'})"
if ($Auto) {
  Copy-Item (Join-Path $shimDir "*.py") $stackSrc -Force
  Copy-Item (Join-Path $shimDir "*.mjs") $stackSrc -Force
  Copy-Item (Join-Path $shimDir "hooks") $stackSrc -Recurse -Force
}

# 2) hook 脚本（宿主钩子目录）
New-Item $agentsHooks -ItemType Directory -Force | Out-Null
$hookDst = Join-Path $agentsHooks "jev-webfetch-screen.mjs"
Info "hook script -> $hookDst $(if($Auto){'(copy)'}else{'(dry-run)'})"
if ($Auto) { Copy-Item (Join-Path $shimDir "hooks\jev-webfetch-screen.mjs") $hookDst -Force }

# 3) config.json：MCP + hook 注册（带备份）
if ($Auto) {
  # 带时间戳的备份，不覆盖旧备份（固定名备份会被下一次安装覆盖，回退点就丢了）
  $bakPath = "$configPath.bak-$(Get-Date -Format 'yyyyMMdd-HHmm')"
  Copy-Item $configPath $bakPath
  Info "config backed up -> $bakPath"
}
# launcher 指向**安装后**的脚本目录（不是本脚本所在目录）——从仓库跑时两者不同
$launchPath = Join-Path $stackSrc "jev-local-launcher.mjs"
$mcpSnippet = @{
  type = "stdio"; command = "node"; args = @($launchPath)
  env = @{
    JEV_PROVIDER = "compatible"; JEV_API_BASE_URL = "http://127.0.0.1:8917/"
    JEV_API_KEY = "local-shim"; JEV_MCP_MODEL = $Model
    JEV_MCP_REQUEST_TIMEOUT_MS = "300000"
    JEV_SHIM_UPSTREAM = $BackendUrl; JEV_SHIM_MODEL = $Model
    JEV_SHIM_TOKEN_FILE = $TokenFile; JEV_SHIM_TOKEN_VAR = $TokenVar
  }
  protocolVersion = "legacy"; timeoutMs = 360000
}
Info "MCP entry jev-local: launcher=$launchPath upstream=$BackendUrl model=$Model $(if(-not $Auto){'(dry-run)'})"

# hook 的 matcher 要覆盖**实际在用的抓取工具名**：插件 MCP 工具带 mcp__<plugin>__<tool> 前缀，
# 只写 WebFetch 会让插件抓取与浏览器抓取全部绕过守卫（matcher 是大小写敏感的正则，只匹配工具名）。
$matcher = "WebFetch|WebSearch|mcp__plugin_web_fetch__fetch|mcp__gsd-browser__browser_navigate|mcp__gsd-browser__browser_snapshot|mcp__gsd-browser__browser_evaluate"
Info "hook registration: PostToolUse matcher=$matcher -> $hookDst $(if(-not $Auto){'(dry-run)'})"
if ($Auto) {
  $cfg = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $cfg.mcp.servers | Add-Member -Force -MemberType NoteProperty -Name "jev-local" -Value $mcpSnippet
  $hookCmd = "node `"$hookDst`""
  $ptu = $cfg.hooks.events.PostToolUse
  if ($null -eq $ptu) {
    $cfg.hooks.events | Add-Member -Force -MemberType NoteProperty -Name "PostToolUse" -Value @()
    $ptu = $cfg.hooks.events.PostToolUse
  }
  $exists = $false
  foreach ($blk in $ptu) { foreach ($h in $blk.hooks) { if ($h.command -match "jev-webfetch-screen") { $exists = $true } } }
  if (-not $exists) {
    $ptu += @{ matcher = $matcher; hooks = @(@{ type = "command"; command = $hookCmd; enabled = $true; timeout = 120 }) }
  }
  $cfg | ConvertTo-Json -Depth 20 | Set-Content $configPath -Encoding UTF8
  Info "config.json updated (MCP + hook). Restart the host session to take effect."
}

# 4) 验收提示
Info "after install, verify with:"
Info "  python `"$stackSrc\jev-freeze-check.py` --restore"
Info "  python `"$stackSrc\jev-probe.py` --tool jev_screen"
Info "  python `"$stackSrc\jev-bench.py` --endpoint http://127.0.0.1:8917/ --allow-production-port --label install-check"
