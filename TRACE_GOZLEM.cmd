@echo off
setlocal
chcp 65001 >nul 2>&1
set "NODE_OPTIONS="
set "NODE_PATH="
set "TRACE_GOZLEM_SCRIPT=%~dp0packages\cli\src\trace-map\observe-launcher.js"
if not exist "%TRACE_GOZLEM_SCRIPT%" set "TRACE_GOZLEM_SCRIPT=%~dp0trace-map\packages\cli\src\trace-map\observe-launcher.js"
if exist "%~dp0trace-map\runtime\node\node.exe" (
  "%~dp0trace-map\runtime\node\node.exe" "%TRACE_GOZLEM_SCRIPT%" %*
) else if exist "%~dp0runtime\node\node.exe" (
  "%~dp0runtime\node\node.exe" "%TRACE_GOZLEM_SCRIPT%" %*
) else (
  node "%TRACE_GOZLEM_SCRIPT%" %*
)
set "TRACE_GOZLEM_EXIT=%errorlevel%"
endlocal & exit /b %TRACE_GOZLEM_EXIT%
