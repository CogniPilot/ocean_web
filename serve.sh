#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -z ${SERVE_DIR:-} && -f build/pages/flight/manifest.json ]]; then
  SERVE_DIR=build/pages
fi
args=(scripts/serve-viewer.mjs "${SERVE_DIR:-viewer}" "${PORT:-8074}")
if command -v node >/dev/null; then exec node "${args[@]}"; fi
exec nix shell nixpkgs#nodejs -c node "${args[@]}"
