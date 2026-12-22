@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"
if not "%~1"=="" (
  node "%~dp0tools\download-voice-models.mjs" %*
  exit /b %ERRORLEVEL%
)
node "%~dp0tools\download-voice-models.mjs" --interactive
echo.
pause
