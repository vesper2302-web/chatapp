param(
  [switch]$Silent,
  [switch]$Console,
  [int]$Port = 19310
)

$ErrorActionPreference = 'Stop'
$v2Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$logDir = Join-Path $v2Dir 'local-logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$elevLog = Join-Path $logDir 'admin-elevate.log'

function Write-ElevLog([string]$msg) {
  $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg"
  Add-Content -Path $elevLog -Value $line -Encoding UTF8
  if (-not $Silent) { Write-Host $msg }
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $isAdmin) {
  Write-ElevLog "Not elevated yet; requesting official Windows UAC elevation..."
  $argList = @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-Port', "$Port")
  if ($Silent) { $argList += '-Silent' }
  if ($Console) { $argList += '-Console' }
  if ($Silent) {
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList (@('-WindowStyle', 'Hidden') + $argList) -Verb RunAs
  } else {
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs
  }
  exit 0
}

Write-ElevLog "=== Elevated Administrator launch started (Port=$Port, Silent=$Silent) ==="

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-ElevLog "ERROR: Node.js not found on PATH."
  if (-not $Silent) { Read-Host "Press Enter to close" }
  exit 1
}
$nodeExe = $nodeCmd.Source
$entry = Join-Path $v2Dir 'work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs'
if (-not (Test-Path $entry)) {
  Write-ElevLog "ERROR: Gateway script not found: $entry"
  if (-not $Silent) { Read-Host "Press Enter to close" }
  exit 1
}

Write-ElevLog "[1/3] Stopping existing standard-privilege Xingyu gateway and cua-driver..."
$oldNodes = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'openteam-mobile-gateway\.mjs' }
foreach ($p in $oldNodes) {
  Write-ElevLog "Stopping old gateway PID=$($p.ProcessId)"
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  try { Wait-Process -Id $p.ProcessId -Timeout 4 -ErrorAction SilentlyContinue } catch {}
}

$cuaExe = Join-Path $env:LOCALAPPDATA 'Programs\Cua\cua-driver\bin\cua-driver.exe'
if (Test-Path $cuaExe) {
  try { & $cuaExe stop *> $null } catch {}
}
$oldCuas = Get-CimInstance Win32_Process -Filter "Name='cua-driver.exe'" -ErrorAction SilentlyContinue
foreach ($p in $oldCuas) {
  Write-ElevLog "Stopping old cua-driver PID=$($p.ProcessId)"
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  try { Wait-Process -Id $p.ProcessId -Timeout 3 -ErrorAction SilentlyContinue } catch {}
}
Start-Sleep -Milliseconds 600

Write-ElevLog "[2/3] Starting elevated Xingyu gateway on 0.0.0.0:$Port..."
if ($Console) {
  Set-Location $v2Dir
  & $nodeExe $entry --host 0.0.0.0 --port "$Port" --mode auto
  exit $LASTEXITCODE
}

$logOut = Join-Path $logDir 'win-host-admin.log'
$logErr = Join-Path $logDir 'win-host-admin.err.log'
$gwProc = Start-Process -FilePath $nodeExe `
  -ArgumentList @($entry, '--host', '0.0.0.0', '--port', "$Port", '--mode', 'auto') `
  -WorkingDirectory $v2Dir `
  -RedirectStandardOutput $logOut `
  -RedirectStandardError $logErr `
  -WindowStyle Hidden `
  -PassThru

Write-ElevLog "Spawned elevated node.exe PID=$($gwProc.Id), waiting for readiness..."

$ready = $false
$elevatedVerified = $false
$tokPath = Join-Path $env:USERPROFILE '.openteam-mobile-token'
$tok = if (Test-Path $tokPath) { (Get-Content -Raw $tokPath).Trim() } else { '' }

for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep -Milliseconds 400
  try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/v1/health" -TimeoutSec 2
    if ($h.ok) {
      $ready = $true
      if ($tok) {
        try {
          $mcp = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/v1/mcp" -Headers @{ Authorization = "Bearer $tok" } -TimeoutSec 3
          $elevatedVerified = [bool]$mcp.hostPrivilege.isElevated
        } catch {}
      }
      break
    }
  } catch {}
}

if ($ready) {
  Write-ElevLog "[3/3] SUCCESS: Xingyu gateway PID=$($gwProc.Id) is ready on port $Port (isElevated=$elevatedVerified)."
} else {
  Write-ElevLog "[WARN] Gateway readiness check timed out. Check $logOut and $logErr."
}

if (-not $Silent) {
  Start-Sleep -Seconds 3
}
