#!/bin/bash
# clean-images.sh: deletes old copies (Docker images) of the app from the server, keeping the running one and the one
# before it, and trims build leftovers to 2 GB. Only untagged images made from this app's Dockerfile are touched: never
# a named image (Caddy, PostgreSQL), a running one, or any data. --dry-run only says what it would do.
# On the server: /opt/sas-config/clean-images.sh, run by update.sh after each good update (docs/AWS_SETUP.md, 15).
set -euo pipefail
dry=${1:-}
[ -z "$dry" ] || [ "$dry" = "--dry-run" ] || { echo "Usage: clean-images.sh [--dry-run]" >&2; exit 2; }
kept="" gone=0
# Newest first.
for id in $(docker images -f dangling=true -q --no-trunc); do
  [ "$(docker inspect "$id" --format '{{.Config.WorkingDir}} {{.Config.User}}')" = "/app/apps/api sas" ] || continue
  if [ -z "$kept" ]; then kept=$id; continue; fi
  # Without force, so Docker itself refuses one that's in use.
  if [ -n "$dry" ] || docker rmi "$id" >/dev/null 2>&1; then gone=$((gone + 1)); fi
done
[ -n "$dry" ] || docker builder prune -f --keep-storage 2GB >/dev/null
echo "${dry:+would have }deleted $gone old app images; kept the running one and ${kept:7:12}; $(df -h --output=avail / | tail -1 | tr -d ' ') free"
