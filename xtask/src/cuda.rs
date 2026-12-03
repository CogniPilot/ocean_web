use crate::run;
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

const FMI: &str =
    ".deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers";

pub fn build(source: &Path, output: &Path, flags: &[&str]) -> io::Result<()> {
    for &flag in flags {
        if !matches!(
            flag,
            "RMC_FMI3_INLINE_FACTORS" | "RMC_FMI3_NO_FALLBACK_REPORTS"
        ) {
            return Err(io::Error::other(format!(
                "Unsupported CUDA host ABI option {flag}"
            )));
        }
    }
    let source = source.canonicalize()?;
    let simulator = Path::new("tools/fmi-cuda-batch");
    let fmi = env::var_os("FMI_INCLUDE").unwrap_or_else(|| FMI.into());
    let cuda = required("CUDA_INCLUDE")?;
    let json = required("CJSON_ROOT")?;
    let driver = env::var_os("CUDA_DRIVER")
        .map(PathBuf::from)
        .unwrap_or_else(|| "/run/opengl-driver/lib/libcuda.so.1".into());
    let cc = env::var_os("CC").unwrap_or_else(|| "cc".into());
    let cxx = env::var_os("CXX").unwrap_or_else(|| "c++".into());
    let output_refs = output_references(&source.with_file_name("modelDescription.xml"))?;
    fs::create_dir_all(output)?;
    fs::write(output.join("output-references.h"), output_refs)?;

    let mut units = fs::read_dir(&source)?
        .map(|item| item.map(|item| item.path()))
        .collect::<io::Result<Vec<_>>>()?;
    units.retain(|file| file.extension().is_some_and(|extension| extension == "c"));
    if units.is_empty() || !source.join("model.h").is_file() {
        return Err(io::Error::other(
            "Use an extracted numeric FMI 3 sources directory",
        ));
    }
    units.sort();
    units.push(simulator.join("host.c"));
    let objects = units
        .iter()
        .map(|unit| output.join(unit.file_stem().unwrap()).with_extension("o"))
        .collect::<Vec<_>>();
    let jobs = std::thread::available_parallelism()
        .map_or(1, |count| count.get())
        .min(8);
    let definitions: Vec<_> = flags.iter().map(|flag| format!("-D{flag}")).collect();
    for (units, objects) in units.chunks(jobs).zip(objects.chunks(jobs)) {
        std::thread::scope(|scope| {
            let results: Vec<_> = units
                .iter()
                .zip(objects)
                .map(|(unit, object)| {
                    let mut command = Command::new(&cc);
                    command
                        .args(&definitions)
                        .args([
                            "-O2",
                            "-DNDEBUG",
                            "-ffp-contract=off",
                            "-DRMC_BATCH_OUTPUT_CLASSIFICATION",
                        ])
                        .arg("-I")
                        .arg(&source)
                        .arg("-I")
                        .arg(&fmi)
                        .arg("-I")
                        .arg(output)
                        .arg("-c")
                        .arg(unit)
                        .arg("-o")
                        .arg(object);
                    scope.spawn(move || run(&mut command))
                })
                .collect();
            // Finish the batch before returning so the next invocation can reuse its outputs safely.
            let mut error = Ok(());
            for result in results {
                if let Err(failure) = result
                    .join()
                    .map_err(|_| io::Error::other("C compiler task panicked"))?
                {
                    error = Err(failure);
                }
            }
            error
        })?;
    }
    let json_lib = json.join("lib");
    run(Command::new(cxx)
        .args(["-O2", "-std=c++17"])
        .arg("-I")
        .arg(&source)
        .arg("-I")
        .arg(cuda)
        .arg("-I")
        .arg(json.join("include"))
        .arg(simulator.join("runner.cpp"))
        .args(objects)
        .arg(&driver)
        .arg("-L")
        .arg(&json_lib)
        .args(["-lcjson", "-lm"])
        .arg(rpath(&json_lib))
        .arg(rpath(driver.parent().unwrap_or_else(|| Path::new("."))))
        .arg("-o")
        .arg(output.join("runner")))
}

fn required(name: &str) -> io::Result<PathBuf> {
    env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| io::Error::other(format!("Set {name} to the SDK location")))
}

fn rpath(path: &Path) -> OsString {
    let mut output = OsString::from("-Wl,-rpath,");
    output.push(path.as_os_str());
    output
}

fn output_references(path: &Path) -> io::Result<String> {
    let fallback = "#define RMC_OUTPUT_INVENTORY_KNOWN 0\n";
    let source = match fs::read_to_string(path) {
        Ok(source) => source,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(fallback.into()),
        Err(error) => return Err(error),
    };
    let xml = roxmltree::Document::parse(&source).map_err(io::Error::other)?;
    let Some(structure) = xml
        .root_element()
        .children()
        .find(|node| node.has_tag_name("ModelStructure"))
    else {
        return Ok(fallback.into());
    };
    let mut header = String::from(
        "#define RMC_OUTPUT_INVENTORY_KNOWN 1\nstatic const uint32_t rmc_special_output_refs[] = {\n",
    );
    for child in structure.children().filter(|child| {
        child.has_tag_name("ContinuousStateDerivative") || child.has_tag_name("EventIndicator")
    }) {
        let reference: u32 = child
            .attribute("valueReference")
            .and_then(|value| value.parse().ok())
            .ok_or_else(|| {
                io::Error::other("FMI derivative or event indicator is missing its value reference")
            })?;
        header.push_str(&format!("{reference},\n"));
    }
    header.push_str("UINT32_MAX};\n");
    Ok(header)
}
