@echo off
chcp 65001 >nul 2>&1
setlocal

set "SCRIPT_DIR=%~dp0"
set "AUTO_YES=0"
if /i "%~1"=="--yes" set "AUTO_YES=1"
if /i "%~1"=="-y" set "AUTO_YES=1"

echo ============================================================
echo TRACE — Yerel Calisma Verilerini Temizleme Araci (KALDIR)
echo ============================================================
echo.
echo Bu islem asagidaki yerel TRACE ciktilarini ve onbelleklerini silecektir:
if defined LOCALAPPDATA echo   - "%LOCALAPPDATA%\TRACE"
echo   - "%SCRIPT_DIR%results"
echo   - "%SCRIPT_DIR%logs"
echo   - "%SCRIPT_DIR%measurement.json"
echo   - "%SCRIPT_DIR%OWNER-OZET.txt"
echo.
echo Musteri kaynak kod depolarina KESINLIKLE dokunulmaz.
echo.

if "%AUTO_YES%"=="1" goto :do_clean

set "CONFIRM_INPUT="
set /p "CONFIRM_INPUT=Devam etmek icin EVET yazip Enter'a basin (iptal icin Enter): "
if /i not "%CONFIRM_INPUT%"=="EVET" (
    echo Islem iptal edildi. Hicbir dosya silinmedi.
    exit /b 1
)

:do_clean
if defined LOCALAPPDATA (
    if exist "%LOCALAPPDATA%\TRACE" (
        rmdir /s /q "%LOCALAPPDATA%\TRACE"
        echo Silindi: "%LOCALAPPDATA%\TRACE"
    )
)
if exist "%SCRIPT_DIR%results" (
    rmdir /s /q "%SCRIPT_DIR%results"
    echo Silindi: "%SCRIPT_DIR%results"
)
if exist "%SCRIPT_DIR%logs" (
    rmdir /s /q "%SCRIPT_DIR%logs"
    echo Silindi: "%SCRIPT_DIR%logs"
)
if exist "%SCRIPT_DIR%measurement.json" (
    del /f /q "%SCRIPT_DIR%measurement.json"
    echo Silindi: "%SCRIPT_DIR%measurement.json"
)
if exist "%SCRIPT_DIR%OWNER-OZET.txt" (
    del /f /q "%SCRIPT_DIR%OWNER-OZET.txt"
    echo Silindi: "%SCRIPT_DIR%OWNER-OZET.txt"
)

echo.
echo TRACE yerel verileri basariyla temizlendi.
echo Paketi tamamen kaldirmak icin bu klasoru silebilirsiniz.
exit /b 0
