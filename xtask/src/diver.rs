use crate::{node, run};
use regex_lite::Regex;
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

const BENCH: &str = "scripts/benchmarks/diver-dynamics";
const FMI_HEADERS: &str =
    ".deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers";

pub fn dry(output: &Path) -> io::Result<()> {
    dry_with_cache(output, None)
}

fn dry_with_cache(output: &Path, cache: Option<&Path>) -> io::Result<()> {
    let bench = Path::new(BENCH);
    let sdk = sdk()?;
    let library = mujoco_library(&sdk)?;
    let modelica = setting("MODELICA_MODELS", ".deps/rumoca-modelica/modelica");
    fs::create_dir_all(output)?;
    compile(output, "DryDiverDynamics", &[modelica.as_path()], cache)?;
    run(node("scripts/benchmarks/diver-dynamics/fixture.mjs").arg(output))?;
    let source = output.join("DryDiverDynamics/sources");
    let executable = output.join("compare");
    run(c_compiler()
        .arg("-I")
        .arg(sdk.join("include"))
        .arg("-I")
        .arg(output)
        .arg("-I")
        .arg(source)
        .arg(bench.join("compare.c"))
        .arg(&library)
        .arg(rpath(library.parent().unwrap()))
        .args(["-lm", "-o"])
        .arg(&executable))?;
    report(
        launch(&executable)?.arg(output.join("diver.xml")),
        &output.join("result.json"),
    )
}

pub fn compiler(output: &Path) -> io::Result<()> {
    let output = make_absolute(output)?;
    let cache = output.join("cache");
    let modelica = env::var_os("MODELICA_MODELS")
        .map(PathBuf::from)
        .ok_or_else(|| {
            io::Error::other("Set MODELICA_MODELS to the clean pinned Rumoca modelica directory")
        })?;
    let revision = fs::read_to_string("compiler/modelica-revision")?;
    let git = |args: &[&str]| {
        Command::new("git")
            .arg("-C")
            .arg(&modelica)
            .args(args)
            .output()
    };
    let head = git(&["rev-parse", "HEAD"])?;
    let status = git(&[
        "diff",
        "--quiet",
        "HEAD",
        "--",
        "Robotics/MultiBodyLie/package.mo",
    ])?;
    if !head.status.success()
        || !status.status.success()
        || String::from_utf8_lossy(&head.stdout).trim() != revision.trim()
    {
        return Err(io::Error::other(format!(
            "Use the unmodified Modelica pin {}",
            revision.trim()
        )));
    }
    run(Command::new(rumoca())
        .env("XDG_CACHE_HOME", &cache)
        .arg("--version"))?;
    let reduced = output.join("reduced");
    compile(&reduced, "CholeskyCopy", &[], Some(&cache))?;
    let source = reduced.join("CholeskyCopy/sources");
    let name = kernel(&source, r"(?m)^RMC_API int (rumoca_scalar_pure_[0-9]+)\(")?;
    let executable = reduced.join("solve");
    run(c_compiler()
        .arg(format!("-DSPD_KERNEL={name}"))
        .arg("-I")
        .arg(source)
        .arg(Path::new(BENCH).join("solve.c"))
        .args(["-lm", "-o"])
        .arg(&executable))?;
    report(&mut launch(&executable)?, &reduced.join("result.json"))?;
    dry_with_cache(&output.join("diver"), Some(&cache))
}

pub fn derivatives(output: &Path) -> io::Result<()> {
    let output = output.canonicalize()?;
    let sdk = sdk()?;
    let library = mujoco_library(&sdk)?;
    let bench = Path::new(BENCH);
    let adjoint = output.join("adjoint");
    compile(
        &adjoint,
        "DiverTorqueGradient",
        &[&bench.join("CholeskyCopy.mo")],
        Some(&output.join("cache")),
    )?;
    let model = adjoint.join("DiverTorqueGradient");
    let xml = fs::read_to_string(model.join("modelDescription.xml"))?;
    let description = roxmltree::Document::parse(&xml).map_err(io::Error::other)?;
    let root = description.root_element();
    if !root
        .children()
        .any(|child| child.attribute("providesAdjointDerivatives") == Some("true"))
    {
        return Err(io::Error::other("FMU does not provide adjoint derivatives"));
    }
    let token = root
        .attribute("instantiationToken")
        .ok_or_else(|| io::Error::other("Missing FMU token"))?;
    let variables = root
        .children()
        .find(|node| node.has_tag_name("ModelVariables"))
        .ok_or_else(|| io::Error::other("Missing FMU variables"))?;
    let source = model.join("sources");
    let shared = adjoint.join("libtorque.so");
    let mut build = c_compiler();
    build
        .args(["-fPIC", "-shared"])
        .arg("-I")
        .arg(&source)
        .arg(format!("-DAD_TOKEN=\"{token}\""));
    for (name, define) in [
        ("inertia", "MASS_VR"),
        ("effort", "EFFORT_VR"),
        ("acceleration", "ACCELERATION_VR"),
    ] {
        let reference: u32 = variables
            .children()
            .find(|node| node.attribute("name") == Some(name))
            .and_then(|node| node.attribute("valueReference"))
            .and_then(|value| value.parse().ok())
            .ok_or_else(|| io::Error::other(format!("Missing FMI reference for {name}")))?;
        build.arg(format!("-D{define}={reference}"));
    }
    let mut files = fs::read_dir(&source)?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<io::Result<Vec<_>>>()?;
    files.retain(|path| path.extension().is_some_and(|extension| extension == "c"));
    files.sort();
    run(build
        .arg(bench.join("adjoint.c"))
        .args(files)
        .args(["-lm", "-o"])
        .arg(&shared))?;
    let reduced = output.join("reduced/CholeskyCopy/sources");
    let name = kernel(
        &reduced,
        r"(?m)^RMC_API int (rumoca_scalar_pure_directional_[0-9]+)\(",
    )?;
    let executable = adjoint.join("derivatives");
    run(c_compiler()
        .arg("-I")
        .arg(sdk.join("include"))
        .arg("-I")
        .arg(&reduced)
        .arg(format!("-DAD_KERNEL={name}"))
        .arg(bench.join("derivatives.c"))
        .arg(&shared)
        .arg(&library)
        .arg(rpath(&adjoint))
        .arg(rpath(library.parent().unwrap()))
        .args(["-lm", "-o"])
        .arg(&executable))?;
    report(
        launch(&executable)?.arg(output.join("diver/diver.xml")),
        &adjoint.join("result.json"),
    )
}

fn report(command: &mut Command, result: &Path) -> io::Result<()> {
    use std::io::Write;
    let output = command.output()?;
    io::stdout().write_all(&output.stdout)?;
    io::stderr().write_all(&output.stderr)?;
    fs::write(result, &output.stdout)?;
    if !output.status.success() {
        return Err(io::Error::other(format!("{command:?}: {}", output.status)));
    }
    Ok(())
}

fn launch(executable: &Path) -> io::Result<Command> {
    let path = executable.canonicalize()?;
    let mut command = if let Some(cpu) = env::var_os("BENCH_CPU").filter(|cpu| !cpu.is_empty()) {
        let mut taskset = Command::new("taskset");
        taskset.arg("-c").arg(cpu).arg(path);
        taskset
    } else {
        Command::new(path)
    };
    command.stdout(std::process::Stdio::piped());
    Ok(command)
}

fn compile(output: &Path, model: &str, roots: &[&Path], cache: Option<&Path>) -> io::Result<()> {
    let mut command = Command::new(rumoca());
    command
        .arg("compile")
        .arg(Path::new(BENCH).join(format!("{model}.mo")))
        .args(["-m", model]);
    for root in roots {
        command.arg("--source-root").arg(root);
    }
    if let Some(cache) = cache {
        command.env("XDG_CACHE_HOME", cache);
    }
    run(command.args(["--target", "fmi3", "-o"]).arg(output))
}

fn c_compiler() -> Command {
    let mut command = Command::new(setting("CC", "cc"));
    command
        .args(["-std=c11", "-O3", "-DNDEBUG", "-ffp-contract=off", "-I"])
        .arg(setting("FMI_INCLUDE", FMI_HEADERS));
    command
}

fn rpath(directory: &Path) -> OsString {
    let mut option = OsString::from("-Wl,-rpath,");
    option.push(directory);
    option
}

fn kernel(source: &Path, pattern: &str) -> io::Result<String> {
    let data = fs::read_to_string(source.join("rmc_functions.c"))?;
    let expression = Regex::new(pattern).map_err(io::Error::other)?;
    let mut matches = expression.captures_iter(&data);
    if let (Some(found), None) = (matches.next(), matches.next()) {
        return Ok(found[1].into());
    }
    Err(io::Error::other(
        "Expected exactly one generated Modelica benchmark kernel",
    ))
}

fn setting(key: &str, default: &str) -> PathBuf {
    env::var_os(key)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default.into())
}

fn rumoca() -> PathBuf {
    setting("RUMOCA", "rumoca")
}

fn sdk() -> io::Result<PathBuf> {
    PathBuf::from(
        env::var_os("MUJOCO_DIR")
            .ok_or_else(|| io::Error::other("Set MUJOCO_DIR to the native SDK directory"))?,
    )
    .canonicalize()
}

fn mujoco_library(sdk: &Path) -> io::Result<PathBuf> {
    let mut candidates = Vec::new();
    for directory in [
        sdk.to_owned(),
        sdk.join("lib"),
        sdk.join("lib64"),
        sdk.join("bin"),
    ] {
        if directory.is_dir() {
            for entry in fs::read_dir(directory)? {
                let path = entry?.path();
                let key = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .and_then(|name| name.strip_prefix("libmujoco.so"))
                    .and_then(|version| {
                        version
                            .split('.')
                            .filter(|word| !word.is_empty())
                            .map(str::parse::<u32>)
                            .collect::<Result<Vec<_>, _>>()
                            .ok()
                    });
                if let Some(key) = key.filter(|_| path.is_file()) {
                    candidates.push((key, path));
                }
            }
        }
    }
    candidates.sort();
    candidates
        .into_iter()
        .next()
        .map(|(_, path)| path)
        .ok_or_else(|| {
            io::Error::other(format!(
                "Native libmujoco.so is missing from {}",
                sdk.display()
            ))
        })
}

fn make_absolute(path: &Path) -> io::Result<PathBuf> {
    fs::create_dir_all(path)?;
    path.canonicalize()
}
