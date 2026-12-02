#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compiler=${RUMOCA:-.deps/rumoca-upstream/target/debug/rumoca}
bash scripts/prepare-modelica-library.sh
# The articulated contact meshes are generated from the render assets.
if [[ ! -f Wreck/WhaleSurface.mo || ! -f Wreck/SharkSurface.mo || viewer/assets/whale.glb -nt Wreck/WhaleSurface.mo || viewer/assets/shark.glb -nt Wreck/SharkSurface.mo || tools/build-swimmer-hulls.mjs -nt Wreck/WhaleSurface.mo ]]; then
  node tools/build-swimmer-hulls.mjs --modelica-only
fi
lib=build/rumoca-world-libs
mkdir -p "$lib"
for package in "$PWD"/.deps/rumoca-modelica/modelica/*/package.mo "$PWD"/.deps/msl/*/package.mo "$PWD"/Wreck/package.mo; do
  directory=${package%/package.mo}
  ln -sfn "$directory" "$lib/${directory##*/}"
done
ln -sfn "$PWD/.deps/msl/Complex.mo" "$lib/Complex.mo"
case ${1:-OceanWorld} in
  OceanWorld) modelName=OceanWorld; defaultOut=build/ocean-world ;;
  OceanSailing) modelName=OceanSailing; defaultOut=build/ocean-sailing ;;
  OceanSloop) modelName=OceanSloop; defaultOut=build/ocean-sloop ;;
  OceanSubmarine) modelName=OceanSubmarine; defaultOut=build/ocean-submarine ;;
  OceanFlight) modelName=OceanFlight; defaultOut=build/ocean-flight ;;
  BostonWhaler190) modelName=BostonWhaler190; defaultOut=build/ocean-whaler ;;
  OceanMotorboat) modelName=OceanMotorboat; defaultOut=build/ocean-motorboat ;;
  OceanHabitat) modelName=OceanHabitat; defaultOut=build/ocean-habitat ;;
  *) echo "Expected OceanWorld, OceanSailing, OceanSloop, OceanSubmarine, OceanFlight, OceanMotorboat, BostonWhaler190 or OceanHabitat" >&2; exit 2 ;;
esac
roots=(--source-root "$lib" --source-root models/OceanRace.mo)
case $modelName in
  OceanSloop) roots+=(--source-root models/OceanSailing.mo) ;;
  OceanSubmarine|OceanFlight|OceanHabitat) roots+=(--source-root models/OceanMission.mo) ;;
  BostonWhaler190) roots+=(--source-root models/OceanMission.mo --source-root models/CruiserAnchor.mo --source-root models/SurfaceHullWake.mo) ;;
  OceanMotorboat) roots+=(--source-root models/OceanMission.mo --source-root viewer/board/BreakwaterEncounter.mo --source-root models/CruiserAnchor.mo --source-root models/TwinSterndrive.mo --source-root models/SurfaceHullWake.mo) ;;
esac
case $modelName in
  OceanWorld|OceanSailing|OceanSloop|OceanMotorboat)
    bash scripts/prepare-sail-membrane.sh
    roots+=(--source-root build/sail-source/SailMembrane.mo --source-root viewer/board/SailVortexLattice.mo --source-root viewer/board/SailUnsteadyVortexLattice.mo)
    ;;
esac
for model in MantaContact SwimmerCollision WildlifeContact Shore SailingTactics Sailboat SailRigContact MarineWind WakeSpectrum BowWavePatch RegattaBase Regatta SharedRegatta Rdd2Survey; do
  roots+=(--source-root "viewer/board/$model.mo")
done
# The coupled FMI kernel holds event snapshots and sensor tensor temporaries
# on the guest stack. The default WASI stack traps during initialization.
export CARGO_PROFILE_RELEASE_OPT_LEVEL="${CARGO_PROFILE_RELEASE_OPT_LEVEL:-3}"
export CARGO_ENCODED_RUSTFLAGS="${CARGO_ENCODED_RUSTFLAGS:--Dwarnings}"$'\x1f'"-Clink-arg=-zstack-size=8388608"
target=${OCEAN_WORLD_TARGET:-fmi-ls-wasm}
if [[ -z ${OCEAN_WORLD_TARGET:-} && $modelName =~ ^Ocean(World|Sailing|Sloop)$ ]]; then
  # Reuse the standard component layout with the qualified sailing solver.
  target=$(mktemp -d "$PWD/build/sailing-component-target.XXXXXX")
  trap 'rm -r -- "$target"' EXIT
  cp -R .deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/. "$target/"
  cat compiler/sailing-solver.toml >> "$target/target.toml"
fi
if [[ $target == fmi3 ]]; then defaultOut+=-numeric; fi
"$compiler" compile "models/$modelName.mo" -m "$modelName" "${roots[@]}" --target "$target" -o "${OCEAN_WORLD_OUT:-$defaultOut}"
