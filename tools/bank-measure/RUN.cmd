@echo off
chcp 65001 >nul 2>&1
setlocal

if "%~1"=="" goto :usage_error

set "SCRIPT_DIR=%~dp0"
set "REPO_DIR=%~1"

if "%REPO_DIR:~-1%"=="\" (
    if not "%REPO_DIR:~-2%"==":\" (
        set "REPO_DIR=%REPO_DIR:~0,-1%"
    )
)

rem Arguman hatalari goto ile tek cikisa gider: parantez blogu icindeki exit /b, cmd /c altinda kodu 0'a dusurebilir.
set "EXTRA_ARGS="
if "%~2"=="" goto :args_done
if /i not "%~2"=="--trace-evidence" goto :usage_error
if not "%~4"=="" goto :usage_error
if "%~3"=="" (
    set EXTRA_ARGS=--trace-evidence latest
) else (
    set EXTRA_ARGS=--trace-evidence "%~3"
)
:args_done

set "NODE_BIN=node"
if exist "%SCRIPT_DIR%trace-map\runtime\node\node.exe" (
    set "NODE_BIN=%SCRIPT_DIR%trace-map\runtime\node\node.exe"
)
if exist "%SCRIPT_DIR%trace-map\runtime\dotnet\dotnet.exe" (
    set "PATH=%SCRIPT_DIR%trace-map\runtime\dotnet;%PATH%"
)

"%NODE_BIN%" "%SCRIPT_DIR%preflight.mjs" "%REPO_DIR%"
set "PRE_EXIT=%errorlevel%"
if %PRE_EXIT% neq 0 (
    echo On kontrol basarisiz. Olcum calistirilamadi.
    exit /b %PRE_EXIT%
)

"%NODE_BIN%" "%SCRIPT_DIR%measure.mjs" "%REPO_DIR%" --out measurement.json --summary-out OWNER-OZET.txt %EXTRA_ARGS%
set "MEAS_EXIT=%errorlevel%"
if %MEAS_EXIT% neq 0 (
    echo Olcum basarisiz.
    exit /b %MEAS_EXIT%
)

echo Olcum basariyla tamamlandi.
if exist "%SCRIPT_DIR%MANIFEST.json" (
    "%NODE_BIN%" -e "try { const p = process.argv[1]; const m = JSON.parse(require('fs').readFileSync(p, 'utf8')); const pin = m?.witnessPackage?.integritySha256; if (typeof pin === 'string' && /^[a-f0-9]{64}$/.test(pin)) console.log('Banka Paket Pini: ' + pin); } catch {}" "%SCRIPT_DIR%MANIFEST.json"
)
exit /b 0

:usage_error
echo Kullanim: RUN.cmd ^<REPO_KOK^> [--trace-evidence latest^|^<yol^>]
exit /b 2
