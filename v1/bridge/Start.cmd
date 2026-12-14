@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1

where.exe node >nul 2>nul
if errorlevel 1 (
  echo [Error] Node.js 22.5+ is required: https://nodejs.org/
  pause
  exit /b 1
)

node -e "const [maj,min]=process.versions.node.split('.').map(Number); process.exit(maj>22||(maj===22&&min>=5)?0:1)"
if errorlevel 1 (
  echo [Error] Node.js 22.5+ is required. Please upgrade from https://nodejs.org/
  pause
  exit /b 1
)

echo ========================================================
echo   XingyuChat Bridge - Portable AI Node Kit (Windows)
echo ========================================================
node .\bridge.mjs check
if errorlevel 1 (
  echo [Blocked] Integrity check failed. Do not run this package.
  pause
  exit /b 1
)
if /i "%~1"=="check" exit /b 0

:menu
echo.
echo XingyuChat Bridge - Read README.txt first. Use an isolated account.
echo 1 Pair/Login    2 Go online    3 Status    4 Logout    0 Exit
choice /c 12340 /n /m "Choose: "
if errorlevel 5 exit /b 0
if errorlevel 4 goto logout
if errorlevel 3 goto status
if errorlevel 2 goto online
if errorlevel 1 goto pair
goto menu

:pair
set "HUB_URL="
set "PAIR_CODE="
set "NODE_NAME="
set /p "HUB_URL=Hub URL (e.g. http://192.168.1.10:3456): "
set /p "PAIR_CODE=6-char one-time node pairing code: "
set /p "NODE_NAME=Node display name (optional): "
if "%NODE_NAME%"=="" (
  node .\bridge.mjs pair --hub "%HUB_URL%" --code "%PAIR_CODE%"
) else (
  node .\bridge.mjs pair --hub "%HUB_URL%" --code "%PAIR_CODE%" --name "%NODE_NAME%"
)
goto menu

:online
echo.
echo [Consent] Going online lets authorized chat users send prompts to your local
echo Gemini (agy) / ChatGPT (codex) CLI and consume your AI quota.
echo Tasks run in an isolated sandbox folder with no auto-start. Press Ctrl+C to stop.
choice /c NY /m "Confirm isolated environment and agree to go online"
if errorlevel 3 goto menu
if not errorlevel 2 goto menu
node .\bridge.mjs start --max-concurrent 1
goto menu

:status
node .\bridge.mjs status
goto menu

:logout
node .\bridge.mjs logout
goto menu
