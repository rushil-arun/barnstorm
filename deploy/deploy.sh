#!/usr/bin/env bash
# Checks and builds the last commit (never half-edited files), uploads, restarts. First run also installs Node and Caddy (automatic HTTPS).
set -euo pipefail
cd "$(dirname "$0")/.."
j() { node -p "JSON.parse(require('fs').readFileSync('deploy/state.json')).$1"; }
IP=$(j ip) HOST=$(j host) S="ssh -i $HOME/.ssh/barnstorm_ed25519 -o StrictHostKeyChecking=accept-new -o ConnectTimeout=8"
repo=$PWD
soldier=public/assets/model/soldier.glb # licensed, so not in git; the game needs it at runtime
[ -f "$soldier" ] || { echo "Missing $soldier: run npm run assets"; exit 1; }
tree=$(mktemp -d)
trap 'rm -rf "$tree"' EXIT
git archive HEAD | tar -x -C "$tree"
git ls-tree -r -z --name-only HEAD > "$tree/.staged-files" # the repo guard reads this where there is no git
ln -s "$repo/node_modules" "$tree/node_modules"
cd "$tree"
npm run --silent check
cp "$repo/$soldier" "$soldier"
npm run --silent build
for i in $(seq 30); do $S ubuntu@"$IP" true 2>/dev/null && break; [ "$i" = 30 ] && { echo "SSH unreachable (did your home IP change?)"; exit 1; }; sleep 5; done
$S ubuntu@"$IP" 'cloud-init status --wait >/dev/null || true; sudo mkdir -p /opt/barnstorm && sudo chown ubuntu /opt/barnstorm; command -v rsync >/dev/null || (sudo apt-get update -q && sudo apt-get install -yq rsync)'
rsync -az --delete --exclude node_modules -e "$S" dist package.json package-lock.json ubuntu@"$IP":/opt/barnstorm/
$S ubuntu@"$IP" "HOST=$HOST IP=$IP bash -s" <<'R'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v node >/dev/null; then curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - >/dev/null; sudo apt-get install -yq nodejs >/dev/null; fi
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -q >/dev/null; sudo apt-get install -yq caddy >/dev/null
fi
cd /opt/barnstorm && npm ci --omit=dev --no-audit --no-fund --silent
sudo tee /etc/systemd/system/barnstorm.service >/dev/null <<U
[Unit]
Description=Barnstorm game server
After=network-online.target
[Service]
User=ubuntu
WorkingDirectory=/opt/barnstorm
Environment=NODE_ENV=production PORT=8080 HOST=127.0.0.1 RTC_PORT=7777 PUBLIC_IP=$IP
ExecStart=/usr/bin/node dist/server/main.js
Restart=always
RestartSec=1
Nice=-10
CPUWeight=1000
MemoryMax=1200M
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
U
# One file per site: this server also hosts another app, which a game deploy must not remove.
# stream_close_delay: reloading Caddy for that app must not cut off running matches.
sudo mkdir -p /etc/caddy/sites
printf '%s {\n\treverse_proxy 127.0.0.1:8080 {\n\t\tstream_close_delay 10m\n\t}\n}\n' "$HOST" | sudo tee /etc/caddy/sites/barnstorm.caddy >/dev/null
echo 'import sites/*.caddy' | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl daemon-reload && sudo systemctl enable -q barnstorm caddy && sudo systemctl restart barnstorm && sudo systemctl reload-or-restart caddy
sleep 2; curl -fsS http://127.0.0.1:8080/healthz
R
echo; echo "Live at https://$HOST"
