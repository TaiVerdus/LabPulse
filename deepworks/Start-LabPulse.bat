@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-labpulse.ps1"
set "RC=%ERRORLEVEL%"
echo.
pause
endlocal
exit /b %RC%
