@echo off
rem Runs scripts\local.ps1 without changing Windows' script policy. Example: scripts\local.cmd backup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local.ps1" %*
