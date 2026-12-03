#!/usr/bin/env bash
# Rebuild the static runtime from a complete build.sh source FMU export.
set -euo pipefail
cd "$(dirname "$0")/.."
stage=$(mktemp -d build/browser-release.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
node scripts/browser-fmi3.mjs build/fmi3/Rdd2Telemetry/Rdd2Telemetry "$stage"
node scripts/browser-fmi3.mjs build/fmi3/MicroduckCocktail/MicroduckCocktail "$stage"
node scripts/browser-fmi3.mjs build/fmi3/HobieTelltales/HobieTelltales "$stage"
for model in CompassTelemetry FishHabitat; do
  node scripts/browser-fmi3.mjs "build/fmi3/$model/$model" "$stage"
done
for class in OnrtWake OnrTumblehome CruiserImagingSonar Sailboat Hobie16 HobieFleetPilot HobieCoursePrediction Rdd2Survey AirflowProbe CurrentProbe HerringGull FishSchool FeedingGround HullWildlife SwimmerWake SurfaceSpray WhaleSpray MantaRay ScubaDiver HarborTraffic MantaRayOpenWater ScubaDiverOpenWater HarborTrafficOpenWater HullWake WakeSpectrum BowWavePatch MarineWind Regatta Wreck.Plant Wreck.Navigation Wreck.SurveySLAM; do
  model=${class//./_}
  output=build/fmi3/$class
  node scripts/browser-fmi3.mjs "$output/$model" "$stage"
  cp "$output/$model.fmu" "$stage/"
done
cp "$stage"/* viewer/fmi3/
scripts/package-pages.sh build/pages --world
