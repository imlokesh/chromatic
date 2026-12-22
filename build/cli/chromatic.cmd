@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\Chromatic.exe" "%~dp0..\resources\app.asar\dist-electron\electron\cli.js" %*
exit /b %errorlevel%
