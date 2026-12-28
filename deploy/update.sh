#!/usr/bin/env bash
# Runs on the game server every few minutes (toofan-update.timer): installs the newest checked build of main, and goes back if it is unhealthy.
# It only reads public releases, so the server needs no credentials and nothing outside needs access to the server.
set -euo pipefail
RELEASES=${RELEASES:-https://github.com/rushil-arun/toofan/releases}
APP=${APP:-/opt/toofan} HEALTH=${HEALTH:-http://127.0.0.1:8080/healthz} PATIENCE=${PATIENCE:-1800}
NEW=$APP.new OLD=$APP.old BAD=$APP.bad SOLDIER=dist/client/assets/model/soldier.glb
say() { echo "update: $*"; }
get() { curl -fsSL --retry 3 --max-time 300 "$@"; }
field() { node -p "const v = JSON.parse(require('fs').readFileSync(0))['$1']; if (v === undefined) throw 'no $1'; v"; }
number() { [[ "$1" =~ ^[0-9]+$ ]] || { say "not a build number: $1"; exit 1; }; }
healthy() { for _ in $(seq 20); do get "$HEALTH" 2>/dev/null | grep -q '"ok":true' && return 0; sleep 1; done; return 1; }

exec 9>"${LOCK:-/tmp/toofan-update.lock}"
flock -n 9 || exit 0
info=$(get "$RELEASES/latest/download/build.json")
build=$(field build <<<"$info") sum=$(field sha256 <<<"$info")
number "$build"
have=$(cat "$APP/BUILD" 2>/dev/null || echo 0)
number "$have"
# Builds count commits on main, so a late release can never replace a newer one.
[ "$build" -gt "$have" ] || exit 0
[ "$build" != "$(cat "$BAD" 2>/dev/null || true)" ] || exit 0

say "build $have -> $build"
sudo rm -rf "$NEW"
sudo install -d -o "$(id -un)" "$NEW"
get -o "$NEW/toofan.tgz" "$RELEASES/download/build-$build/toofan.tgz"
echo "$sum  $NEW/toofan.tgz" | sha256sum -c --quiet
tar -xzf "$NEW/toofan.tgz" -C "$NEW"
rm "$NEW/toofan.tgz"
cp "$APP/$SOLDIER" "$NEW/$SOLDIER" # licensed, so it is not in the public build
(cd "$NEW" && npm ci --omit=dev --no-audit --no-fund --silent)
echo "$build" >"$NEW/BUILD"

# A restart ends running matches, so wait for a quiet moment, but not forever.
end=$((SECONDS + PATIENCE))
while [ "$(get "$HEALTH" | field players || echo 0)" != 0 ] && [ $SECONDS -lt $end ]; do sleep 10; done

sudo rm -rf "$OLD"
sudo mv "$APP" "$OLD"
sudo mv "$NEW" "$APP"
sudo systemctl restart toofan
if healthy; then
  say "build $build is live"
else
  say "build $build is unhealthy, going back to $have"
  echo "$build" | sudo tee "$BAD" >/dev/null
  sudo rm -rf "$NEW"
  sudo mv "$APP" "$NEW"
  sudo mv "$OLD" "$APP"
  sudo systemctl restart toofan
  healthy || say "build $have is unhealthy too"
  exit 1
fi
