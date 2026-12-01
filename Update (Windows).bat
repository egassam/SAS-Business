@echo off
rem Double-click to get the newest No Sass Business. Your data, your .env key and your backups are kept.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local.ps1 update
pause
