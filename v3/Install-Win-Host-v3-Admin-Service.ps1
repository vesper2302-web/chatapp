param([switch]$Silent)
$ErrorActionPreference = 'Stop'
$v3Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbsPath = Join-Path $v3Dir 'Start-Win-Host-Silent.vbs'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $argsList = @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath)
  if ($Silent) {
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList (@('-WindowStyle', 'Hidden') + $argsList + '-Silent') -Verb RunAs
  } else {
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argsList -Verb RunAs
  }
  exit 0
}

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//nologo `"$vbsPath`"" -WorkingDirectory $v3Dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'XingyuV3WinHostAdmin' -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Force | Out-Null

try {
  if (-not (Get-NetFirewallRule -DisplayName 'Xingyu v3 Host (TCP 19330)' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'Xingyu v3 Host (TCP 19330)' -Direction Inbound -Protocol TCP -LocalPort 19330 -Action Allow -Profile Any | Out-Null
  }
} catch {}

Start-ScheduledTask -TaskName 'XingyuV3WinHostAdmin'
if (-not $Silent) {
  Write-Host '[OK] 已注册星语 v3 管理员开机自启任务 XingyuV3WinHostAdmin (端口 19330，与 v2 互不干扰)。' -ForegroundColor Green
  Read-Host '按回车关闭窗口'
}
