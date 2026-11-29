# Shared helpers for the deploy scripts (sourced, not run).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
# cron starts with a short PATH; the AWS command line lives in /usr/local/bin.
export PATH="/usr/local/bin:$PATH"
DC="docker compose"

# env_get KEY: the value of KEY in .env (empty if missing).
env_get() { grep -E "^$1=" .env 2>/dev/null | tail -n1 | cut -d= -f2- || true; }

# env_set KEY VALUE: sets KEY in .env, adding the line when missing. Values are not interpreted by the shell.
env_set() {
  local k="$1" v="$2" tmp; tmp=$(mktemp)
  K="$k" V="$v" awk 'BEGIN{k=ENVIRON["K"]; v=ENVIRON["V"]; done=0} index($0, k"=")==1 {print k"="v; done=1; next} {print} END{if(!done) print k"="v}' .env > "$tmp"
  cat "$tmp" > .env; rm -f "$tmp"
}

# wait_healthy: waits until the app answers (the first start builds the database, so allow a few minutes).
wait_healthy() {
  local i
  for i in $(seq 1 90); do
    if $DC exec -T app node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then return 0; fi
    sleep 4
  done
  echo "The app did not become healthy in time. Look at:  docker compose logs --tail=100 app" >&2; return 1
}

need_docker() {
  docker info >/dev/null 2>&1 || { echo "Docker is not usable by this user. Log out and in again (after bootstrap.sh), or prefix with sudo." >&2; exit 1; }
}

# deploy_latest: installs the newest code from GitHub (master). Backs up first, and goes back to the previous version by itself
# if the new one does not start. Returns 0 when up to date or updated, 1 when it had to go back.
REPO="${TRIOP_REPO:-../..}"
deploy_latest() {
  local prev new
  git -C "$REPO" fetch -q origin master
  prev=$(git -C "$REPO" rev-parse HEAD); new=$(git -C "$REPO" rev-parse origin/master)
  if [ "$prev" = "$new" ]; then echo "Already up to date ($(echo "$prev" | cut -c1-7))."; return 0; fi
  echo "Changes coming in:"; git -C "$REPO" log --oneline "$prev..$new" | head -20
  ./backup.sh
  git -C "$REPO" merge --ff-only origin/master
  if $DC up -d --build && wait_healthy; then
    docker image prune -f >/dev/null
    echo "Updated to $(echo "$new" | cut -c1-7). https://$(env_get DOMAIN)/app/"
    return 0
  fi
  echo "The new version did not start. Going back to $(echo "$prev" | cut -c1-7)." >&2
  git -C "$REPO" reset -q --hard "$prev"
  $DC up -d --build && wait_healthy || echo "The old version also failed to start. Run: ./status.sh and look at the app log." >&2
  echo "Look at what went wrong with:  docker compose logs --tail=100 app   (the database was backed up first, see ~/backups)" >&2
  return 1
}
