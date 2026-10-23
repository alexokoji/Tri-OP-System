#!/usr/bin/env bash
# DELETES all data (database and uploaded files) and starts empty. A backup is taken first.
#   ./wipe-data.sh          start empty in the current mode (demo mode re-creates the demo data)
#   ./wipe-data.sh --real   switch to real-data mode (no demo data, two-factor on), then run ./first-install.sh
. "$(dirname "$0")/lib.sh"
need_docker
real=false; [ "${1:-}" = --real ] && real=true
domain=$(env_get DOMAIN)
echo "This deletes ALL Tri-OP data on this server. A backup is saved to ~/backups first."
read -r -p "Type the server name ($domain) to continue: " ok; [ "$ok" = "$domain" ] || { echo "Cancelled."; exit 1; }
./backup.sh || { echo "The backup failed, so nothing was deleted."; exit 1; }
$DC down -v
if $real; then env_set DEMO_MODE false; env_set MFA_ENFORCE true; fi
$DC up -d
wait_healthy
if $real; then echo "Empty and in real mode. Now run ./first-install.sh --help"; else echo "Started empty again."; fi
