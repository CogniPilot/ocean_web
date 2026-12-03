mod fmi;
mod publish;

pub use fmi::{build, solve_cli};
pub use publish::publish_cli;

use crate::{Scratch, run};
use serde_json::{Value, json};
use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

const AXES: [&str; 3] = ["eastFaces", "northFaces", "upFaces"];
const GRID: &str = "build/harbor-flow/grid.json";
const FMU: &str = "build/harbor-flow/HarborCurrentSolver.fmu";
const MAX_ITERATIONS: u32 = 1600;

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

struct Grid {
    faces: [Vec<f64>; 3],
    shape: [usize; 3],
    walls: Vec<u8>,
}

impl Grid {
    fn read(path: &Path) -> io::Result<Self> {
        let grid: Value = serde_json::from_slice(&fs::read(path)?)?;
        let mut faces = [Vec::new(), Vec::new(), Vec::new()];
        for (axis, name) in faces.iter_mut().zip(AXES) {
            let values = grid[name].as_array().ok_or_else(|| invalid(name))?;
            *axis = values
                .iter()
                .map(|value| {
                    value
                        .as_f64()
                        .filter(|number| number.is_finite())
                        .ok_or_else(|| invalid(name))
                })
                .collect::<io::Result<_>>()?;
            if axis.len() < 3 || axis.windows(2).any(|pair| pair[0] >= pair[1]) {
                return Err(invalid(name));
            }
        }
        let shape = faces.each_ref().map(|axis| axis.len() - 1);
        let walls: Vec<u8> = serde_json::from_value(grid["wallMask"].clone())?;
        if shape.iter().try_fold(1_usize, |a, &b| a.checked_mul(b)) != Some(walls.len())
            || walls.iter().any(|&wall| wall > 127)
        {
            return Err(invalid("wallMask"));
        }
        Ok(Self {
            faces,
            shape,
            walls,
        })
    }
}

fn invalid(field: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("Invalid harbor {field}"),
    )
}

fn input(text: &str) -> io::Result<f64> {
    let value = text.parse::<f64>().map_err(io::Error::other)?;
    if !value.is_finite() {
        return Err(invalid("inlet"));
    }
    Ok(if value == 0.0 { 0.0 } else { value })
}

fn atomic_write(directory: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    let stage = Scratch::in_directory(directory, ".write")?;
    let path = stage.0.join(name);
    fs::write(&path, bytes)?;
    fs::rename(path, directory.join(name))
}

fn inlet(east: f64, north: f64) -> Value {
    json!([east, north, 0.0])
}
