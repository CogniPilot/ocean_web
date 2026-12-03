use crate::{Scratch, run};
use serde_json::{Map, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::env;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Write};
use std::path::Path;
use std::process::Command;

type Point = [f64; 3];
type Triangle = [Point; 3];
type Facet = (u32, Triangle);

const CAD: [(&str, &str, &str); 2] = [
    (
        "hull",
        "88fa3e79e0c89613742d49c72c5ddf4fc6464ceb1a8cf58a9720aa5d4cd58b5d",
        "14",
    ),
    (
        "propeller",
        "82f7cd050e1914972f512c6668bfa3b1e3fb559d15d37796a23c97e403730523",
        "3",
    ),
];
const PARTS: [&str; 7] = [
    "bottom",
    "topsides",
    "house",
    "appendages",
    "starboardRudder",
    "portRudder",
    "propeller",
];

pub fn prepare(hull: &Path, propeller: &Path, output: &Path) -> io::Result<()> {
    let gmsh = env::var_os("GMSH").unwrap_or_else(|| "gmsh".into());
    let scratch = Scratch::new("onrt-cad")?;
    let mut parts: [Vec<Facet>; 7] = std::array::from_fn(|_| Vec::new());
    let mut wetted = Vec::new();
    for (path, (label, expected, size)) in [hull, propeller].into_iter().zip(CAD) {
        let mut hash = Sha256::new();
        io::copy(&mut File::open(path)?, &mut hash)?;
        if format!("{:x}", hash.finalize()) != expected {
            return Err(io::Error::other(format!(
                "Unexpected workshop CAD revision {}",
                path.display()
            )));
        }
        let file = scratch.0.join(format!("{label}.msh"));
        let minimum = 0.1 * size.parse::<f64>().map_err(io::Error::other)?;
        run(Command::new(&gmsh)
            .arg(path)
            .args(["-2", "-format", "msh2", "-clmax", size, "-clmin"])
            .arg(minimum.to_string())
            .args([
                "-clcurv",
                "16",
                "-setnumber",
                "Mesh.MeshSizeExtendFromBoundary",
                "0",
                "-v",
                "2",
                "-o",
            ])
            .arg(&file))?;
        for (face, triangle) in read_mesh(&file)? {
            if label == "propeller" {
                // Model-scale propeller is in millimetres with the shaft along CAD Y.
                parts[6].push((
                    face,
                    triangle.map(|[x, y, z]| [y / 1000.0, z / 1000.0, x / 1000.0]),
                ));
                continue;
            }
            // Body x points forward from the published longitudinal centre of buoyancy.
            let triangle = triangle.map(|[x, y, z]| {
                [
                    1.625 - x * 3.147 / 1000.0,
                    y * 3.147 / 1000.0,
                    z * 3.147 / 1000.0,
                ]
            });
            let group = match face {
                124 | 125 | 127 | 128 => continue, // actuator disk reference faces
                1..=4 | 54..=65 => {
                    wetted.push(triangle);
                    0
                }
                5..=26 | 113 | 115 | 119 | 120 => 1,
                27..=31 | 112 | 114 | 116..=118 => 2,
                34..=36 | 130 => 4,
                83..=85 | 132 => 5,
                _ => 3,
            };
            // Three.js uses (forward, up, starboard). The axis swap reverses the winding.
            let [a, b, c] = triangle.map(|[x, y, z]| [x, z, y]);
            parts[group].push((face, [c, b, a]));
        }
    }
    let wake = wake(&wetted)?;
    fs::create_dir_all(output)?;
    let mut geometry = Vec::new();
    let mut metadata = Map::new();
    for (name, faces) in PARTS.into_iter().zip(parts) {
        let mut lookup = HashMap::new();
        let mut vertices = Vec::new();
        let mut indices = Vec::new();
        for (face, triangle) in faces {
            for point in triangle {
                let vertex = point.map(|component| (component * 10000.0).round_ties_even());
                if !vertex.iter().all(|&component| {
                    component >= f64::from(i16::MIN) && component <= f64::from(i16::MAX)
                }) {
                    return Err(invalid("vertex is outside the on-disk i16 range"));
                }
                let vertex = vertex.map(|component| component as i16);
                let index = *lookup.entry((face, vertex)).or_insert_with(|| {
                    vertices.push(vertex);
                    vertices.len() - 1
                });
                indices.push(u16::try_from(index).map_err(io::Error::other)?);
            }
        }
        if vertices.is_empty() {
            return Err(invalid(&format!("empty {name} group")));
        }
        metadata.insert(
            name.into(),
            json!({
                "offset":geometry.len(), "vertices":vertices.len(), "indices":indices.len()
            }),
        );
        for point in vertices.into_iter().flatten() {
            geometry.extend(point.to_le_bytes());
        }
        for index in indices {
            geometry.extend(index.to_le_bytes());
        }
    }
    fs::write(output.join("geometry.bin"), geometry)?;
    for (file, value) in [("wake.json", wake), ("parts.json", json!(metadata))] {
        let mut output = File::create(output.join(file))?;
        serde_json::to_writer_pretty(&mut output, &value)?;
        output.write_all(b"\n")?;
    }
    Ok(())
}

fn read_mesh(path: &Path) -> io::Result<Vec<Facet>> {
    let file = BufReader::new(File::open(path)?);
    let mut lines = file.lines();
    let mut nodes = HashMap::new();
    let mut faces = BTreeMap::<_, Vec<_>>::new();
    while let Some(line) = lines.next() {
        match line?.trim() {
            "$MeshFormat" if !next(&mut lines)?.starts_with("2.2 0 ") => {
                return Err(invalid("expected Gmsh ASCII format 2.2"));
            }
            "$Nodes" => {
                let count = next(&mut lines)?.parse().map_err(io::Error::other)?;
                for _ in 0..count {
                    let row = next(&mut lines)?;
                    let mut parts = row.split_whitespace();
                    let tag = integer(parts.next())?;
                    let position = [
                        real(parts.next())?,
                        real(parts.next())?,
                        real(parts.next())?,
                    ];
                    if nodes.insert(tag, position).is_some() {
                        return Err(invalid("duplicate node"));
                    }
                }
            }
            "$Elements" => {
                let count = next(&mut lines)?.parse().map_err(io::Error::other)?;
                for _ in 0..count {
                    let row = next(&mut lines)?;
                    let mut fields = row.split_whitespace().skip(1);
                    if integer(fields.next())? != 2 {
                        continue;
                    }
                    let tags = integer(fields.next())?;
                    if tags < 2 {
                        return Err(invalid("triangle is missing an elementary surface tag"));
                    }
                    let face = integer(fields.nth(1))?;
                    let mut corners = fields.skip((tags - 2) as usize);
                    let mut triangle = [[0.0; 3]; 3];
                    for point in &mut triangle {
                        let tag = integer(corners.next())?;
                        *point = *nodes
                            .get(&tag)
                            .ok_or_else(|| invalid("triangle references a missing node"))?;
                    }
                    faces.entry(face).or_default().push((face, triangle));
                }
            }
            _ => {}
        }
    }
    Ok(faces.into_values().flatten().collect())
}

fn wake(wetted: &[Triangle]) -> io::Result<serde_json::Value> {
    let (start, end) = wetted.iter().flatten().fold(
        (f64::INFINITY, f64::NEG_INFINITY),
        |(start, end), &[x, _, _]| (start.min(x), end.max(x)),
    );
    if start >= end {
        return Err(invalid("empty wetted hull"));
    }
    let stations: [f64; 7] = std::array::from_fn(|i| start + (end - start) * i as f64 / 6.0);
    let beam = stations.map(|x| cross_section(wetted, x.clamp(start + 0.00001, end - 0.00001)).1);
    let mut volumes = [0.0; 12];
    for (volume, bounds) in volumes.iter_mut().zip(stations.windows(2)) {
        let dx = (bounds[1] - bounds[0]) / 32.0;
        *volume = dx
            * (0..32)
                .map(|i| cross_section(wetted, bounds[0] + (f64::from(i) + 0.5) * dx).0)
                .sum::<f64>();
    }
    let total: f64 = volumes.iter().sum();
    let max = beam.into_iter().fold(0.0_f64, f64::max);
    if (total - 0.0726).abs() > 0.003 || max <= 0.18 || max >= 0.20 {
        return Err(invalid(&format!(
            "unexpected displacement {total} or beam {max}"
        )));
    }
    println!(
        "Bare hull CAD volume {total:.6} m³, peak station beam {:.5} m",
        2.0 * max
    );
    Ok(json!({ "stations": stations, "beamHalf": beam, "volume": volumes }))
}

fn cross_section(wetted: &[Triangle], x: f64) -> (f64, f64) {
    let mut segments = Vec::new();
    for &[a, b, c] in wetted {
        let mut cuts = [(a, b), (b, c), (c, a)]
            .into_iter()
            .filter(|(a, b)| (a[0] < x) != (b[0] < x))
            .map(|(a, b)| {
                let fraction = (x - a[0]) / (b[0] - a[0]);
                [
                    a[1] + fraction * (b[1] - a[1]),
                    a[2] + fraction * (b[2] - a[2]),
                ]
            });
        if let (Some(a), Some(b)) = (cuts.next(), cuts.next()) {
            segments.push([a, b]);
        }
    }
    let width = segments
        .iter()
        .flatten()
        .filter(|point| point[1].abs() < 0.0001)
        .map(|point| point[0].abs())
        .fold(0.0, f64::max);
    let mut levels: Vec<_> = segments
        .iter()
        .flatten()
        .map(|point| point[1].min(0.0))
        .collect();
    levels.push(0.0);
    levels.sort_by(f64::total_cmp);
    levels.dedup();
    let mut area = 0.0;
    let mut crossings = Vec::new();
    // The sectional breadth is linear between consecutive cut vertices.
    for pair in levels.windows(2) {
        let z = (pair[0] + pair[1]) / 2.0;
        crossings.clear();
        crossings.extend(
            segments
                .iter()
                .filter(|[a, b]| (a[1] < z) != (b[1] < z))
                .map(|[a, b]| a[0] + (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1])),
        );
        crossings.sort_by(f64::total_cmp);
        let breadth: f64 = crossings
            .chunks_exact(2)
            .map(|pair| pair[1] - pair[0])
            .sum();
        area += (pair[1] - pair[0]) * breadth;
    }
    (area, width)
}

fn next(lines: &mut impl Iterator<Item = io::Result<String>>) -> io::Result<String> {
    lines
        .next()
        .ok_or_else(|| invalid("unexpected end of file"))?
}

fn integer(value: Option<&str>) -> io::Result<u32> {
    value
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| invalid("expected an integer mesh field"))
}

fn real(value: Option<&str>) -> io::Result<f64> {
    value
        .and_then(|value| value.parse::<f64>().ok())
        .filter(|value| value.is_finite())
        .ok_or_else(|| invalid("expected a finite mesh coordinate"))
}

fn invalid(reason: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("ONRT CAD: {reason}"))
}
