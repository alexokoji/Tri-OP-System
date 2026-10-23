#!/usr/bin/env bash
# First install on the server. Run from the repository folder:   cd deploy/aws && ./install.sh [your.domain.com] [--real]
#   no domain  -> uses <this server's public IP>.sslip.io, which gets a free HTTPS certificate with no domain purchase
#   --real     -> real-data mode (no demo data, two-factor on). Without it you get the demo system for client testing.
# Safe to run again: an existing .env (and its secrets) is kept.
. "$(dirname "$0")/lib.sh"
need_docker

domain=""; real=false
for a in "$@"; do case "$a" in --real) real=true;; -*) echo "Unknown option $a"; exit 2;; *) domain="$a";; esac; done

if [ ! -f .env ]; then
  cp .env.example .env; chmod 600 .env
  gen() { openssl rand -hex 24; }
  env_set DB_PASSWORD "$(gen)"; env_set JWT_SECRET "$(gen)"; env_set DATA_ENCRYPTION_KEY "$(gen)"
  env_set TRIPAY_WEBHOOK_SECRET "$(gen)"; env_set INBOUND_EMAIL_SECRET "$(gen)"; env_set MESSAGING_WEBHOOK_SECRET "$(gen)"
  echo "Created .env with fresh secrets."
fi

if [ -n "$domain" ]; then env_set DOMAIN "$domain"
elif [ -z "$(env_get DOMAIN)" ]; then
  tok=$(curl -fsS -m 3 -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' || true)
  ip=$(curl -fsS -m 3 -H "X-aws-ec2-metadata-token: $tok" http://169.254.169.254/latest/meta-data/public-ipv4 || true)
  [ -n "$ip" ] || { echo "Could not find this server's public IP. Run:  ./install.sh your.domain.com"; exit 1; }
  env_set DOMAIN "$(echo "$ip" | tr . -).sslip.io"
fi
env_set PUBLIC_BASE_URL "https://$(env_get DOMAIN)"
if $real; then env_set DEMO_MODE false; env_set MFA_ENFORCE true; fi

echo "Building and starting (the first build takes 5 to 10 minutes on a small server)..."
$DC up -d --build
wait_healthy

# Nightly backup at 02:30 server time (UTC).
here=$(pwd)
( crontab -l 2>/dev/null | grep -v "$here/backup.sh" || true; echo "30 2 * * * $here/backup.sh >> \$HOME/backups/backup.log 2>&1" ) | crontab -
mkdir -p "$HOME/backups"

echo
echo "Tri-OP is running:  https://$(env_get DOMAIN)/app/"
if [ "$(env_get DEMO_MODE)" = true ]; then echo "Demo mode: pick an account on the sign-in screen (password TriOP-Demo-2026!)."
else echo "Real mode: now create the company and the first administrator with  ./first-install.sh --help"; fi
echo "Keep a copy of .env somewhere safe (password manager). DATA_ENCRYPTION_KEY cannot be recovered if lost."
