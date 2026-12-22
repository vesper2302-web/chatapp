@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
set "V2_DIR=%~dp0"
if "%V2_DIR:~-1%"=="\" set "V2_DIR=%V2_DIR:~0,-1%"
for %%I in ("%V2_DIR%\..") do set "REPO_DIR=%%~fI"

echo ========================================================
echo   Xingyu v2 - Windows Host Update & Multi-Device Push
echo ========================================================

if exist "%REPO_DIR%\.git" (
  echo [1/3] Pulling latest code from origin/main...
  git -C "%REPO_DIR%" pull --ff-only origin main
  if errorlevel 1 (
    echo [WARN] git pull skipped or failed ^(check local modifications^). Continuing with push notify...
  )
) else (
  echo [1/3] Not a git checkout, skipping git pull.
)

echo [2/3] Checking Windows Host gateway on port 19310...
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:19310/v1/health' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if errorlevel 1 (
  echo [INFO] Host gateway not running. Starting background host...
  if exist "%V2_DIR%\Start-Win-Host-Silent.vbs" (
    wscript.exe //nologo "%V2_DIR%\Start-Win-Host-Silent.vbs"
    timeout /t 2 /nobreak >nul
  )
)

echo [3/3] Broadcasting real-time update notification to Mac and mobile clients...
powershell -NoProfile -Command ^
  "$tokPath = Join-Path $env:USERPROFILE '.openteam-mobile-token';" ^
  "if (-not (Test-Path $tokPath)) { Write-Host '[WARN] Token file not found.'; exit 0 }" ^
  "$tok = (Get-Content $tokPath -Raw).Trim();" ^
  "try {" ^
  "  $res = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:19310/v1/updates/notify' -Headers @{ Authorization = 'Bearer ' + $tok; 'Content-Type' = 'application/json' } -Body '{\"message\":\"Windows 主机已同步最新版本，点击即可刷新\"}';" ^
  "  Write-Host ('[OK] Notified ' + $res.notifiedPeers + ' connected device(s). Version: ' + $res.build.buildId);" ^
  "} catch { Write-Host ('[WARN] Push notify failed: ' + $_.Exception.Message) }"

echo Done.
endlocal
