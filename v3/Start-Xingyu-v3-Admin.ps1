param(
  [switch]$Silent,
  [switch]$Console,
  [int]$Port = 19330
)

$ErrorActionPreference = 'Stop'
$v3Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$logDir = Join-Path $v3Dir 'local-logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$elevLog = Join-Path $logDir 'admin-elevate-v3.log'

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

Write-ElevLog "=== Elevated Xingyu v3 launch started (Port=$Port, Silent=$Silent) ==="

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-ElevLog "ERROR: Node.js not found on PATH."
  if (-not $Silent) { Read-Host "Press Enter to close" }
  exit 1
}
$nodeExe = $nodeCmd.Source
$entry = Join-Path $v3Dir 'work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs'

Write-ElevLog "[1/3] Stopping existing v3 gateway on port $Port (leaving v2 on 19310 untouched)..."
$oldNodes = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'openteam-mobile-gateway\.mjs' -and $_.CommandLine -match "--port\s+$Port\b" }
foreach ($p in $oldNodes) {
  Write-ElevLog "Stopping old v3 gateway PID=$($p.ProcessId)"
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  try { Wait-Process -Id $p.ProcessId -Timeout 4 -ErrorAction SilentlyContinue } catch {}
}
Start-Sleep -Milliseconds 400

Write-ElevLog "[2/3] Starting elevated Xingyu v3 gateway on 0.0.0.0:$Port..."
if ($Console) {
  Set-Location $v3Dir
  & $nodeExe $entry --host 0.0.0.0 --port "$Port" --mode auto
  exit $LASTEXITCODE
}

$logOut = Join-Path $logDir 'win-host-v3-admin.log'
$logErr = Join-Path $logDir 'win-host-v3-admin.err.log'
$gwProc = Start-Process -FilePath $nodeExe `
  -ArgumentList @($entry, '--host', '0.0.0.0', '--port', "$Port", '--mode', 'auto') `
  -WorkingDirectory $v3Dir `
  -RedirectStandardOutput $logOut `
  -RedirectStandardError $logErr `
  -WindowStyle Hidden `
  -PassThru

$ready = $false
for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep -Milliseconds 400
  try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/v1/health" -TimeoutSec 2
    if ($h.ok) { $ready = $true; break }
  } catch {}
}

if ($ready) {
  Write-ElevLog "[3/3] SUCCESS: Xingyu v3 gateway PID=$($gwProc.Id) is ready on port $Port."
} else {
  Write-ElevLog "[WARN] Gateway readiness check timed out. Check $logOut and $logErr."
}

if (-not $Silent) { Start-Sleep -Seconds 2 }
