@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\check-env.ps1"
set "RC=%ERRORLEVEL%"
echo.
pause
endlocal
exit /b %RC%
