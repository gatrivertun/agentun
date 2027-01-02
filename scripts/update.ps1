# 更新 agentun：拉取新代码、更新中转、补装提醒插件、重启电脑端。密钥和已配对的手机都不受影响。
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$AgentDir = Join-Path $Root 'desktop-agent'

function Stop-Update([string]$Message) {
  Write-Host "ERROR: $Message" -ForegroundColor Red
  exit 1
}

# PowerShell 5.1 在 Stop 模式下会把外部程序写到 stderr 的普通日志当成异常
function Invoke-Step([string]$Title, [scriptblock]$Command, [string]$Failure) {
  Write-Host $Title -ForegroundColor Cyan
  $ErrorActionPreference = 'Continue'
  & $Command
  if ($LASTEXITCODE -ne 0) { Stop-Update $Failure }
}

Set-Location $Root
Invoke-Step '[1/5] 拉取最新代码...' { git.exe pull --ff-only } '代码没拉下来。如果你改过文件，请先处理好再更新。'

Set-Location $AgentDir
Invoke-Step '[2/5] 更新电脑端依赖...' { npm.cmd install --no-audit --no-fund } '依赖安装失败，请检查网络后重试。'

Set-Location (Join-Path $Root 'relay')
Invoke-Step '[3/5] 更新中转依赖...' { npm.cmd install --no-audit --no-fund } '依赖安装失败，请检查网络后重试。'
Invoke-Step '      部署中转（需要时会打开浏览器登录 Cloudflare）...' { npx.cmd wrangler deploy } '中转没更新成功，手机聊天会用不了，其他功能不受影响。'

Write-Host '[4/5] 检查提醒插件...' -ForegroundColor Cyan
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $AgentDir 'hooks\install-hooks.ps1')

Write-Host '[5/5] 重启电脑端（这个窗口不要关）...' -ForegroundColor Cyan
# 只结束占着提醒端口的旧电脑端，不碰其他 node 程序
$old = Get-NetTCPConnection -LocalPort 43120 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($old) {
  $process = Get-Process -Id $old.OwningProcess -ErrorAction SilentlyContinue
  if ($process -and $process.ProcessName -eq 'node') { Stop-Process -Id $process.Id -Force }
}
& (Join-Path $AgentDir 'start-agent.ps1')
