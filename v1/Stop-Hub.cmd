@echo off
setlocal EnableExtensions
cd /d "%~dp0" || exit /b 1

if not exist "data\hub.pid" (
  echo No running XingyuChat Hub PID file found ^(data\hub.pid^).
  pause
  exit /b 0
)

set /p HUB_PID=<"data\hub.pid"
echo Stopping XingyuChat Hub ^(PID %HUB_PID%^)...
taskkill /PID %HUB_PID% /T /F
del /q "data\hub.pid" 2>nul
echo Done.
pause
