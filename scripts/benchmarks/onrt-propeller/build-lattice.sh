#!/usr/bin/env bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
source_dir="$root/scripts/benchmarks/onrt-propeller"
dest="${1:?Pass build directory}"
mkdir -p "$dest"
dest=$(realpath "$dest")
"${RUMOCA:-$root/.deps/rumoca-upstream/target/debug/rumoca}" compile "$source_dir/PropellerFlow.mo" -m PropellerFlow --source-root "$root/.deps/rumoca-modelica/modelica" --source-root "$root/.deps/msl" --target fmi3 -o "$dest"
node "$source_dir/flow-refs.mjs" "$dest"
headers="$root/.deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers"
"${CC:-gcc}" -O3 -flto -fopenmp -I"$headers" -I"$dest" -I"$dest/PropellerFlow/sources" "$source_dir/lattice.c" "$dest"/PropellerFlow/sources/*.c -lm -o "$dest/lattice"
