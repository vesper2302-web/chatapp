param(
    [string]$Jdk = $env:JAVA_HOME,
    [string]$Sdk = 'sdk'
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$tools = Join-Path $Sdk 'build-tools\35.0.0'
$api = Join-Path $Sdk 'platforms\android-35\android.jar'
foreach ($path in @($api,"$tools\aapt2.exe","$tools\zipalign.exe","$tools\lib\d8.jar","$tools\lib\apksigner.jar","$Jdk\bin\javac.exe","$Jdk\bin\keytool.exe")) {
    if (!(Test-Path -LiteralPath $path)) { throw "Missing build tool $path" }
}
function Invoke-StarBuildStep([string]$program,[string[]]$arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) {throw "Build step failed: $program ($LASTEXITCODE)"}
}
$build = "build\" + [guid]::NewGuid().ToString('N')
foreach($dir in @("$build\classes","$build\dex","$build\test",'out','.private')) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
}
$java = "$Jdk\bin\java.exe"
$javac = "$Jdk\bin\javac.exe"
$jar = "$Jdk\bin\jar.exe"
Invoke-StarBuildStep $javac @('-encoding','UTF-8','-d',"$build\test",'src\Endpoint.java','test\EndpointTest.java')
Invoke-StarBuildStep $java @('-cp',"$build\test",'local.xingyu.mobile.EndpointTest')
Invoke-StarBuildStep "$tools\aapt2.exe" @('compile','--dir','res','-o',"$build\resources.zip")
Invoke-StarBuildStep "$tools\aapt2.exe" @('link','-o',"$build\base.apk",'-I',$api,'--manifest','AndroidManifest.xml','-A','assets',"$build\resources.zip")
$compileArgs=@('-J-Duser.language=en','-encoding','UTF-8','--release','8','-Xlint:-options','-classpath',$api,'-d',"$build\classes")
$compileArgs += @(Get-ChildItem src -Filter '*.java' | ForEach-Object FullName)
Invoke-StarBuildStep $javac $compileArgs
Invoke-StarBuildStep $jar @('cf',"$build\client.jar",'-C',"$build\classes",'.')
Invoke-StarBuildStep $java @('-cp',"$tools\lib\d8.jar",'com.android.tools.r8.D8','--min-api','30','--lib',$api,'--output',"$build\dex","$build\client.jar")
Invoke-StarBuildStep $jar @('uf',"$build\base.apk",'-C',"$build\dex",'classes.dex')
Invoke-StarBuildStep "$tools\zipalign.exe" @('-f','4',"$build\base.apk","$build\aligned.apk")
$ks='.private\star.p12'
$secret='.private\star.xml'
if ((Test-Path $ks) -ne (Test-Path $secret)) {throw 'Signing files incomplete. Restore the original pair.'}
if (!(Test-Path $secret)) {
    $bytes = New-Object byte[] 32
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $random.GetBytes($bytes)
    $random.Dispose()
    ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force | Export-Clixml -LiteralPath $secret
}
$env:STAR_KEY_PASS = [Net.NetworkCredential]::new('',(Import-Clixml -LiteralPath $secret)).Password
try {
    if (!(Test-Path $ks)) {
        Invoke-StarBuildStep "$Jdk\bin\keytool.exe" @('-genkeypair','-keystore',$ks,'-alias','star','-storetype','PKCS12','-storepass:env','STAR_KEY_PASS','-keyalg','RSA','-keysize','3072','-validity','12000','-dname','CN=Xingyu Local')
    }
    Invoke-StarBuildStep $java @('-jar',"$tools\lib\apksigner.jar",'sign','--ks',$ks,'--ks-pass','env:STAR_KEY_PASS','--out',"$build\star.apk","$build\aligned.apk")
} finally { $env:STAR_KEY_PASS=$null }
Invoke-StarBuildStep $java @('-jar',"$tools\lib\apksigner.jar",'verify','--verbose',"$build\star.apk")
Invoke-StarBuildStep "$tools\zipalign.exe" @('-c','4',"$build\star.apk")
Invoke-StarBuildStep "$tools\aapt2.exe" @('dump','badging',"$build\star.apk")
$archive = [IO.Compression.ZipFile]::OpenRead((Resolve-Path "$build\star.apk").Path)
try {
    foreach ($entry in @('AndroidManifest.xml','classes.dex','resources.arsc','assets/shell.js')) {
        if (!$archive.GetEntry($entry)) {throw "Missing APK entry: $entry"}
    }
    $table = $archive.GetEntry('resources.arsc')
    if ($table.Length -ne $table.CompressedLength) {throw 'Android requires uncompressed resources.arsc'}
    if ($archive.Entries.FullName -match '(\.p12|\.jks|\.keystore|\.apk|\.java)$') {throw 'Unexpected private build file in APK'}
} finally { $archive.Dispose() }
Copy-Item -LiteralPath "$build\star.apk" -Destination 'out\Xingyu.apk'
Get-FileHash -LiteralPath 'out\Xingyu.apk' -Algorithm SHA256
