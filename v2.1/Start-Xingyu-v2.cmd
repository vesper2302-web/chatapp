@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0" || exit /b 1

where.exe node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 20+ : https://nodejs.org/
  pause
  exit /b 1
)

if "%XINGYU_PORT%"=="" set "XINGYU_PORT=19310"
echo ============================================================
echo   星语 v2 (Xingyu v2) · GPT / Gemini / DeepSeek 多接口聊天服务
echo ============================================================
echo   支持模式：本地 CLI (codex / agy / ollama / lms) / 网页接口 / HTTP API
echo   端口：%XINGYU_PORT%
echo.
node ".\work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs" --host 0.0.0.0 --port %XINGYU_PORT% --mode auto
pause
