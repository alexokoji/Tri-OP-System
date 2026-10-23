#!/usr/bin/env bash
# Creates the company and the first Super Administrator on a real (non-demo) system. Run once.
#   ./first-install.sh --company-name "Triconna Real Estate" --company-code TRC --admin-name "Ada Admin" --admin-email ada@triconna.com
. "$(dirname "$0")/lib.sh"
need_docker
[ "$(env_get DEMO_MODE)" != true ] || { echo "DEMO_MODE is true in .env, so the system holds demo data. For a real start use ./wipe-data.sh --real first."; exit 1; }
$DC exec -T -e DEMO_MODE=false app node dist/src/cli/first-install.js "$@"
