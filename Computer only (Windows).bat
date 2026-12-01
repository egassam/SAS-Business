@echo off
rem Double-click to turn phone mode off: No Sass Business then opens only on this computer.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local.ps1 computer
pause
