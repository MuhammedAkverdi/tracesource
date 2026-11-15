@echo off
call "%~dp0pilot\windows\START_TRACE_PILOT.cmd" %*
exit /b %ERRORLEVEL%
