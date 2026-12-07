use crate::{Scratch, browser, node, package, run, sources};
use sha2::{Digest, Sha256};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::Command,
};
fn roots(cmd: &mut Command, paths: impl IntoIterator<Item = impl AsRef<Path>>) {
    for path in paths {
        cmd.arg("--source-root").arg(path.as_ref());
    }
}
fn board(model: &str) -> PathBuf {
    Path::new("viewer/board").join(format!("{model}.mo"))
}
fn sailing(cmd: &mut Command) {
    roots(
        cmd,
        [
            PathBuf::from("build/sail-source/SailMembrane.mo"),
            board("SailVortexLattice"),
            board("SailUnsteadyVortexLattice"),
            board("SailRigContact"),
        ],
    );
}
fn shared(cmd: &mut Command) {
    roots(
        cmd,
        [
            sources::MSL,
            ".deps/rumoca-modelica/modelica",
            "build/rum-libs",
        ],
    );
    roots(cmd, [library()]);
}
fn library() -> PathBuf {
    env::var_os("RUMOCA_LIBRARY")
        .map(PathBuf::from)
        .unwrap_or_else(|| ".deps/rumoca-library/modelica".into())
}
pub(crate) fn prepare_library() -> io::Result<()> {
    if env::var_os("RUMOCA_LIBRARY").is_none() {
        let lock: serde_json::Value = serde_json::from_str(include_str!("../../flake.lock"))?;
        let rev = lock["nodes"]["rumoca-library"]["locked"]["rev"]
            .as_str()
            .ok_or_else(|| io::Error::other("Missing Rumoca library pin in flake.lock"))?;
        sources::checkout(
            ".deps/rumoca-library",
            "https://github.com/CogniPilot/rumoca.git",
            rev,
            true,
        )?;
    }
    if !library().join("Rumoca/package.mo").is_file() {
        return Err(io::Error::other(format!(
            "Missing Rumoca package under {}",
            library().display()
        )));
    }
    Ok(())
}
fn prepare_libraries() -> io::Result<()> {
    sources::libraries()?;
    // The compiler discovers siblings such as Wreck.SpectralSea from a library
    // directory. Passing the package.mo file alone omits those separate classes.
    let root = Path::new("build/rum-libs");
    fs::create_dir_all(root)?;
    let link = root.join("Wreck");
    let source = Path::new("Wreck").canonicalize()?;
    #[cfg(unix)]
    let created = std::os::unix::fs::symlink(&source, &link);
    #[cfg(windows)]
    let created = std::os::windows::fs::symlink_dir(&source, &link);
    if let Err(error) = created
        && (error.kind() != io::ErrorKind::AlreadyExists || link.canonicalize()? != source)
    {
        return Err(error);
    }
    prepare_library()
}
fn prepare() -> io::Result<PathBuf> {
    prepare_libraries()?;
    sources::compiler()
}
pub fn fmi() -> io::Result<()> {
    let compiler = prepare()?;
    sources::sail()?;
    for script in [
        "scripts/bathymetry-grid.mjs",
        "scripts/wreck-solids.mjs",
        "scripts/bake-fish-collision.mjs",
        "scripts/piccard-solids.mjs",
    ] {
        run(&mut node(script))?;
    }
    run(node("tools/build-swimmer-hulls.mjs").arg("--modelica-only"))?;
    for &name in browser::STANDALONE
        .iter()
        .chain(browser::MODELS)
        .chain([&"Wreck.PiccardPositionHold"])
    {
        compile(&compiler, name)?;
    }
    Ok(())
}

/// Compile only the named browser models with the pinned compiler and patched libraries, and publish them
/// into viewer/fmi3 as rebuild-browser does (without rebuilding the site).
pub fn models(names: &[&str]) -> io::Result<()> {
    let compiler = prepare()?;
    sources::sail()?;
    for name in names {
        compile(&compiler, name)?;
    }
    browser::publish(names)
}

fn compile(compiler: &Path, name: &str) -> io::Result<()> {
    let source = match name {
        "Rdd2Telemetry"
        | "MicroduckCocktail"
        | "Rdd2TaxiRope"
        | "Rdd2ArduPilot"
        | "MicroduckPerception"
        | "MicroduckSingalong" => Path::new("models").join(format!("{name}.mo")),
        _ if name.starts_with("Wreck.") => "Wreck/package.mo".into(),
        _ => board(name),
    };
    let mut cmd = Command::new(compiler);
    cmd.arg("compile").arg(source).args(["-m", name]);
    shared(&mut cmd);
    // A variant is a short class of its base, compiled with the base's sources and dependencies.
    let base = match name {
        "HobieFleetPilotRace" => "HobieFleetPilot",
        "RegattaRace" => "Regatta",
        _ => name.trim_end_matches("OpenWater"),
    };
    if matches!(
        base,
        "AirflowProbe" | "HobieFleetPilot" | "Hobie16" | "Sailboat"
    ) {
        sailing(&mut cmd);
    }
    if base != name {
        roots(&mut cmd, [board(base)]);
    }
    let deps: &[&str] = match base {
        "Hobie16" => &["Shore", "Sailboat", "SailingTactics"],
        "PatrolNavigation" => &["Shore", "SailingTactics"],
        "HobieFleetPilot" => &[
            "Shore",
            "Sailboat",
            "Hobie16",
            "RegattaBase",
            "Regatta",
            "SailingTactics",
            "BowWavePatch",
        ],
        "ScubaDiver" => &["DiverTree", "DiverHydrodynamics"],
        "MantaRay" => &["MantaContact", "MantaTree"],
        "HullWildlife" => &["MantaContact", "SwimmerCollision", "WildlifeContact"],
        "HarborTraffic" => &[
            "MantaContact",
            "SwimmerCollision",
            "WildlifeContact",
            "WildlifeGuidance",
            "SwimmerSections",
            "GreatWhite",
            "Humpback",
            "Shore",
        ],
        "Regatta" => &["RegattaBase", "BowWavePatch", "Shore"],
        "OnrtWake" => &["WakeSpectrum"],
        "CruiserImagingSonar" | "Rdd2Survey" => &["Shore"],
        "Wreck.Plant" => &["MantaContact", "Shore"],
        "Sailboat" => &["Shore", "SailingTactics"],
        "AirflowProbe" => &["Sailboat", "Rdd2Survey", "Shore"],
        _ => &[],
    };
    roots(&mut cmd, deps.iter().map(|name| board(name)));
    run(cmd
        .args(["--target", "fmi3", "-o"])
        .arg(Path::new("build/fmi3").join(name)))
}

pub fn world(name: &str) -> io::Result<()> {
    let scene = match name {
        "OceanMotorboat" => "motorboat",
        _ => package::WORLD_MODELS
            .iter()
            .find(|(_, model)| *model == name)
            .map(|(scene, _)| *scene)
            .ok_or_else(|| io::Error::other(format!("Unknown world model {name}")))?,
    };
    let compiler = prepare()?;
    run(node("tools/build-swimmer-hulls.mjs").arg("--modelica-only"))?;
    let mut cmd = Command::new(compiler);
    cmd.arg("compile")
        .arg(format!("models/{name}.mo"))
        .args(["-m", name]);
    shared(&mut cmd);
    roots(&mut cmd, ["models/OceanRace.mo"]);
    if name == "OceanSloop" {
        roots(&mut cmd, ["models/OceanSailing.mo"]);
    }
    if !matches!(name, "OceanWorld" | "OceanSailing" | "OceanSloop") {
        roots(&mut cmd, ["models/OceanMission.mo"]);
    }
    if matches!(name, "BostonWhaler190" | "OceanMotorboat") {
        roots(
            &mut cmd,
            ["models/CruiserAnchor.mo", "models/SurfaceHullWake.mo"],
        );
    }
    if name == "OceanMotorboat" {
        roots(
            &mut cmd,
            [
                "viewer/board/BreakwaterEncounter.mo",
                "models/TwinSterndrive.mo",
            ],
        );
    }
    let sail = matches!(name, "OceanWorld" | "OceanSailing" | "OceanSloop");
    if sail || name == "OceanMotorboat" {
        sources::sail()?;
        sailing(&mut cmd);
    } else {
        roots(&mut cmd, [board("SailRigContact")]);
    }
    roots(
        &mut cmd,
        [
            "MantaContact",
            "SwimmerCollision",
            "WildlifeContact",
            "Shore",
            "SailingTactics",
            "Sailboat",
            "MarineWind",
            "WakeSpectrum",
            "BowWavePatch",
            "RegattaBase",
            "Regatta",
            "SharedRegatta",
            "Rdd2Survey",
        ]
        .map(board),
    );
    let scratch;
    let target = if let Some(p) = env::var_os("OCEAN_WORLD_TARGET").filter(|x| !x.is_empty()) {
        PathBuf::from(p)
    } else if sail {
        use std::io::Write;
        scratch = Scratch::new("sailing-component-target")?;
        package::copy_tree(
            Path::new(sources::COMPILER)
                .join("crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm")
                .as_path(),
            &scratch.0,
        )?;
        fs::OpenOptions::new()
            .append(true)
            .open(scratch.0.join("target.toml"))?
            .write_all(include_bytes!("../../compiler/sailing-solver.toml"))?;
        scratch.0.canonicalize()?
    } else {
        "fmi-ls-wasm".into()
    };
    let default = format!("build/ocean-{scene}");
    let output = env::var_os("OCEAN_WORLD_OUT").unwrap_or_else(|| {
        if target == Path::new("fmi3") {
            format!("{default}-numeric").into()
        } else {
            default.into()
        }
    });
    component_build_options(&mut cmd);
    run(cmd.arg("--target").arg(target).arg("-o").arg(output))
}
fn component_build_options(cmd: &mut Command) {
    let flags = env::var("CARGO_ENCODED_RUSTFLAGS").unwrap_or_else(|_| "-Dwarnings".into());
    cmd.env(
        "CARGO_ENCODED_RUSTFLAGS",
        format!("{flags}\x1f-Clink-arg=-zstack-size=8388608"),
    )
    .env(
        "CARGO_PROFILE_RELEASE_OPT_LEVEL",
        env::var("CARGO_PROFILE_RELEASE_OPT_LEVEL").unwrap_or_else(|_| "3".into()),
    );
}

pub fn duck_source(site: &Path, path: &Path, variant: &str) -> io::Result<()> {
    let rollers = match variant {
        "island" | "island-position" => false,
        "rollers" | "rollers-position" => true,
        _ => return Err(io::Error::other("Unknown MicroDuck variant")),
    };
    let mut files: Vec<_> = fs::read_dir(site.join("sources"))?
        .map(|e| e.map(|e| e.path()))
        .collect::<io::Result<_>>()?;
    files.retain(|p| p.extension().is_some_and(|e| e == "mo"));
    files.sort();
    files.push(site.join("fmu-sources/MicroduckWholeSystem.mo"));
    let within = regex_lite::Regex::new(r"(?m)^within;\s*").unwrap();
    let lie = regex_lite::Regex::new(r"(^|[^\w.])LieGroups\.").unwrap();
    let mut parts = Vec::new();
    for p in files {
        let body = fs::read_to_string(p)?;
        parts.push(
            lie.replace_all(&within.replace_all(&body, ""), "${1}Robotics.LieGroups.")
                .into_owned(),
        );
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let stage = Scratch::in_directory(parent, "duck-source")?;
    let file = stage.0.join("MicroduckWholeSystem.mo");
    fs::write(&file, parts.join("\n\n"))?;
    sources::patch_file(&file, "compiler/microduck-island.patch")?;
    if variant.ends_with("-position") {
        sources::patch_file(&file, "compiler/microduck-position-servo.patch")?;
    }
    sources::patch_file(&file, "compiler/microduck-taxi.patch")?;
    let fitted_ground = !rollers;
    if fitted_ground {
        sources::patch_file(&file, "compiler/microduck-ground-hulls.patch")?;
    }
    if rollers {
        sources::patch_file(&file, "compiler/microduck-rollers.patch")?;
    }
    sources::patch_file(&file, "compiler/microduck-pose.patch")?;
    if !rollers {
        sources::patch_file(&file, "compiler/microduck-water-probe.patch")?;
    }
    use std::io::Write;
    let mut assembled = fs::OpenOptions::new().append(true).open(&file)?;
    for model in [
        "MicroduckHeadContact",
        "MicroduckSelfContact",
        "MicroduckObstacleContact",
    ]
    .into_iter()
    .chain(fitted_ground.then_some("MicroduckPollenContact"))
    .chain(rollers.then_some("MicroduckRoller"))
    {
        assembled.write_all(b"\n\n")?;
        assembled.write_all(&fs::read(format!("models/{model}.mo"))?)?;
    }
    drop(assembled);
    fs::rename(file, path)
}
pub fn microduck(kind: &str) -> io::Result<()> {
    if !matches!(
        kind,
        "all" | "island" | "rollers" | "island-position" | "rollers-position"
    ) {
        return Err(io::Error::other("Unknown MicroDuck build variant"));
    }
    prepare_libraries()?;
    let compiler = sources::microduck_compiler()?;
    let site =
        PathBuf::from(env::var_os("MICRODUCK_WEB").unwrap_or_else(|| ".deps/microduck_web".into()))
            .join("site");
    for (variant, archive) in [
        ("island", "MicroduckIsland"),
        ("rollers", "MicroduckRollers"),
        ("island-position", "MicroduckIsland"),
        ("rollers-position", "MicroduckRollers"),
    ] {
        if kind != "all" && kind != variant {
            continue;
        }
        let base = Path::new("build/microduck-direct");
        let output = base.join(variant);
        let file = output.join("source/MicroduckWholeSystem.mo");
        duck_source(&site, &file, variant)?;
        let dest = base.join("browser").join(variant);
        fs::create_dir_all(&dest)?;
        let stamp = dest.join("reference.sha256");
        if stamp.exists() {
            fs::remove_file(&stamp)?;
        }
        let msl = env::var_os("MICRODUCK_MSL").unwrap_or_else(|| sources::MSL.into());
        let compile = |target: &str, out: &Path| {
            let mut cmd = Command::new(&compiler);
            cmd.arg("compile").arg(&file).args([
                "--model",
                "MicroduckWholeSystem",
                "--target",
                target,
            ]);
            roots(
                &mut cmd,
                [
                    PathBuf::from(&msl),
                    ".deps/rumoca-modelica/modelica".into(),
                    library(),
                ],
            );
            if target == "fmi-ls-wasm" {
                component_build_options(&mut cmd);
            }
            run(cmd.arg("-o").arg(out))
        };
        compile("fmi3", &output)?;
        let mut browser = node("scripts/browser-fmi3.mjs");
        if env::var_os("RUMOCA").filter(|v| !v.is_empty()).is_none() {
            browser.env("RUMOCA_FMI_SOURCE", sources::DUCK_COMPILER);
        }
        run(browser
            .arg(output.join("MicroduckWholeSystem"))
            .arg(dest)
            .arg(if variant.starts_with("island") {
                "--microduck-island"
            } else {
                "--microduck"
            }))?;
        if variant.ends_with("-position") {
            continue; // This separate plant has no component fallback.
        }
        // Build the fallback from the same electrical plant as its browser reactor.
        let component = output.join("component");
        compile("fmi-ls-wasm", &component)?;
        let reference = base.join(format!("{archive}.fmu"));
        fs::copy(component.join("MicroduckWholeSystem.fmu"), &reference)?;
        fs::write(
            stamp,
            format!("{:x}\n", Sha256::digest(fs::read(reference)?)),
        )?;
    }
    Ok(())
}
