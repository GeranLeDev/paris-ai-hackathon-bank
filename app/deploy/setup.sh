#!/bin/bash
# One-time server preparation (Debian/Ubuntu, run as root on the server).
# Usage: setup.sh <public-host-name>     e.g. setup.sh 203-0-113-7.sslip.io
set -euo pipefail
DOMAIN="${1:?public host name}"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg rsync debian-keyring debian-archive-keyring apt-transport-https
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi
id bank >/dev/null 2>&1 || useradd --system --home /opt/bank --shell /usr/sbin/nologin bank
mkdir -p /opt/bank/app /opt/bank/secrets /opt/bank/data /var/log/caddy
chown -R bank:bank /opt/bank && chmod 700 /opt/bank/secrets /opt/bank/data
chown caddy:caddy /var/log/caddy
# An sslip.io name is served in both spellings (203-0-113-7.sslip.io and 203.0.113.7.sslip.io).
ALT=$(echo "$DOMAIN" | sed -E 's/^([0-9]+)-([0-9]+)-([0-9]+)-([0-9]+)\.sslip\.io$/\1.\2.\3.\4.sslip.io/')
HOSTS="$DOMAIN"; [ "$ALT" != "$DOMAIN" ] && HOSTS="$DOMAIN, $ALT"
sed "s/__DOMAIN__/$HOSTS/" /opt/bank/app/deploy/Caddyfile.template > /etc/caddy/Caddyfile
cp /opt/bank/app/deploy/bank.service /etc/systemd/system/bank.service
sed -i "/Environment=DATA_DIR/a Environment=PUBLIC_ORIGIN=https://$DOMAIN" /etc/systemd/system/bank.service
systemctl daemon-reload
systemctl enable bank caddy
systemctl restart caddy
echo "setup done for $DOMAIN"
