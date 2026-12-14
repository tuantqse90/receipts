#!/usr/bin/env bash
# Puts Receipts on a VPS that already runs Docker and a shared Caddy. Run from the repo root:
#   deploy/deploy.sh
#   RECEIPTS_HOST=other RECEIPTS_DOMAIN=x.example.com deploy/deploy.sh
# 1. rsyncs the code to /opt/receipts/app (never .env, the database or node_modules).
# 2. First time only: writes the server's .env from the local one, with PUBLIC_URL=https://<domain>, mode 600.
#    Later runs add keys the local .env has and the server's does not; they never overwrite a value set on the server.
# 3. Builds the image and restarts the container (the database is a Docker volume and stays).
# 4. First time only: adds the site to the shared Caddyfile (backup, validate, restart; a failed validation changes nothing).
# 5. Checks the site and its market data.
# The domain needs an A record to the box before Caddy can get a certificate.
set -euo pipefail
host="${RECEIPTS_HOST:-edu-server}"
domain="${RECEIPTS_DOMAIN:-receipts.nerfdev.com}"
port="${RECEIPTS_PORT:-7714}"
dir=/opt/receipts
cd "$(dirname "$0")/.."
ssh_() { ssh -o BatchMode=yes -o ConnectTimeout=15 "$host" "$@"; }

echo "== code to $host:$dir"
ssh_ "mkdir -p $dir/app"
rsync -az --delete --exclude .git --exclude node_modules --exclude /data --exclude /public/privy --exclude /docs/demo \
  --exclude .env --exclude '.env.*' --include .env.example --exclude .DS_Store ./ "$host:$dir/app/"

echo "== server .env"
[ -f .env ] || { echo "no local .env (copy .env.example and fill it in)" >&2; exit 1; }
grep -E '^[A-Z0-9_]+=.+' .env | grep -vE '^(PUBLIC_URL|PORT|DB_PATH)=' | ssh_ "umask 077; cat > $dir/.env.new"
ssh_ bash -s <<EOS
set -euo pipefail
cd $dir
touch .env; chmod 600 .env
while IFS= read -r line; do
  k="\${line%%=*}"
  grep -q "^\$k=" .env || printf '%s\n' "\$line" >> .env
done < .env.new
rm -f .env.new
grep -q '^PUBLIC_URL=' .env || echo "PUBLIC_URL=https://$domain" >> .env
ln -sf $dir/.env $dir/app/.env
EOS

echo "== image and container"
ssh_ "cd $dir/app && RECEIPTS_PORT=$port docker compose -f deploy/compose.yml up -d --build --quiet-pull 2>&1 | tail -4"

echo "== caddy"
block=$(grep -v '^#' deploy/Caddyfile | sed "s/receipts.example.com/$domain/; s/127.0.0.1:7714/127.0.0.1:$port/")
ssh_ bash -s <<EOS
set -euo pipefail
f=/etc/caddy/Caddyfile
if grep -q '^$domain ' \$f; then echo 'site already in the Caddyfile'; exit 0; fi
cp \$f \$f.bak-receipts-\$(date +%Y%m%d%H%M%S)
cp \$f /tmp/Caddyfile.receipts
cat >> /tmp/Caddyfile.receipts <<'BLOCK'

# Receipts: $dir, one container on 127.0.0.1:$port
$block
BLOCK
caddy validate --config /tmp/Caddyfile.receipts --adapter caddyfile >/dev/null 2>&1
cp /tmp/Caddyfile.receipts \$f
systemctl restart caddy
echo 'site added, caddy restarted'
EOS

echo "== check"
code=000
for i in 1 2 3 4 5 6 7 8; do
  code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "https://$domain/v1/market/trending" || true)
  [ "$code" = 200 ] && break
  sleep 5
done
echo "https://$domain market data: $code"
[ "$code" = 200 ]
