Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
v3Dir = fso.GetParentFolderName(WScript.ScriptFullName)
logDir = v3Dir & "\local-logs"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
entry = v3Dir & "\work\openteam\packages\openteamcli\openteam-mobile-gateway.mjs"
cmd = "cmd.exe /c node """ & entry & """ --host 0.0.0.0 --port 19330 --mode auto >> """ & logDir & "\win-host-v3.log"" 2>&1"
sh.CurrentDirectory = v3Dir
sh.Run cmd, 0, False
