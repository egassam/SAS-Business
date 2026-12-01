@echo off
rem Double-click to start No Sass Business on Windows.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local.ps1 start
pause
