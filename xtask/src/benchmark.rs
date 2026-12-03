use crate::{copy, node, package, run};
use std::env;
use std::fs;
use std::io;
use std::path::Path;
use std::process::Command;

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
                let host = fmi.join("co-simulation.mjs");
                if host.is_file() {
                    copy(&host, &output.join("fmi3/co-simulation.mjs"))?;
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
