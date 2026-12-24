@echo off
chcp 65001 >nul
setlocal EnableExtensions

:: Official Windows UAC elevation check (required to register /RL HIGHEST scheduled task)
net session >nul 2>&1
if errorlevel 1 (
  echo [信息] 正在请求 Windows 管理员权限以注册开机自启高权限任务（请在 UAC 窗口点击「是」）...
  powershell -NoLogo -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b %errorlevel%
)

set "V2_DIR=%~dp0"
if "%V2_DIR:~-1%"=="\" set "V2_DIR=%V2_DIR:~0,-1%"
set "ADMIN_LAUNCHER=%V2_DIR%\Start-Xingyu-v2-Admin.cmd"

echo ========================================================
echo   星语 v2 · 安装管理员权限后台自启服务 (Task Scheduler)
echo ========================================================

:: Remove old standard-privilege HKCU Run entry to avoid duplicate gateways
powershell -NoLogo -NoProfile -Command ^
  "Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'XingyuV2Host' -ErrorAction SilentlyContinue"

:: Register logon Scheduled Task with Highest Privileges (/RL HIGHEST)
schtasks /Create /F /TN "XingyuV2WinHostAdmin" /TR "\"%ADMIN_LAUNCHER%\" --silent" /SC ONLOGON /RL HIGHEST
if errorlevel 1 (
  echo [错误] 注册计划任务失败。
  pause
  exit /b 1
)
echo [OK] 已注册开机高权限自启任务：XingyuV2WinHostAdmin（登录系统自动以管理员权限启动，无需重复点 UAC）。

:: Ensure Firewall allows TCP 19310 for LAN / Mac / iPhone / iPad
powershell -NoLogo -NoProfile -Command ^
  "if (-not (Get-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -ErrorAction SilentlyContinue)) {" ^
  "  New-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -Direction Inbound -Protocol TCP -LocalPort 19310 -Action Allow -Profile Any | Out-Null;" ^
  "}" ^
  "Write-Host '[OK] Windows 防火墙 TCP 19310 入站规则已放行。'"

echo [INFO] 正在立即以管理员权限启动星语主机...
call "%ADMIN_LAUNCHER%" --silent

echo.
echo [完成] 如需卸载自启任务，运行：schtasks /Delete /TN "XingyuV2WinHostAdmin" /F
pause
endlocal
