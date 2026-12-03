use crate::{Scratch, onrt_vtk, run};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io;
use std::path::Path;
use std::process::Command;

pub fn clean(source: &Path, output: &Path, spacing: &str, half_thickness: &str) -> io::Result<()> {
    let stage = Scratch::in_directory(output, ".cfd-wall")?;
    let raw = stage.0.join("raw.stl");
    let wall = stage.0.join("wall.stl");
    let glb = stage.0.join("wall.glb");
    let data: Value = serde_json::from_slice(&fs::read(source)?)?;
    let positions: Vec<f32> = serde_json::from_value(data["positions"].clone())?;
    let indices: Vec<usize> = serde_json::from_value(data["indices"].clone())?;
    if positions.is_empty()
        || positions.len() % 3 != 0
        || indices.is_empty()
        || indices.len() % 3 != 0
        || indices.iter().any(|&index| index >= positions.len() / 3)
        || positions.iter().any(|value| !value.is_finite())
    {
        return Err(io::Error::other(
            "Expected finite XYZ positions and indexed triangles",
        ));
    }
    let count = u32::try_from(indices.len() / 3).map_err(io::Error::other)?;
    let mut stl = vec![0_u8; 80];
    stl.extend(count.to_le_bytes());
    for triangle in indices.chunks_exact(3) {
        stl.extend([0; 12]);
        for &index in triangle {
            for value in &positions[3 * index..3 * index + 3] {
                stl.extend(value.to_le_bytes());
            }
        }
        stl.extend([0; 2]);
    }
    fs::write(&raw, stl)?;
    let program = if let Some(path) = env::var_os("CLEAN_CFD_SURFACE") {
        path.into()
    } else {
        onrt_vtk::tool("clean-cfd-surface")?
    };
    run(Command::new(program)
        .arg(raw)
        .arg(&wall)
        .arg(spacing)
        .arg(half_thickness))?;
    let repaired = fs::read(&wall)?;
    fs::write(&glb, glb_from_stl(&repaired)?)?;
    let matrix = stage.0.join("wall.mat");
    write_enu_matrix(&matrix, &repaired)?;
    fs::rename(matrix, output.join("wall.mat"))?;
    fs::rename(wall, output.join("wall.stl"))?;
    fs::rename(glb, output.join("wall.glb"))
}

/// Modelica reads each ENU corner as a row of the column-major MAT v4 matrix P.
fn write_enu_matrix(path: &Path, stl: &[u8]) -> io::Result<()> {
    use std::io::{BufWriter, Write};
    let faces = (stl.len() - 84) / 50;
    let rows = i32::try_from(3 * faces).map_err(io::Error::other)?;
    let mut file = BufWriter::new(fs::File::create(path)?);
    for word in [0_i32, rows, 3, 0, 2] {
        file.write_all(&word.to_le_bytes())?;
    }
    file.write_all(b"P\0")?;
    for axis in 0..3 {
        for triangle in stl[84..].chunks_exact(50) {
            for vertex in triangle[12..48].chunks_exact(12) {
                let bytes = vertex[4 * axis..4 * axis + 4].try_into().unwrap();
                file.write_all(&f64::from(f32::from_le_bytes(bytes)).to_le_bytes())?;
            }
        }
    }
    file.flush()
}

fn glb_from_stl(stl: &[u8]) -> io::Result<Vec<u8>> {
    let Some(header) = stl.get(80..84) else {
        return Err(io::Error::other("Missing binary STL header"));
    };
    let faces = u32::from_le_bytes(header.try_into().unwrap()) as usize;
    if faces == 0 || stl.len() != 84 + 50 * faces {
        return Err(io::Error::other("Invalid binary STL triangle count"));
    }
    let mut points = Vec::new();
    let mut indices = Vec::new();
    let mut lookup = HashMap::new();
    let (mut min, mut max) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    for triangle in stl[84..].chunks_exact(50) {
        for vertex in triangle[12..48].chunks_exact(12) {
            let [east, north, up] = std::array::from_fn(|axis| {
                f32::from_le_bytes(vertex[4 * axis..4 * axis + 4].try_into().unwrap())
            });
            // The collision source is Z-up. GLB and the viewer's survey assets are Y-up.
            let point = [east, up, -north];
            if point.iter().any(|value| !value.is_finite()) {
                return Err(io::Error::other("Nonfinite CFD wall point"));
            }
            let key = point.map(|value| if value == 0.0 { 0 } else { value.to_bits() });
            let index = *lookup.entry(key).or_insert_with(|| {
                let index = points.len() / 12;
                for (axis, value) in point.into_iter().enumerate() {
                    points.extend(value.to_le_bytes());
                    min[axis] = min[axis].min(value);
                    max[axis] = max[axis].max(value);
                }
                index
            });
            indices.extend(
                u32::try_from(index)
                    .map_err(io::Error::other)?
                    .to_le_bytes(),
            );
        }
    }
    let vertex_bytes = points.len();
    let index_bytes = indices.len();
    let document = json!({
        "asset":{"version":"2.0","generator":"Ocean Web CFD surface cleanup"},
        "scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],
        "meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}],
        "buffers":[{"byteLength":vertex_bytes+index_bytes}],
        "bufferViews":[
            {"buffer":0,"byteLength":vertex_bytes,"target":34962},
            {"buffer":0,"byteOffset":vertex_bytes,"byteLength":index_bytes,"target":34963}
        ],
        "accessors":[
            {"bufferView":0,"componentType":5126,"count":vertex_bytes/12,"type":"VEC3","min":min,"max":max},
            {"bufferView":1,"componentType":5125,"count":index_bytes/4,"type":"SCALAR"}
        ]
    });
    let mut metadata = serde_json::to_vec(&document)?;
    metadata.resize(metadata.len().next_multiple_of(4), b' ');
    points.extend(indices);
    let mut glb = Vec::new();
    for word in [
        0x4654_6c67,
        2,
        u32::try_from(28 + metadata.len() + points.len()).map_err(io::Error::other)?,
        metadata.len() as u32,
        0x4e4f_534a,
    ] {
        glb.extend(word.to_le_bytes());
    }
    glb.extend(metadata);
    glb.extend((points.len() as u32).to_le_bytes());
    glb.extend(0x004e_4942_u32.to_le_bytes());
    glb.extend(points);
    Ok(glb)
}
