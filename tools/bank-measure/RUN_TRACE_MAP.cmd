@echo off
setlocal
chcp 65001 >nul
if "%~1"=="" goto interactive
if not "%~2"=="" goto usage
if not exist "%~dp0trace-map\runtime\node\node.exe" goto devrun
"%~dp0trace-map\runtime\node\node.exe" "%~dp0pilot\runtime\run-trace-map.mjs" "%~dp0trace-map" "%~1"
exit /b %errorlevel%
:devrun
node "%~dp0..\..\pilot\runtime\run-trace-map.mjs" "%~dp0..\.." "%~1"
exit /b %errorlevel%
:interactive
if not exist "%~dp0pilot\windows\Read-TraceMapRepo.ps1" goto devinteractive
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0pilot\windows\Read-TraceMapRepo.ps1" -PackageBase "%~dp0."
set "TRACE_MAP_EXIT=%errorlevel%"
pause
exit /b %TRACE_MAP_EXIT%
:devinteractive
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\..\pilot\windows\Read-TraceMapRepo.ps1" -PackageBase "%~dp0."
set "TRACE_MAP_EXIT=%errorlevel%"
pause
exit /b %TRACE_MAP_EXIT%
:usage
echo Kullanim: .\RUN_TRACE_MAP.cmd "REPO_KOK"
exit /b 1
