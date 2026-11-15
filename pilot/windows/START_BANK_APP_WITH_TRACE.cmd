@echo off
setlocal
node "%~dp0..\runtime\runtime-witness-launch.mjs" %*
exit /b %ERRORLEVEL%
