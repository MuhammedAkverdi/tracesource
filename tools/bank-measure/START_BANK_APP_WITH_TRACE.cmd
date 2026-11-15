@echo off
chcp 65001 >nul 2>&1
setlocal
if "%~1"=="" goto :usage_error
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0Start-BankAppWithTrace.ps1" %*
set "TRACE_EXIT=%errorlevel%"
goto :done
:usage_error
echo BANK_TRACE_ARGUMENT_ERROR: Kullanim: START_BANK_APP_WITH_TRACE.cmd [--package-pin SHA256] --role WEB^|API --project Web.csproj [--profile ad ^| --urls ^<adres^> [--environment ad]] veya -- dotnet uygulama.dll
set "TRACE_EXIT=2"
:done
exit /b %TRACE_EXIT%
