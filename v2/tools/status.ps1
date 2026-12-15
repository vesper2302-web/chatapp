# Read-only inventory, without user messages, tokens, URLs or machine-specific identifiers.
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot)
try {
    git status -sb
    git log -1 --oneline
    $base = 'work/openteam'
    foreach ($name in 'qiqi','nainai') {
        foreach ($side in 'public','dist') {
            $files = Get-ChildItem "$base/$side/stickers/$name" -File
            Write-Output ("{0} {1}   PNG {2}   JPG {3}" -f $name,$side,
                @($files | Where-Object Extension -eq '.png').Count,
                @($files | Where-Object Extension -eq '.jpg').Count)
        }
    }
    $manifest = [xml](Get-Content android-client/AndroidManifest.xml -Raw)
    "Android source " + $manifest.manifest.versionName
    foreach ($path in '星语三人群聊.exe','android-client/out/Xingyu.apk',
        "$base/dist/background.js","$base/dist/content.js","$base/packages/openteamcli/mobile-web/app.js") {
        if (Test-Path -LiteralPath $path) {
            $file = Get-Item -LiteralPath $path
            '{0}  {1}  {2}' -f $path,$file.LastWriteTime.ToString('yyyy-MM-dd HH:mm'),(Get-FileHash $file.FullName).Hash.Substring(0,12)
        } else { "Missing $path" }
    }
    if (Test-Path local-backups) {
        Get-ChildItem local-backups -Directory | Where-Object {Test-Path "$($_.FullName)/SHA256.txt"} |
            Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty Name
    }
} finally { Pop-Location }
