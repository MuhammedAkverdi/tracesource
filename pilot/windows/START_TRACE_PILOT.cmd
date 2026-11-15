@echo off
setlocal
set "TRACE_PILOT_DIR=%~dp0"
rem Windows PowerShell cannot bind some managed temporary 8.3 working paths;
rem run from the system drive while retaining the absolute package script path.
cd /d "%SystemDrive%\" >nul 2>&1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TRACE_PILOT_DIR%Start-TracePilot.ps1" %*
set "TRACE_EXIT=%ERRORLEVEL%"
echo.
if not "%TRACE_EXIT%"=="0" echo TRACE pilot stopped with exit code %TRACE_EXIT%.
if "%~1"=="" pause
exit /b %TRACE_EXIT%
