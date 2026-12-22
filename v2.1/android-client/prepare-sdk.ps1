param([switch]$AcceptAndroidSdkLicense)
$ErrorActionPreference = 'Stop'
if (!$AcceptAndroidSdkLicense) {
    throw 'Review https://developer.android.com/studio/terms and accept the Android SDK license before preparing these tools.'
}
Set-Location -LiteralPath $PSScriptRoot
function Install-StarSdkPart([string]$file,[string]$hash,[string]$target,[string]$expected) {
    if (Test-Path -LiteralPath "$target\$expected") {return}
    if (Test-Path -LiteralPath $target) {throw "Incomplete SDK directory: $target"}
    $folder = Join-Path 'sdk\downloads' ([guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    $zip = Join-Path $folder $file
    Invoke-WebRequest -UseBasicParsing -Uri "https://dl.google.com/android/repository/$file" -OutFile $zip -TimeoutSec 300
    if ((Get-FileHash -Algorithm SHA1 -LiteralPath $zip).Hash -ne $hash) {throw "Google repository digest mismatch: $file"}
    Expand-Archive -LiteralPath $zip -DestinationPath "$folder\unpacked"
    $source = @(Get-ChildItem -Directory -LiteralPath "$folder\unpacked" | Where-Object {Test-Path -LiteralPath (Join-Path $_.FullName $expected)})
    if ($source.Count -ne 1) {throw "Unexpected SDK package: $file"}
    New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
    Copy-Item -LiteralPath $source[0].FullName -Destination $target -Recurse
}
Install-StarSdkPart 'platform-35_r02.zip' '0bb560a90a7a2cbd0dd8348224d518b638fe7949' 'sdk\platforms\android-35' 'android.jar'
Install-StarSdkPart 'build-tools_r35_windows.zip' 'af059bb67cf7786f45ee0db85e2d24985df1b4b6' 'sdk\build-tools\35.0.0' 'aapt2.exe'
