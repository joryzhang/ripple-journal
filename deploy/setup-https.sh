#!/usr/bin/env bash
set -euo pipefail
cd /srv/ripple/upload
sudo -n install -d -m 755 /var/lib/ripple-acme /var/lib/ripple-certbot /opt/ripple-blog
sudo -n install -m 644 acme-nginx.conf /opt/ripple-blog/acme-nginx.conf
if ! docker inspect ripple-acme >/dev/null 2>&1; then
  docker run -d --name ripple-acme --restart unless-stopped --network dokploy-network \
    -v /var/lib/ripple-acme:/var/www/acme:ro \
    -v /opt/ripple-blog/acme-nginx.conf:/etc/nginx/conf.d/default.conf:ro \
    --label 'traefik.enable=true' \
    --label 'traefik.http.routers.ripple-acme.rule=Host(`192.0.2.80`) && PathPrefix(`/.well-known/acme-challenge/`)' \
    --label 'traefik.http.routers.ripple-acme.entrypoints=web' \
    --label 'traefik.http.routers.ripple-acme.priority=100000' \
    --label 'traefik.http.services.ripple-acme.loadbalancer.server.port=80' \
    nginx:stable-alpine@sha256:ed84151ed2d47ef93c0939eb9b9754c6990db6092cd2081e11988a47a83d47ea
fi
# Permit the explicit ACME router while retaining the existing resolver settings.
if ! sudo -n grep -q 'allowACMEByPass: true' /etc/dokploy/traefik/traefik.yml; then
  sudo -n cp -a /etc/dokploy/traefik/traefik.yml /etc/dokploy/traefik/traefik.yml.before-ripple-https
  sudo -n python3 - <<'PY'
from pathlib import Path
p=Path('/etc/dokploy/traefik/traefik.yml')
s=p.read_text()
needle='  web:\n    address: :80\n'
assert s.count(needle)==1
p.write_text(s.replace(needle, needle+'    allowACMEByPass: true\n'))
PY
  docker restart dokploy-traefik
fi
sudo -n install -d -m 755 /var/lib/ripple-acme/.well-known/acme-challenge
printf 'ripple-acme-validation' | sudo -n tee /var/lib/ripple-acme/.well-known/acme-challenge/ripple-check >/dev/null
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-delay 1 http://192.0.2.80/.well-known/acme-challenge/ripple-check
docker run --rm \
  -v /var/lib/ripple-certbot:/etc/letsencrypt \
  -v /var/lib/ripple-acme:/var/www/acme \
  certbot/certbot@sha256:f70ad0adbb7e117f0fe42a63c553f28ea451edabc0148757b6efcd9735acaa20 \
  certonly --non-interactive --agree-tos --register-unsafely-without-email \
  --preferred-profile shortlived --webroot --webroot-path /var/www/acme \
  --ip-address 192.0.2.80 --cert-name ripple-ip
sudo -n install -m 755 renew-certificate.sh /opt/ripple-blog/renew-certificate.sh
sudo -n /opt/ripple-blog/renew-certificate.sh
sudo -n tee /etc/systemd/system/ripple-certificate.service >/dev/null <<'UNIT'
[Unit]
Description=Renew Ripple IP TLS certificate
After=docker.service network-online.target
[Service]
Type=oneshot
ExecStart=/opt/ripple-blog/renew-certificate.sh
UNIT
sudo -n tee /etc/systemd/system/ripple-certificate.timer >/dev/null <<'UNIT'
[Unit]
Description=Check Ripple certificate twice daily
[Timer]
OnCalendar=*-*-* 00,12:00:00
RandomizedDelaySec=0
AccuracySec=1s
Persistent=true
[Install]
WantedBy=timers.target
UNIT
sudo -n systemctl daemon-reload
sudo -n systemctl enable --now ripple-certificate.timer
