@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0" || exit /b 1

if "%XINGYU_PORT%"=="" set "XINGYU_PORT=19310"

if exist "desktop-app\node_modules\.bin\electron.cmd" (
  echo 正在启动星语 Electron 桌面端...
  pushd desktop-app
  call ".\node_modules\.bin\electron.cmd" .
  popd
  exit /b 0
)

powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -Command ^
  "$port = %XINGYU_PORT%; " ^
  "$healthy = $false; try { $r = Invoke-WebRequest -Uri ('http://127.0.0.1:' + $port + '/v1/health') -TimeoutSec 2 -UseBasicParsing; $healthy = ($r.StatusCode -eq 200) } catch {}; " ^
  "if (-not $healthy) { " ^
  "  $gw = Join-Path (Get-Location) 'work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs'; " ^
  "  Start-Process -FilePath 'node' -ArgumentList @($gw, '--host', '0.0.0.0', '--port', $port, '--mode', 'auto') -WindowStyle Hidden; " ^
  "  for ($i=0; $i -lt 30; $i++) { Start-Sleep -Milliseconds 250; try { if ((Invoke-WebRequest -Uri ('http://127.0.0.1:' + $port + '/v1/health') -TimeoutSec 1 -UseBasicParsing).StatusCode -eq 200) { break } } catch {} } " ^
  "}; " ^
  "$tokenPath = Join-Path $env:USERPROFILE '.openteam-mobile-token'; " ^
  "$tok = if (Test-Path $tokenPath) { (Get-Content $tokenPath -Raw).Trim() } else { '' }; " ^
  "$url = 'http://127.0.0.1:' + $port + '/desktop/' + $(if ($tok) { '#token=' + [Uri]::EscapeDataString($tok) } else { '' }); " ^
  "$edge = @('C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe', 'C:\Program Files\Microsoft\Edge\Application\msedge.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1; " ^
  "if ($edge) { Start-Process -FilePath $edge -ArgumentList @('--app=' + $url, '--window-size=1260,840') } else { Start-Process $url }"
