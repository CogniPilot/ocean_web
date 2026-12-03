use crate::{Scratch, run};
use serde_json::Value;
use std::env;
use std::f64::consts::TAU;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const SOURCE: &str = "scripts/benchmarks/onrt-propeller/vtk";
const BUILD: &str = "build/onrt-vtk";

pub fn export_mesh(case: &Path, destination: &Path) -> io::Result<()> {
    let diameter = scalar(&read_json(&case.join("case.json"))?["diameter_m"])?;
    let stage = Scratch::in_directory(destination, ".foam-mesh")?;
    run(Command::new(helper()?)
        .arg("mesh")
        .arg(case.join("run.foam"))
        .arg(&stage.0)
        .arg(diameter.to_string()))?;
    for name in ["section", "volume"] {
        let archive = format!("{name}.bin.gz");
        let path = stage.0.join(&archive);
        let compressed = File::create(&path)?;
        run(Command::new("gzip")
            .args(["-9", "-n", "-c"])
            .arg(stage.0.join(format!("{name}.bin")))
            .stdout(Stdio::from(compressed)))?;
        fs::rename(path, destination.join(archive))?;
    }
    Ok(())
}

pub fn check_wake(case: &Path, lattice: &Path) -> io::Result<()> {
    let foam = read_json(&case.join("case.json"))?;
    let lattice_meta = read_json(&lattice.join("rumoca-volume.json"))?;
    for key in ["J", "rpm"] {
        if scalar(&foam[key])? != scalar(&lattice_meta[key])? {
            return Err(io::Error::other(format!(
                "{key} differs between OpenFOAM and Rumoca"
            )));
        }
    }
    let diameter = positive(&foam["diameter_m"])?;
    let spacing = positive(&lattice_meta["spacing_m"])?;
    let origin = vector(&lattice_meta["firstCenter_m"])?;
    let dims = lattice_meta["dims"]
        .as_array()
        .filter(|values| values.len() == 3)
        .ok_or_else(|| invalid("expected three lattice dimensions"))?;
    let mut size = [0; 3];
    for (n, dim) in size.iter_mut().zip(dims) {
        *n = dim
            .as_u64()
            .and_then(|value| usize::try_from(value).ok())
            .filter(|&n| n >= 2)
            .ok_or_else(|| invalid("invalid lattice dimension"))?;
    }
    let cells = size
        .iter()
        .try_fold(16_usize, |total, &size| total.checked_mul(size))
        .ok_or_else(|| invalid("lattice size overflow"))?;
    let payload = fs::read(lattice.join("rumoca-volume.bin"))?;
    if payload.len() != cells {
        return Err(invalid("invalid lattice velocity file size"));
    }
    let grid = Lattice {
        payload,
        size,
        spacing,
        origin,
    };
    let stations = [0.5, 1.0, 2.0];
    const RADIAL: usize = 12;
    const AZIMUTH: usize = 64;
    let count = RADIAL * AZIMUTH;
    let scratch = Scratch::new("onrt-wake")?;
    let points = scratch.0.join("points.txt");
    let samples = scratch.0.join("samples.txt");
    let mut out = io::BufWriter::new(File::create(&points)?);
    let mut probes = Vec::with_capacity(count * stations.len());
    for station in stations {
        // Equal-area annuli give each probe the same cross-sectional weight.
        for ring in 0..RADIAL {
            let radius = 0.5 * diameter * ((ring as f64 + 0.5) / RADIAL as f64).sqrt();
            for angle in 0..AZIMUTH {
                let (sin, cos) = (angle as f64 * TAU / AZIMUTH as f64).sin_cos();
                let [x, y, z] = [station * diameter, radius * cos, radius * sin];
                let [u, v, w] = grid.sample([x, y, z])?;
                probes.push([u, cos * w - sin * v, sin, cos]);
                writeln!(out, "{x:.17e} {y:.17e} {z:.17e}")?;
            }
        }
    }
    out.flush()?;
    run(Command::new(helper()?)
        .arg("sample")
        .arg(case.join("run.foam"))
        .arg(points)
        .arg(&samples))?;
    let samples = BufReader::new(File::open(samples)?);
    let measured = samples
        .lines()
        .map(|line| {
            let line = line?;
            let values = line
                .split_whitespace()
                .map(|value| value.parse::<f64>().map_err(io::Error::other))
                .collect::<io::Result<Vec<_>>>()?;
            let [u, v, w]: [f64; 3] = values
                .try_into()
                .map_err(|_| invalid("invalid OpenFOAM vector"))?;
            if [u, v, w].into_iter().any(|value| !value.is_finite()) {
                return Err(invalid("nonfinite OpenFOAM vector"));
            }
            Ok([u, v, w])
        })
        .collect::<io::Result<Vec<_>>>()?;
    if measured.len() != probes.len() {
        return Err(invalid("native OpenFOAM probe count differs from lattice"));
    }
    println!(
        "x/D,foam_axial_mean_m_s,lattice_axial_mean_m_s,axial_RMSE_m_s,foam_swirl_mean_m_s,lattice_swirl_mean_m_s"
    );
    for ((station, probes), measured) in stations
        .into_iter()
        .zip(probes.chunks_exact(count))
        .zip(measured.chunks_exact(count))
    {
        let mut means = [0.0; 5];
        for (&[u, swirl, sin, cos], &[reference_u, reference_v, reference_w]) in
            probes.iter().zip(measured)
        {
            let error = u - reference_u;
            for (mean, value) in means.iter_mut().zip([
                reference_u,
                u,
                error * error,
                cos * reference_w - sin * reference_v,
                swirl,
            ]) {
                *mean += value / count as f64;
            }
        }
        let [axial_ref, axial, mse, swirl_ref, swirl] = means;
        println!(
            "{station:.5},{axial_ref:.5},{axial:.5},{:.5},{swirl_ref:.5},{swirl:.5}",
            mse.sqrt()
        );
    }
    Ok(())
}

struct Lattice {
    payload: Vec<u8>,
    size: [usize; 3],
    spacing: f64,
    origin: [f64; 3],
}

impl Lattice {
    fn sample(&self, point: [f64; 3]) -> io::Result<[f64; 3]> {
        let mut lower = [0; 3];
        let mut fraction = [0.0; 3];
        for axis in 0..3 {
            let cell = (point[axis] - self.origin[axis]) / self.spacing;
            if cell < 0.0 || cell >= (self.size[axis] - 1) as f64 {
                return Err(invalid(
                    "wake probe outside the lattice interpolation domain",
                ));
            }
            lower[axis] = cell.floor() as usize;
            fraction[axis] = cell - lower[axis] as f64;
        }
        let [nx, ny, _] = self.size;
        let [x, y, z] = lower;
        let [fx, fy, fz] = fraction;
        let mut velocity = [0.0; 3];
        for (k, fz) in [1.0 - fz, fz].into_iter().enumerate() {
            for (j, fy) in [1.0 - fy, fy].into_iter().enumerate() {
                for (i, fx) in [1.0 - fx, fx].into_iter().enumerate() {
                    let corner = 16 * (((z + k) * ny + y + j) * nx + x + i);
                    for (value, bytes) in velocity
                        .iter_mut()
                        .zip(self.payload[corner..corner + 12].chunks_exact(4))
                    {
                        let component = f32::from_le_bytes(bytes.try_into().unwrap());
                        if !component.is_finite() {
                            return Err(invalid("nonfinite lattice velocity"));
                        }
                        *value += fx * fy * fz * f64::from(component);
                    }
                }
            }
        }
        Ok(velocity)
    }
}

fn helper() -> io::Result<PathBuf> {
    if let Some(path) = env::var_os("ONRT_VTK") {
        return Ok(path.into());
    }
    tool("onrt-vtk")
}

pub(crate) fn tool(name: &str) -> io::Result<PathBuf> {
    let cmake = env::var_os("CMAKE").unwrap_or_else(|| "cmake".into());
    fs::create_dir_all(BUILD)?;
    let lock = File::options()
        .append(true)
        .create(true)
        .open(Path::new(BUILD).join(".lock"))?;
    lock.lock()?;
    let mut configure = Command::new(&cmake);
    configure.args(["-S", SOURCE, "-B", BUILD, "-DCMAKE_BUILD_TYPE=Release"]);
    if let Some(vtk) = env::var_os("VTK_DIR") {
        let mut option = std::ffi::OsString::from("-DVTK_DIR=");
        option.push(vtk);
        configure.arg(option);
    }
    run(configure.stdout(Stdio::from(io::stderr())))?;
    run(Command::new(&cmake)
        .args(["--build", BUILD, "--config", "Release"])
        .stdout(Stdio::from(io::stderr())))?;
    Path::new(BUILD)
        .join(format!("{name}{}", env::consts::EXE_SUFFIX))
        .canonicalize()
}

fn read_json(path: &Path) -> io::Result<Value> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}

fn vector(value: &Value) -> io::Result<[f64; 3]> {
    let values = value
        .as_array()
        .filter(|values| values.len() == 3)
        .ok_or_else(|| invalid("expected three coordinates"))?;
    Ok([
        scalar(&values[0])?,
        scalar(&values[1])?,
        scalar(&values[2])?,
    ])
}

fn positive(value: &Value) -> io::Result<f64> {
    let value = scalar(value)?;
    if value <= 0.0 {
        Err(invalid("expected a positive number"))
    } else {
        Ok(value)
    }
}

fn scalar(value: &Value) -> io::Result<f64> {
    value
        .as_f64()
        .filter(|v| v.is_finite())
        .ok_or_else(|| invalid("expected a finite number"))
}

fn invalid(reason: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, reason)
}
