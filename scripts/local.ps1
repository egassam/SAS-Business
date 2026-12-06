# No SAS Business local install for Windows (PowerShell).
#   .\scripts\local.ps1 start | phone | computer | stop | backup | restore FILE | update | rebuild | change-key
#   change-key makes a new data key and encrypts everything again with it (the old key stays for old backups).
#   start keeps phone mode on or off as it was last set; phone turns it on; computer turns it off.
#   (If Windows blocks the script, use scripts\local.cmd with the same words, or the double-click files.)
param([string]$Action = "start", [string]$File = "")
# Where updates come from (the public No SAS Business repository and branch).
$Repo = "egassam/SAS-Business"
$Branch = "foundation"
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

# Is Docker running? Windows PowerShell turns a program's error output into a stopping error
# while $ErrorActionPreference is "Stop", so ask Docker with that relaxed (and its output hidden).
function Test-Docker {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "SilentlyContinue"
  try { docker info *> $null; return ($LASTEXITCODE -eq 0) } catch { return $false } finally { $ErrorActionPreference = $previous }
}

if (-not (Test-Docker)) {
  # Open Docker Desktop if it is installed in the usual place, then wait up to 3 minutes for it.
  $desktop = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
  if (Test-Path $desktop) {
    Write-Host "Docker Desktop is not running. Opening it now; this can take a minute or two..."
    Start-Process $desktop
    for ($i = 0; $i -lt 36 -and -not (Test-Docker); $i++) { Start-Sleep 5 }
  }
  if (-not (Test-Docker)) {
    Write-Host "Docker is not running. Open Docker Desktop, wait until it says it is running, then try again."
    exit 1
  }
  Write-Host "Docker is running."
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

# Saves a setting in .env, which Docker reads on every start (so updates keep phone mode on or off).
function Set-EnvValue([string]$Name, [string]$Value) {
  $lines = @(Get-Content .env | Where-Object { $_ -notmatch "^$Name=" })
  $lines += "$Name=$Value"
  Set-Content -Path .env -Value ($lines -join "`n") -Encoding ascii
}

function Show-PhoneAddress {
  $all = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notmatch "Loopback|vEthernet|WSL|Docker" -and $_.IPAddress -notmatch "^169" }
  $wifi = $all | Where-Object { $_.InterfaceAlias -match "Wi-?Fi|Wireless|WLAN" } | Select-Object -First 1
  $ip = if ($wifi) { $wifi.IPAddress } else { ($all | Select-Object -First 1).IPAddress }
  Write-Host "On this computer: http://localhost:$port"
  Write-Host "On your phone (same Wi-Fi): http://${ip}:$port"
  Write-Host "Only use this on your own private Wi-Fi, never on public Wi-Fi."
}

# Phone mode as last set in .env (0.0.0.0 = phones on your Wi-Fi allowed; 127.0.0.1 = this computer only).
function Get-SavedBind {
  $bind = (Get-Content .env | Where-Object { $_ -match "^SAS_BIND=" } | Select-Object -First 1) -replace "^SAS_BIND=", ""
  if ($bind -ne "0.0.0.0") { $bind = "127.0.0.1" }
  return $bind
}

$port = 8080
switch ($Action) {
  "start" {
    # Keeps phone mode as it was last set (Phone mode turns it on, Computer only turns it off).
    $bind = Get-SavedBind
    $env:SAS_BIND = $bind; docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { Write-Host "Starting failed. See the messages above."; exit 1 }
    if ($bind -eq "0.0.0.0") {
      Show-PhoneAddress
      Write-Host "Phone mode is on. To use No SAS Business on this computer only, double-click Computer only (Windows).bat."
    } else {
      Write-Host "No SAS Business is starting at http://localhost:$port (this computer only)."
      Write-Host "To use it on your phone too, double-click Phone mode (Windows).bat."
    }
    Start-Sleep 3; Start-Process "http://localhost:$port"
  }
  "computer" {
    Set-EnvValue "SAS_BIND" "127.0.0.1"
    $env:SAS_BIND = "127.0.0.1"; docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { Write-Host "Starting failed. See the messages above."; exit 1 }
    Write-Host "Phone mode is off. No SAS Business opens only on this computer: http://localhost:$port"
    Start-Sleep 3; Start-Process "http://localhost:$port"
  }
  "phone" {
    Set-EnvValue "SAS_BIND" "0.0.0.0"
    $env:SAS_BIND = "0.0.0.0"; docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { Write-Host "Starting failed. See the messages above."; exit 1 }
    Show-PhoneAddress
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
  "update" {
    # Downloads the newest No SAS Business and rebuilds it. Your data (in Docker), your .env key
    # and your backups folder are kept. Phone mode stays as it was.
    Write-Host "Making a backup first..."
    & $PSCommandPath backup
    Write-Host "Downloading the newest version of No SAS Business..."
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $tmp = Join-Path $env:TEMP ("sas-update-" + [Guid]::NewGuid())
    New-Item -ItemType Directory -Path $tmp | Out-Null
    $zip = Join-Path $tmp "sas.zip"
    Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/$Repo/archive/refs/heads/$Branch.zip" -OutFile $zip
    Expand-Archive -Path $zip -DestinationPath $tmp
    $src = Get-ChildItem $tmp -Directory | Select-Object -First 1
    if (-not (Test-Path (Join-Path $src.FullName "docker-compose.yml"))) { Write-Host "The download did not look right. Nothing was changed."; exit 1 }
    # robocopy (built into Windows) merges folders; it never touches .env or backups.
    robocopy $src.FullName (Get-Location).Path /E /XF .env /XD backups /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { Write-Host "Copying the new version failed. Your data is safe."; exit 1 }
    Remove-Item $tmp -Recurse -Force
    Write-Host "Rebuilding (this can take a few minutes)..."
    $bind = Get-SavedBind
    $env:SAS_BIND = $bind; docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { Write-Host "Rebuilding failed. See the messages above. Your data is safe."; exit 1 }
    Write-Host "No SAS Business is up to date."
    if ($bind -eq "0.0.0.0") { Show-PhoneAddress } else { Write-Host "Open http://localhost:$port" }
  }
  "rebuild" {
    $bind = Get-SavedBind
    $env:SAS_BIND = $bind; docker compose up -d --build
  }
  "change-key" {
    # A new data key (for example if the .env file may have been seen by someone). The old key stays in
    # .env as DATA_KEY_PREVIOUS, so earlier backups can still be read; everything in the app is encrypted
    # again with the new key.
    $answer = Read-Host "This makes a new data key and encrypts all your data again with it. Type CHANGE to continue"
    if ($answer -ne "CHANGE") { Write-Host "Cancelled."; exit 1 }
    & $PSCommandPath backup
    $old = (Get-Content .env | Where-Object { $_ -match "^DATA_KEY=" } | Select-Object -First 1) -replace "^DATA_KEY=", ""
    $prev = (Get-Content .env | Where-Object { $_ -match "^DATA_KEY_PREVIOUS=" } | Select-Object -First 1) -replace "^DATA_KEY_PREVIOUS=", ""
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $k = New-Object byte[] 32; $rng.GetBytes($k)
    $keep = if ($prev) { "$old,$prev" } else { $old }
    Set-EnvValue "DATA_KEY_PREVIOUS" $keep
    Set-EnvValue "DATA_KEY" ([Convert]::ToBase64String($k))
    $env:SAS_BIND = Get-SavedBind; docker compose up -d
    if ($LASTEXITCODE -ne 0) { Write-Host "Starting failed. See the messages above. Your old key is in .env as DATA_KEY_PREVIOUS."; exit 1 }
    Write-Host "Waiting for No SAS Business to start with the new key..."
    for ($i = 0; $i -lt 60; $i++) {
      $previous = $ErrorActionPreference; $ErrorActionPreference = "SilentlyContinue"
      docker compose exec -T app node -e "fetch('http://localhost:3001/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
      $ok = ($LASTEXITCODE -eq 0); $ErrorActionPreference = $previous
      if ($ok) { break }
      Start-Sleep 2
    }
    docker compose exec -T app node --import tsx src/rekey-cli.ts run
    Write-Host ""
    Write-Host "IMPORTANT: back up the .env file again now (for example in your password manager): it has the new key."
    Write-Host "Keep the old copy too: backups made before today need the old key."
  }
  default { Write-Host "Usage: .\scripts\local.ps1 start|phone|computer|stop|backup|restore FILE|update|rebuild|change-key"; exit 1 }
}
