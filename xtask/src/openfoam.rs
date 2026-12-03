use crate::run;
use std::env;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const OPENFOAM: &str = "opencfd/openfoam-default@sha256:1ba02114b1c025c370f2e269a07677c16c9bea8d990fcd75ac8378aff9d41b50";
const OPENCL: &str = "onrt-openfoam-opencl:2412";

pub fn propeller(path: &Path) -> io::Result<()> {
    let directory = path.canonicalize()?;
    let transient = directory.join("constant/dynamicMeshDict").is_file();
    let gpu = fs::read_to_string(directory.join("system/fvSolution"))?.contains("solver OpenCL;");
    if gpu {
        run(Command::new("docker").args([
            "build",
            "-t",
            OPENCL,
            "scripts/benchmarks/onrt-propeller/openfoam-gpu",
        ]))?;
        fs::create_dir_all(directory.join(".cuda-cache"))?;
        fs::create_dir_all(directory.join(".viennacl-cache"))?;
    }
    let runner = Foam {
        directory,
        user: format!("{}:{}", id("-u")?, id("-g")?),
        gpu,
    };
    runner.exec("blockMesh", &["blockMesh"])?;
    runner.exec("snappyHexMesh", &["snappyHexMesh", "-overwrite"])?;
    if !transient {
        runner.exec("topoSet", &["topoSet"])?;
    }
    runner.exec("checkMesh", &["checkMesh"])?;
    if !fs::read_to_string(runner.directory.join("log.checkMesh"))?.contains("Mesh OK") {
        return Err(io::Error::other(
            "OpenFOAM mesh quality check failed. Inspect log.checkMesh.",
        ));
    }
    if !transient {
        runner.exec("simpleFoam", &["simpleFoam"])?;
        runner.exec(
            "centres",
            &["postProcess", "-latestTime", "-func", "writeCellCentres"],
        )?;
        runner.exec(
            "vtk",
            &[
                "foamToVTK",
                "-latestTime",
                "-ascii",
                "-legacy",
                "-fields",
                "(p U)",
            ],
        )
    } else if gpu {
        runner.exec("transient", &["pimpleFoam"])
    } else {
        runner.exec("decompose", &["decomposePar"])?;
        runner.exec(
            "transient",
            &["mpirun", "-np", "4", "pimpleFoam", "-parallel"],
        )?;
        runner.exec("reconstruct", &["reconstructPar", "-newTimes"])
    }
}

struct Foam {
    directory: PathBuf,
    user: String,
    gpu: bool,
}

impl Foam {
    fn exec(&self, label: &str, args: &[&str]) -> io::Result<()> {
        let name = self.directory.join(format!("log.{label}"));
        let log = File::create(&name)?;
        let stderr = log.try_clone()?;
        let mut volume = self.directory.as_os_str().to_owned();
        volume.push(":/case");
        let mut docker = Command::new("docker");
        docker
            .args(["run", "--rm", "--user", &self.user, "-v"])
            .arg(volume);
        if self.gpu {
            docker
                .arg("--device")
                .arg(
                    env::var_os("OPENFOAM_GPU_DEVICE")
                        .unwrap_or_else(|| "nvidia.com/gpu=all".into()),
                )
                .args([
                    "-e",
                    "CUDA_CACHE_PATH=/case/.cuda-cache",
                    "-e",
                    "VIENNACL_CACHE_PATH=/case/.viennacl-cache",
                ]);
        }
        let image = if self.gpu { OPENCL } else { OPENFOAM };
        run(docker
            .arg(image)
            .args(args)
            .args(["-case", "/case"])
            .stdout(Stdio::from(log))
            .stderr(Stdio::from(stderr)))
        .map_err(|error| io::Error::other(format!("{error}. See {}", name.display())))
    }
}

fn id(option: &str) -> io::Result<String> {
    let output = Command::new("id").arg(option).output()?;
    let id = std::str::from_utf8(&output.stdout)
        .map_err(io::Error::other)?
        .trim();
    if !output.status.success() || id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err(io::Error::other(format!(
            "Could not read local user or group with id {option}"
        )));
    }
    Ok(id.into())
}
