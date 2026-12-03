#!/usr/bin/env bash
# Prepare the Modelica libraries shared by the source and browser builds.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
library="$root/.deps/rumoca-modelica"
revision=$(cat "$root/compiler/modelica-revision")
if [[ ! -d "$library/.git" ]]; then
  git init -q "$library"
  git -C "$library" remote add origin https://github.com/CogniPilot/rumoca.git
fi
cd "$library"
if ! git cat-file -e "$revision^{commit}" 2>/dev/null; then
  git fetch -q --depth 1 --filter=blob:none origin "$revision"
fi
if [[ $(git rev-parse HEAD 2>/dev/null || true) != "$revision" ]]; then
  git sparse-checkout set modelica
  git checkout -q --detach "$revision"
fi
# Keep Ocean Web's local numerical and scene behavior on the pinned library.
python3 "$root/scripts/patch-rumoca.py" "$library" "$revision" \
  "$root/compiler/modelica-column-cholesky.patch" \
  "$root/compiler/modelica-sailing-line.patch" \
  "$root/compiler/modelica-swimmer-breaking.patch" \
  "$root/patches/marine-wreck-sensor-mounts.patch" \
  "$root/patches/marine-sonar-patch-width.patch" \
  "$root/patches/marine-wake-row-updates.patch" \
  "$root/patches/marine-shroud-row-bounds.patch"
