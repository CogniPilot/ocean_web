use serde_json::json;
use std::fs;
use std::io;
use std::path::Path;

const LENGTH: f64 = 3.048;
const SCALE: f64 = LENGTH / 5.72;
const DRAFT: f64 = 0.248 * SCALE;

// Figure 4c running sinkage measured at the perpendiculars.
const FORWARD: f64 = 0.0093;
const AFT: f64 = 0.0024;

type Point = [f64; 3];
type Triangle = [Point; 3];
type Segment = [Point; 2];

struct Hull {
    points: Vec<Point>,
    nx: usize,
    ny: usize,
}

impl Hull {
    fn read(path: &Path) -> io::Result<Self> {
        let file = fs::read_to_string(path)?;
        let mut fields = file.split_whitespace();
        let [blocks, nx, ny, nz] = [
            dimension(&mut fields)?,
            dimension(&mut fields)?,
            dimension(&mut fields)?,
            dimension(&mut fields)?,
        ];
        let count = nx.checked_mul(ny).ok_or_else(invalid)?;
        let data = fields.map(number).collect::<io::Result<Vec<_>>>()?;
        if blocks != 1 || nz != 1 || nx < 2 || ny < 2 || count.checked_mul(3) != Some(data.len()) {
            return Err(invalid());
        }
        let points = (0..count)
            .map(|i| {
                [
                    SCALE * data[i],
                    SCALE * data[count + i],
                    SCALE * data[2 * count + i] - DRAFT,
                ]
            })
            .collect();
        Ok(Self { points, nx, ny })
    }

    fn surface(&self, forward: f64, aft: f64, datum: f64) -> Vec<Triangle> {
        let at = |index| {
            let [x, y, z] = self.points[index];
            [x, y, z - (forward + (aft - forward) * x / LENGTH) - datum]
        };
        let mut faces = Vec::with_capacity(2 * (self.nx - 1) * (self.ny - 1));
        for j in 0..self.ny - 1 {
            for i in 0..self.nx - 1 {
                let a = j * self.nx + i;
                let [a, b, c, d] = [a, a + 1, a + self.nx + 1, a + self.nx].map(at);
                faces.extend([[a, b, c], [a, c, d]]);
            }
        }
        faces
    }
}

struct Geometry {
    stations: [f64; 7],
    beam: [f64; 7],
    volume: [f64; 12],
}

fn geometry(surface: &[Triangle]) -> io::Result<Geometry> {
    let wetted: Vec<_> = surface
        .iter()
        .filter_map(|face| {
            let polygon = clip(face, 2, 0.0, -1.0);
            (!polygon.is_empty()).then_some(polygon)
        })
        .collect();
    if wetted.is_empty() {
        return Err(io::Error::other("The hull has no submerged triangles"));
    }
    let (mut start, mut end) = (f64::INFINITY, f64::NEG_INFINITY);
    for [x, _, _] in wetted.iter().flatten() {
        start = start.min(*x);
        end = end.max(*x);
    }
    let planes: [f64; 7] = std::array::from_fn(|index| start + (end - start) * index as f64 / 6.0);
    let line = waterline(surface);
    let stations = std::array::from_fn(|index| LENGTH / 2.0 - planes[6 - index]);
    let beam = std::array::from_fn(|index| beam_at(&line, planes[6 - index]));
    let mut volume = [0.0; 12];
    for (value, bounds) in volume[..6].iter_mut().rev().zip(planes.windows(2)) {
        let strip: f64 = wetted
            .iter()
            .map(|face| volume_of_half(&clip(&clip(face, 0, bounds[0], 1.0), 0, bounds[1], -1.0)))
            .sum();
        *value = 2.0 * strip.abs();
    }
    Ok(Geometry {
        stations,
        beam,
        volume,
    })
}

fn intersect(a: Point, b: Point, axis: usize, position: f64) -> Point {
    let fraction = (position - a[axis]) / (b[axis] - a[axis]);
    std::array::from_fn(|index| a[index] + fraction * (b[index] - a[index]))
}

fn clip(face: &[Point], axis: usize, position: f64, direction: f64) -> Vec<Point> {
    let Some(&last) = face.last() else {
        return Vec::new();
    };
    let mut clipped = Vec::new();
    let inside = |point: Point| direction * (point[axis] - position) >= 0.0;
    let mut a = last;
    for &b in face {
        if inside(a) != inside(b) {
            clipped.push(intersect(a, b, axis, position));
        }
        if inside(b) {
            clipped.push(b);
        }
        a = b;
    }
    clipped
}

fn volume_of_half(face: &[Point]) -> f64 {
    let Some((&a, rest)) = face.split_first() else {
        return 0.0;
    };
    // Integrate z*n_z over the clipped surface. The waterline cap and vertical cuts contribute zero.
    rest.windows(2)
        .map(|triangle| {
            let [b, c] = [triangle[0], triangle[1]];
            let area_twice = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            area_twice * (a[2] + b[2] + c[2]) / 6.0
        })
        .sum()
}

fn waterline(faces: &[Triangle]) -> Vec<Segment> {
    faces
        .iter()
        .filter_map(|&[a, b, c]| {
            let mut points = [(a, b), (b, c), (c, a)]
                .into_iter()
                .filter(|(a, b)| (a[2] < 0.0) != (b[2] < 0.0))
                .map(|(a, b)| intersect(a, b, 2, 0.0));
            let (a, b) = (points.next()?, points.next()?);
            Some(if a[0] <= b[0] { [a, b] } else { [b, a] })
        })
        .collect()
}

fn beam_at(line: &[Segment], x: f64) -> f64 {
    line.iter()
        .filter(|[a, b]| a[0] <= x && x <= b[0] && a[0] < b[0])
        .map(|&[a, b]| intersect(a, b, 0, x)[1])
        .reduce(f64::max)
        .unwrap_or_default()
}

pub fn prepare(work: &Path) -> io::Result<()> {
    let hull = Hull::read(&work.join("5415_static.net"))?;
    let nominal: f64 = geometry(&hull.surface(0.0, 0.0, 0.0))?.volume.iter().sum();
    if (nominal - 0.0858).abs() > 0.05 * nominal.max(0.0858) {
        return Err(io::Error::other(format!(
            "Unexpected submerged volume {nominal} m³ at nominal draft"
        )));
    }
    let running = geometry(&hull.surface(FORWARD, AFT, 0.0))?;
    let volume: f64 = running.volume.iter().sum();
    println!("Nominal submerged volume {nominal:.5} m³\nRunning submerged volume {volume:.5} m³");
    let profile = fs::read_to_string(work.join("profile-Fr028.dat"))?;
    let mut probes = Vec::new();
    for row in profile.lines().skip(1) {
        let (fraction, elevation) = row
            .split_once(',')
            .ok_or_else(|| io::Error::other("Expected station and elevation"))?;
        let fraction = number(fraction)?;
        let elevation = number(elevation)?;
        let x = LENGTH * fraction;
        // Convert the workshop profile to the undisturbed water datum.
        let z = LENGTH * elevation - (FORWARD + (AFT - FORWARD) * fraction);
        let y = beam_at(&waterline(&hull.surface(FORWARD, AFT, z)), x);
        if y <= 0.0 {
            return Err(io::Error::other(format!(
                "Wave probe at station {fraction} has no hull intersection"
            )));
        }
        probes.push([LENGTH / 2.0 - x, y, z]);
    }
    if probes.is_empty() {
        return Err(io::Error::other(
            "The workshop wave profile has no measurements",
        ));
    }
    fs::write(
        work.join("profile-probes.json"),
        serde_json::to_vec(&probes)?,
    )?;
    fs::write(
        work.join("geometry.json"),
        serde_json::to_vec(&json!({
            "stations": running.stations, "beamHalf": running.beam, "volume": running.volume,
        }))?,
    )
}

fn number(text: &str) -> io::Result<f64> {
    let value: f64 = text.trim().parse().map_err(io::Error::other)?;
    if value.is_finite() {
        Ok(value)
    } else {
        Err(invalid())
    }
}

fn dimension(fields: &mut std::str::SplitWhitespace<'_>) -> io::Result<usize> {
    fields
        .next()
        .and_then(|value| value.parse().ok())
        .ok_or_else(invalid)
}

fn invalid() -> io::Error {
    io::Error::other("Expected the single-block 5415 workshop hull surface")
}
