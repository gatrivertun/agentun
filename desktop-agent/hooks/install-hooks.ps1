# Install or remove the tunsagent hooks for Cursor / VS Code Copilot / Windsurf / Kiro / WorkBuddy / Cline.
#   Preview   : powershell -ExecutionPolicy Bypass -File install-hooks.ps1 -WhatIf
#   Install   : powershell -ExecutionPolicy Bypass -File install-hooks.ps1
#   One IDE   : ... -Target Cursor|VSCode|Windsurf|Kiro|WorkBuddy|Cline   (skips detection)
#   Kiro      : ... -Target Kiro -KiroWorkspace <project dir> and/or -KiroAgentFile <agent json>
#   Uninstall : ... -Uninstall   (Kiro needs the same -KiroWorkspace / -KiroAgentFile)
# The default target, All, means every detected IDE. Cline is never detected, name it explicitly.
# Existing hooks are kept, every changed file is backed up first, and re-running is a no-op.
# ASCII only on purpose: Windows PowerShell 5.1 misreads UTF-8 scripts without a BOM.
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [ValidateSet('All', 'Cursor', 'VSCode', 'Windsurf', 'Kiro', 'WorkBuddy', 'Cline')]
  [string]$Target = 'All',
  [switch]$Uninstall,
  [string]$CursorFile = (Join-Path $env:USERPROFILE '.cursor\hooks.json'),
  [string]$VSCodeFile = (Join-Path $env:USERPROFILE '.copilot\hooks\tunsagent.json'),
  [string]$WindsurfFile = (Join-Path $env:USERPROFILE '.codeium\windsurf\hooks.json'),
  [string]$WorkBuddyFile = (Join-Path $env:USERPROFILE '.workbuddy\settings.json'),
  [string]$KiroWorkspace = '',
  [string]$KiroAgentFile = '',
  [string]$ClineHooksDir = (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Cline\Hooks')
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$utf8Bom = New-Object System.Text.UTF8Encoding($true)
$bridge = (Join-Path $PSScriptRoot 'notify-hook.mjs').Replace('\', '/')

if (-not $Uninstall) {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'node was not found in PATH.' }
  if (-not (Test-Path -LiteralPath $bridge)) { throw "Bridge script not found: $bridge" }
}

function Read-Template([string]$Name) {
  $text = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $Name), $utf8)
  return $text.Replace('__NOTIFY_HOOK__', $bridge) | ConvertFrom-Json
}

function Get-BackupPath([string]$Path) {
  return "$Path.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')"
}

function Save-File([string]$Path, [string]$Text, $Encoding) {
  $dir = Split-Path -Parent $Path
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $temp = "$Path.tunsagent.tmp"
  [IO.File]::WriteAllText($temp, $Text, $Encoding)
  if (Test-Path -LiteralPath $Path) {
    # Replace swaps the file atomically and keeps the original as the backup.
    $backup = Get-BackupPath $Path
    [IO.File]::Replace($temp, $Path, $backup)
    Write-Output "Backup: $backup"
  } else {
    [IO.File]::Move($temp, $Path)
  }
}

function Remove-WithBackup([string]$Path) {
  $backup = Get-BackupPath $Path
  [IO.File]::Move($Path, $backup)
  Write-Output "Removed: $Path"
  Write-Output "Backup: $backup"
}

function Test-OwnEntry($Entry) {
  # WorkBuddy wraps its commands one level deeper, like Claude Code does.
  foreach ($inner in @($Entry.hooks)) { if ($inner -and (Test-OwnEntry $inner)) { return $true } }
  return ("$($Entry.command)" -like '*notify-hook.mjs*--workbench*') -or ("$($Entry.powershell)" -like '*notify-hook.mjs*--workbench*')
}

# JSON config shared with the user's own hooks: merge our entries in, or take only ours out.
function Update-HookFile($Template, [string]$Path) {
  $exists = Test-Path -LiteralPath $Path
  if ($Uninstall -and -not $exists) { Write-Output "Nothing to remove: $Path"; return }

  $config = New-Object PSObject
  if ($exists) {
    $text = [IO.File]::ReadAllText($Path, $utf8)
    if ($text.Trim()) {
      try { $config = $text | ConvertFrom-Json } catch { throw "Invalid JSON, left untouched: $Path" }
      if ($config -isnot [System.Management.Automation.PSCustomObject]) { throw "Unexpected JSON root, left untouched: $Path" }
    }
  }
  $before = $config | ConvertTo-Json -Depth 50 -Compress
  $hasHooks = [bool]$config.PSObject.Properties['hooks']
  if ($hasHooks -and $config.hooks -isnot [System.Management.Automation.PSCustomObject]) { throw "'hooks' is not an object, left untouched: $Path" }

  if ($Uninstall) {
    if ($hasHooks) {
      foreach ($event in @($config.hooks.PSObject.Properties)) {
        $all = @($event.Value)
        $kept = @($all | Where-Object { -not (Test-OwnEntry $_) })
        if ($kept.Count -eq $all.Count) { continue }
        if ($kept.Count) { $event.Value = [object[]]$kept } else { $config.hooks.PSObject.Properties.Remove($event.Name) }
      }
    }
    if ($before -ceq ($config | ConvertTo-Json -Depth 50 -Compress)) { Write-Output "Nothing to remove: $Path"; return }
    if (-not $PSCmdlet.ShouldProcess($Path, 'Back up and remove tunsagent hooks')) { return }

    # Nothing but our own scaffolding left: remove the file instead of leaving an empty shell.
    $extra = @($config.PSObject.Properties | Where-Object { -not $Template.PSObject.Properties[$_.Name] })
    if (-not $extra.Count -and -not @($config.hooks.PSObject.Properties).Count) { Remove-WithBackup $Path; return }
    Save-File $Path ($config | ConvertTo-Json -Depth 50) $utf8
    Write-Output "Uninstalled: $Path"
    return
  }

  foreach ($prop in $Template.PSObject.Properties) {
    if ($prop.Name -ne 'hooks' -and -not $config.PSObject.Properties[$prop.Name]) {
      $config | Add-Member -NotePropertyName $prop.Name -NotePropertyValue $prop.Value
    }
  }
  if (-not $hasHooks) { $config | Add-Member -NotePropertyName 'hooks' -NotePropertyValue (New-Object PSObject) }

  foreach ($event in $Template.hooks.PSObject.Properties) {
    $kept = @()
    $current = $config.hooks.PSObject.Properties[$event.Name]
    if ($current) {
      # Drop only our own earlier entry (the repo may have moved), keep everything else.
      $kept = @($current.Value | Where-Object { $null -ne $_ -and -not (Test-OwnEntry $_) })
    }
    $merged = [object[]]($kept + @($event.Value))
    $config.hooks | Add-Member -NotePropertyName $event.Name -NotePropertyValue $merged -Force
  }

  if ($exists -and $before -ceq ($config | ConvertTo-Json -Depth 50 -Compress)) { Write-Output "Already up to date: $Path"; return }
  if (-not $PSCmdlet.ShouldProcess($Path, 'Back up and merge hooks')) { return }
  Save-File $Path ($config | ConvertTo-Json -Depth 50) $utf8
  Write-Output "Installed: $Path"
}

# A file that belongs to us alone (Kiro IDE hook, Cline script). Never touch one the user wrote.
function Update-OwnedFile([string]$Path, [string]$Text, $Encoding) {
  $current = $null
  if (Test-Path -LiteralPath $Path) { $current = [IO.File]::ReadAllText($Path, $utf8) }
  $ours = ($null -ne $current) -and ($current -like '*notify-hook.mjs*--workbench*')

  if ($Uninstall) {
    if (-not $ours) { Write-Output "Nothing to remove: $Path"; return }
    if ($PSCmdlet.ShouldProcess($Path, 'Back up and remove')) { Remove-WithBackup $Path }
    return
  }
  if (($null -ne $current) -and -not $ours) { throw "A hook of your own already exists, left untouched: $Path" }
  if ($current -ceq $Text) { Write-Output "Already up to date: $Path"; return }
  if (-not $PSCmdlet.ShouldProcess($Path, 'Back up and write hook')) { return }
  Save-File $Path $Text $Encoding
  Write-Output "Installed: $Path"
}

function Update-Kiro {
  $template = Read-Template 'kiro-hooks.example.json'
  if (-not $KiroWorkspace -and -not $KiroAgentFile) {
    Write-Output 'Kiro: skipped, its hooks are per project / per agent. Pass -KiroWorkspace <dir> (IDE) or -KiroAgentFile <json> (CLI).'
    return
  }
  if ($KiroWorkspace) {
    if (-not (Test-Path -LiteralPath $KiroWorkspace -PathType Container)) { throw "Kiro workspace not found: $KiroWorkspace" }
    $root = (Resolve-Path -LiteralPath $KiroWorkspace).ProviderPath
    foreach ($file in $template.ide.PSObject.Properties) {
      Update-OwnedFile (Join-Path $root ".kiro\hooks\$($file.Name)") ($file.Value | ConvertTo-Json -Depth 50) $utf8
    }
  }
  if ($KiroAgentFile) {
    # An agent definition needs more than hooks, so only extend an existing one.
    if (-not (Test-Path -LiteralPath $KiroAgentFile -PathType Leaf)) { throw "Kiro agent file not found: $KiroAgentFile" }
    Update-HookFile $template.cli (Resolve-Path -LiteralPath $KiroAgentFile).ProviderPath
  }
}

function Update-Cline {
  $template = Read-Template 'cline-hooks.example.json'
  # BOM: Windows PowerShell 5.1 needs it to read a non-ASCII bridge path.
  $text = (@($template.script) -join "`r`n") + "`r`n"
  foreach ($name in $template.events) {
    # One existing user script must not stop the other events.
    try { Update-OwnedFile (Join-Path $ClineHooksDir "$name.ps1") $text.Replace('__EVENT__', $name) $utf8Bom } catch { Add-Failure 'Cline' $_ }
  }
}

$script:failed = $false
function Add-Failure([string]$Name, $ErrorRecord) {
  $script:failed = $true
  Write-Output "FAILED ${Name}: $($ErrorRecord.Exception.Message)"
}

$installedApps = $null
function Test-IdeInstalled([string[]]$ExePaths, [string[]]$Commands, [string]$DisplayName) {
  foreach ($path in $ExePaths) { if (Test-Path -LiteralPath $path) { return $true } }
  foreach ($command in $Commands) { if (Get-Command $command -ErrorAction SilentlyContinue) { return $true } }
  # Custom install locations still register an uninstall entry.
  if ($null -eq $script:installedApps) {
    $keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
      'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
      'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    $script:installedApps = @(Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | ForEach-Object { "$($_.DisplayName)" })
  }
  return [bool]@($script:installedApps | Where-Object { $_ -match $DisplayName }).Count
}

$programs = Join-Path $env:LOCALAPPDATA 'Programs'
# Cursor also ships a 'code' command, so VS Code is not detected by command name.
$detectors = [ordered]@{
  Cursor   = { Test-IdeInstalled @("$programs\cursor\Cursor.exe") @('cursor') '^Cursor\b' }
  VSCode   = { Test-IdeInstalled @("$programs\Microsoft VS Code\Code.exe", "$env:ProgramFiles\Microsoft VS Code\Code.exe") @() '^Microsoft Visual Studio Code\b' }
  Windsurf = { Test-IdeInstalled @("$programs\Windsurf\Windsurf.exe") @('windsurf') '^Windsurf\b' }
  Kiro     = { Test-IdeInstalled @("$programs\Kiro\Kiro.exe") @('kiro', 'kiro-cli') '^Kiro\b' }
  WorkBuddy = { (Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.workbuddy')) -or (Test-IdeInstalled @() @() '^WorkBuddy\b') }
}

if ($Target -ne 'All') {
  $targets = @($Target)
} elseif ($Uninstall) {
  # Clean up even when the IDE itself is already gone.
  $targets = @($detectors.Keys) + 'Cline'
} else {
  $targets = @()
  foreach ($name in $detectors.Keys) {
    if (& $detectors[$name]) { Write-Output "Detected: $name"; $targets += $name } else { Write-Output "Not detected: $name" }
  }
}

foreach ($name in $targets) {
  # One broken config must not stop the other IDEs.
  try {
    switch ($name) {
      'Cursor' { Update-HookFile (Read-Template 'cursor-hooks.example.json') $CursorFile }
      'VSCode' { Update-HookFile (Read-Template 'vscode-hooks.example.json') $VSCodeFile }
      'Windsurf' { Update-HookFile (Read-Template 'windsurf-hooks.example.json') $WindsurfFile }
      'WorkBuddy' { Update-HookFile (Read-Template 'workbuddy-hooks.example.json') $WorkBuddyFile }
      'Kiro' { Update-Kiro }
      'Cline' { Update-Cline }
    }
  } catch {
    Add-Failure $name $_
  }
}
if ($script:failed) { exit 1 }
