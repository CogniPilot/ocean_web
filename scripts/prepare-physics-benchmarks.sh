#!/usr/bin/env bash
set -euo pipefail
source_root=$1
output=$2
shift 2
mkdir -p "$output"
for scenario in "$@"; do
  case $scenario in
    world) model=OceanWorld ;;
    sloop) model=OceanSloop ;;
    flight) model=OceanFlight ;;
    submarine) model=OceanSubmarine ;;
    motorboat) model=OceanMotorboat ;;
    whaler) model=BostonWhaler190 ;;
    habitat) model=OceanHabitat ;;
    microduck-*)
      if [[ ! -f $output/microduck/rollers/manifest.json ]]; then
        cp "$source_root/viewer/microduck-direct.mjs" "$output/"
        if [[ -f $source_root/viewer/fmi3/co-simulation.mjs ]]; then
          mkdir -p "$output/fmi3"
          cp "$source_root/viewer/fmi3/co-simulation.mjs" "$output/fmi3/"
        fi
        node scripts/prepare-microduck.mjs "$output/microduck" "$source_root/viewer/fmi3"
      fi
      continue ;;
    *)
      if [[ ! -f $output/fmi3/instance.mjs ]]; then
        mkdir -p "$output/fmi3"
        cp -R "$source_root/viewer/fmi3/." "$output/fmi3/"
      fi
      continue ;;
  esac
  node scripts/prepare-world-runtime.mjs "$output/$scenario" "$source_root/viewer/fmi3/$model.fmu" "$model"
done
