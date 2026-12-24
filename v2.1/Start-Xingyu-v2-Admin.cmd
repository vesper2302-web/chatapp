@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Xingyu-v2-Admin.ps1" %*
endlocal
