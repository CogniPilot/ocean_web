use super::{FMU, GRID, Grid, MAX_ITERATIONS, atomic_write, fmi, inlet, input};
use crate::Scratch;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io;
use std::path::Path;

const FORMAT: &str = "harbor-current-v1";
const FILES: [&str; 2] = ["velocity.f32", "walls.u8"];

pub fn publish_cli(flags: &[&str]) -> io::Result<()> {
    let mut root = Path::new("viewer/assets/harbor-current");
    let mut grid = Path::new(GRID);
    let mut archive = Path::new(FMU);
    let (mut east, mut north, mut speed, mut bearing) = (None, None, None, None);
    let mut pairs = flags.chunks_exact(2);
    for pair in &mut pairs {
        match pair {
            ["--output", value] => root = Path::new(value),
            ["--grid", value] => grid = Path::new(value),
            ["--fmu", value] => archive = Path::new(value),
            ["--east", value] => east = Some(input(value)?),
            ["--north", value] => north = Some(input(value)?),
            ["--speed", value] => speed = Some(input(value)?),
            ["--bearing", value] => bearing = Some(input(value)?),
            [flag, _] => {
                return Err(io::Error::other(format!(
                    "Invalid harbor publish option {flag}"
                )));
            }
            _ => unreachable!(),
        }
    }
    if !pairs.remainder().is_empty() {
        return Err(io::Error::other("Missing harbor publish option value"));
    }
    let incident = match (east, north, speed, bearing) {
        (None, None, None, None) => [0.20, 0.04],
        (east, north, None, None) => [east.unwrap_or_default(), north.unwrap_or_default()],
        (None, None, Some(speed), Some(bearing)) if speed >= 0.0 => {
            let (sin, cos) = bearing.rem_euclid(360.0).to_radians().sin_cos();
            [sin, cos].map(|component| {
                let component = (component * 1e15).round() / 1e15;
                if component == 0.0 || speed == 0.0 {
                    0.0
                } else {
                    speed * component
                }
            })
        }
        _ => {
            return Err(io::Error::other(
                "Supply east/north components or nonnegative speed and bearing",
            ));
        }
    };
    publish(root, archive, grid, incident)
}

fn publish(root: &Path, archive: &Path, mesh: &Path, [east, north]: [f64; 2]) -> io::Result<()> {
    fs::create_dir_all(root)?;
    let lock = File::options()
        .write(true)
        .create(true)
        .append(true)
        .open(root.join(".publish.lock"))?;
    lock.lock()?;
    let incident = inlet(east, north);
    if east == 0.0 && north == 0.0 {
        let descriptor = json!({"format": FORMAT, "incident": incident});
        atomic_write(root, "active.json", &serde_json::to_vec(&descriptor)?)?;
        println!("calm");
        return Ok(());
    }
    let runner = Sha256::digest(
        [
            include_bytes!("fmi.rs").as_slice(),
            include_bytes!("../harbor.rs").as_slice(),
        ]
        .concat(),
    );
    let identity = json!({
        "mesh": digest(mesh)?, "fmu": digest(archive)?, "runner": format!("{runner:x}"),
        "incident": [east, north], "format": FORMAT,
    });
    let key = format!("{:x}", Sha256::digest(serde_json::to_vec(&identity)?));
    let entry = root.join(&key);
    let manifest = entry.join("field.json");
    let result = if manifest.is_file() {
        let record: Value = serde_json::from_slice(&fs::read(&manifest)?)?;
        if record["key"] != key
            || record["identity"] != identity
            || record["diagnostics"]["converged"] != true
            || record["sha256"] != field_hashes(&entry)?
        {
            return Err(io::Error::other(format!(
                "Invalid cached field at {}",
                entry.display()
            )));
        }
        "reused"
    } else {
        let grid = Grid::read(mesh)?;
        let staging = Scratch::in_directory(root, ".harbor-field")?;
        let field = staging.0.join("field");
        let diagnostics = fmi::solve(
            archive,
            &grid,
            [east, north],
            &field,
            MAX_ITERATIONS,
            fmi::verbose_from_environment(),
        )?;
        fs::write(field.join("walls.u8"), &grid.walls)?;
        let record = json!({
            "format": FORMAT, "key": key, "identity": identity, "incident": incident,
            "faces": grid.faces, "diagnostics": diagnostics, "sha256": field_hashes(&field)?,
        });
        fs::write(field.join("field.json"), serde_json::to_vec(&record)?)?;
        fs::rename(field, &entry)?;
        "computed"
    };
    let descriptor = json!({
        "format": FORMAT, "incident": incident, "field": key, "manifestSha256": digest(&manifest)?,
    });
    atomic_write(root, "active.json", &serde_json::to_vec(&descriptor)?)?;
    println!("{result} {key}");
    Ok(())
}

fn field_hashes(directory: &Path) -> io::Result<Value> {
    let [velocity, walls] = FILES;
    Ok(
        json!({ velocity: digest(&directory.join(velocity))?, walls: digest(&directory.join(walls))? }),
    )
}

fn digest(path: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hash)
        .map_err(|error| io::Error::other(format!("Read {}: {error}", path.display())))?;
    Ok(format!("{:x}", hash.finalize()))
}
