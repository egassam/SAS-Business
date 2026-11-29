@echo off
rem Double-click to save a backup into the backups folder.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local.ps1 backup
pause
