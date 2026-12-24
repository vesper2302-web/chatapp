$ErrorActionPreference = 'Stop'
$v2Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$adminPs1 = Join-Path $v2Dir 'Start-Xingyu-v2-Admin.ps1'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '[信息] 正在请求 Windows 管理员权限以注册高权限开机自启任务（请在 UAC 窗口点「是」）...'
  Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath) -Verb RunAs
  exit 0
}

Write-Host '========================================================'
Write-Host '  星语 v2 · 安装管理员权限开机自启服务 (Task Scheduler)'
Write-Host '========================================================'

Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'XingyuV2Host' -ErrorAction SilentlyContinue

$taskCmd = "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$adminPs1`" -Silent"
& schtasks.exe /Create /F /TN "XingyuV2WinHostAdmin" /TR $taskCmd /SC ONLOGON /RL HIGHEST
if ($LASTEXITCODE -ne 0) {
  Write-Host '[错误] 注册计划任务失败。' -ForegroundColor Red
  Read-Host '按回车关闭'
  exit 1
}
Write-Host '[OK] 已注册高权限登录自启任务：XingyuV2WinHostAdmin（以后开机自动管理员启动，不再重复弹 UAC）。' -ForegroundColor Green

try {
  if (-not (Get-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -Direction Inbound -Protocol TCP -LocalPort 19310 -Action Allow -Profile Any | Out-Null
  }
  Write-Host '[OK] Windows 防火墙 TCP 19310 入站规则已放行。' -ForegroundColor Green
} catch {
  Write-Host "[WARN] 防火墙规则检查失败：$($_.Exception.Message)" -ForegroundColor Yellow
}

Write-Host '[INFO] 正在立即以管理员权限重启星语主机与 cua-driver...'
& $adminPs1 -Silent

Write-Host ''
Write-Host '[完成] 如需卸载自启任务：schtasks /Delete /TN "XingyuV2WinHostAdmin" /F' -ForegroundColor Cyan
Read-Host '按回车关闭窗口'
