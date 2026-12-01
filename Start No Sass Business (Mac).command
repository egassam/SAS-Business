#!/usr/bin/env bash
# Double-click to start No Sass Business on a Mac.
cd "$(dirname "$0")" && ./scripts/local.sh start
echo; read -r -p "Press Return to close this window."
