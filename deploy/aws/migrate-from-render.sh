#!/usr/bin/env bash
# Copies the whole Tri-OP database from Render onto THIS server. Run it on the AWS server, after ./install.sh --migrating.
#   ./migrate-from-render.sh            (asks for what it needs; nothing secret goes into your shell history)
#
# It can be run as often as you like: every run REPLACES this server's database with a fresh copy from Render.
# So do a rehearsal first, check the app, then stop the Render service and run it once more for the real move.
#
# What it needs from you:
#   1. The Render EXTERNAL database URL     (Render dashboard > your database > Connections > External Database URL)
#   2. DATA_ENCRYPTION_KEY from Render      (Render dashboard > your web service > Environment). It protects salary, ID and bank data;
#                                           without the same key those fields cannot be read here.
#   3. Optional: TRIPAY_WEBHOOK_SECRET from Render, so Tri-Pay keeps working without being given a new secret.
. "$(dirname "$0")/lib.sh"
need_docker
[ -f .env ] || { echo "No .env here. Run ./install.sh --migrating first." >&2; exit 1; }

ask() { # ask VAR "prompt" [silent]
  local __v="$1" __p="$2" __s="${3:-}" __x=""
  if [ -n "${!__v:-}" ]; then return 0; fi
  if [ "$__s" = silent ]; then read -r -s -p "$__p" __x; echo; else read -r -p "$__p" __x; fi
  printf -v "$__v" '%s' "$__x"
}
ask RENDER_DATABASE_URL "Paste the Render EXTERNAL database URL: " silent
ask RENDER_DATA_ENCRYPTION_KEY "Paste DATA_ENCRYPTION_KEY from Render: " silent
ask RENDER_TRIPAY_WEBHOOK_SECRET "Paste TRIPAY_WEBHOOK_SECRET from Render (Enter to skip): " silent

url="$RENDER_DATABASE_URL"
case "$url" in postgres://*|postgresql://*) ;; *) echo "That does not look like a database URL (it should start with postgres://)." >&2; exit 2;; esac
[ -n "$RENDER_DATA_ENCRYPTION_KEY" ] || { echo "The encryption key is required, or salary, ID and bank details cannot be read." >&2; exit 2; }
# Render only accepts encrypted connections from outside.
case "$url" in *sslmode=*) ;; *\?*) url="$url&sslmode=require";; *) url="$url?sslmode=require";; esac

dir="${BACKUP_DIR:-$HOME/backups}"; mkdir -p "$dir"
stamp=$(date -u +%Y%m%d-%H%M%S)
export TRIOP_SRC_URL="$url"

echo "== 1/6  Connecting to Render"
probe() { docker run --rm -e TRIOP_SRC_URL "postgres:$1-alpine" sh -c 'psql "$TRIOP_SRC_URL" -Atqc "show server_version_num"'; }
ver=$(probe 17 2>&1 | tail -n1) || true
case "$ver" in ''|*[!0-9]*) echo "Could not connect to the Render database. Message:" >&2; echo "$ver" >&2
  echo "Check the URL is the EXTERNAL one, that the database is running, and that its Access Control allows this server (Render > database > Networking > add this server's IP, or allow 0.0.0.0/0 for the duration of the copy)." >&2; exit 1;; esac
major=$((ver / 10000))
# The dump must come from a client at least as new as Render's server, and this server must be able to read the file (same major version).
client=$major; [ "$client" -ge 16 ] || client=16
echo "   Render runs PostgreSQL $major."

echo "== 2/6  Matching this server's database version"
local_major=$(env_get PG_MAJOR); local_major=${local_major:-16}
if [ "$major" -gt "$local_major" ]; then
  echo "   Render is on PostgreSQL $major but this server's database is $local_major, which cannot load a newer dump."
  echo "   This server's database will be rebuilt on PostgreSQL $major. It only holds the empty first install, so nothing is lost."
  read -r -p "   Type REBUILD to continue: " ok; [ "$ok" = REBUILD ] || { echo "Cancelled."; exit 1; }
  env_set PG_MAJOR "$major"
  $DC down
  docker volume rm triop_dbdata >/dev/null 2>&1 || true
  local_major=$major
else
  echo "   Same major version ($local_major). Nothing to change."
fi
# PostgreSQL 18 and newer keep their data one folder up; an older mount makes the container refuse to start.
if [ "$local_major" -ge 18 ]; then env_set DB_MOUNT /var/lib/postgresql; else env_set DB_MOUNT /var/lib/postgresql/data; fi
$DC up -d db
for i in $(seq 1 30); do $DC exec -T db pg_isready -U triop -d triop >/dev/null 2>&1 && break; sleep 2; done
$DC exec -T db pg_isready -U triop -d triop >/dev/null 2>&1 || { echo "The database did not start. Its log:" >&2; $DC logs --tail=25 db >&2; exit 1; }

echo "== 3/6  Copying the database from Render (this can take a few minutes)"
dump="$dir/render-$stamp.dump"
docker run --rm -e TRIOP_SRC_URL "postgres:$client-alpine" sh -c 'pg_dump "$TRIOP_SRC_URL" --format=custom --no-owner' > "$dump.part"
[ -s "$dump.part" ] || { echo "The copy came back empty. Nothing was changed." >&2; rm -f "$dump.part"; exit 1; }
mv "$dump.part" "$dump"
tables=$(docker run --rm -i "postgres:$client-alpine" pg_restore --list < "$dump" | grep -c ' TABLE DATA ' || true)
echo "   Saved $(du -h "$dump" | cut -f1) to $dump ($tables tables of data). Keep this file until the move is confirmed."

echo "== 4/6  Keys from Render"
env_set DATA_ENCRYPTION_KEY "$RENDER_DATA_ENCRYPTION_KEY"
if [ -n "$RENDER_TRIPAY_WEBHOOK_SECRET" ]; then env_set TRIPAY_WEBHOOK_SECRET "$RENDER_TRIPAY_WEBHOOK_SECRET"; echo "   Tri-Pay webhook secret kept (Tri-Pay needs no new secret, only the new address)."
else echo "   Tri-Pay webhook secret NOT carried over: give the Tri-Pay team this server's new TRIPAY_WEBHOOK_SECRET from .env."; fi

echo "== 5/6  Loading it into this server (replaces what is here)"
echo RESTORE | ./restore.sh "$dump"

# The company's public address is stored in the database. Point it at this server so links, QR codes and emails are right.
base=$(env_get PUBLIC_BASE_URL)
if [ -n "$base" ]; then
  $DC exec -T db psql -v ON_ERROR_STOP=1 -U triop -d triop -q -v base="$base" <<'SQL'
UPDATE companies SET settings = settings
  || CASE WHEN settings ? 'public_base_url' THEN jsonb_build_object('public_base_url', :'base') ELSE '{}'::jsonb END
  || CASE WHEN settings ? 'verify_base_url' THEN jsonb_build_object('verify_base_url', :'base') ELSE '{}'::jsonb END;
SQL
  echo "   Company address set to $base"
fi
$DC up -d --force-recreate app
wait_healthy

echo "== 6/6  Checking the copy against Render (row counts, table by table)"
counts_sql="select table_name || ' ' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name not in ('sessions','login_events','schema_migrations') order by 1"
docker run --rm -e TRIOP_SRC_URL -e Q="$counts_sql" "postgres:$client-alpine" sh -c 'psql "$TRIOP_SRC_URL" -Atqc "$Q"' > "$dir/counts-render-$stamp.txt"
$DC exec -T db psql -U triop -d triop -Atqc "$counts_sql" > "$dir/counts-aws-$stamp.txt"
if diff -u "$dir/counts-render-$stamp.txt" "$dir/counts-aws-$stamp.txt" > "$dir/counts-diff-$stamp.txt"; then
  echo "   Every table has the same number of rows on both sides ($(wc -l < "$dir/counts-aws-$stamp.txt") tables). The copy is complete."
else
  echo "   These tables differ (left = Render, right = this server). Small differences in live tables are normal if people were using Render during the copy:"
  grep '^[-+][^-+]' "$dir/counts-diff-$stamp.txt" | head -30
fi

echo
files=$($DC exec -T db psql -U triop -d triop -Atqc "select count(*) from files" 2>/dev/null | tr -d '[:space:]' || true)
echo "Done. Open https://$(env_get DOMAIN)/app/ and sign in with your existing Render accounts."
echo
echo "Still to do by hand:"
echo "  - Uploaded files: the database holds ${files:-0} file records, but the files themselves are not in the database."
echo "    If Render used STORAGE_DRIVER=s3, tell me and we point this server at the same bucket. If Render kept them on its own disk"
echo "    (the default), Render's free servers lose them on every redeploy, so only copy what you can still download there."
echo "  - Email and SMS provider settings, Tri-Pay base URL and API key, WhatsApp/Google connections: copy them from Render's Environment tab into .env, then run:  docker compose up -d"
echo "  - Tri-Pay and the website: give them this server's address (webhooks and API base URL). People keep their Render passwords; two-factor follows MFA_ENFORCE in .env (true on this server unless you change it)."
