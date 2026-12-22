$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$openteamDir = Join-Path $scriptDir 'work\openteam'
$cliScript = Join-Path $openteamDir 'packages\openteamcli\openteamcli.mjs'
$gatewayScript = Join-Path $openteamDir 'packages\openteamcli\openteam-mobile-gateway.mjs'
$distDir = Join-Path $openteamDir 'dist'

function Find-NodeExe {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $fixed = @(
        'C:\Program Files\nodejs\node.exe',
        'C:\Program Files (x86)\nodejs\node.exe',
        "$env:LOCALAPPDATA\Programs\nodejs\node.exe"
    )
    foreach ($p in $fixed) {
        if (Test-Path $p) { return $p }
    }

    $codexNode = Get-ChildItem -Path 'C:\Program Files\WindowsApps\OpenAI.Codex_*' -Directory -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        ForEach-Object { Join-Path $_.FullName 'app\resources\cua_node\bin\node.exe' } |
        Where-Object { Test-Path $_ } |
        Select-Object -First 1
    if ($codexNode) { return $codexNode }

    throw '找不到 Node.js 运行环境，请安装 Node.js 或确认 Codex 已安装。'
}

$nodeExe = Find-NodeExe

Write-Host ''
Write-Host '======================================================' -ForegroundColor Cyan
Write-Host '   星语三人群聊（ChatGPT + Gemini 网页复用 · 手机端）' -ForegroundColor Cyan
Write-Host '======================================================' -ForegroundColor Cyan
Write-Host "Node 运行时: $nodeExe" -ForegroundColor DarkGray
Write-Host "Edge 扩展目录: $distDir" -ForegroundColor DarkGray
Write-Host ''
Write-Host '[1/2] 正在启动 OpenTeam 本地控制服务 (127.0.0.1:19305)...' -ForegroundColor Yellow
& $nodeExe $cliScript daemon start

Write-Host ''
Write-Host '[2/2] 正在启动手机端群聊网关 (端口 19310)...' -ForegroundColor Yellow
Write-Host '提示：' -ForegroundColor Green
Write-Host '  1. 请在 Microsoft Edge 打开 edge://extensions/ -> 开启开发人员模式 -> 加载解压缩的扩展 -> 选择上面的 dist 目录。' -ForegroundColor White
Write-Host '  2. 打开 OpenTeam 扩展页，在设置里开启「本机智能体控制」，并建一个包含 ChatGPT 和 Gemini 的群聊。' -ForegroundColor White
Write-Host '  3. 手机和电脑连同一 Wi-Fi，用手机浏览器打开下面任意一条带 #token=... 的链接即可直接配对开聊！' -ForegroundColor White
Write-Host '  4. 如果手机打不开，请在 Windows 防火墙放行 TCP 19310 端口。按 Ctrl+C 停止服务。' -ForegroundColor DarkGray
Write-Host ''

& $nodeExe $gatewayScript --host 0.0.0.0 --port 19310
