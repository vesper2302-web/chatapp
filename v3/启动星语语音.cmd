@echo off
setlocal
if not defined BREEZE set "BREEZE=C:\breeze-tts"
"%BREEZE%\bin\breeze-tts-2-v0.1.3-windows-x64-vulkan\breeze-server.exe" "%BREEZE%\models\breeze-tts-2-q8_0.gguf" --host 127.0.0.1 --port 8137 --voices-dir "%~dp0voice-preview\voices" --ws-port -1
