use crate::{copy, node, package, run};
use std::env;
use std::fs;
use std::io;
use std::path::Path;
use std::process::Command;

pub fn diver_policy(output: &Path) -> io::Result<()> {
    let source = Path::new("tools/diver-policy-vjp");
    let compiler = env::var_os("RUMOCA").unwrap_or_else(|| "rumoca".into());
    fs::create_dir_all(output)?;
    for (model, file) in [
        ("DiverPolicyScore", "score.json"),
        ("DiverOptimizer", "optimizer.json"),
    ] {
        run(Command::new(&compiler)
            .arg("compile")
            .arg(source.join(format!("{model}.mo")))
            .args(["-m", model, "--emit", "solve-json", "-o"])
            .arg(output.join(file)))?;
    }
    let target = env::var_os("CARGO_TARGET_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| "build/diver-policy-cargo".into());
    run(
        Command::new(env::var_os("CARGO").unwrap_or_else(|| "cargo".into()))
            .args(["build", "--locked", "--target-dir"])
            .arg(&target)
            .arg("--manifest-path")
            .arg(source.join("Cargo.toml")),
    )?;
    let binary = format!("diver-policy-vjp{}", env::consts::EXE_SUFFIX);
    let destination = output.join(&binary);
    copy(&target.join("debug").join(&binary), &destination)?;
    run(Command::new(destination.canonicalize()?).arg("--verify"))
}

pub fn prepare(root: &Path, output: &Path, scenarios: &[&str]) -> io::Result<()> {
    fs::create_dir_all(output)?;
    let viewer = root.join("viewer");
    let fmi = viewer.join("fmi3");
    for scenario in scenarios {
        if let Some((_, model)) = package::WORLD_MODELS
            .iter()
            .find(|(role, _)| role == scenario && *role != "sailing")
        {
            run(node("scripts/prepare-world-runtime.mjs")
                .arg(output.join(scenario))
                .arg(fmi.join(format!("{model}.fmu")))
                .arg(model))?;
        } else if scenario.starts_with("microduck-") {
            if !output.join("microduck/rollers/manifest.json").is_file() {
                copy(
                    &viewer.join("microduck-direct.mjs"),
                    &output.join("microduck-direct.mjs"),
                )?;
                for path in [
                    "microduck-ground.mjs",
                    "boardwalk-towel.mjs",
                    "fmi3/co-simulation.mjs",
                ] {
                    let module = viewer.join(path);
                    if module.is_file() {
                        copy(&module, &output.join(path))?;
                    }
                }
                run(node("scripts/prepare-microduck.mjs")
                    .arg(output.join("microduck"))
                    .arg(&fmi))?;
            }
        } else if !output.join("fmi3/instance.mjs").is_file() {
            package::copy_tree(&fmi, &output.join("fmi3"))?;
        }
    }
    Ok(())
}

pub fn lattice(output: &Path) -> io::Result<()> {
    fs::create_dir_all(output)?;
    let output = output.canonicalize()?;
    let source = Path::new("scripts/benchmarks/onrt-propeller");
    let compiler =
        env::var_os("RUMOCA").unwrap_or_else(|| ".deps/rumoca-upstream/target/debug/rumoca".into());
    run(Command::new(compiler)
        .arg("compile")
        .arg(source.join("PropellerFlow.mo"))
        .args([
            "-m",
            "PropellerFlow",
            "--source-root",
            ".deps/rumoca-modelica/modelica",
            "--source-root",
            ".deps/msl",
            "--target",
            "fmi3",
            "-o",
        ])
        .arg(&output))?;
    run(node("scripts/benchmarks/onrt-propeller/flow-refs.mjs").arg(&output))?;

    let generated = output.join("PropellerFlow/sources");
    let mut sources = fs::read_dir(&generated)?
        .map(|file| file.map(|file| file.path()))
        .collect::<io::Result<Vec<_>>>()?;
    sources.retain(|path| path.extension().is_some_and(|extension| extension == "c"));
    sources.sort();
    let headers =
        ".deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers";
    let cc = env::var_os("CC").unwrap_or_else(|| "gcc".into());
    run(Command::new(cc)
        .args(["-O3", "-flto", "-fopenmp", "-I", headers, "-I"])
        .arg(&output)
        .arg("-I")
        .arg(generated)
        .arg(source.join("lattice.c"))
        .args(sources)
        .args(["-lm", "-o"])
        .arg(output.join("lattice")))
}
