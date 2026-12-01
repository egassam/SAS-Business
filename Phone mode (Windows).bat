@echo off
rem Double-click to start Book Bill Grow so your phone can open it on the same private Wi-Fi.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local.ps1 phone
pause
