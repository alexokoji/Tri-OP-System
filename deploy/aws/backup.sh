#!/usr/bin/env bash
# Backs up the database and the uploaded files into ~/backups, and copies them to S3 when BACKUP_BUCKET is set in .env.
# The nightly cron job (set up by install.sh) runs this; run it by hand before any change you are unsure about.
. "$(dirname "$0")/lib.sh"
need_docker
dir="${BACKUP_DIR:-$HOME/backups}"; mkdir -p "$dir"
stamp=$(date -u +%Y%m%d-%H%M%S)
echo "[$stamp] backup starting"

$DC exec -T db pg_dump -U triop -d triop -Fc > "$dir/triop-$stamp.dump.part"
[ -s "$dir/triop-$stamp.dump.part" ] || { echo "Database dump is empty" >&2; rm -f "$dir/triop-$stamp.dump.part"; exit 1; }
mv "$dir/triop-$stamp.dump.part" "$dir/triop-$stamp.dump"

if $DC exec -T app sh -c 'ls /data/files >/dev/null 2>&1'; then
  $DC exec -T app tar czf - -C /data/files . > "$dir/files-$stamp.tgz"
fi

bucket=$(env_get BACKUP_BUCKET)
if [ -n "$bucket" ]; then
  aws s3 cp "$dir/triop-$stamp.dump" "s3://$bucket/db/triop-$stamp.dump" --only-show-errors
  [ -f "$dir/files-$stamp.tgz" ] && aws s3 cp "$dir/files-$stamp.tgz" "s3://$bucket/files/files-$stamp.tgz" --only-show-errors
  aws s3 cp .env "s3://$bucket/env/env-latest" --only-show-errors   # the keys needed to read the data again
  echo "copied to s3://$bucket"
else
  echo "BACKUP_BUCKET is not set: backups stay on this server only."
fi

# Keep the 7 newest on the server (S3 keeps its own, see the lifecycle rule in the guide).
ls -1t "$dir"/triop-*.dump 2>/dev/null | tail -n +8 | xargs -r rm -f
ls -1t "$dir"/files-*.tgz 2>/dev/null | tail -n +8 | xargs -r rm -f
echo "[$stamp] backup finished: $(du -h "$dir/triop-$stamp.dump" | cut -f1) database"
