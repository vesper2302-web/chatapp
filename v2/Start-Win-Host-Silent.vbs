Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
v2Dir = fso.GetParentFolderName(WScript.ScriptFullName)
logDir = v2Dir & "\local-logs"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
entry = v2Dir & "\work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs"
logFile = logDir & "\win-host.log"
cmd = "cmd.exe /c node """ & entry & """ --host 0.0.0.0 --port 19310 --mode auto >> """ & logFile & """ 2>&1"
sh.Run cmd, 0, False
