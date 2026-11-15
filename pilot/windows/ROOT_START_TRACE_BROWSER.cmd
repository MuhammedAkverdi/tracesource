@echo off
setlocal
rem TRACE Browser - portable launcher (V10 section 19).
rem
rem No installer, no administrator rights, no registry write, no service and no
rem global PATH change. It only starts the executable that sits next to it in the
rem extracted package.

set "TRACE_BROWSER_EXE=%~dp0pilot\browser\TRACE_BROWSER.exe"

if not exist "%TRACE_BROWSER_EXE%" (
  echo TRACE_STOPPED
  echo TRACE_BROWSER_NOT_FOUND
  echo.
  echo Beklenen konum: %TRACE_BROWSER_EXE%
  echo Paketi tam olarak cikartip tekrar deneyin.
  exit /b 3
)

rem Capability check first, so an unsupported workstation reports a clear code
rem instead of opening a window that cannot work.
rem
rem Exit 0  -> WebView2 runtime available.
rem Exit 3  -> runtime missing. TRACE never downloads or installs it.
rem Anything else, including a failure to start the process at all, is treated as
rem the organization blocking the executable. TRACE does not attempt to work
rem around AppLocker, SmartScreen or any other policy (V10 section 4); the
rem operator takes this code to IT.
"%TRACE_BROWSER_EXE%" --probe
set "TRACE_PROBE_EXIT=%ERRORLEVEL%"

if "%TRACE_PROBE_EXIT%"=="0" goto :launch

if "%TRACE_PROBE_EXIT%"=="3" (
  echo.
  echo TRACE_STOPPED
  echo WEBVIEW2_RUNTIME_NOT_AVAILABLE
  echo.
  echo Microsoft Edge WebView2 Runtime bulunamadi. Kurulum icin BT onayi gerekir.
  echo TRACE bu calismayi kendisi indirmez ve kurmaz.
  exit /b 3
)

echo.
echo TRACE_STOPPED
echo TRACE_BROWSER_EXECUTION_BLOCKED_BY_POLICY
echo.
echo TRACE_BROWSER.exe calistirilamadi ^(cikis kodu: %TRACE_PROBE_EXIT%^).
echo Bu genellikle kurumsal uygulama politikasi ^(AppLocker / SmartScreen /
echo Windows Defender Application Control^) kaynaklidir.
echo TRACE hicbir politikayi devre disi birakmaz veya atlatmaya calismaz.
echo Lutfen BT ekibinden bu yurutulebilir dosya icin onay isteyin.
exit /b 4

:launch
echo.
echo TRACE Browser baslatiliyor...
start "" "%TRACE_BROWSER_EXE%" %*
exit /b 0
