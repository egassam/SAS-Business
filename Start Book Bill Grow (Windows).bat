@echo off
rem Double-click to start Book Bill Grow on Windows.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local.ps1 start
pause
