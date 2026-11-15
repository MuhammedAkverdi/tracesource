@echo off
setlocal
chcp 65001 >nul 2>&1
set "NODE_OPTIONS="
set "NODE_PATH="
if exist "%~dp0trace-map\runtime\node\node.exe" (
  "%~dp0trace-map\runtime\node\node.exe" "%~dp0pilot\runtime\trace-cmd.mjs" %*
) else if exist "%~dp0runtime\node\node.exe" (
  "%~dp0runtime\node\node.exe" "%~dp0pilot\runtime\trace-cmd.mjs" %*
) else (
  node "%~dp0pilot\runtime\trace-cmd.mjs" %*
)
set "TRACE_CMD_EXIT=%errorlevel%"
if not "%TRACE_CMD_EXIT%"=="0" (
  echo Ne oldu: TRACE oturumu hata ile durdu; cikis kodu=%TRACE_CMD_EXIT%.
  echo Ne yapmali: Yukaridaki hatayi okuyun ve paketin tam oldugunu kontrol edin.
  pause
)
endlocal & exit /b %TRACE_CMD_EXIT%
