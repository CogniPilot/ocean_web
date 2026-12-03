use crate::{copy, package};
use serde_json::{Value, json};
use std::f64::consts::{PI, TAU};
use std::fs;
use std::io;
use std::path::Path;

pub fn compare_loads(efd: &Path, foam: &Path, lattice: &Path, as_json: bool) -> io::Result<()> {
    let efd = fs::read_to_string(efd)?;
    let port = efd
        .split_once("ZONE T=\"Port\"")
        .ok_or_else(|| io::Error::other("Missing port propeller data"))?
        .1;
    let port = port.split("\nZONE ").next().unwrap();
    let data = port
        .split_once("DT=")
        .and_then(|(_, rest)| rest.split_once(')'))
        .ok_or_else(|| io::Error::other("Missing port propeller data format"))?
        .1;
    let data = numbers(data.split_whitespace())?;
    if data.is_empty() || data.len() % 5 != 0 {
        return Err(io::Error::other(
            "Expected five blocks of port propeller data",
        ));
    }
    let rows = data.len() / 5;
    let foam_meta = read_json(&foam.join("case.json"))?;
    let lattice_meta = read_json(&lattice.join("rumoca-volume.json"))?;
    let j = number(&foam_meta, "J")?;
    let rpm = positive(&foam_meta, "rpm")?;
    let diameter = positive(&foam_meta, "diameter_m")?;
    let density = positive(&foam_meta, "rho_kg_m3")?;
    let matches: Vec<_> = (0..rows).filter(|&i| close(data[i], j, 1e-8)).collect();
    let &[i] = matches.as_slice() else {
        return Err(io::Error::other(
            "Expected one experimental row at the case advance ratio",
        ));
    };
    if !close(number(&lattice_meta, "J")?, j, 1e-8)
        || !close(number(&lattice_meta, "rpm")?, rpm, 1e-8)
    {
        return Err(io::Error::other(
            "Advance ratio or shaft speed differs between solvers",
        ));
    }
    let measured = [data[rows + i], data[2 * rows + i], data[4 * rows + i]];
    let period = lattice_meta["stepsPerRev"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .filter(|&n| n > 0)
        .ok_or_else(|| io::Error::other("Invalid lattice period"))?;
    let count = period
        .checked_mul(2)
        .ok_or_else(|| io::Error::other("Invalid lattice period"))?;
    let loads = fs::read_to_string(lattice.join("rumoca-loads.csv"))?;
    let mut lines = loads.lines();
    let names: Vec<_> = lines.next().unwrap_or_default().split(',').collect();
    let mut columns = [0; 4];
    for (column, name) in columns.iter_mut().zip(["step", "revolutions", "KT", "KQ"]) {
        *column = names
            .iter()
            .position(|&candidate| candidate == name)
            .ok_or_else(|| io::Error::other(format!("Missing lattice column {name}")))?;
    }
    let loads = lines
        .filter(|line| !line.trim().is_empty())
        .map(|line| numbers(line.split(',')))
        .collect::<io::Result<Vec<_>>>()?;
    let windows = tail(
        &loads,
        count,
        "Need two complete, consecutive revolutions after the shaft ramp",
    )?;
    if windows.iter().any(|row| row.len() != names.len())
        || windows[0][columns[1]] < 0.5
        || windows.last().unwrap()[columns[0]] != number(&lattice_meta, "steps")?
        || !consecutive(windows, columns[0])
    {
        return Err(io::Error::other(
            "Need two complete, consecutive revolutions after the shaft ramp",
        ));
    }
    let mut reference = [0.0; 3];
    let mut reference_previous = [0.0; 3];
    let mut prediction = [0.0; 3];
    let mut prediction_previous = [0.0; 3];
    let mut components = Vec::with_capacity(2);
    for (channel, name, power, sign) in [(0, "force", 4, -1.0), (1, "moment", 5, 1.0)] {
        let history =
            fs::read_to_string(foam.join(format!("postProcessing/shaftLoads/0/{name}.dat")))?;
        let history = history
            .lines()
            .map(|line| line.split('#').next().unwrap_or_default())
            .filter(|line| !line.trim().is_empty())
            .map(|line| numbers(line.split_whitespace()))
            .collect::<io::Result<Vec<_>>>()?;
        let windows_foam = tail(
            &history,
            40,
            "Need two consecutive 20-iteration OpenFOAM windows",
        )?;
        if windows_foam.iter().any(|row| row.len() < 8) || !consecutive(windows_foam, 0) {
            return Err(io::Error::other(
                "Need two consecutive 20-iteration OpenFOAM windows",
            ));
        }
        let (before, after) = windows_foam.split_at(20);
        let scale = sign / (density * (rpm / 60.0).powi(2) * diameter.powi(power));
        let [total, pressure, viscous] = [1, 4, 7].map(|column| mean(after, column) * scale);
        if !close(pressure + viscous, total, 1e-8) {
            return Err(io::Error::other(
                "Pressure and viscous contributions do not sum to the reported total",
            ));
        }
        components.push(json!({"pressure":pressure,"viscous":viscous}));
        reference[channel] = total;
        reference_previous[channel] = mean(before, 1) * scale;
        prediction[channel] = mean(&windows[period..], columns[channel + 2]);
        prediction_previous[channel] = mean(&windows[..period], columns[channel + 2]);
    }
    for values in [
        &mut reference,
        &mut reference_previous,
        &mut prediction,
        &mut prediction_previous,
    ] {
        values[2] = j * values[0] / (TAU * values[1]);
        if !values.iter().all(|value| value.is_finite()) {
            return Err(io::Error::other("Nonfinite propeller load or efficiency"));
        }
    }
    if as_json {
        let row = |[kt, kq, efficiency]: [f64; 3]| json!({"KT":kt,"KQ":kq,"eta":efficiency});
        let report = json!({"J":j,"simulation_rpm":rpm,"IIHR":row(measured),"OpenFOAM":row(reference),
            "Rumoca":row(prediction),"OpenFOAM_components":{"KT":components[0],"KQ":components[1]},
            "previous_20_iterations_OpenFOAM":row(reference_previous),
            "previous_revolution_Rumoca":row(prediction_previous)});
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        for (channel, name) in ["KT", "KQ", "eta"].into_iter().enumerate() {
            let [efd, foam, rumoca] = [measured[channel], reference[channel], prediction[channel]];
            println!(
                "J={j} {name}  IIHR {efd:.5}  OpenFOAM {foam:.5} ({:+.2}%)  Rumoca {rumoca:.5} ({:+.2}%)",
                100.0 * (foam / efd - 1.0),
                100.0 * (rumoca / efd - 1.0)
            );
        }
    }
    Ok(())
}

pub fn prepare_transient(steady: &Path, output: &Path, gpu: bool) -> io::Result<()> {
    let mut meta = read_json(&steady.join("case.json"))?;
    let diameter = positive(&meta, "diameter_m")?;
    let turn = 60.0 / positive(&meta, "rpm")?;
    let speed = number(&meta, "J")? * diameter / turn;
    let density = positive(&meta, "rho_kg_m3")?;
    let original_velocity = fs::read_to_string(steady.join("0/U"))?;
    let (velocity_header, _) = original_velocity
        .split_once("internalField")
        .ok_or_else(|| io::Error::other("Missing inlet velocity field"))?;
    let schemes = fs::read_to_string(steady.join("system/fvSchemes"))?;
    fs::create_dir_all(
        output
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new(".")),
    )?;
    fs::create_dir(output)?;
    let result = (|| {
        for directory in ["0", "system", "constant/triSurface"] {
            package::copy_tree(&steady.join(directory), &output.join(directory))?;
        }
        for file in [
            "constant/transportProperties",
            "constant/turbulenceProperties",
        ] {
            copy(&steady.join(file), &output.join(file))?;
        }
        let mut vertices = Vec::new();
        let mut blocks = Vec::new();
        let mut inlet = Vec::new();
        let mut outlet = Vec::new();
        let mut sides = Vec::new();
        let mut arcs = Vec::new();
        for x in [-3, 6] {
            for radius in [2.0_f64.sqrt() * 0.75, 2.0] {
                for k in 0..4 {
                    let a = f64::from(2 * k + 1) * PI / 4.0;
                    vertices.push(format!("({x} {} {})", radius * a.cos(), radius * a.sin()));
                }
            }
        }
        let mut quads = vec![[0, 1, 2, 3]];
        for i in 0..4 {
            let j = (i + 1) % 4;
            quads.push([i, i + 4, j + 4, j]);
            sides.push(list([i + 4, j + 4, j + 12, i + 12]));
            let a = (i + 1) as f64 * PI / 2.0;
            for (x, offset) in [(-3, 4), (6, 12)] {
                arcs.push(format!(
                    "arc {} {} ({x} {} {})",
                    i + offset,
                    j + offset,
                    2.0 * a.cos(),
                    2.0 * a.sin()
                ));
            }
        }
        for (i, quad) in quads.into_iter().enumerate() {
            let far = quad.map(|index| index + 8);
            blocks.push(format!(
                "hex {} ({} 12 72) simpleGrading (1 1 1)",
                list(quad.into_iter().chain(far)),
                if i == 0 { 12 } else { 10 }
            ));
            inlet.push(list(quad.into_iter().rev()));
            outlet.push(list(far));
        }
        write_dict(
            output,
            "system/blockMeshDict",
            &format!(
                "scale {diameter};\nvertices ({});\nblocks ({});\nedges ({});\nboundary (inlet {{type patch; faces ({});}}\n  outlet {{type patch; faces ({});}}\n  sides {{type patch; faces ({});}});",
                vertices.join(" "),
                blocks.join(" "),
                arcs.join(" "),
                inlet.join(" "),
                outlet.join(" "),
                sides.join(" ")
            ),
        )?;
        const TURNS: u32 = 12;
        const STEPS: u32 = 240;
        const FRAMES: u32 = 8;
        let profile = (0..=16)
            .map(|step| {
                let t = f64::from(step) / 16.0;
                (t * turn, t * t * (3.0 - 2.0 * t))
            })
            .chain([(turn * f64::from(TURNS + 1), 1.0)])
            .collect::<Vec<_>>();
        let omega = profile
            .iter()
            .map(|(t, f)| format!("({t:.11e} {:.11e})", -TAU / turn * f))
            .collect::<Vec<_>>()
            .join(" ");
        write_dict(
            output,
            "constant/dynamicMeshDict",
            &format!(
                "dynamicFvMesh dynamicMotionSolverFvMesh;\nmotionSolverLibs (fvMotionSolvers); motionSolver solidBody;\nsolidBodyMotionFunction rotatingMotion; origin (0 0 0); axis (1 0 0);\nomega table ({omega});"
            ),
        )?;
        let inlet = profile
            .iter()
            .map(|(t, f)| format!("({t:.11e} ({:.11e} 0 0))", speed * f))
            .collect::<Vec<_>>()
            .join(" ");
        fs::write(
            output.join("0/U"),
            format!(
                "{velocity_header}\ninternalField uniform (0 0 0);\nboundaryField {{\n inlet {{ type uniformFixedValue; uniformValue table ({inlet}); value uniform (0 0 0); }}\n outlet {{ type zeroGradient; }}\n sides {{ type slip; }}\n propeller {{ type movingWallVelocity; value uniform (0 0 0); }}\n}}\n"
            ),
        )?;
        let libraries = if gpu {
            "\nlibs (\"libonrtOpenCL.so\");"
        } else {
            ""
        };
        write_dict(
            output,
            "system/controlDict",
            &format!(
                "application pimpleFoam; startFrom startTime; startTime 0;\nstopAt endTime; endTime {:.14e}; deltaT {:.14e};\nwriteControl timeStep; writeInterval {};\ntimePrecision 10; writeFormat binary; runTimeModifiable false;\nfunctions {{ shaftLoads {{type forces; libs (forces); patches (propeller); rho rhoInf;\n rhoInf {density}; CofR (0 0 0); writeControl timeStep; writeInterval 1; }} }}{libraries}",
                turn * f64::from(TURNS),
                turn / f64::from(STEPS),
                STEPS / FRAMES
            ),
        )?;
        fs::write(
            output.join("system/fvSchemes"),
            schemes
                .replace("steadyState;", "backward;")
                .replace("bounded Gauss", "Gauss"),
        )?;
        let solver = if gpu { "OpenCL" } else { "smoothSolver" };
        write_dict(
            output,
            "system/fvSolution",
            &format!(
                "solvers {{\n p {{solver GAMG; smoother GaussSeidel; tolerance 1e-7; relTol 0.05;}}\n pFinal {{$p; relTol 0;}}\n \"(U|k|omega).*\" {{solver {solver}; smoother symGaussSeidel; tolerance 1e-7; relTol 0.05;}}\n}}\nPIMPLE {{correctPhi no; nOuterCorrectors 2; nCorrectors 1; nNonOrthogonalCorrectors 1;}}"
            ),
        )?;
        write_dict(
            output,
            "system/decomposeParDict",
            "numberOfSubdomains 4; method scotch;",
        )?;
        for (key, value) in [
            ("stepsPerTurn", json!(STEPS)),
            ("framesPerTurn", json!(FRAMES)),
            ("runPeriods", json!(TURNS)),
            ("startsFromRest", json!(true)),
            ("inletRampSeconds", json!(turn)),
        ] {
            meta[key] = value;
        }
        if gpu {
            meta["linearSolver"] = json!("OpenCL velocity and turbulence, GAMG pressure");
        }
        fs::write(
            output.join("case.json"),
            serde_json::to_string_pretty(&meta)? + "\n",
        )
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(output);
    }
    result
}

fn write_dict(root: &Path, file: &str, body: &str) -> io::Result<()> {
    let name = Path::new(file).file_name().unwrap().to_string_lossy();
    fs::write(
        root.join(file),
        format!(
            "FoamFile {{ version 2.0; format ascii; class dictionary; object {name}; }}\n{body}\n"
        ),
    )
}

fn list(indices: impl IntoIterator<Item = usize>) -> String {
    let indices: Vec<_> = indices.into_iter().map(|i| i.to_string()).collect();
    format!("({})", indices.join(" "))
}

fn read_json(path: &Path) -> io::Result<Value> {
    Ok(serde_json::from_reader(fs::File::open(path)?)?)
}

fn number(value: &Value, key: &str) -> io::Result<f64> {
    value[key]
        .as_f64()
        .filter(|x| x.is_finite())
        .ok_or_else(|| io::Error::other(format!("Missing or invalid {key}")))
}

fn positive(value: &Value, key: &str) -> io::Result<f64> {
    let x = number(value, key)?;
    if x <= 0.0 {
        return Err(io::Error::other(format!("{key} must be positive")));
    }
    Ok(x)
}

fn numbers<'a>(tokens: impl Iterator<Item = &'a str>) -> io::Result<Vec<f64>> {
    tokens
        .map(|token| {
            token
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|x| x.is_finite())
                .ok_or_else(|| io::Error::other(format!("Invalid number {token:?}")))
        })
        .collect()
}

fn tail<'a, T>(rows: &'a [T], count: usize, message: &str) -> io::Result<&'a [T]> {
    rows.len()
        .checked_sub(count)
        .map(|start| &rows[start..])
        .ok_or_else(|| io::Error::other(message.to_owned()))
}

fn consecutive(rows: &[Vec<f64>], column: usize) -> bool {
    rows.windows(2)
        .all(|pair| pair[1][column] - pair[0][column] == 1.0)
}

fn mean(rows: &[Vec<f64>], column: usize) -> f64 {
    rows.iter().map(|row| row[column]).sum::<f64>() / rows.len() as f64
}

fn close(a: f64, b: f64, absolute: f64) -> bool {
    (a - b).abs() <= absolute + 1e-5 * b.abs()
}
