mod benchmark;
mod browser;
mod cuda;
mod diver;
mod harbor;
mod iihr;
mod model_build;
mod onrt_cad;
mod onrt_vtk;
mod openfoam;
mod package;
mod profile;
mod propeller;
mod repository;
mod sources;
mod upscaler;
mod wreck_surface;

use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

fn main() -> ExitCode {
    if let Err(error) = run_task() {
        eprintln!("xtask: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn run_task() -> io::Result<()> {
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    env::set_current_dir(repository)?;
    let args: Vec<_> = env::args().skip(1).collect();
    let words: Vec<_> = args.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["check-no-scripts"] => repository::check_no_scripts(),
        ["build-fmi"] => model_build::fmi(),
        ["build-models", names @ ..] if !names.is_empty() => model_build::models(names),
        ["build-world", world] => model_build::world(world),
        ["build-microduck", variant] => model_build::microduck(variant),
        ["prepare-sail"] => {
            sources::libraries()?;
            sources::sail()
        }
        ["assemble-microduck", site, out, variant] => {
            model_build::duck_source(Path::new(site), Path::new(out), variant)
        }
        [
            "clean-wreck-surface",
            source,
            output,
            spacing,
            half_thickness,
        ] => wreck_surface::clean(
            Path::new(source),
            Path::new(output),
            spacing,
            half_thickness,
        ),
        ["check-wreck-surface", wall] => wreck_surface::check(Path::new(wall), None),
        ["check-wreck-surface", wall, report] => {
            wreck_surface::check(Path::new(wall), Some(Path::new(report)))
        }
        ["prepare-iihr-5512", data] => iihr::prepare(Path::new(data)),
        ["prepare-onrt-cad", hull, propeller, output] => {
            onrt_cad::prepare(Path::new(hull), Path::new(propeller), Path::new(output))
        }
        ["export-foam-mesh", case, output] => {
            onrt_vtk::export_mesh(Path::new(case), Path::new(output))
        }
        ["check-propeller-wake", case, lattice] => {
            onrt_vtk::check_wake(Path::new(case), Path::new(lattice))
        }
        ["train-neural-upscaler", flags @ ..] => upscaler::train(flags),
        ["serve", args @ .., "--harbor"] if args.len() <= 2 => serve(args, true),
        ["serve", args @ ..] if args.len() <= 2 => serve(args, false),
        ["package-pages"] => package::pages("build/pages".as_ref(), false, false),
        ["package-pages", "--world"] => package::pages("build/pages".as_ref(), true, false),
        ["package-pages", out] => package::pages(out.as_ref(), false, false),
        ["package-pages", out, "--world"] => package::pages(out.as_ref(), true, false),
        ["package-portable", args @ ..] if args.len() <= 2 => {
            let archive = args
                .first()
                .copied()
                .unwrap_or("build/ocean-web-portable.tar.gz");
            package::portable(archive.as_ref(), args.get(1).map(Path::new))
        }
        ["rebuild-browser"] => browser::rebuild(),
        ["build-cuda-runner", source, output, flags @ ..] => {
            cuda::build(Path::new(source), Path::new(output), flags)
        }
        ["check-diver-dynamics", out] => diver::dry(Path::new(out)),
        ["check-diver-compiler", out] => diver::compiler(Path::new(out)),
        ["check-diver-derivatives", out] => diver::derivatives(Path::new(out)),
        ["run-propeller", case] => openfoam::propeller(Path::new(case)),
        ["build-diver-policy", args @ ..] if args.len() <= 1 => benchmark::diver_policy(Path::new(
            args.first().copied().unwrap_or("build/diver-policy-vjp"),
        )),
        ["profile-physics", args @ ..] => profile::physics(args),
        ["prepare-physics-benchmarks", root, output, scenarios @ ..] => {
            benchmark::prepare(Path::new(root), Path::new(output), scenarios)
        }
        ["build-propeller-lattice", output] => benchmark::lattice(Path::new(output)),
        ["harbor-mesh", args @ ..] if args.len() <= 1 => harbor::mesh(Path::new(
            args.first()
                .copied()
                .unwrap_or("build/harbor-flow/grid.json"),
        )),
        ["harbor-build", out] => harbor::build(Path::new(out), None),
        ["harbor-build", out, "--headers", headers] => {
            harbor::build(Path::new(out), Some(Path::new(headers)))
        }
        ["harbor-solve", fmu, grid, east, north, out, flags @ ..] => harbor::solve_cli(
            Path::new(fmu),
            Path::new(grid),
            east,
            north,
            Path::new(out),
            flags,
        ),
        ["harbor-publish", flags @ ..] => harbor::publish_cli(flags),
        ["compare-propeller-loads", efd, foam, lattice, flags @ ..]
            if flags.is_empty() || flags == &["--json"] =>
        {
            propeller::compare_loads(
                Path::new(efd),
                Path::new(foam),
                Path::new(lattice),
                !flags.is_empty(),
            )
        }
        ["prepare-transient-propeller", steady, output, flags @ ..]
            if flags.is_empty() || flags == &["--gpu"] =>
        {
            propeller::prepare_transient(Path::new(steady), Path::new(output), !flags.is_empty())
        }
        [] | ["help" | "--help" | "-h"] => {
            println!(
                "cargo xtask check-no-scripts\n\
                 cargo xtask build-fmi\n\
                 cargo xtask build-models CLASS...\n\
                 cargo xtask build-world MODEL\n\
                 cargo xtask build-microduck all|island|rollers|island-position|rollers-position\n\
                 cargo xtask assemble-microduck SITE OUT island|rollers|island-position|rollers-position\n\
                 cargo xtask prepare-sail\n\
                 cargo xtask clean-wreck-surface SURFACE.json OUT SPACING HALF_THICKNESS\n\
                 cargo xtask check-wreck-surface WALL.stl [MESH-REPORT.json]\n\
                 cargo xtask prepare-iihr-5512 DATA\n\
                 cargo xtask prepare-onrt-cad HULL.igs PROPELLER.igs OUT\n\
                 cargo xtask export-foam-mesh CASE OUT\n\
                 cargo xtask check-propeller-wake CASE LATTICE\n\
                 cargo xtask train-neural-upscaler [--steps N] [--output FILE]\n\
                 cargo xtask serve [DIR] [PORT] [--harbor]\n\
                 cargo xtask package-pages [DIR] [--world]\n\
                 cargo xtask package-portable [ARCHIVE] [SITE]\n\
                 cargo xtask rebuild-browser\n\
                 cargo xtask build-cuda-runner SOURCES OUT [ABI_DEFINE...]\n\
                 cargo xtask check-diver-dynamics OUT\n\
                 cargo xtask check-diver-compiler OUT\n\
                 cargo xtask check-diver-derivatives OUT\n\
                 cargo xtask run-propeller CASE\n\
                 cargo xtask build-diver-policy [OUT]\n\
                 cargo xtask profile-physics [SITE] [ROLE] [OUT] [TICKS] [FLAGS...]\n\
                 cargo xtask prepare-physics-benchmarks SOURCE OUT [ROLE...]\n\
                 cargo xtask build-propeller-lattice OUT\n\
                 cargo xtask harbor-mesh [OUT]\n\
                 cargo xtask harbor-build OUT [--headers DIR]\n\
                 cargo xtask harbor-solve FMU GRID EAST NORTH OUT [--max-iterations N] [--verbose]\n\
                 cargo xtask harbor-publish [--output DIR] [--grid GRID] [--fmu FMU]\n\
                     [--east E --north N | --speed SPEED --bearing DEGREES]\n\
                 cargo xtask compare-propeller-loads EFD FOAM LATTICE [--json]\n\
                 cargo xtask prepare-transient-propeller STEADY OUT [--gpu]"
            );
            Ok(())
        }
        _ => Err(io::Error::other(
            "Unknown command or arguments. Run cargo xtask help.",
        )),
    }
}

fn serve(args: &[&str], harbor: bool) -> io::Result<()> {
    let directory = args
        .first()
        .map(|path| (*path).into())
        .or_else(|| env::var_os("SERVE_DIR").filter(|path| !path.is_empty()))
        .unwrap_or_else(|| {
            if Path::new("build/pages/flight/manifest.json").is_file() {
                "build/pages".into()
            } else {
                "viewer".into()
            }
        });
    let port = args
        .get(1)
        .map(|port| (*port).into())
        .or_else(|| env::var_os("PORT").filter(|port| !port.is_empty()))
        .unwrap_or_else(|| "8074".into());
    let mut server = node("scripts/serve-viewer.mjs");
    server.arg(directory).arg(port);
    if harbor {
        for (name, path) in [
            ("OCEAN_HARBOR_GRID", "build/harbor-flow/grid.json"),
            (
                "OCEAN_HARBOR_FMU",
                "build/harbor-flow/HarborCurrentSolver.fmu",
            ),
        ] {
            let path = env::var_os(name).unwrap_or_else(|| path.into());
            let resolved = Path::new(&path).canonicalize().map_err(|error| {
                io::Error::other(format!(
                    "Set {name} to an existing file. {}: {error}",
                    Path::new(&path).display()
                ))
            })?;
            server.env(name, resolved);
        }
        server.env("OCEAN_HARBOR_XTASK", env::current_exe()?);
    }
    run(&mut server)
}

fn run(command: &mut Command) -> io::Result<()> {
    let status = command
        .status()
        .map_err(|error| io::Error::other(format!("{command:?}: {error}")))?;
    if !status.success() {
        return Err(io::Error::other(format!("{command:?}: {status}")));
    }
    Ok(())
}

fn node(script: &str) -> Command {
    let mut command = Command::new("node");
    command.arg(script);
    command
}

fn copy(source: &Path, destination: &Path) -> io::Result<()> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::copy(source, destination).map(|_| ()).map_err(|error| {
        io::Error::other(format!(
            "Copy {} to {}: {error}",
            source.display(),
            destination.display()
        ))
    })
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> io::Result<Self> {
        Self::in_directory(Path::new("build"), name)
    }

    fn in_directory(parent: &Path, name: &str) -> io::Result<Self> {
        fs::create_dir_all(parent)?;
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_nanos();
        let path = parent.join(format!("{name}-{}-{nanos}", std::process::id()));
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
