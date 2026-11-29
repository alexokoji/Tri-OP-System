#!/usr/bin/env bash
# Deploys by itself: every 5 minutes this server looks at GitHub (master) and installs anything new, with a backup first and an
# automatic rollback if the new version does not start. No pull requests or logins are needed after a push.
#   ./autodeploy.sh on       switch on          ./autodeploy.sh off      switch off (then use ./update.sh by hand)
#   ./autodeploy.sh status   is it on, and the last lines of its log
# Pushing to master is what deploys: keep risky work on another branch until it is ready.
. "$(dirname "$0")/lib.sh"
here=$(pwd); line="*/5 * * * * flock -n /tmp/triop-deploy.lock $here/autodeploy.sh run >> \$HOME/backups/deploy.log 2>&1"
others() { crontab -l 2>/dev/null | grep -v "$here/autodeploy.sh" || true; }
case "${1:-status}" in
  on)  mkdir -p "$HOME/backups"; { others; echo "$line"; } | crontab -; echo "Automatic deployment is ON (checks GitHub every 5 minutes)." ;;
  off) others | crontab -; echo "Automatic deployment is OFF. Use ./update.sh to deploy by hand." ;;
  run) echo "[$(date -u +%FT%TZ)] checking"; need_docker; deploy_latest ;;
  status) if crontab -l 2>/dev/null | grep -q "$here/autodeploy.sh run"; then echo "Automatic deployment: ON"; else echo "Automatic deployment: OFF"; fi
          tail -n 15 "$HOME/backups/deploy.log" 2>/dev/null || echo "(no deploy log yet)" ;;
  *) echo "Usage: ./autodeploy.sh on|off|status"; exit 2 ;;
esac
