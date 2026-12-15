# Test a committed snapshot without touching the active extension. Requires PowerShell 7.
param([Parameter(Mandatory)][string]$Snapshot)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$dir = (Resolve-Path -LiteralPath $Snapshot).Path
foreach ($name in 'source.bundle','local-only.zip','files.csv','HEAD.txt') {
    $expected = (Get-FileHash -LiteralPath "$dir/$name").Hash + '  ' + $name
    if ((Get-Content -LiteralPath "$dir/SHA256.txt") -notcontains $expected) { throw "Checksum failed $name" }
}
$rev = Get-Content -LiteralPath "$dir/HEAD.txt"
if ($rev -notmatch '^[a-f0-9]{40}$') { throw 'Invalid commit id' }
$target = Join-Path $dir ('check-' + [guid]::NewGuid().ToString('N').Substring(0,8))
git clone -q --no-checkout "$dir/source.bundle" $target
if ($LASTEXITCODE) { throw 'Clone failed' }
$prior = $env:NODE_OPTIONS,$env:HOME,$env:USERPROFILE
Push-Location $target
try {
    git checkout -q --detach $rev
    if ($LASTEXITCODE) { throw 'Checkout failed' }
    [IO.Compression.ZipFile]::ExtractToDirectory("$dir/local-only.zip",$target)
    foreach ($row in (Import-Csv "$dir/files.csv")) {
        if ((Get-FileHash -LiteralPath $row.Path).Hash -ne $row.SHA256) { throw $row.Path }
    }
    $cli = 'work/openteam'
    # Vitest 1 needs jsdom's storage rather than Node 26's global localStorage.
    $env:NODE_OPTIONS = '--no-experimental-webstorage --require="' + (Resolve-Path 'ui-preview/daily-qa/isolate.cjs').Path.Replace('\','/') + '"'
    $env:HOME = $env:USERPROFILE = (New-Item -ItemType Directory -Path 'test-home').FullName
    Set-Location $cli
    robocopy "$root/$cli/node_modules" node_modules /E /XJ /R:0 /W:0 /XD .vite .xingyu-* /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Dependency copy failed' }
    node node_modules/typescript/bin/tsc --noEmit
    $types = $LASTEXITCODE
    node node_modules/vitest/vitest.mjs run --maxWorkers=4 --minWorkers=1
    $tests = $LASTEXITCODE
    node node_modules/vite/bin/vite.js build
    $build = $LASTEXITCODE
    Write-Output "Restore OK. Typecheck=$types Tests=$tests Build=$build. Isolated folder $target"
    if ($types -or $tests -or $build) { throw 'Check failures above' }
} finally {
    $env:NODE_OPTIONS,$env:HOME,$env:USERPROFILE = $prior
    Pop-Location
}
