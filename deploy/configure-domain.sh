#!/usr/bin/env bash
set -euo pipefail
upload_dir=/srv/ripple/upload
service_dir=/opt/ripple-blog
cd "$upload_dir"
docker compose -f compose.server.yml config --quiet
backup_dir="$service_dir/server-backups/before-wave-domain"
if ! sudo -n test -d "$backup_dir"; then
  sudo -n install -d -m 755 "$backup_dir"
  sudo -n cp -a "$service_dir/server/." "$backup_dir/"
  sudo -n cp -a "$service_dir/compose.yml" "$backup_dir/compose.yml"
fi
sudo -n install -m 644 app.mjs start.mjs "$service_dir/server/"
sudo -n install -m 644 compose.server.yml "$service_dir/compose.yml"
docker compose -f "$service_dir/compose.yml" up -d --force-recreate --wait --wait-timeout 45
docker inspect ripple-blog --format 'STATUS={{.State.Status}} HEALTH={{.State.Health.Status}}'
for origin in https://editor.example.org https://192.0.2.80; do
  curl --fail --silent --show-error --retry 10 --retry-delay 2 --retry-all-errors --max-time 15 "$origin/login" -o /dev/null
  status="$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' "$origin/write")"
  [[ "$status" == 303 ]]
  printf 'ORIGIN=%s LOGIN=200 AUTH_GATE=%s\n' "$origin" "$status"
done
