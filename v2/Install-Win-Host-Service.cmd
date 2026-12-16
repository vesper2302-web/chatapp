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
  "$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('//nologo \"' + $env:VBS_PATH + '\"');" ^
  "$trigger = New-ScheduledTaskTrigger -AtLogOn;" ^
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365);" ^
  "Register-ScheduledTask -TaskName 'XingyuV2Host' -Action $action -Trigger $trigger -Settings $settings -Description 'Xingyu v2 Windows Host Gateway (Port 19310)' -Force | Out-Null;" ^
  "Start-ScheduledTask -TaskName 'XingyuV2Host';" ^
  "Write-Host '[OK] Scheduled Task XingyuV2Host registered and started.'"

powershell -NoProfile -Command ^
  "try {" ^
  "  if (-not (Get-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -ErrorAction SilentlyContinue)) {" ^
  "    New-NetFirewallRule -DisplayName 'Xingyu v2 Host (TCP 19310)' -Direction Inbound -Protocol TCP -LocalPort 19310 -Action Allow -Profile Any | Out-Null;" ^
  "  }" ^
  "  Write-Host '[OK] Windows Firewall rule TCP 19310 enabled.'" ^
  "} catch {" ^
  "  Write-Host '[WARN] Need Administrator privileges to add Firewall rule TCP 19310. Right-click this script and Run as Administrator if Mac/iPhone cannot reach port 19310.'" ^
  "}"

endlocal
