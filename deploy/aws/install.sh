#!/usr/bin/env bash
# First install on the server. Run from the repository folder:   cd deploy/aws && ./install.sh [your.domain.com] [--demo]
#   no domain  -> uses <this server's public IP>.sslip.io, which gets a free HTTPS certificate with no domain purchase
#   (default)  -> a clean system: a normal sign-in form, no demo data. You are asked for the company name and the first
#                 Super Administrator, who then creates everyone else under Admin console > Users.
#   --migrating -> installs the app only, no company and no administrator: ./migrate-from-render.sh brings the real ones across.
#   --demo     -> fills the system with made-up demo data and lists demo logins on the sign-in screen (for showcasing only).
# Safe to run again: an existing .env (and its secrets) is kept.
. "$(dirname "$0")/lib.sh"
need_docker

domain=""; demo=false; migrating=false
for a in "$@"; do case "$a" in --demo) demo=true;; --real) ;; --migrating) migrating=true;; -*) echo "Unknown option $a"; exit 2;; *) domain="$a";; esac; done

fresh=false
if [ ! -f .env ]; then
  fresh=true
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
# The mode is chosen on the first install only; running this again never switches a system between demo and clean.
if $fresh; then if $demo; then env_set DEMO_MODE true; env_set MFA_ENFORCE false; else env_set DEMO_MODE false; env_set MFA_ENFORCE true; fi; fi

echo "Building and starting (the first build takes 5 to 10 minutes on a small server)..."
$DC up -d --build
wait_healthy

# Nightly backup at 02:30 server time (UTC).
here=$(pwd)
( crontab -l 2>/dev/null | grep -v "$here/backup.sh" || true; echo "30 2 * * * $here/backup.sh >> \$HOME/backups/backup.log 2>&1" ) | crontab -
mkdir -p "$HOME/backups"

# A clean system needs its company and first Super Administrator.
if ! $migrating && [ "$(env_get DEMO_MODE)" != true ] && [ "$($DC exec -T db psql -U triop -d triop -tAc 'select count(*) from companies' 2>/dev/null | tr -d '[:space:]')" = 0 ]; then
  echo
  if [ -t 0 ]; then
    echo "Now the company and the first Super Administrator (they create everyone else in the app)."
    read -r -p "Company name [Triconna Real Estate]: " cn; cn=${cn:-Triconna Real Estate}
    read -r -p "Short company code [TRC]: " cc; cc=${cc:-TRC}
    read -r -p "Administrator's full name: " an
    read -r -p "Administrator's email: " ae
    ./first-install.sh --company-name "$cn" --company-code "$cc" --admin-name "$an" --admin-email "$ae"
  else
    echo "Run ./first-install.sh --help to create the company and the first Super Administrator."
  fi
fi

echo
echo "Tri-OP is running:  https://$(env_get DOMAIN)/app/"
if [ "$(env_get DEMO_MODE)" = true ]; then echo "Demo mode: pick an account on the sign-in screen (password TriOP-Demo-2026!)."
else echo "Sign in with the Super Administrator details printed above."; fi
echo "Keep a copy of .env somewhere safe (password manager). DATA_ENCRYPTION_KEY cannot be recovered if lost."
