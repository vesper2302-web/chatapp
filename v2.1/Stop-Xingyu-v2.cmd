@echo off
chcp 65001 >nul
setlocal EnableExtensions
echo 正在停止星语 v2 网关服务...
powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -Command ^
  "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'openteam-mobile-gateway\.mjs' } | ForEach-Object { Write-Host ('Stopping PID ' + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force }"
echo 已停止。
pause
