#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

archive=${1:-build/ocean-web-portable.tar.gz}
site=${2:-}
mkdir -p "$(dirname "$archive")"
archive="$(cd "$(dirname "$archive")" && pwd)/$(basename "$archive")"
if [[ -z "$site" ]]; then
  site=$(mktemp -d)
  trap 'rm -rf "$site"' EXIT
  env -u OCEAN_LOBBY_ENDPOINT -u OCEAN_TURN_ENDPOINT -u OCEAN_ELECTRODE_URL scripts/package-pages.sh "$site" --world
fi
test -f "$site/index.html"
test -f "$site/network-config.json"
test -f "$site/fmi3/Hobie16.fmu"
test -f "$site/world/manifest.json"
if grep -Eq '<meta name="ocean-(lobby|turn)-endpoint" content="[^"]+' "$site/index.html"; then
  echo 'Package the static build before injecting legacy service addresses.' >&2
  exit 1
fi
cp MULTIPLAYER.md PORTABLE.md "$site/"
cp scripts/serve-viewer.mjs "$site/serve.mjs"
mkdir -p "$site/relay"
cp services/{fleet-lobby,turn-credentials,relay-http}.mjs services/home-relay/{Caddyfile,tracker.mjs,turnserver.conf.example} "$site/relay/"
tar -czf "$archive" -C "$site" .
echo "$archive"
