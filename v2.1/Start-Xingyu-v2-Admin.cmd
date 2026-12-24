@echo off
chcp 65001 >nul
setlocal EnableExtensions

:: Official Windows UAC elevation check (uses standard Windows RunAs consent prompt)
net session >nul 2>&1
if errorlevel 1 (
  echo [信息] 正在请求 Windows 管理员权限（请在弹出的 UAC 窗口点击「是」）...
  powershell -NoLogo -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList '%*' -Verb RunAs"
  exit /b %errorlevel%
)

set "V2_DIR=%~dp0"
if "%V2_DIR:~-1%"=="\" set "V2_DIR=%V2_DIR:~0,-1%"
cd /d "%V2_DIR%" || exit /b 1

where.exe node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 20+ : https://nodejs.org/
  pause
  exit /b 1
)

if "%XINGYU_PORT%"=="" set "XINGYU_PORT=19310"
if not exist "%V2_DIR%\local-logs" mkdir "%V2_DIR%\local-logs"

echo ============================================================
echo   星语 v2 (Xingyu v2) · 管理员权限主机启动器
echo ============================================================
echo [1/3] 正在停止旧的标准权限星语网关与 cua-driver 后台...

powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'SilentlyContinue';" ^
  "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'openteam-mobile-gateway\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force };" ^
  "$cua = Join-Path $env:LOCALAPPDATA 'Programs\Cua\cua-driver\bin\cua-driver.exe';" ^
  "if (Test-Path $cua) { & $cua stop *> $null };" ^
  "Get-CimInstance Win32_Process -Filter \"Name='cua-driver.exe'\" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force };" ^
  "Start-Sleep -Milliseconds 700"

echo [2/3] 正在以管理员权限启动星语网关 (0.0.0.0:%XINGYU_PORT%)...

if /i "%~1"=="--console" (
  node ".\work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs" --host 0.0.0.0 --port %XINGYU_PORT% --mode auto
  pause
  exit /b %errorlevel%
)

powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$v2 = $env:V2_DIR; $port = $env:XINGYU_PORT;" ^
  "$nodeExe = (Get-Command node).Source;" ^
  "$entry = Join-Path $v2 'work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs';" ^
  "$logOut = Join-Path $v2 'local-logs\win-host.log';" ^
  "$logErr = Join-Path $v2 'local-logs\win-host.err.log';" ^
  "Start-Process -FilePath $nodeExe -ArgumentList @($entry, '--host', '0.0.0.0', '--port', $port, '--mode', 'auto') -WorkingDirectory $v2 -RedirectStandardOutput $logOut -RedirectStandardError $logErr -WindowStyle Hidden;" ^
  "$ok = $false;" ^
  "for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 400; try { $h = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $port + '/v1/health') -TimeoutSec 2; if ($h.ok) { $ok = $true; break } } catch {} }" ^
  "if ($ok) { Write-Host ('[3/3] 成功！星语主机与全局 MCP (cua-driver) 已以管理员权限运行在端口 ' + $port + '。') -ForegroundColor Green } else { Write-Host '[警告] 网关启动超时，请查看 local-logs\win-host.log' -ForegroundColor Yellow }"

if /i "%~1"=="--silent" exit /b 0
echo.
echo 现在可以关闭此窗口，星语主机将继续在后台以管理员权限运行。
timeout /t 4 >nul
endlocal
