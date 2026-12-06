use crate::{Scratch, onrt_vtk, run};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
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
    // A wall that is not one closed shell is of no use to the solver. It is checked before
    // anything is written, so a failing wall leaves the output as it was.
    let (points, triangles) = wall_mesh(&repaired)?;
    closed_shell(&describe(&points, &triangles))?;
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

/// Corner positions and triangle indices of a binary STL, with identical corners shared.
fn indexed(stl: &[u8]) -> io::Result<(Vec<[f32; 3]>, Vec<u32>)> {
    let Some(header) = stl.get(80..84) else {
        return Err(io::Error::other("Missing binary STL header"));
    };
    let faces = u32::from_le_bytes(header.try_into().unwrap()) as usize;
    if faces == 0 || stl.len() != 84 + 50 * faces {
        return Err(io::Error::other("Invalid binary STL triangle count"));
    }
    let mut points = Vec::new();
    let mut indices = Vec::with_capacity(3 * faces);
    let mut lookup = HashMap::new();
    for triangle in stl[84..].chunks_exact(50) {
        for vertex in triangle[12..48].chunks_exact(12) {
            let point: [f32; 3] = std::array::from_fn(|axis| {
                f32::from_le_bytes(vertex[4 * axis..4 * axis + 4].try_into().unwrap())
            });
            if point.iter().any(|value| !value.is_finite()) {
                return Err(io::Error::other("Nonfinite CFD wall point"));
            }
            let key = point.map(|value| if value == 0.0 { 0 } else { value.to_bits() });
            let next = u32::try_from(points.len()).map_err(io::Error::other)?;
            indices.push(*lookup.entry(key).or_insert_with(|| {
                points.push(point);
                next
            }));
        }
    }
    Ok((points, indices))
}

fn glb_from_stl(stl: &[u8]) -> io::Result<Vec<u8>> {
    let (corners, triangles) = indexed(stl)?;
    let (mut min, mut max) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    let mut points = Vec::with_capacity(12 * corners.len());
    for [east, north, up] in corners {
        // The collision source is Z-up. GLB and the viewer's survey assets are Y-up.
        for (axis, value) in [east, up, -north].into_iter().enumerate() {
            points.extend(value.to_le_bytes());
            min[axis] = min[axis].min(value);
            max[axis] = max[axis].max(value);
        }
    }
    let indices: Vec<u8> = triangles.into_iter().flat_map(u32::to_le_bytes).collect();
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

type Point = [f64; 3];

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// Where the line from `start` to `end` meets the plane of a triangle: the fraction along the
/// line and two barycentric coordinates. Lines parallel to the plane have no crossing.
fn crossing(start: Point, end: Point, [a, b, c]: [Point; 3]) -> Option<[f64; 3]> {
    let (ray, ab, ac) = (sub(end, start), sub(b, a), sub(c, a));
    let normal = cross(ray, ac);
    let scale = dot(ab, normal);
    if scale.abs() <= 1e-12 * (dot(ray, ray) * dot(ab, ab) * dot(ac, ac)).sqrt() {
        return None;
    }
    let offset = sub(start, a);
    let side = cross(offset, ab);
    Some([
        dot(ac, side) / scale,
        dot(offset, normal) / scale,
        dot(ray, side) / scale,
    ])
}

/// Triangle against an axis-aligned box, by separating axes.
fn touches_box(triangle: [Point; 3], low: Point, high: Point) -> bool {
    let half: Point = std::array::from_fn(|axis| 0.5 * (high[axis] - low[axis]));
    let corners = triangle
        .map(|point| std::array::from_fn(|axis| point[axis] - 0.5 * (high[axis] + low[axis])));
    let edges = [
        sub(corners[1], corners[0]),
        sub(corners[2], corners[1]),
        sub(corners[0], corners[2]),
    ];
    let units = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let mut axes = vec![cross(edges[0], edges[1])];
    axes.extend(units);
    for edge in edges {
        axes.extend(units.map(|unit| cross(edge, unit)));
    }
    axes.into_iter().all(|axis| {
        let reach: f64 = (0..3).map(|k| axis[k].abs() * half[k]).sum();
        let along = corners.map(|corner| dot(corner, axis));
        along.into_iter().fold(f64::INFINITY, f64::min) <= reach
            && along.into_iter().fold(f64::NEG_INFINITY, f64::max) >= -reach
    })
}

struct Topology {
    area: f64,
    volume: f64,
    edges: usize,
    /// Edges that two faces do not cross once in each direction.
    open: usize,
    /// Groups of triangles joined through shared edges.
    shells: usize,
    shortest: f64,
    /// Edges that pass through the inside of a triangle holding neither end. A triangle that
    /// shares a point with the edge is not tested, and neither is one that lies in a plane with it.
    pierced: usize,
    /// Points whose faces form more than one fan, so the surface touches itself there.
    pinched: usize,
}

/// The number of fans that the faces around `point` form. Two faces are in one fan when they
/// share an edge that ends at the point. A closed surface has one fan at every point.
fn fans(point: u32, faces: &[[u32; 3]]) -> usize {
    let mut fan: Vec<usize> = (0..faces.len()).collect();
    let root = |fan: &mut Vec<usize>, mut face: usize| {
        while fan[face] != face {
            fan[face] = fan[fan[face]];
            face = fan[face];
        }
        face
    };
    let mut first: HashMap<u32, usize> = HashMap::new();
    for (index, face) in faces.iter().enumerate() {
        for &other in face.iter().filter(|&&corner| corner != point) {
            let seen = *first.entry(other).or_insert(index);
            let (a, b) = (root(&mut fan, seen), root(&mut fan, index));
            fan[a] = b;
        }
    }
    (0..faces.len())
        .filter(|&face| root(&mut fan, face) == face)
        .count()
}

fn topology(points: &[Point], triangles: &[[u32; 3]]) -> Topology {
    let corners_of = |triangle: [u32; 3]| triangle.map(|point| points[point as usize]);
    let mut edges: HashMap<(u32, u32), ([u32; 2], u32)> = HashMap::new();
    let mut shell: Vec<u32> = (0..triangles.len() as u32).collect();
    let root = |shell: &mut Vec<u32>, mut triangle: u32| {
        while shell[triangle as usize] != triangle {
            shell[triangle as usize] = shell[shell[triangle as usize] as usize];
            triangle = shell[triangle as usize];
        }
        triangle
    };
    let (mut area, mut volume) = (0.0, 0.0);
    for (index, &triangle) in triangles.iter().enumerate() {
        let index = index as u32;
        for side in 0..3 {
            let (from, to) = (triangle[side], triangle[(side + 1) % 3]);
            let (uses, first) = edges
                .entry((from.min(to), from.max(to)))
                .or_insert(([0, 0], index));
            uses[usize::from(from > to)] += 1;
            let (a, b) = (root(&mut shell, *first), root(&mut shell, index));
            shell[a as usize] = b;
        }
        let [a, b, c] = corners_of(triangle);
        let normal = cross(sub(b, a), sub(c, a));
        area += 0.5 * dot(normal, normal).sqrt();
        volume += dot(a, cross(b, c)) / 6.0;
    }
    let shells = (0..triangles.len() as u32)
        .filter(|&triangle| root(&mut shell, triangle) == triangle)
        .count();
    let shortest = edges
        .keys()
        .map(|&(a, b)| {
            let edge = sub(points[a as usize], points[b as usize]);
            dot(edge, edge).sqrt()
        })
        .fold(f64::INFINITY, f64::min);

    // Bin triangles on a grid about two edge lengths wide, then test each edge against the
    // triangles nearby that hold neither of its ends.
    let cell = 2.0 * (area / triangles.len() as f64).sqrt();
    let bin = |point: Point| point.map(|value| (value / cell).floor() as i32);
    let bins = |corners: &[Point]| {
        let (mut low, mut high) = (bin(corners[0]), bin(corners[0]));
        for &corner in &corners[1..] {
            for (axis, value) in bin(corner).into_iter().enumerate() {
                low[axis] = low[axis].min(value);
                high[axis] = high[axis].max(value);
            }
        }
        (low[0]..=high[0]).flat_map(move |x| {
            (low[1]..=high[1]).flat_map(move |y| (low[2]..=high[2]).map(move |z| [x, y, z]))
        })
    };
    let mut grid: HashMap<[i32; 3], Vec<u32>> = HashMap::new();
    for (index, &triangle) in triangles.iter().enumerate() {
        for key in bins(&corners_of(triangle)) {
            grid.entry(key).or_default().push(index as u32);
        }
    }
    let mut pierced = HashSet::new();
    for &(from, to) in edges.keys() {
        let ends = [points[from as usize], points[to as usize]];
        for &index in bins(&ends).filter_map(|key| grid.get(&key)).flatten() {
            let triangle = triangles[index as usize];
            if triangle.contains(&from) || triangle.contains(&to) {
                continue;
            }
            if let Some([along, u, v]) = crossing(ends[0], ends[1], corners_of(triangle))
                && [along, 1.0 - along, u, v, 1.0 - u - v]
                    .into_iter()
                    .all(|inside| inside > 1e-9)
            {
                pierced.insert((from, to, index));
            }
        }
    }
    let mut around: HashMap<u32, Vec<[u32; 3]>> = HashMap::new();
    for &triangle in triangles {
        for point in triangle {
            around.entry(point).or_default().push(triangle);
        }
    }
    let pinched = around
        .iter()
        .filter(|&(&point, faces)| fans(point, faces) != 1)
        .count();
    Topology {
        area,
        volume: volume.abs(),
        edges: edges.len(),
        open: edges.values().filter(|(uses, _)| *uses != [1, 1]).count(),
        shells,
        shortest,
        pierced: pierced.len(),
        pinched,
    }
}

/// The points and triangles of a binary STL wall.
fn wall_mesh(stl: &[u8]) -> io::Result<(Vec<Point>, Vec<[u32; 3]>)> {
    let (corners, indices) = indexed(stl)?;
    Ok((
        corners.iter().map(|point| point.map(f64::from)).collect(),
        indices
            .chunks_exact(3)
            .map(|triangle| triangle.try_into().unwrap())
            .collect(),
    ))
}

/// Measure a wall and print what was found.
fn describe(points: &[Point], triangles: &[[u32; 3]]) -> Topology {
    let found = topology(points, triangles);
    println!(
        "Wall: {} points, {} triangles, {:.2} m2, {:.2} m3",
        points.len(),
        triangles.len(),
        found.area,
        found.volume
    );
    println!(
        "Edges: {}, of which {} are not shared by two opposed faces",
        found.edges, found.open
    );
    println!("Shells: {}", found.shells);
    println!("Shortest edge: {:.3} mm", 1e3 * found.shortest);
    println!("Edges piercing a face: {}", found.pierced);
    println!("Points where the surface touches itself: {}", found.pinched);
    found
}

/// Refuse a wall that is not one closed, consistently oriented shell free of self-contact.
fn closed_shell(found: &Topology) -> io::Result<()> {
    if found.open != 0 || found.shells != 1 || found.pierced != 0 || found.pinched != 0 {
        return Err(io::Error::other(
            "The wall is not one closed shell free of self-intersection",
        ));
    }
    Ok(())
}

/// Check that a cleaned wall is one closed, consistently oriented shell that no edge pierces and
/// that touches itself at no point.
/// With an asset's mesh report, also measure the Piccard cabin route against the wall.
pub fn check(wall: &Path, report: Option<&Path>) -> io::Result<()> {
    let (points, triangles) = wall_mesh(&fs::read(wall)?)?;
    let corners_of = |triangle: [u32; 3]| triangle.map(|point| points[point as usize]);
    let found = describe(&points, &triangles);

    if let Some(report) = report {
        let report: Value = serde_json::from_slice(&fs::read(report)?)?;
        let cabin = &report["piccardCabinRoute"];
        let envelope: [f64; 3] =
            serde_json::from_value(cabin["envelopeDimensionsGltfXYZM"].clone())?;
        let route: Vec<[f64; 3]> = serde_json::from_value(cabin["routeGltfXYZM"].clone())?;
        // The report is glTF Y-up. The wall is east, north, up.
        let half = [0.5 * envelope[0], 0.5 * envelope[2], 0.5 * envelope[1]];
        let route: Vec<Point> = route.into_iter().map(|[x, y, z]| [x, -z, y]).collect();
        let blocked = |margin: f64| {
            route.windows(2).any(|leg| {
                let low = std::array::from_fn(|k| leg[0][k].min(leg[1][k]) - half[k] - margin);
                let high = std::array::from_fn(|k| leg[0][k].max(leg[1][k]) + half[k] + margin);
                triangles
                    .iter()
                    .any(|&triangle| touches_box(corners_of(triangle), low, high))
            })
        };
        // The same bisection as the asset report, from its 3 cm margin up to 0.5 m.
        let (mut clear, mut limit) = (0.03, 0.5);
        if blocked(clear) {
            return Err(io::Error::other(
                "The Piccard envelope or its 3 cm margin hits the wall along the cabin route",
            ));
        }
        for _ in 0..12 {
            let middle = 0.5 * (clear + limit);
            if blocked(middle) {
                limit = middle;
            } else {
                clear = middle;
            }
        }
        // Up, down and both ways along the glTF Z axis from the route's end, as in the report.
        let end = route[route.len() - 1];
        let ranges = [
            [0.0, 0.0, 1.0],
            [0.0, 0.0, -1.0],
            [0.0, -1.0, 0.0],
            [0.0, 1.0, 0.0],
        ]
        .map(|ray: Point| {
            let far: Point = std::array::from_fn(|k| end[k] + ray[k]);
            triangles
                .iter()
                .filter_map(|&triangle| crossing(end, far, corners_of(triangle)))
                .filter(|&[along, u, v]| along > 0.0 && u >= 0.0 && v >= 0.0 && u + v <= 1.0)
                .map(|[along, ..]| along)
                .fold(f64::INFINITY, f64::min)
        });
        println!(
            "Cabin route: {clear:.4} m extra clearance on each axis (collision mesh {} m)",
            cabin["collision"]["extraClearanceEachAxisM"]
        );
        println!(
            "Cabin end: {:.4} m up, {:.4} m down, {:.4} and {:.4} m to the sides (collision mesh {})",
            ranges[0],
            ranges[1],
            ranges[2],
            ranges[3],
            cabin["collision"]["endpointUpDownSideRangesM"]
        );
        if ranges.iter().any(|range| !range.is_finite()) {
            return Err(io::Error::other(
                "The cabin route ends outside an enclosure",
            ));
        }
    }
    closed_shell(&found)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CORNERS: [Point; 4] = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
    ];
    const FACES: [[u32; 3]; 4] = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]];

    /// One tetrahedron, then a copy moved by `shift`.
    fn pair(shift: Point) -> (Vec<Point>, Vec<[u32; 3]>) {
        let mut points = CORNERS.to_vec();
        points.extend(CORNERS.map(|corner| std::array::from_fn(|axis| corner[axis] + shift[axis])));
        let mut faces = FACES.to_vec();
        faces.extend(FACES.map(|face| face.map(|corner| corner + 4)));
        (points, faces)
    }

    #[test]
    fn accepts_a_closed_shell() {
        let found = topology(&CORNERS, &FACES);
        assert_eq!((found.open, found.shells, found.pierced), (0, 1, 0));
        assert_eq!(found.edges, 6);
        assert!((found.volume - 1.0 / 6.0).abs() < 1e-12);
        assert!((found.shortest - 1.0).abs() < 1e-12);
    }

    #[test]
    fn counts_open_and_reversed_edges() {
        assert_eq!(topology(&CORNERS, &FACES[..3]).open, 3);
        let mut reversed = FACES;
        reversed[0].swap(1, 2);
        assert_eq!(topology(&CORNERS, &reversed).open, 3);
    }

    #[test]
    fn counts_separate_shells_and_pierced_faces() {
        let (points, faces) = pair([5.0, 0.0, 0.0]);
        let apart = topology(&points, &faces);
        assert_eq!((apart.open, apart.shells, apart.pierced), (0, 2, 0));
        let (points, faces) = pair([0.25, 0.25, -0.5]);
        let through = topology(&points, &faces);
        assert_eq!((through.open, through.shells), (0, 2));
        assert!(through.pierced > 0);
    }

    #[test]
    fn counts_points_where_the_surface_touches_itself() {
        // Two tetrahedra that meet at one corner. Every edge is shared by two opposed faces and no
        // edge pierces a face, yet the corner has two fans of faces.
        let mut points = CORNERS.to_vec();
        points.extend([[-1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0]]);
        let other = |corner: u32| if corner == 0 { 0 } else { corner + 3 };
        let mut faces = FACES.to_vec();
        faces.extend(FACES.map(|face| face.map(other)));
        let found = topology(&points, &faces);
        assert_eq!((found.open, found.pierced, found.pinched), (0, 0, 1));
        assert!(closed_shell(&found).is_err());
        let single = topology(&CORNERS, &FACES);
        assert_eq!(single.pinched, 0);
        assert!(closed_shell(&single).is_ok());
    }

    #[test]
    fn refuses_one_shell_that_touches_itself_at_a_point() {
        // A ring of triangular section whose section shrinks to the single point 0: a cone from
        // that point to the first section, two lengths of tube, and a cone back to the point.
        // It is one shell joined through its edges, closed and free of pierced faces. Only the
        // two fans of faces at point 0 show that it touches itself.
        let points: [Point; 10] = [
            [0.0, 0.0, 0.0],
            [3.0, 2.6, 0.0],
            [3.0, 1.7, 0.5],
            [3.0, 1.7, -0.5],
            [6.6, 0.0, 0.0],
            [5.7, 0.0, 0.5],
            [5.7, 0.0, -0.5],
            [3.0, -2.6, 0.0],
            [3.0, -1.7, 0.5],
            [3.0, -1.7, -0.5],
        ];
        let mut faces: Vec<[u32; 3]> = vec![[0, 2, 1], [0, 3, 2], [0, 1, 3]];
        for section in [1, 4] {
            for (a, b) in [(0, 1), (1, 2), (2, 0)].map(|(a, b)| (section + a, section + b)) {
                faces.extend([[a, b, b + 3], [a, b + 3, a + 3]]);
            }
        }
        faces.extend([[7, 8, 0], [8, 9, 0], [9, 7, 0]]);
        let found = topology(&points, &faces);
        assert_eq!(
            (found.open, found.shells, found.pierced, found.pinched),
            (0, 1, 0, 1)
        );
        assert!(closed_shell(&found).is_err());
    }

    #[test]
    fn counts_the_fans_around_a_point() {
        assert_eq!(fans(0, &[[0, 1, 2], [0, 2, 3], [0, 3, 1]]), 1);
        assert_eq!(
            fans(
                0,
                &[
                    [0, 1, 2],
                    [0, 2, 3],
                    [0, 3, 1],
                    [0, 4, 5],
                    [0, 5, 6],
                    [0, 6, 4]
                ]
            ),
            2
        );
    }

    #[test]
    fn separates_a_triangle_from_a_box_corner() {
        let (low, high) = ([0.0; 3], [1.0; 3]);
        let across = [[1.5, 0.5, 0.5], [0.5, 1.5, 0.5], [0.5, 0.5, 1.5]];
        assert!(touches_box(across, low, high));
        // Its bounding box overlaps the box, but the triangle passes outside the corner.
        let outside = across.map(|corner| corner.map(|value| value + 0.4));
        assert!(!touches_box(outside, low, high));
    }
}
