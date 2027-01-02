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
npm.cmd install --no-audit --no-fund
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

# PowerShell 5.1 在 Stop 模式下会把外部程序写到 stderr 的普通日志当成异常，所以统一从这里调用
function Invoke-Wrangler([string[]]$Arguments, [string]$InputText) {
  $ErrorActionPreference = 'Continue'
  if ($InputText) { $out = $InputText | & npx.cmd wrangler @Arguments 2>&1 } else { $out = & npx.cmd wrangler @Arguments 2>&1 }
  return [pscustomobject]@{ Ok = ($LASTEXITCODE -eq 0); Text = (($out | ForEach-Object { "$_" }) -join "`n") }
}

function Stop-Setup([string]$Message) {
  Write-Host "ERROR: $Message" -ForegroundColor Red
  exit 1
}

function Set-RelaySecret([string]$Name, [string]$Value) {
  $res = Invoke-Wrangler @('secret', 'put', $Name) $Value
  if (-not $res.Ok) { Write-Host $res.Text; Stop-Setup "设置 $Name 失败，未修改本机 .env" }
}

function New-Token([string]$Prefix) { return $Prefix + [guid]::NewGuid().ToString('N') }

function Save-EnvValues([System.Collections.IDictionary]$Values) {
  # 只更新这几项，保留用户写的其他配置
  $kept = @()
  if (Test-Path -LiteralPath $EnvFile) {
    $kept = @(Get-Content -LiteralPath $EnvFile -Encoding UTF8 | Where-Object { -not $Values.Contains(($_ -split '=', 2)[0].Trim()) })
  }
  $lines = $kept + @($Values.Keys | ForEach-Object { "$_=$($Values[$_])" })
  Set-Content -LiteralPath $EnvFile -Value $lines -Encoding UTF8
}

if ($RelayWsUrl -and $AgentToken) {
  Write-Host '[3/5] Reusing existing relay configuration from desktop-agent/.env' -ForegroundColor Green
  if (-not $MobileToken) {
    Write-Host '本机没有保存手机密钥，已连接的手机不受影响，不会重新部署或更换密钥。' -ForegroundColor Yellow
    Write-Host '想生成配对码，可粘贴之前填在 App 里的手机密钥；不需要就直接按回车。'
    $MobileToken = "$(Read-Host '手机密钥（可留空）')".Trim()
    if ($MobileToken) { Save-EnvValues ([ordered]@{ MOBILE_TOKEN = $MobileToken }) }
  }
} elseif ($SkipDeploy) {
  Stop-Setup 'desktop-agent/.env 缺少 RELAY_WS_URL 或 AGENT_TOKEN，请去掉 -SkipDeploy 重新运行'
} else {
  Write-Host '[3/5] Deploying free Cloudflare relay (follow browser login if prompted)...' -ForegroundColor Cyan
  Push-Location $RelayDir
  try {
    if (-not (Test-Path 'node_modules')) { npm.cmd install }
    $who = Invoke-Wrangler @('whoami')
    if (-not $who.Ok -or $who.Text -match 'not authenticated') {
      npx.cmd wrangler login
      if ($LASTEXITCODE -ne 0) { Stop-Setup 'Cloudflare 登录未完成' }
    }

    # 云端已有密钥说明以前部署过，换密钥会让现有手机和电脑掉线，必须先确认
    $secrets = Invoke-Wrangler @('secret', 'list')
    if ($secrets.Ok -and $secrets.Text -match 'MOBILE_TOKEN|AGENT_TOKEN') {
      Write-Host '检测到 Cloudflare 上已有 relay 密钥。继续会更换密钥，所有已配对设备都要重新配对。' -ForegroundColor Yellow
      if ("$(Read-Host '确定更换请输入 RESET，其他输入将退出')".Trim() -cne 'RESET') { Stop-Setup '已取消，未做任何改动' }
    }

    $deploy = Invoke-Wrangler @('deploy')
    Write-Host $deploy.Text
    if (-not $deploy.Ok) { Stop-Setup 'relay 部署失败' }
    if ($deploy.Text -notmatch 'https://([a-zA-Z0-9\-\.]+\.workers\.dev)') { Stop-Setup '部署输出里没有找到 workers.dev 地址' }
    $RelayWsUrl = "wss://$($Matches[1])/ws/desktop"

    $MobileToken = New-Token 'agm_'
    $AgentToken = New-Token 'agd_'
    Set-RelaySecret 'MOBILE_TOKEN' $MobileToken
    Set-RelaySecret 'AGENT_TOKEN' $AgentToken
    Save-EnvValues ([ordered]@{ RELAY_WS_URL = $RelayWsUrl; AGENT_TOKEN = $AgentToken; MOBILE_TOKEN = $MobileToken })
  } finally {
    Pop-Location
  }
}

Write-Host '[4/5] Auto-detecting local IDEs and installing Hooks (with backup)...' -ForegroundColor Cyan
$hookScript = Join-Path $AgentDir 'hooks\install-hooks.ps1'
if (Test-Path $hookScript) {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $hookScript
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
  Write-Host '二维码会在浏览器里弹出，用手机上的 Agentun 扫码即可；以后可双击「手机配对.bat」再次显示。' -ForegroundColor Cyan
  Start-Process -FilePath node -ArgumentList '--experimental-strip-types', '--no-warnings', 'src/pair.ts' -WorkingDirectory $AgentDir -WindowStyle Minimized
  Write-Host '==================================================' -ForegroundColor Green
  Write-Host ''
}

Write-Host '[5/5] Starting desktop-agent daemon (keep this window open)...' -ForegroundColor Cyan
& (Join-Path $AgentDir 'start-agent.ps1')
