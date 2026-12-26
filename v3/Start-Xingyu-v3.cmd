@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   星语 v3 · 多模型协同网关 (默认端口 19330，与 v2 隔离)
echo ========================================================
node "%~dp0work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs" --host 0.0.0.0 --port 19330 --mode auto
pause
