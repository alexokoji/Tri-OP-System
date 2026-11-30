#!/usr/bin/env bash
# Puts a backup back. REPLACES everything now in the database.
#   ./restore.sh ~/backups/triop-20261107-023001.dump [~/backups/files-20261107-023001.tgz]
# To fetch a backup from S3 first:  aws s3 cp s3://YOUR-BUCKET/db/<file> .
# The .env on this server must hold the same DATA_ENCRYPTION_KEY as the server the backup came from (env/env-latest in the bucket).
. "$(dirname "$0")/lib.sh"
need_docker
dump="${1:-}"; files="${2:-}"
[ -f "$dump" ] || { echo "Usage: ./restore.sh <database.dump> [files.tgz]"; exit 2; }
echo "This REPLACES the current Tri-OP database with $dump."
read -r -p "Type RESTORE to continue: " ok; [ "$ok" = RESTORE ] || { echo "Cancelled."; exit 1; }

$DC up -d db
for i in $(seq 1 60); do $DC exec -T db pg_isready -U triop -d triop >/dev/null 2>&1 && break; sleep 2; done
$DC exec -T db pg_isready -U triop -d triop >/dev/null 2>&1 || { echo "The database did not start. Its log:" >&2; $DC logs --tail=25 db >&2; exit 1; }
$DC stop app
psql_() { $DC exec -T db psql -v ON_ERROR_STOP=1 -U triop -d postgres "$@"; }
psql_ -c "DROP DATABASE IF EXISTS triop WITH (FORCE)" -c "CREATE DATABASE triop"
# The app's restricted role is cluster-wide, so on a fresh server it must exist before the data is loaded.
$DC exec -T db psql -v ON_ERROR_STOP=1 -U triop -d triop <<'SQL'
DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'triop_app') THEN CREATE ROLE triop_app NOLOGIN; END IF; END $$;
GRANT triop_app TO triop;
SQL
# Default-privilege entries for the host's own admin account (Render has one called postgres) refer to a role this server does not have, and
# only affect objects that account would create later, so they are left out. Everything else is restored, and any other error stops the restore.
$DC exec -T db sh -c 'cat > /tmp/restore.dump' < "$dump"
$DC exec -T db sh -c "pg_restore --list /tmp/restore.dump | grep -v ' DEFAULT ACL ' > /tmp/restore.list"
$DC exec -T db pg_restore -U triop -d triop --no-owner --exit-on-error -L /tmp/restore.list /tmp/restore.dump
$DC exec -T db rm -f /tmp/restore.dump /tmp/restore.list
if [ -n "$files" ]; then
  $DC up -d app
  $DC exec -T app sh -c 'mkdir -p /data/files && cd /data/files && tar xzf -' < "$files"
fi
$DC up -d
wait_healthy
echo "Restored. Open https://$(env_get DOMAIN)/app/ and check the data."
