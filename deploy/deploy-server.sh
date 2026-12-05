#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

expected_sha="${1:?Pass the release archive SHA-256}"
[[ "$expected_sha" =~ ^[a-f0-9]{64}$ ]] || exit 1
upload_dir=/srv/ripple/upload
site_root=/var/www/ripple
service_dir=/opt/ripple-blog
release_name="release-${expected_sha:0:12}-$(date -u +%Y%m%dT%H%M%SZ)"
app_dir="$service_dir/app-releases/$release_name"
static_dir="$site_root/releases/$release_name"
backup_dir="$service_dir/server-backups/$release_name"
image='node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402'
cd "$upload_dir"
printf '%s  ripple-release.tar.gz\n' "$expected_sha" | sha256sum --check --status

# Validate archive members before privileged extraction. No links or special files.
python3 - <<'PY'
import tarfile
from pathlib import PurePosixPath
allowed = {
    'package.json', 'package-lock.json',
    'server/app.mjs', 'server/start.mjs', 'server/music.mjs',
    'server/music-provider.mjs', 'server/music-api.mjs', 'server/music-worker.mjs',
    'server/posts.mjs', 'server/seed-posts.json', 'server/views.mjs', 'server/images.mjs',
    'server/public-music.mjs', 'server/public-music-start.mjs',
    'server/members.mjs', 'server/member-invites-proxy.mjs',
    'deploy/compose.server.yml', 'deploy/preflight.mjs',
}
seen = set()
with tarfile.open('ripple-release.tar.gz', 'r:gz') as archive:
    for member in archive:
        path = PurePosixPath(member.name)
        name = str(path)
        if path.is_absolute() or '..' in path.parts or '\\' in member.name:
            raise SystemExit('Invalid archive path')
        if not (member.isdir() or member.isfile()):
            raise SystemExit('Archive links and special files are forbidden')
        if member.isdir():
            valid = name in {'dist', 'server', 'deploy'} or name.startswith('dist/')
        else:
            valid = name in allowed or name.startswith('dist/')
            seen.add(name)
        if not valid:
            raise SystemExit('Unexpected archive member')
if not allowed.issubset(seen) or not {'dist/index.html', 'dist/login/index.html', 'dist/reader/index.html', 'dist/.vite/manifest.json'}.issubset(seen):
    raise SystemExit('Incomplete release archive')
print('ARCHIVE_MEMBERS=validated')
PY

sudo -n test -s /var/lib/ripple-auth/account.json
sudo -n test -s /etc/dokploy/traefik/dynamic/ripple-certificates/fullchain.pem
previous_static="$(readlink "$site_root/current")"
case "$previous_static" in releases/release-*) ;; *) echo 'Unexpected current release target' >&2; exit 1 ;; esac
previous_app="$(readlink "$service_dir/app-current" 2>/dev/null || true)"
if [[ -n "$previous_app" ]]; then
  case "$previous_app" in app-releases/release-*) ;; *) echo 'Unexpected app release target' >&2; exit 1 ;; esac
elif sudo -n test -e "$service_dir/app-current"; then
  echo 'Expected app-current to be absent or a symlink' >&2
  exit 1
fi
previous_previous="$(readlink "$site_root/previous" 2>/dev/null || true)"
if [[ -n "$previous_previous" ]]; then
  case "$previous_previous" in releases/release-*) ;; *) echo 'Unexpected previous release target' >&2; exit 1 ;; esac
fi
account_sha="$(sudo -n sha256sum /var/lib/ripple-auth/account.json | cut -d ' ' -f 1)"
sudo -n test ! -e "$app_dir"
sudo -n test ! -e "$static_dir"
sudo -n install -d -m 755 "$service_dir/app-releases" "$site_root/releases"
sudo -n install -d -m 755 -o 1000 -g 1000 "$app_dir"
sudo -n tar -xzf ripple-release.tar.gz -C "$app_dir" --no-same-owner --no-same-permissions
sudo -n chown -R 1000:1000 "$app_dir"
sudo -n find "$app_dir" -type d -exec chmod 755 {} +
sudo -n find "$app_dir" -type f -exec chmod 644 {} +
docker compose -f "$app_dir/deploy/compose.server.yml" config --quiet
[[ "$(docker compose -f "$app_dir/deploy/compose.server.yml" config --images | sort -u)" == "$image" ]]

# The public music service holds visitor logins in memory. Leave it running on
# a reader-only release when its live files and service configuration match.
services=(--remove-orphans)
if [[ "${2:-}" == "--keep-public-music" ]]; then
  cmp "$app_dir/deploy/compose.server.yml" "$service_dir/compose.yml"
  [[ "$(docker inspect ripple-public-music --format '{{.State.Health.Status}}')" == healthy ]]
  music_files=(package.json package-lock.json server/{public-music-start,public-music,members,music-api,music-provider,music-worker,music}.mjs)
  (cd "$app_dir" && sha256sum "${music_files[@]}") |
    docker exec -i -w /app ripple-public-music sha256sum -c - >/dev/null
  services=(--no-deps blog)
fi

printf 'INSTALLING_PRODUCTION_DEPENDENCIES=%s\n' "$release_name"
docker run --rm --user 1000:1000 --cap-drop=ALL \
  --security-opt=no-new-privileges:true --memory=1g --pids-limit=128 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777 \
  -e npm_config_cache=/tmp/npm-cache \
  --mount "type=bind,src=$app_dir,dst=/app" --workdir /app \
  "$image" npm ci --omit=dev --ignore-scripts --no-audit --no-fund

printf 'CHECKING_CANDIDATE=%s\n' "$release_name"
docker run --rm --user 1000:1000 --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges:true --cpus=1 --memory=512m --pids-limit=64 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777 \
  -e NODE_ENV=production -e SITE_ROOT=/app/dist \
  -e APP_ORIGIN=https://editor.example.org \
  -e PUBLIC_ORIGIN=https://reader.example.org \
  --mount "type=bind,src=$app_dir,dst=/app,readonly" --workdir /app \
  "$image" node deploy/preflight.mjs

sudo -n install -d -m 755 "$static_dir"
sudo -n cp -a "$app_dir/dist/." "$static_dir/"
sudo -n chown -R root:root "$static_dir"
sudo -n install -d -m 700 -o 1000 -g 1000 /var/lib/ripple-music
sudo -n install -d -m 700 -o 1000 -g 1000 /var/lib/ripple-posts
sudo -n install -d -m 700 -o 1000 -g 1000 /var/lib/ripple-members
sudo -n install -d -m 700 -o root -g root /var/lib/ripple-member-admin
# Generate this service-to-service key only once. Its contents never enter output.
sudo -n bash -s <<'KEY'
set -Eeuo pipefail
umask 077
key=/var/lib/ripple-member-admin/key
if [[ ! -e "$key" && ! -L "$key" ]]; then
  openssl rand -hex 32 > "$key.new"
  chown 1000:1000 "$key.new"
  chmod 400 "$key.new"
  mv -T "$key.new" "$key"
fi
[[ -f "$key" && ! -L "$key" && -s "$key" ]]
chown 1000:1000 "$key"
chmod 400 "$key"
KEY
sudo -n install -d -m 700 "$backup_dir"
sudo -n cp -a "$service_dir/compose.yml" "$backup_dir/compose.yml"
if sudo -n test -d "$service_dir/server"; then
  sudo -n cp -a "$service_dir/server" "$backup_dir/server"
fi
printf '%s\n' "$previous_static" | sudo -n tee "$backup_dir/static-target" >/dev/null
printf '%s\n' "$previous_app" | sudo -n tee "$backup_dir/app-target" >/dev/null
printf '%s\n' "$previous_previous" | sudo -n tee "$backup_dir/previous-target" >/dev/null

atomic_link() {
  sudo -n ln -sfn "$1" "$2.next" &&
  sudo -n mv -Tf "$2.next" "$2"
}
rollback() {
  local code="${1:-1}"
  local restore_code=0
  trap - ERR HUP INT TERM
  set +e
  echo 'Deployment failed; restoring the previous application.' >&2
  sudo -n cp -a "$backup_dir/compose.yml" "$service_dir/compose.yml" || restore_code=1
  atomic_link "$previous_static" "$site_root/current" || restore_code=1
  if [[ -n "$previous_app" ]]; then
    atomic_link "$previous_app" "$service_dir/app-current" || restore_code=1
  else
    sudo -n rm -f "$service_dir/app-current" || restore_code=1
  fi
  if [[ -n "$previous_previous" ]]; then
    atomic_link "$previous_previous" "$site_root/previous" || restore_code=1
  else
    sudo -n rm -f "$site_root/previous" || restore_code=1
  fi
  docker compose -f "$service_dir/compose.yml" up -d --force-recreate --wait --wait-timeout 60 "${services[@]}" || restore_code=1
  printf 'ROLLBACK_EXIT=%s\n' "$restore_code" >&2
  exit "$code"
}
trap 'rollback $?' ERR
trap 'rollback 129' HUP
trap 'rollback 130' INT
trap 'rollback 143' TERM

atomic_link "app-releases/$release_name" "$service_dir/app-current"
atomic_link "$previous_static" "$site_root/previous"
atomic_link "releases/$release_name" "$site_root/current"
sudo -n install -m 644 "$app_dir/deploy/compose.server.yml" "$service_dir/compose.yml"
docker compose -f "$service_dir/compose.yml" up -d --force-recreate --wait --wait-timeout 60 "${services[@]}"
docker inspect ripple-blog --format 'STATUS={{.State.Status}} HEALTH={{.State.Health.Status}}'
docker inspect ripple-public-music --format 'STATUS={{.State.Status}} HEALTH={{.State.Health.Status}}'
# The HTTPS admin entry follows DNS when the server's public address changes.
origin=https://editor.example.org
curl --fail --silent --show-error --retry 10 --retry-delay 2 --retry-all-errors --max-time 15 "$origin/login" -o /dev/null
for probe in '/write:303' '/api/music/status:401' '/api/posts:401' '/.local/music-session.json:404'; do
  path="${probe%:*}"
  expected="${probe##*:}"
  status="$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' "$origin$path")"
  [[ "$status" == "$expected" ]]
done
curl --fail --silent --show-error --retry 20 --retry-delay 2 --retry-all-errors --max-time 15 https://reader.example.org/ -o /dev/null
for probe in '/write:404' '/login:404' '/api/auth/session:404' '/api/music/status:401' '/api/member/session:401' '/api/member-invites:404' '/.local/music-session.json:404' '/api/posts:200'; do
  path="${probe%:*}"
  expected="${probe##*:}"
  status="$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' "https://reader.example.org$path")"
  [[ "$status" == "$expected" ]]
done
python3 - <<'PY'
import json
from urllib.error import HTTPError
from urllib.request import urlopen
for path in ('/api/music/status', '/api/member/session'):
    try:
        response = urlopen('https://reader.example.org' + path, timeout=15)
    except HTTPError as error:
        response = error
    with response:
        body = json.loads(response.read(4096))
        if response.status != 401 or body.get('error', {}).get('code') != 'MEMBER_LOGIN_REQUIRED':
            raise SystemExit('Public music authentication gate failed')
PY
status="$(curl --silent --show-error --max-time 15 --request PUT --header 'Origin: https://reader.example.org' --header 'Content-Type: application/json' --data '{}' --output /dev/null --write-out '%{http_code}' https://reader.example.org/api/posts)"
[[ "$status" == 404 ]]
[[ "$(sudo -n sha256sum /var/lib/ripple-auth/account.json | cut -d ' ' -f 1)" == "$account_sha" ]]
trap - ERR HUP INT TERM
printf 'DEPLOYED_RELEASE=%s PRIVATE_GATES=passed READER_GATES=passed ACCOUNT_FILE=unchanged\n' "$release_name"
