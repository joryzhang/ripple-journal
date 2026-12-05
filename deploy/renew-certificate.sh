#!/usr/bin/env bash
set -euo pipefail
docker run --rm \
  -v /var/lib/ripple-certbot:/etc/letsencrypt \
  -v /var/lib/ripple-acme:/var/www/acme \
  certbot/certbot@sha256:f70ad0adbb7e117f0fe42a63c553f28ea451edabc0148757b6efcd9735acaa20 \
  renew --non-interactive --no-random-sleep-on-renew
source_dir=/var/lib/ripple-certbot/live/ripple-ip
target_dir=/etc/dokploy/traefik/dynamic/ripple-certificates
install -d -m 700 "$target_dir"
install -m 644 "$source_dir/fullchain.pem" "$target_dir/fullchain.pem"
install -m 600 "$source_dir/privkey.pem" "$target_dir/privkey.pem"
serial="$(openssl x509 -in "$source_dir/fullchain.pem" -noout -serial | cut -d= -f2)"
[[ "$serial" =~ ^[a-fA-F0-9]+$ ]]
install -m 644 "$source_dir/fullchain.pem" "$target_dir/fullchain-$serial.pem"
install -m 600 "$source_dir/privkey.pem" "$target_dir/privkey-$serial.pem"
# Rewriting this dynamic configuration makes Traefik load the updated certificate.
cat > /etc/dokploy/traefik/dynamic/ripple-tls.yml.next <<YAML
tls:
  certificates:
    - certFile: /etc/dokploy/traefik/dynamic/ripple-certificates/fullchain-$serial.pem
      keyFile: /etc/dokploy/traefik/dynamic/ripple-certificates/privkey-$serial.pem
  stores:
    default:
      defaultCertificate:
        certFile: /etc/dokploy/traefik/dynamic/ripple-certificates/fullchain-$serial.pem
        keyFile: /etc/dokploy/traefik/dynamic/ripple-certificates/privkey-$serial.pem
YAML
mv -f /etc/dokploy/traefik/dynamic/ripple-tls.yml.next /etc/dokploy/traefik/dynamic/ripple-tls.yml
openssl x509 -in "$target_dir/fullchain.pem" -noout -dates -checkend 86400
