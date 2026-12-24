param(
  [switch]$Silent
)

$ErrorActionPreference = 'Stop'
$v2Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbsPath = Join-Path $v2Dir 'Start-Win-Host-Silent.vbs'
$adminPs1 = Join-Path $v2Dir 'Start-Xingyu-v2-Admin.ps1'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  if (-not $Silent) { Write-Host '[信息] 正在请求 Windows 管理员权限以注册高权限开机自启任务（请在 UAC 窗口点「是」）...' }
  $argsList = @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath)
  if ($Silent) {
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList (@('-WindowStyle', 'Hidden') + $argsList + '-Silent') -Verb RunAs
  } else {
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argsList -Verb RunAs
  }
  exit 0
}

if (-not $Silent) {
  Write-Host '========================================================'
  Write-Host '  星语 v2 · 安装管理员权限开机自启服务 (Task Scheduler)'
  Write-Host '========================================================'
}

Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'XingyuV2Host' -ErrorAction SilentlyContinue

# Stop existing gateway & cua-driver cleanly before registering and running the elevated task
$oldNodes = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'openteam-mobile-gateway\.mjs' }
foreach ($p in $oldNodes) {
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  try { Wait-Process -Id $p.ProcessId -Timeout 4 -ErrorAction SilentlyContinue } catch {}
}
$cuaExe = Join-Path $env:LOCALAPPDATA 'Programs\Cua\cua-driver\bin\cua-driver.exe'
if (Test-Path $cuaExe) { try { & $cuaExe stop *> $null } catch {} }
Get-CimInstance Win32_Process -Filter "Name='cua-driver.exe'" -ErrorAction SilentlyContinue | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

# Register persistent Highest-privilege logon Scheduled Task via wscript.exe (zero console window)
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//nologo `"$vbsPath`"" -WorkingDirectory $v2Dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'XingyuV2WinHostAdmin' -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Force | Out-Null

if (-not $Silent) {
  Write-Host '[OK] 已注册高权限登录自启任务：XingyuV2WinHostAdmin（无黑窗、管理员权限常驻、开机自动启动）。' -ForegroundColor Green
}

try {
  if (-not (Get-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -Direction Inbound -Protocol TCP -LocalPort 19310 -Action Allow -Profile Any | Out-Null
  }
  if (-not $Silent) { Write-Host '[OK] Windows 防火墙 TCP 19310 入站规则已放行。' -ForegroundColor Green }
} catch {
  if (-not $Silent) { Write-Host "[WARN] 防火墙规则检查失败：$($_.Exception.Message)" -ForegroundColor Yellow }
}

if (-not $Silent) { Write-Host '[INFO] 正在通过计划任务启动高权限星语主机...' }
Start-ScheduledTask -TaskName 'XingyuV2WinHostAdmin'

if (-not $Silent) {
  Start-Sleep -Seconds 3
  Write-Host ''
  Write-Host '[完成] 如需卸载自启任务：schtasks /Delete /TN "XingyuV2WinHostAdmin" /F' -ForegroundColor Cyan
  Read-Host '按回车关闭窗口'
}
