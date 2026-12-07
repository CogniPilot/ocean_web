use crate::{Scratch, copy, node, package, run};
use std::fs;
use std::io;
use std::path::Path;

pub(crate) const STANDALONE: &[&str] = &[
    "Rdd2Telemetry",
    "Rdd2TaxiRope",
    "Rdd2ArduPilot",
    "PatrolNavigation",
    "MicroduckCocktail",
    "MicroduckPerception",
    "MicroduckSingalong",
    "HobieTelltales",
    "CompassTelemetry",
    "FishHabitat",
];
pub(crate) const MODELS: &[&str] = &[
    "OnrtWake",
    "OnrTumblehome",
    "CruiserImagingSonar",
    "Sailboat",
    "Hobie16",
    "HobieFleetPilot",
    "HobieFleetPilotRace",
    "HobieCoursePrediction",
    "HobieRacePlanner",
    "Rdd2Survey",
    "AirflowProbe",
    "CurrentProbe",
    "HerringGull",
    "FishSchool",
    "FeedingGround",
    "HullWildlife",
    "SwimmerWake",
    "SurfaceSpray",
    "WhaleSpray",
    "MantaRay",
    "ScubaDiver",
    "HarborTraffic",
    "MantaRayOpenWater",
    "ScubaDiverOpenWater",
    "HarborTrafficOpenWater",
    "HullWake",
    "WakeSpectrum",
    "BowWavePatch",
    "MarineWind",
    "Regatta",
    "RegattaRace",
    "Wreck.Plant",
    "Wreck.Navigation",
    "Wreck.SurveySLAM",
];

pub fn rebuild() -> io::Result<()> {
    let classes: Vec<&str> = STANDALONE.iter().chain(MODELS).copied().collect();
    publish(&classes)?;
    package::pages("build/pages".as_ref(), true, false)
}

/// Build the browser runtime of each compiled class in build/fmi3 and copy it, with its FMU, into viewer/fmi3.
pub fn publish(classes: &[&str]) -> io::Result<()> {
    let stage = Scratch::new("browser-release")?;
    for class in classes {
        let model = class.replace('.', "_");
        let source = Path::new("build/fmi3").join(class);
        run(node("scripts/browser-fmi3.mjs")
            .arg(source.join(&model))
            .arg(&stage.0))?;
        if !STANDALONE.contains(class) {
            let archive = format!("{model}.fmu");
            copy(&source.join(&archive), &stage.0.join(&archive))?;
        }
    }
    for item in fs::read_dir(&stage.0)? {
        let item = item?;
        copy(
            &item.path(),
            &Path::new("viewer/fmi3").join(item.file_name()),
        )?;
    }
    Ok(())
}
