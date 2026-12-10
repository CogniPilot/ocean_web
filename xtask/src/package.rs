use crate::{Scratch, Stdio, copy, node, run};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

const SITE_FILES: &str = include_str!("pages-files.txt");
pub(crate) const WORLD_MODELS: &[(&str, &str)] = &[
    ("world", "OceanWorld"),
    ("sailing", "OceanSailing"),
    ("sloop", "OceanSloop"),
    ("submarine", "OceanSubmarine"),
    ("flight", "OceanFlight"),
    ("motorboat", "OceanMotorboat"),
    ("whaler", "BostonWhaler190"),
    ("habitat", "OceanHabitat"),
];
const LEGACY_SERVICES: &[&str] = &[
    "OCEAN_LOBBY_ENDPOINT",
    "OCEAN_TURN_ENDPOINT",
    "OCEAN_ELECTRODE_URL",
];

pub fn pages(out: &Path, world: bool, portable: bool) -> io::Result<()> {
    let viewer = Path::new("viewer");
    let fish_collision = "fish-collision-shapes.mjs";
    run(Command::new("node").args([
        "--experimental-vm-modules",
        "scripts/check-pages-imports.mjs",
        fish_collision,
    ]))?;
    for file in SITE_FILES.lines() {
        copy(&viewer.join(file), &out.join(file))?;
    }
    for directory in ["assets", "licenses"] {
        copy_tree(&viewer.join(directory), &out.join(directory))?;
    }
    for obsolete in [
        "wrecks.html",
        "wrecks.mjs",
        "wreck.js",
        "wreck-flow.html",
        "wreck-flow.mjs",
    ] {
        let file = out.join(obsolete);
        if file.is_file() {
            fs::remove_file(file)?;
        }
    }
    copy("LICENSE".as_ref(), &out.join("LICENSE"))?;
    fs::write(out.join(".nojekyll"), "")?;
    fs::write(
        out.join("NOTICE"),
        fs::read_to_string("NOTICE")?.replace("viewer/", ""),
    )?;
    fs::write(
        out.join("board/UPSTREAM-NOTICES.md"),
        fs::read_to_string(viewer.join("board/UPSTREAM-NOTICES.md"))?
            .replace("](../../LICENSE)", "](../LICENSE)"),
    )?;
    run(node("scripts/bake-fish-collision.mjs").arg(out.join(fish_collision)))?;
    let network = fs::File::create(out.join("network-config.json"))?;
    run(Command::new("node").args(["--input-type=module", "-e",
        r#"import {fleetNetwork} from "./viewer/fleet-network.mjs"; console.log(JSON.stringify(fleetNetwork(),null,2));"#,
    ]).stdout(Stdio::from(network)))?;
    if world {
        world_runtimes(out)?;
        let html = fs::read_to_string(viewer.join("index.html"))?;
        fs::write(
            out.join("index.html"),
            html.replacen("<body>", r#"<body data-default-runtime="world">"#, 1),
        )?;
    }
    let mut stamp = node("scripts/version-viewer.mjs");
    stamp.arg(out);
    if portable {
        for var in LEGACY_SERVICES {
            stamp.env_remove(var);
        }
    }
    run(&mut stamp)
}

fn world_runtimes(out: &Path) -> io::Result<()> {
    crate::model_build::prepare_library()?;
    run(node("scripts/prepare-microduck.mjs").arg(out.join("microduck")))?;
    for (directory, model) in WORLD_MODELS {
        run(node("scripts/prepare-world-runtime.mjs")
            .arg(out.join(directory))
            .arg(format!("viewer/fmi3/{model}.fmu"))
            .arg(model))?;
    }
    for (directory, model) in WORLD_MODELS {
        run(node("scripts/prepare-world-runtime.mjs")
            .arg(out.join(format!("race-{directory}")))
            .arg(format!("viewer/fmi3/race/{model}.fmu"))
            .arg(model))?;
    }
    let motorboat = out.join("motorboat");
    run(node("scripts/export-cruiser-mesh.mjs")
        .arg(&motorboat)
        .arg(motorboat.join("collision-mesh.json")))
}

pub(crate) fn copy_tree(source: &Path, destination: &Path) -> io::Result<()> {
    fs::create_dir_all(destination)?;
    for item in fs::read_dir(source)? {
        let item = item?;
        let target = destination.join(item.file_name());
        if item.file_type()?.is_dir() {
            copy_tree(&item.path(), &target)?;
        } else {
            copy(&item.path(), &target)?;
        }
    }
    Ok(())
}

pub fn portable(archive: &Path, site: Option<&Path>) -> io::Result<()> {
    let scratch;
    let site = if let Some(site) = site {
        site
    } else {
        scratch = Scratch::new("portable")?;
        pages(&scratch.0, true, true)?;
        &scratch.0
    };
    for file in [
        "index.html",
        "network-config.json",
        "fmi3/Hobie16.fmu",
        "world/manifest.json",
    ] {
        fs::metadata(site.join(file))
            .map_err(|error| io::Error::other(format!("Missing packaged {file}: {error}")))?;
    }
    let index = fs::read_to_string(site.join("index.html"))?;
    if ["lobby", "turn"].into_iter().any(|service| {
        index
            .split_once(&format!(
                r#"<meta name="ocean-{service}-endpoint" content=""#
            ))
            .is_some_and(|(_, tail)| !tail.starts_with('"'))
    }) {
        return Err(io::Error::other(
            "Package the build before injecting legacy service addresses.",
        ));
    }
    for file in ["MULTIPLAYER.md", "PORTABLE.md"] {
        copy(file.as_ref(), &site.join(file))?;
    }
    copy("scripts/serve-viewer.mjs".as_ref(), &site.join("serve.mjs"))?;
    for file in [
        "services/fleet-lobby.mjs",
        "services/turn-credentials.mjs",
        "services/relay-http.mjs",
        "services/home-relay/Caddyfile",
        "services/home-relay/tracker.mjs",
        "services/home-relay/turnserver.conf.example",
    ] {
        let path = Path::new(file);
        copy(path, &site.join("relay").join(path.file_name().unwrap()))?;
    }
    let archive: PathBuf = std::path::absolute(archive)?;
    if let Some(parent) = archive.parent() {
        fs::create_dir_all(parent)?;
    }
    run(Command::new("tar")
        .arg("-czf")
        .arg(&archive)
        .arg("-C")
        .arg(site)
        .arg("."))?;
    println!("{}", archive.display());
    Ok(())
}
