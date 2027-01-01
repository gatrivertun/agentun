param(
  [switch]$SkipDeploy
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$RelayDir = Join-Path $Root 'relay'
$AgentDir = Join-Path $Root 'desktop-agent'
$EnvFile = Join-Path $AgentDir '.env'

Write-Host '[1/5] Checking Node.js...' -ForegroundColor Cyan
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'ERROR: Node.js not found. Please install Node.js LTS from https://nodejs.org/' -ForegroundColor Red
  exit 1
}

Write-Host '[2/5] Installing desktop-agent dependencies...' -ForegroundColor Cyan
Push-Location $AgentDir
if (-not (Test-Path 'node_modules')) { npm.cmd install }
Pop-Location

$RelayWsUrl = ''
$MobileToken = ''
$AgentToken = ''

if (Test-Path $EnvFile) {
  $lines = Get-Content $EnvFile -Encoding UTF8
  foreach ($line in $lines) {
    if ($line -match '^RELAY_WS_URL=(.+)$') { $RelayWsUrl = $Matches[1].Trim() }
    if ($line -match '^AGENT_TOKEN=(.+)$') { $AgentToken = $Matches[1].Trim() }
    if ($line -match '^MOBILE_TOKEN=(.+)$') { $MobileToken = $Matches[1].Trim() }
  }
}

if (-not $SkipDeploy -and (-not $RelayWsUrl -or -not $AgentToken -or -not $MobileToken)) {
  Write-Host '[3/5] Deploying free Cloudflare relay (follow browser login if prompted)...' -ForegroundColor Cyan
  Push-Location $RelayDir
  if (-not (Test-Path 'node_modules')) { npm.cmd install }
  npx.cmd wrangler whoami *> $null
  if ($LASTEXITCODE -ne 0) {
    npx.cmd wrangler login
  }
  $deployOut = npx.cmd wrangler deploy 2>&1 | Out-String
  Write-Host $deployOut
  if ($deployOut -match 'https://([a-zA-Z0-9\-\.]+workers\.dev)') {
    $workerHost = $Matches[1]
    $RelayWsUrl = "wss://$workerHost/ws/desktop"
  }
  if (-not $MobileToken) { $MobileToken = 'agm_' + ([guid]::NewGuid().ToString('N').Substring(0, 20)) }
  if (-not $AgentToken) { $AgentToken = 'agd_' + ([guid]::NewGuid().ToString('N').Substring(0, 20)) }

  $MobileToken | npx.cmd wrangler secret put MOBILE_TOKEN | Out-Null
  $AgentToken | npx.cmd wrangler secret put AGENT_TOKEN | Out-Null
  Pop-Location

  @"
RELAY_WS_URL=$RelayWsUrl
AGENT_TOKEN=$AgentToken
MOBILE_TOKEN=$MobileToken
"@ | Set-Content -Path $EnvFile -Encoding UTF8
} else {
  Write-Host '[3/5] Reusing existing relay configuration from desktop-agent/.env' -ForegroundColor Green
}

Write-Host '[4/5] Auto-detecting local IDEs and installing Hooks (with backup)...' -ForegroundColor Cyan
$hookScript = Join-Path $AgentDir 'hooks\install-hooks.ps1'
if (Test-Path $hookScript) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File $hookScript
}

$MobileWsUrl = $RelayWsUrl -replace '/ws/desktop$', '/ws/mobile'
if ($MobileWsUrl -and $MobileToken) {
  $pairJson = (@{ u = $MobileWsUrl; t = $MobileToken } | ConvertTo-Json -Compress)
  $pairB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($pairJson)).TrimEnd('=').Replace('+','-').Replace('/','_')
  $pairCode = "agentun://pair?c=$pairB64"
  Write-Host ''
  Write-Host '==================================================' -ForegroundColor Green
  Write-Host '  手机端配对信息 (复制下面任意一种到 App 设置页即可)' -ForegroundColor Green
  Write-Host '==================================================' -ForegroundColor Green
  Write-Host "中转地址: $MobileWsUrl" -ForegroundColor Yellow
  Write-Host "安全密钥: $MobileToken" -ForegroundColor Yellow
  Write-Host "一键配对码: $pairCode" -ForegroundColor Cyan
  Write-Host '==================================================' -ForegroundColor Green
  Write-Host ''
}

Write-Host '[5/5] Starting desktop-agent daemon (keep this window open)...' -ForegroundColor Cyan
$env:RELAY_WS_URL = $RelayWsUrl
$env:AGENT_TOKEN = $AgentToken
Push-Location $AgentDir
npm.cmd start
Pop-Location
