# Run in PowerShell 7. No network or changes to the working tree.
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot)
try {
    $rev = git rev-parse --verify HEAD
    if ($LASTEXITCODE -or !$rev) { throw 'No commit' }
    $dirty = git status --porcelain
    if ($LASTEXITCODE -or $dirty) { throw 'Commit or review pending files first.' }
    $dir = Join-Path $PWD ("local-backups/{0}-{1}" -f (Get-Date -Format 'yyyyMMdd-HHmmss'),$rev.Substring(0,8))
    New-Item -ItemType Directory -Path $dir | Out-Null
    $bundle = Join-Path $dir 'source.bundle'
    git bundle create $bundle HEAD --branches --tags
    if ($LASTEXITCODE) { throw 'Bundle creation failed' }
    git bundle verify $bundle
    if ($LASTEXITCODE) { throw 'Invalid bundle' }
    $web = 'work/openteam/packages/openteamcli/mobile-web'
    $paths = @('星语三人群聊.exe','android-client/out/Xingyu.apk',
        "$web/avatar-gemini.png","$web/avatar-gpt.png",
        'voice-preview/voices/xingyu-nainai.breeze','voice-preview/voices/xingyu-qiqi.breeze')
    $items = @($paths | ForEach-Object { Get-Item -LiteralPath $_ })
    $items += Get-ChildItem work/openteam/public/stickers -File -Recurse | Where-Object Extension -In '.png','.jpg'
    $items += Get-ChildItem work/openteam/dist -File -Recurse | Where-Object {
        $_.FullName -notmatch '[\\/]_metadata[\\/]' -and
        ($_.Extension -in '.js','.css','.html','.png','.jpg','.svg' -or $_.Name -in 'manifest.json','openteam-frame-rules.json')
    }
    $file = Join-Path $dir 'local-only.zip'
    $zip = [IO.Compression.ZipFile]::Open($file,'Create')
    try {
        $list = foreach ($item in $items) {
            $name = [IO.Path]::GetRelativePath($PWD.Path,$item.FullName).Replace('\','/')
            if ($name.StartsWith('../') -or $item.LinkType) { throw "Unexpected path $name" }
            $hash = (Get-FileHash -LiteralPath $item.FullName).Hash
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$item.FullName,$name) | Out-Null
            [pscustomobject]@{Path=$name; SHA256=$hash}
        }
    } finally { $zip.Dispose() }
    $zip = [IO.Compression.ZipFile]::OpenRead($file)
    try {
        foreach ($row in $list) {
            $stream = $zip.GetEntry($row.Path).Open()
            try { if ((Get-FileHash -InputStream $stream).Hash -ne $row.SHA256) { throw $row.Path } }
            finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
    $list | Export-Csv "$dir/files.csv" -Encoding utf8
    $rev | Set-Content "$dir/HEAD.txt"
    Get-FileHash -LiteralPath $bundle,$file,"$dir/files.csv","$dir/HEAD.txt" | ForEach-Object {
        $_.Hash + '  ' + (Split-Path $_.Path -Leaf)
    } | Set-Content "$dir/SHA256.txt"
    Write-Output ("Verified {0} local files in {1}" -f $list.Count,$dir)
} finally { Pop-Location }
