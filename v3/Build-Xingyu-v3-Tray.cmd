@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo [错误] 未找到系统自带的 .NET Framework csc.exe
  pause
  exit /b 1
)
echo 正在编译星语 v3 原生 Windows 托盘程序 (XingyuV3Tray.exe)...
"%CSC%" /nologo /target:winexe /out:"%~dp0XingyuV3Tray.exe" /win32icon:"%~dp0tray-app\Star.ico" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "%~dp0tray-app\Program.cs"
if errorlevel 1 (
  echo [失败] 编译出错
  pause
  exit /b 1
)
echo [成功] 已生成 %~dp0XingyuV3Tray.exe（端口 19330，与 v2 完全隔离）
