@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0" || exit /b 1

where.exe node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 22.5+ : https://nodejs.org/
  pause
  exit /b 1
)

node -e "const [maj,min]=process.versions.node.split('.').map(Number); process.exit(maj>22||(maj===22&&min>=5)?0:1)"
if errorlevel 1 (
  echo [错误] 当前 Node.js 版本过低，星语聊需要 Node.js 22.5 及以上版本: https://nodejs.org/
  pause
  exit /b 1
)

if "%XINGYU_PORT%"=="" set "XINGYU_PORT=3456"
echo 正在启动星语聊 XingyuChat Hub (端口 %XINGYU_PORT%)...
node .\server\index.mjs --open
pause
