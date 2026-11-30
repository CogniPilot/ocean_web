#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
library=${1:-.deps/marine-models}
destination=${2:-build/sail-source}
mkdir -p "$destination"
staging=$(mktemp "$destination/SailMembrane.XXXXXX")
trap 'rm -f "$staging"' EXIT
git -C "$library" show HEAD:Marine/Sailing/PanelSailMembrane.mo > "$staging"
patch -s "$staging" < compiler/modelica-sail-lattice.patch
mv "$staging" "$destination/SailMembrane.mo"
