#!/usr/bin/env bash
# deploy/rename-once.sh <new host>. Moves the live setup from the game's old name, Barnstorm, to Toofan. Run once, right
# before the first deploy under the new name, then delete this file. Safe to run again if it stops halfway.
# The old link stays in state.json as an alias. The old SSH key file stays too, in case something else uses it.
set -euo pipefail
cd "$(dirname "$0")"
NEW=${1:?usage: deploy/rename-once.sh <new host>}
[[ $NEW =~ ^[a-z0-9.-]+$ ]] || { echo "Not a host name: $NEW"; exit 1; }
j() { node -p "JSON.parse(require('fs').readFileSync('state.json')).$1"; }
IP=$(j ip) OLDKEY=$HOME/.ssh/barnstorm_ed25519 KEY=$HOME/.ssh/toofan_ed25519
[ "$(dig +short A "$NEW")" = "$IP" ] || { echo "$NEW does not point at the game server yet"; exit 1; }
[ -f "$KEY" ] || cp -p "$OLDKEY" "$KEY"
[ -f "$KEY.pub" ] || [ ! -f "$OLDKEY.pub" ] || cp -p "$OLDKEY.pub" "$KEY.pub"

ssh -i "$KEY" -o ConnectTimeout=8 ubuntu@"$IP" 'bash -s' <<'R'
set -euo pipefail
unit=/etc/systemd/system/barnstorm.service sites=/etc/caddy/sites
others=$(sudo grep -rIl barnstorm /etc/systemd/system /etc/caddy /etc/cron* /var/spool/cron 2>/dev/null | grep -vxE "$unit|$sites/barnstorm.caddy" || true)
[ -z "$others" ] || { printf 'Something else still uses the old name, so nothing was changed:\n%s\n' "$others"; exit 1; }
if [ -f "$unit" ]; then
  sed 's/barnstorm/toofan/g; s/Barnstorm/Toofan/g' "$unit" | sudo tee /etc/systemd/system/toofan.service >/dev/null
  sudo systemctl disable -q --now barnstorm
  [ ! -d /opt/barnstorm ] || sudo mv -T /opt/barnstorm /opt/toofan
  sudo systemctl daemon-reload
  sudo systemctl enable -q --now toofan
  sudo rm "$unit"
  sudo systemctl daemon-reload
fi
[ ! -f "$sites/barnstorm.caddy" ] || sudo mv "$sites/barnstorm.caddy" "$sites/toofan.caddy"
sleep 2; curl -fsS http://127.0.0.1:8080/healthz
R

# provision.sh looks for this tag before it creates a server.
VOLUME=$(aws --region "$(j region)" ec2 describe-instances --instance-ids "$(j instance)" --query 'Reservations[0].Instances[0].BlockDeviceMappings[0].Ebs.VolumeId' --output text)
aws --region "$(j region)" ec2 create-tags --resources "$(j instance)" "$(j eip)" "$VOLUME" --tags Key=Name,Value=toofan

NEW=$NEW node -e "
const fs = require('fs'), s = JSON.parse(fs.readFileSync('state.json'));
if (s.host !== process.env.NEW) {
  s.aliases = [...new Set([...(s.aliases ?? []), s.host])].filter(h => h !== process.env.NEW);
  s.host = process.env.NEW;
  fs.writeFileSync('state.json', JSON.stringify(s) + '\n');
}"
echo; echo "Renamed. Now run deploy/deploy.sh"
