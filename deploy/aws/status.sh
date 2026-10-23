#!/usr/bin/env bash
# One look at the health of the server: containers, memory, disk, last backup and whether the site answers.
. "$(dirname "$0")/lib.sh"
need_docker
$DC ps
echo; free -m | awk 'NR==1||NR==2||NR==3'
echo; df -h / | tail -n 2
echo; echo "Last backups:"; ls -1t "${BACKUP_DIR:-$HOME/backups}"/triop-*.dump 2>/dev/null | head -3 || true
echo; echo -n "Health: "; curl -fsS -m 10 "https://$(env_get DOMAIN)/health" || echo "NOT answering"
echo; echo "Recent app log:"; $DC logs --tail=15 app 2>&1 | cut -c1-200
