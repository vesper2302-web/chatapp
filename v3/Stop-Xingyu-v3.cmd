@echo off
chcp 65001 >nul
powershell.exe -NoLogo -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'openteam-mobile-gateway\.mjs' -and $_.CommandLine -match '--port\s+19330\b' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
echo 已停止星语 v3 (端口 19330)，不影响正在运行的 v2 (端口 19310)。
pause
