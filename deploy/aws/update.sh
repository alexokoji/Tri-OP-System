#!/usr/bin/env bash
# Installs the newest version of Tri-OP from GitHub. Takes a backup first. Run from deploy/aws:  ./update.sh
. "$(dirname "$0")/lib.sh"
need_docker
git -C ../.. fetch origin
echo "Changes coming in:"; git -C ../.. log --oneline HEAD..origin/master | head -20 || true
./backup.sh
git -C ../.. pull --ff-only origin master
$DC up -d --build
wait_healthy
docker image prune -f >/dev/null
echo "Updated. https://$(env_get DOMAIN)/app/"
