#!/usr/bin/env bash
# Apply the marine model patches used by the source and browser builds.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root/.deps/marine-models"
apply_patch() {
  if ! git apply --reverse --check "$1" 2>/dev/null; then
    git apply "$1" || git apply --reverse --check "$1"
  fi
}
# The scene and primitive backport builds on the existing geometry backport.
primitives="$root/compiler/modelica-collision-primitives.patch"
if ! git apply --reverse --check "$primitives" 2>/dev/null; then
  apply_patch "$root/compiler/modelica-collision-geometry.patch"
  apply_patch "$primitives"
fi
# Backport modelica_models PR #44 (6f9a0f3) until the next library pin.
for patch in \
  "$root/compiler/modelica-column-cholesky.patch" \
  "$root/compiler/modelica-swimmer-breaking.patch" \
  "$root/patches/marine-forestay-crossing.patch" \
  "$root/patches/marine-wreck-sensor-mounts.patch" \
  "$root/patches/marine-sonar-patch-width.patch" \
  "$root/patches/marine-wake-row-updates.patch" \
  "$root/patches/marine-shroud-row-bounds.patch"; do
  apply_patch "$patch"
done
