#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

compiler=${RUMOCA:-.deps/rumoca-upstream/target/debug/rumoca}
microduck_site=${MICRODUCK_WEB:-.deps/microduck_web}/site
microduck_msl=${MICRODUCK_MSL:-.deps/msl}
lie_groups=${MICRODUCK_LIE_GROUPS:-.deps/marine-models/LieGroups}
collision=${MICRODUCK_COLLISION:-.deps/marine-models/Collision}
output=build/microduck-direct
kind=${1:-all}
[[ $kind == all || $kind == island || $kind == rollers ]] || {
  echo "Usage: bash scripts/build-microduck-direct.sh [island|rollers|all]" >&2
  exit 2
}
if [[ -z ${MICRODUCK_COLLISION:-} ]]; then
  bash scripts/prepare-wreck-sensor-mounts.sh
fi
for directory in island rollers; do
  [[ $kind == all || $kind == "$directory" ]] || continue
  destination=$output/browser/$directory
  source=$output/$directory/source/MicroduckWholeSystem.mo
  mkdir -p "$destination" "$(dirname "$source")"
  rm -f "$destination/reference.sha256"
  assembler_flags=()
  if [[ $directory == rollers ]]; then assembler_flags+=(--rollers); fi
  python3 scripts/assemble-microduck-island.py "$microduck_site" "$source" "${assembler_flags[@]}"
  "$compiler" compile "$source" --model MicroduckWholeSystem --target fmi3 \
    --source-root "$microduck_msl" --source-root "$lie_groups" --source-root "$collision" -o "$output/$directory"
  python3 scripts/browser-fmi3.py "$output/$directory/MicroduckWholeSystem" "$destination" --microduck
  sha256sum "viewer/fmi3/Microduck${directory^}.fmu" | cut -d ' ' -f 1 > "$destination/reference.sha256"
done
