@echo off
setlocal
chcp 65001 >nul
set "V2_DIR=%~dp0"
if "%V2_DIR:~-1%"=="\" set "V2_DIR=%V2_DIR:~0,-1%"
set "VBS_PATH=%V2_DIR%\Start-Win-Host-Silent.vbs"

echo ========================================================
echo   Xingyu v2 - Install Windows Host Background Service
echo ========================================================

powershell -NoProfile -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run';" ^
  "$cmd = 'wscript.exe //nologo \"' + $env:VBS_PATH + '\"';" ^
  "Set-ItemProperty -Path $runKey -Name 'XingyuV2Host' -Value $cmd;" ^
  "Write-Host '[OK] Registered logon autostart in HKCU Run (XingyuV2Host).'"

echo [INFO] Starting Windows Host gateway on 0.0.0.0:19310...
wscript.exe //nologo "%VBS_PATH%"

powershell -NoProfile -Command ^
  "try {" ^
  "  if (-not (Get-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -ErrorAction SilentlyContinue)) {" ^
  "    New-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -Direction Inbound -Protocol TCP -LocalPort 19310 -Action Allow -Profile Any -ErrorAction Stop | Out-Null;" ^
  "  }" ^
  "  Write-Host '[OK] Windows Firewall rule TCP 19310 enabled.'" ^
  "} catch {" ^
  "  Write-Host '[WARN] Need Administrator privileges to add Firewall rule TCP 19310. Right-click this script and Run as Administrator if Mac/iPhone cannot reach port 19310.'" ^
  "}"

endlocal
