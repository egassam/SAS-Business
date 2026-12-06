#!/usr/bin/env bash
# No SAS Business local install for Mac and Linux.
#   ./scripts/local.sh start     start (first run creates your keys); keeps phone mode as last set
#   ./scripts/local.sh phone     start and allow phones on your Wi-Fi (stays on for later starts)
#   ./scripts/local.sh computer  start for this computer only (turns phone mode off)
#   ./scripts/local.sh stop      stop
#   ./scripts/local.sh backup    save a backup to the backups folder
#   ./scripts/local.sh restore F replace ALL current data with backup file F
#   ./scripts/local.sh update    download the newest version and rebuild (keeps data, .env, backups)
#   ./scripts/local.sh change-key  replace the data key and encrypt everything again with the new one
set -euo pipefail
REPO="egassam/SAS-Business"
BRANCH="foundation"
cd "$(dirname "$0")/.."

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Open Docker Desktop, wait until it says it is running, then try again."
  exit 1
fi

if [ ! -f .env ]; then
  echo "First run: creating your private keys in the .env file..."
  key=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" 2>/dev/null || openssl rand -base64 32)
  pw=$(openssl rand -hex 24)
  umask 077
  printf 'DATA_KEY=%s\nDB_PASSWORD=%s\n' "$key" "$pw" > .env
  echo
  echo "IMPORTANT: back up the .env file somewhere safe (for example a password manager)."
  echo "Your client information is encrypted with the key inside it. Without it, backups cannot be read."
  echo
fi

port=$(grep -E '^SAS_PORT=' .env | cut -d= -f2 || true); port=${port:-8080}

# Phone mode as last set in .env (0.0.0.0 = phones on your Wi-Fi allowed; 127.0.0.1 = this computer only).
saved_bind() {
  if grep -qx 'SAS_BIND=0.0.0.0' .env; then echo 0.0.0.0; else echo 127.0.0.1; fi
}
set_bind() {
  grep -v '^SAS_BIND=' .env > .env.tmp || true; echo "SAS_BIND=$1" >> .env.tmp; mv .env.tmp .env; chmod 600 .env
}
show_phone_address() {
  ip=$(ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')
  echo "On this computer: http://localhost:$port"
  echo "On your phone (same Wi-Fi): http://$ip:$port"
  echo "Only use this on your own private Wi-Fi, never on public Wi-Fi."
}

case "${1:-start}" in
  start)
    # Keeps phone mode as it was last set ("phone" turns it on, "computer" turns it off).
    bind=$(saved_bind)
    SAS_BIND=$bind docker compose up -d --build
    if [ "$bind" = "0.0.0.0" ]; then
      show_phone_address
      echo "Phone mode is on. To use No SAS Business on this computer only: ./scripts/local.sh computer"
    else
      echo "No SAS Business is starting at http://localhost:$port (this computer only)."
      echo "To use it on your phone too: ./scripts/local.sh phone"
    fi
    (command -v open >/dev/null && sleep 3 && open "http://localhost:$port") || true
    ;;
  phone)
    set_bind 0.0.0.0
    SAS_BIND=0.0.0.0 docker compose up -d --build
    show_phone_address
    ;;
  computer)
    set_bind 127.0.0.1
    SAS_BIND=127.0.0.1 docker compose up -d --build
    echo "Phone mode is off. No SAS Business opens only on this computer: http://localhost:$port"
    (command -v open >/dev/null && sleep 3 && open "http://localhost:$port") || true
    ;;
  stop)
    docker compose stop
    ;;
  backup)
    mkdir -p backups
    file="backups/sas-business-$(date +%Y-%m-%d-%H%M).dump"
    docker compose exec -T db pg_dump -U sas -Fc -f /tmp/sas-backup.dump sas_business
    docker compose cp db:/tmp/sas-backup.dump "$file"
    docker compose exec -T db rm -f /tmp/sas-backup.dump
    chmod 600 "$file"
    echo "Backup saved to $file (it needs the key in .env to be read)."
    ;;
  restore)
    file="${2:?Give the backup file, for example: $0 restore backups/sas-business-2026-01-31-0900.dump}"
    [ -f "$file" ] || { echo "No such file: $file"; exit 1; }
    read -r -p "This replaces ALL current data with $file. Type RESTORE to continue: " answer
    [ "$answer" = "RESTORE" ] || { echo "Cancelled."; exit 1; }
    docker compose stop app
    docker compose cp "$file" db:/tmp/sas-restore.dump
    docker compose exec -T db psql -U sas -d postgres -c "DROP DATABASE sas_business WITH (FORCE)" -c "CREATE DATABASE sas_business OWNER sas"
    docker compose exec -T db pg_restore -U sas -d sas_business --no-owner --exit-on-error /tmp/sas-restore.dump
    docker compose exec -T db rm -f /tmp/sas-restore.dump
    docker compose start app
    echo "Restored from $file."
    ;;
  update)
    "$0" backup
    tmp=$(mktemp -d)
    curl -fsSL "https://github.com/$REPO/archive/refs/heads/$BRANCH.zip" -o "$tmp/sas.zip"
    unzip -q "$tmp/sas.zip" -d "$tmp"
    src=$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -1)
    [ -f "$src/docker-compose.yml" ] || { echo "The download did not look right. Nothing was changed."; exit 1; }
    rm -rf "$src/backups" "$src/.env"
    cp -R "$src/." .
    rm -rf "$tmp"
    docker compose up -d --build
    echo "No SAS Business is up to date."
    ;;
  change-key)
    # A new data key (for example if the .env file may have been seen by someone). The old key stays in
    # .env as DATA_KEY_PREVIOUS, so earlier backups can still be read; everything in the app is encrypted
    # again with the new key.
    read -r -p "This makes a new data key and encrypts all your data again with it. Type CHANGE to continue: " answer
    [ "$answer" = "CHANGE" ] || { echo "Cancelled."; exit 1; }
    "$0" backup
    old=$(grep -E '^DATA_KEY=' .env | cut -d= -f2-)
    prev=$(grep -E '^DATA_KEY_PREVIOUS=' .env | cut -d= -f2- || true)
    new=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" 2>/dev/null || openssl rand -base64 32)
    keep="$old${prev:+,$prev}"
    grep -vE '^DATA_KEY(_PREVIOUS)?=' .env > .env.tmp || true
    printf 'DATA_KEY=%s\nDATA_KEY_PREVIOUS=%s\n' "$new" "$keep" >> .env.tmp
    mv .env.tmp .env; chmod 600 .env
    SAS_BIND=$(saved_bind) docker compose up -d
    echo "Waiting for No SAS Business to start with the new key..."
    for _ in $(seq 1 60); do
      docker compose exec -T app node -e "fetch('http://localhost:3001/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null && break
      sleep 2
    done
    docker compose exec -T app node --import tsx src/rekey-cli.ts run
    echo
    echo "IMPORTANT: back up the .env file again now (for example in your password manager): it has the new key."
    echo "Keep the old copy too: backups made before today need the old key."
    ;;
  *)
    echo "Usage: $0 {start|phone|computer|stop|backup|restore FILE|update|change-key}"
    exit 1
    ;;
esac
