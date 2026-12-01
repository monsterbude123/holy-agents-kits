<#
  依次执行 cutover.sh 的多个阶段（在服务器上跑）
  pwsh -NoProfile -File skills\jenkins-controller\scripts\win\run-phases.ps1 -Phases prepare,migrate
  阶段名见 <服务器IP>\jenkins\scripts\cutover.sh：prepare|migrate|deploy|switch|finalize|all
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Phases,
  # 两级布局 <服务器IP>/<应用名> —— <服务器IP> 必填,按目标机器改
  [string]$ScriptPath = 'D:\workspace\deploy-services\<服务器IP>\jenkins\scripts\cutover.sh'
)
$ErrorActionPreference = 'Stop'
$env:PYTHONIOENCODING = 'utf-8'
foreach ($p in $Phases.Split(',')) {
  $p = $p.Trim()
  if (-not $p) { continue }
  Write-Host "########## PHASE: $p ##########"
  & pwsh -NoProfile -File 'D:\workspace\deploy-services\.agents\tools\run-remote.ps1' -ScriptPath $ScriptPath -ArgList $p
  Write-Host "########## PHASE $p DONE (exit=$LASTEXITCODE) ##########"
}
