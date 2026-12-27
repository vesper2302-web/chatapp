Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
v2Dir = fso.GetParentFolderName(WScript.ScriptFullName)
logDir = v2Dir & "\local-logs"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
entry = v2Dir & "\work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs"
logFile = logDir & "\win-host.log"
stopCmd = "powershell.exe -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command ""Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'openteam-mobile-gateway\.mjs' -and $_.CommandLine -match '19310' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 500"""
sh.Run stopCmd, 0, True
cmd = "cmd.exe /c node """ & entry & """ --host 0.0.0.0 --port 19310 --mode auto >> """ & logFile & """ 2>&1"
sh.Run cmd, 0, False
