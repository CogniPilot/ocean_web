use crate::{Scratch, run};
use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

pub fn mesh(destination: &Path) -> io::Result<()> {
    let modelica = source_root("MODELICA_MODELS", ".deps/rumoca-modelica/modelica");
    let msl = source_root("MSL", ".deps/msl");
    let harbor = Path::new("scripts/harbor-flow");
    let scratch = Scratch::new("harbor-mesh")?;
    let work = scratch.0.canonicalize()?;
    let axes = work.join("axes.tsv");
    let mut script = String::new();
    for path in [
        msl.join("Complex.mo"),
        msl.join("ModelicaServices/package.mo"),
        msl.join("Modelica/package.mo"),
        modelica.join("Numerics/package.mo"),
        modelica.join("Robotics/package.mo"),
        harbor.join("HarborGrid.mo"),
    ] {
        let source = path.canonicalize().map_err(|error| {
            io::Error::other(format!("Modelica source {}: {error}", path.display()))
        })?;
        script.push_str(&format!(
            "loadFile({}); getErrorString();\n",
            modelica_path(&source)?
        ));
    }
    let writer = format!(
        "model HarborGridWriter\ninitial algorithm\n  \
         assert(HarborGrid.writeGrid({}), \"Grid generation failed\");\nend HarborGridWriter;",
        modelica_path(&axes)?
    );
    let writer = serde_json::to_string(&writer)?;
    script.push_str(&format!(
        "loadString({writer}); getErrorString();\nsimulate(HarborGridWriter, stopTime=0); getErrorString();\n"
    ));
    let launcher = work.join("grid.mos");
    fs::write(&launcher, script)?;
    let result = Command::new(env::var_os("OMC").unwrap_or_else(|| "omc".into()))
        .arg(launcher)
        .current_dir(&work)
        .output()?;
    if !result.status.success() || !axes.is_file() {
        return Err(io::Error::other(format!(
            "Generating harbor axes failed ({})\n{}{}",
            result.status,
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr),
        )));
    }
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    run(
        Command::new(env::var_os("NODE").unwrap_or_else(|| "node".into()))
            .arg(harbor.join("grid.mjs"))
            .arg(axes)
            .arg(destination),
    )
}

fn source_root(variable: &str, default: &str) -> PathBuf {
    env::var_os(variable)
        .map(PathBuf::from)
        .unwrap_or_else(|| default.into())
}

fn modelica_path(path: &Path) -> io::Result<String> {
    let path = path
        .to_str()
        .ok_or_else(|| io::Error::other("Modelica source paths must be valid UTF-8"))?;
    serde_json::to_string(path).map_err(io::Error::other)
}
