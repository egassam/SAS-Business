# SAS Business local install for Windows (PowerShell).
#   .\scripts\local.ps1 start | phone | stop | backup | restore FILE | update
param([string]$Action = "start", [string]$File = "")
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

docker info *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host "Docker is not running. Open Docker Desktop, wait until it says it is running, then try again."
  exit 1
}

if (-not (Test-Path .env)) {
  Write-Host "First run: creating your private keys in the .env file..."
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $k = New-Object byte[] 32; $rng.GetBytes($k)
  $p = New-Object byte[] 24; $rng.GetBytes($p)
  $key = [Convert]::ToBase64String($k)
  $pw = -join ($p | ForEach-Object { $_.ToString("x2") })
  Set-Content -Path .env -Value "DATA_KEY=$key`nDB_PASSWORD=$pw" -NoNewline -Encoding ascii
  Write-Host ""
  Write-Host "IMPORTANT: back up the .env file somewhere safe (for example a password manager)."
  Write-Host "Your client information is encrypted with the key inside it. Without it, backups cannot be read."
  Write-Host ""
}

$port = 8080
switch ($Action) {
  "start" {
    $env:SAS_BIND = "127.0.0.1"; docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { Write-Host "Starting failed. See the messages above."; exit 1 }
    Write-Host "SAS Business is starting at http://localhost:$port"
    Start-Sleep 3; Start-Process "http://localhost:$port"
  }
  "phone" {
    $env:SAS_BIND = "0.0.0.0"; docker compose up -d --build
    $ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notmatch "Loopback|vEthernet" -and $_.IPAddress -notmatch "^169" } | Select-Object -First 1).IPAddress
    Write-Host "On this computer: http://localhost:$port"
    Write-Host "On your phone (same Wi-Fi): http://${ip}:$port"
    Write-Host "Only use this on your own private Wi-Fi, never on public Wi-Fi."
  }
  "stop" { docker compose stop }
  "backup" {
    New-Item -ItemType Directory -Force -Path backups | Out-Null
    $file = "backups\sas-business-$(Get-Date -Format yyyy-MM-dd-HHmm).dump"
    # Custom-format dump made inside the database container, then copied out byte for byte.
    docker compose exec -T db pg_dump -U sas -Fc -f /tmp/sas-backup.dump sas_business
    docker compose cp db:/tmp/sas-backup.dump $file
    docker compose exec -T db rm -f /tmp/sas-backup.dump
    Write-Host "Backup saved to $file (it needs the key in .env to be read)."
  }
  "restore" {
    if (-not $File) { Write-Host "Give the backup file, for example: .\scripts\local.ps1 restore backups\sas-business-2026-01-31-0900.dump"; exit 1 }
    if (-not (Test-Path $File)) { Write-Host "No such file: $File"; exit 1 }
    $answer = Read-Host "This replaces ALL current data with $File. Type RESTORE to continue"
    if ($answer -ne "RESTORE") { Write-Host "Cancelled."; exit 1 }
    docker compose stop app
    docker compose cp $File db:/tmp/sas-restore.dump
    docker compose exec -T db psql -U sas -d postgres -c "DROP DATABASE sas_business WITH (FORCE)" -c "CREATE DATABASE sas_business OWNER sas"
    docker compose exec -T db pg_restore -U sas -d sas_business --no-owner --exit-on-error /tmp/sas-restore.dump
    docker compose exec -T db rm -f /tmp/sas-restore.dump
    docker compose start app
    Write-Host "Restored from $File."
  }
  "update" { docker compose up -d --build }
  default { Write-Host "Usage: .\scripts\local.ps1 start|phone|stop|backup|restore FILE|update"; exit 1 }
}
