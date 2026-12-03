@echo off
rem Double-click to set a new password for an account (for example when someone forgot theirs).
rem The app must be running. It asks for the email and the new password.
cd /d "%~dp0"
docker compose exec app node --import tsx src/password-reset-cli.ts
pause
