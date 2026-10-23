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
