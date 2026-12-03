use super::{AXES, Grid, MAX_ITERATIONS, atomic_write, inlet, input, invalid};
use crate::{Scratch, copy, run};
use libloading::Library;
use regex_lite::Regex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::env;
use std::ffi::{CString, c_char, c_int, c_void};
use std::fs;
use std::io;
use std::path::Path;
use std::process::Command;
use std::ptr;
use std::time::Instant;

const SOURCE: &str = "scripts/harbor-flow";
const MODEL: &str = "HarborCurrentSolver";
const FMI_HEADERS: &str =
    ".deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers";

pub fn build(output: &Path, headers: Option<&Path>) -> io::Result<()> {
    let platform = platform()?;
    let headers = headers
        .unwrap_or_else(|| Path::new(FMI_HEADERS))
        .canonicalize()?;
    let source = Path::new(SOURCE);
    let implementation = fs::read_to_string(source.join("fmu.c"))?;
    let token = implementation
        .lines()
        .find_map(|line| line.strip_prefix("#define TOKEN \""))
        .and_then(|token| token.strip_suffix('"'))
        .filter(|token| {
            token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .ok_or_else(|| invalid("FMU token"))?;

    let parent = output.parent().unwrap_or_else(|| Path::new("."));
    let stage = Scratch::in_directory(parent, ".build-harbor")?;
    let work = stage.0.canonicalize()?;
    fs::create_dir_all(work.join(format!("binaries/{platform}")))?;
    let library = work.join(format!("binaries/{platform}/{MODEL}.so"));
    let types = fs::read_to_string(headers.join("fmi3FunctionTypes.h"))?;
    let signatures =
        Regex::new(r"typedef\s+(fmi3Status|fmi3Instance|void)\s+(fmi3\w+)TYPE\s*\(([^;]*)\);")
            .unwrap();
    let implemented = Regex::new(r"\b(fmi3\w+)\s*\(").unwrap();
    let implementing: std::collections::HashSet<_> = implemented
        .captures_iter(&implementation)
        .map(|capture| capture.get(1).unwrap().as_str())
        .collect();
    let mut stubs = String::from("#include \"fmi3Functions.h\"\n");
    for capture in signatures.captures_iter(&types) {
        let [result, name, parameters] = capture.extract().1;
        if implementing.contains(name) {
            continue;
        }
        let body = match result {
            "fmi3Status" => "return fmi3Error;",
            "fmi3Instance" => "return NULL;",
            _ => "",
        };
        stubs.push_str(&format!("{result} {name}({parameters}) {{ {body} }}\n"));
    }
    let stub_file = work.join("sources/unsupported.c");
    fs::create_dir_all(stub_file.parent().unwrap())?;
    fs::write(&stub_file, stubs)?;
    run(
        Command::new(env::var_os("CC").unwrap_or_else(|| "cc".into()))
            .args(["-O3", "-DNDEBUG", "-std=c99", "-fPIC", "-shared", "-I"])
            .arg(&headers)
            .arg(source.join("fmu.c"))
            .arg(stub_file)
            .args(["-lm", "-o"])
            .arg(library),
    )?;

    for name in ["fmu.c", "solver.c"] {
        copy(&source.join(name), &work.join("sources").join(name))?;
    }
    copy(
        &headers.join("LICENSE.txt"),
        &work.join("documentation/licenses/FMI-headers.txt"),
    )?;
    fs::write(work.join("modelDescription.xml"), model_description(token)?)?;
    let archive = work.join("harbor.fmu");
    run(Command::new("zip").current_dir(&work).args([
        "-q",
        "-r",
        "harbor.fmu",
        "modelDescription.xml",
        "binaries",
        "sources",
        "documentation",
    ]))?;
    fs::rename(archive, output)
}

fn model_description(token: &str) -> io::Result<String> {
    use std::fmt::Write;
    let mut xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<fmiModelDescription fmiVersion=\"3.0\" modelName=\"{MODEL}\" instantiationToken=\"{token}\">\n\
         <CoSimulation modelIdentifier=\"{MODEL}\" canHandleVariableCommunicationStepSize=\"true\"/>\n<ModelVariables>\n"
    );
    let sizes = [74, 68, 26];
    let cells = sizes.iter().product();
    let variables = [
        ("time", 1),
        (AXES[0], sizes[0] + 1),
        (AXES[1], sizes[1] + 1),
        (AXES[2], sizes[2] + 1),
        ("wallMask", cells),
        ("incident", 3),
        ("velocityEast", cells),
        ("velocityNorth", cells),
        ("velocityUp", cells),
        ("relativeUpdateRms", 1),
        ("divergenceRms", 1),
        ("iterations", 1),
        ("pressureIterations", 1),
        ("converged", 1),
    ];
    for (reference, (name, size)) in variables.into_iter().enumerate() {
        let kind = match reference {
            13 => "Boolean",
            11..=12 => "Int32",
            _ => "Float64",
        };
        let attributes = match reference {
            0 => "causality=\"independent\" variability=\"continuous\"".into(),
            1..=5 => format!(
                "causality=\"parameter\" variability=\"fixed\" initial=\"exact\" start=\"0{}\"",
                " 0".repeat(size - 1)
            ),
            _ => "causality=\"output\" variability=\"discrete\" initial=\"calculated\"".into(),
        };
        write!(
            xml,
            "<{kind} name=\"{name}\" valueReference=\"{reference}\" {attributes}"
        )
        .map_err(io::Error::other)?;
        if size > 1 {
            writeln!(xml, "><Dimension start=\"{size}\"/></{kind}>").map_err(io::Error::other)?;
        } else {
            xml.push_str("/>\n");
        }
    }
    xml.push_str("</ModelVariables>\n<ModelStructure>\n");
    for tag in ["Output", "InitialUnknown"] {
        for reference in 6..variables.len() {
            writeln!(xml, "<{tag} valueReference=\"{reference}\"/>").map_err(io::Error::other)?;
        }
    }
    xml.push_str("</ModelStructure>\n</fmiModelDescription>\n");
    Ok(xml)
}

fn platform() -> io::Result<String> {
    if cfg!(all(
        target_os = "linux",
        any(target_arch = "x86_64", target_arch = "aarch64")
    )) {
        return Ok(format!("{}-linux", env::consts::ARCH));
    }
    Err(io::Error::other(
        "The legacy harbor FMU runs on x86-64 and ARM64 Linux",
    ))
}

fn entry(archive: &Path, name: &str) -> io::Result<Vec<u8>> {
    let output = Command::new("unzip")
        .arg("-p")
        .arg(archive)
        .arg(name)
        .output()?;
    if !output.status.success() {
        return Err(io::Error::other(format!(
            "Read {name} from {}: {}",
            archive.display(),
            String::from_utf8_lossy(&output.stderr)
        )));
    }
    Ok(output.stdout)
}

type Instance = *mut c_void;
type Status = c_int;
type Logger = unsafe extern "C" fn(Instance, Status, *const c_char, *const c_char);
type Intermediate =
    unsafe extern "C" fn(Instance, f64, bool, bool, bool, bool, *mut bool, *mut f64);
type Instantiate = unsafe extern "C" fn(
    *const c_char,
    *const c_char,
    *const c_char,
    bool,
    bool,
    bool,
    bool,
    *const u32,
    usize,
    Instance,
    Option<Logger>,
    Option<Intermediate>,
) -> Instance;
type Free = unsafe extern "C" fn(Instance);
type Lifecycle = unsafe extern "C" fn(Instance) -> Status;
type SetReal = unsafe extern "C" fn(Instance, *const u32, usize, *const f64, usize) -> Status;
type Get<T> = unsafe extern "C" fn(Instance, *const u32, usize, *mut T, usize) -> Status;
type Enter = unsafe extern "C" fn(Instance, bool, f64, f64, bool, f64) -> Status;
type Step = unsafe extern "C" fn(
    Instance,
    f64,
    f64,
    bool,
    *mut bool,
    *mut bool,
    *mut bool,
    *mut f64,
) -> Status;

struct Session<'a> {
    handle: Instance,
    library: &'a Library,
    free: Free,
    references: HashMap<&'a str, u32>,
}

impl<'a> Session<'a> {
    fn new(library: &'a Library, description: &'a roxmltree::Document<'a>) -> io::Result<Self> {
        let root = description.root_element();
        let token = CString::new(
            root.attribute("instantiationToken")
                .ok_or_else(|| invalid("FMU token"))?,
        )?;
        let vars = root
            .children()
            .find(|node| node.has_tag_name("ModelVariables"))
            .ok_or_else(|| invalid("FMU variables"))?;
        let references = vars
            .children()
            .filter(|node| node.is_element())
            .map(|node| {
                let name = node
                    .attribute("name")
                    .ok_or_else(|| invalid("FMU variable name"))?;
                let reference = node
                    .attribute("valueReference")
                    .and_then(|value| value.parse().ok())
                    .ok_or_else(|| invalid("FMU value reference"))?;
                Ok((name, reference))
            })
            .collect::<io::Result<_>>()?;

        // The native file is loaded only from the FMU explicitly supplied to this command.
        // Each symbol uses its FMI 3 signature from the public headers.
        let (instantiate, free) = unsafe {
            (
                *library
                    .get::<Instantiate>(b"fmi3InstantiateCoSimulation")
                    .map_err(io::Error::other)?,
                *library
                    .get::<Free>(b"fmi3FreeInstance")
                    .map_err(io::Error::other)?,
            )
        };
        let handle = unsafe {
            instantiate(
                c"harbor".as_ptr(),
                token.as_ptr(),
                ptr::null(),
                false,
                false,
                false,
                false,
                ptr::null(),
                0,
                ptr::null_mut(),
                None,
                None,
            )
        };
        if handle.is_null() {
            return Err(io::Error::other("FMI instantiation failed"));
        }
        Ok(Self {
            handle,
            library,
            free,
            references,
        })
    }

    fn reference(&self, name: &str) -> io::Result<u32> {
        self.references
            .get(name)
            .copied()
            .ok_or_else(|| io::Error::other(format!("FMU is missing {name}")))
    }

    fn initialize(&self, grid: &Grid, incident: [f64; 3]) -> io::Result<()> {
        let start = unsafe { self.library.get::<Enter>(b"fmi3EnterInitializationMode") }
            .map_err(io::Error::other)?;
        let finish = unsafe { self.library.get::<Lifecycle>(b"fmi3ExitInitializationMode") }
            .map_err(io::Error::other)?;
        let set =
            unsafe { self.library.get::<SetReal>(b"fmi3SetFloat64") }.map_err(io::Error::other)?;
        status("enter initialization", unsafe {
            start(self.handle, false, 0.0, 0.0, false, 0.0)
        })?;
        let walls: Vec<_> = grid.walls.iter().copied().map(f64::from).collect();
        for (name, values) in AXES
            .into_iter()
            .zip(grid.faces.iter().map(Vec::as_slice))
            .chain([
                ("wallMask", walls.as_slice()),
                ("incident", incident.as_slice()),
            ])
        {
            let value_ref = self.reference(name)?;
            status(name, unsafe {
                set(self.handle, &value_ref, 1, values.as_ptr(), values.len())
            })?;
        }
        status("exit initialization", unsafe { finish(self.handle) })
    }

    fn get<T: Default>(&self, getter: Get<T>, name: &str, values: &mut [T]) -> io::Result<()> {
        let reference = self.reference(name)?;
        status(name, unsafe {
            getter(
                self.handle,
                &reference,
                1,
                values.as_mut_ptr(),
                values.len(),
            )
        })
    }

    fn scalar<T: Default>(&self, getter: Get<T>, name: &str) -> io::Result<T> {
        let mut values = [T::default()];
        self.get(getter, name, &mut values)?;
        let [value] = values;
        Ok(value)
    }

    fn advance(&self, step: Step, iteration: u32, sweeps: u32) -> io::Result<()> {
        let (mut event, mut terminate, mut early, mut last) = (false, false, false, 0.0);
        status("step", unsafe {
            step(
                self.handle,
                f64::from(iteration),
                f64::from(sweeps),
                true,
                &mut event,
                &mut terminate,
                &mut early,
                &mut last,
            )
        })?;
        if event || terminate || early || last != f64::from(iteration + sweeps) {
            return Err(io::Error::other(
                "Harbor FMU did not finish the requested sweeps",
            ));
        }
        Ok(())
    }
}

impl Drop for Session<'_> {
    fn drop(&mut self) {
        unsafe { (self.free)(self.handle) };
    }
}

fn status(operation: &str, code: Status) -> io::Result<()> {
    if matches!(code, 0 | 1) {
        return Ok(());
    }
    Err(io::Error::other(format!(
        "FMI {operation} returned status {code}"
    )))
}

pub fn solve_cli(
    archive: &Path,
    grid: &Path,
    east: &str,
    north: &str,
    output: &Path,
    mut flags: &[&str],
) -> io::Result<()> {
    let mut max = MAX_ITERATIONS;
    let mut verbose = verbose_from_environment();
    while !flags.is_empty() {
        flags = match flags {
            ["--verbose", rest @ ..] => {
                verbose = true;
                rest
            }
            ["--max-iterations", value, rest @ ..] => {
                max = value.parse().map_err(io::Error::other)?;
                rest
            }
            [flag, ..] => {
                return Err(io::Error::other(format!(
                    "Invalid harbor solve option {flag}"
                )));
            }
            [] => unreachable!(),
        };
    }
    if max == 0 {
        return Err(invalid("iteration limit"));
    }
    let diagnostics = solve(
        archive,
        &Grid::read(grid)?,
        [input(east)?, input(north)?],
        output,
        max,
        verbose,
    )?;
    println!("{diagnostics}");
    Ok(())
}

pub fn verbose_from_environment() -> bool {
    env::var("HARBOR_SOLVER_VERBOSE").as_deref() == Ok("1")
}

pub fn solve(
    archive: &Path,
    grid: &Grid,
    [east, north]: [f64; 2],
    output: &Path,
    max: u32,
    verbose: bool,
) -> io::Result<Value> {
    let bytes = entry(archive, "modelDescription.xml")?;
    let xml = std::str::from_utf8(&bytes).map_err(io::Error::other)?;
    let description = roxmltree::Document::parse(xml).map_err(io::Error::other)?;
    let identifier = description
        .root_element()
        .children()
        .find(|node| node.has_tag_name("CoSimulation"))
        .and_then(|node| node.attribute("modelIdentifier"))
        .filter(|name| {
            !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
        .ok_or_else(|| invalid("FMU model identifier"))?;
    let filename = format!("{identifier}.so");
    let platform = platform()?;
    let scratch = Scratch::new("harbor-fmi")?;
    let library_file = scratch.0.join(&filename);
    fs::write(
        &library_file,
        entry(archive, &format!("binaries/{platform}/{filename}"))?,
    )?;
    let library = unsafe { Library::new(library_file) }.map_err(io::Error::other)?;
    let session = Session::new(&library, &description)?;
    session.initialize(grid, [east, north, 0.0])?;
    let (step, get_real, get_integer, get_boolean, terminate) = unsafe {
        (
            *library
                .get::<Step>(b"fmi3DoStep")
                .map_err(io::Error::other)?,
            *library
                .get::<Get<f64>>(b"fmi3GetFloat64")
                .map_err(io::Error::other)?,
            *library
                .get::<Get<i32>>(b"fmi3GetInt32")
                .map_err(io::Error::other)?,
            *library
                .get::<Get<bool>>(b"fmi3GetBoolean")
                .map_err(io::Error::other)?,
            *library
                .get::<Lifecycle>(b"fmi3Terminate")
                .map_err(io::Error::other)?,
        )
    };
    let began = Instant::now();
    let mut iteration = 0;
    let (mut settled, mut update, mut divergence) = (false, 0.0, 0.0);
    while iteration < max && !settled {
        let sweeps = (max - iteration).min(8);
        session.advance(step, iteration, sweeps)?;
        iteration += sweeps;
        settled = session.scalar(get_boolean, "converged")?;
        update = session.scalar(get_real, "relativeUpdateRms")?;
        divergence = session.scalar(get_real, "divergenceRms")?;
        if verbose {
            eprintln!(
                "{iteration} sweeps: update {update:.3e}, divergence {divergence:.3e}/s; {:.1}s",
                began.elapsed().as_secs_f64()
            );
        }
    }
    let diagnostics = json!({
        "converged": settled, "iterations": session.scalar(get_integer, "iterations")?,
        "pressureIterations": session.scalar(get_integer, "pressureIterations")?,
        "relativeUpdateRms": update, "divergenceRms": divergence, "wallSeconds": began.elapsed().as_secs_f64(),
        "incidentENU": inlet(east, north), "shape": grid.shape,
    });
    let mut diagnostic_bytes = serde_json::to_vec_pretty(&diagnostics)?;
    diagnostic_bytes.push(b'\n');
    atomic_write(output, "diagnostics.json", &diagnostic_bytes)?;
    if !settled {
        return Err(io::Error::other(format!(
            "Steady solve did not converge after {iteration} iterations"
        )));
    }
    let cells = grid.walls.len();
    let mut velocity = vec![0; 12 * cells];
    let mut values = vec![0.0; cells];
    for (axis, name) in ["velocityEast", "velocityNorth", "velocityUp"]
        .into_iter()
        .enumerate()
    {
        session.get(get_real, name, &mut values)?;
        for (cell, &value) in velocity.chunks_exact_mut(12).zip(&values) {
            let value = value as f32;
            if !value.is_finite() {
                return Err(invalid("velocity field"));
            }
            cell[4 * axis..4 * (axis + 1)].copy_from_slice(&value.to_le_bytes());
        }
    }
    status("terminate", unsafe { terminate(session.handle) })?;
    atomic_write(output, "velocity.f32", &velocity)?;
    Ok(diagnostics)
}
