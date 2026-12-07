//! Prepare pinned source trees without touching a developer's Git index.
use crate::{Scratch, run};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub const MSL: &str = ".deps/msl";
pub const LIB: &str = ".deps/rumoca-modelica";
pub const COMPILER: &str = ".deps/rumoca-upstream";
const RUMOCA_URL: &str = "https://github.com/CogniPilot/rumoca.git";
const LIB_PATCHES: &[&str] = &[
    "compiler/modelica-column-cholesky.patch",
    "compiler/modelica-sailing-line.patch",
    "compiler/modelica-sailing-penalty.patch",
    "compiler/modelica-swimmer-breaking.patch",
    "patches/marine-wreck-sensor-mounts.patch",
    "patches/marine-sonar-patch-width.patch",
    "patches/marine-wake-row-updates.patch",
    "patches/marine-shroud-row-bounds.patch",
];
const COMPILER_PATCHES: &[&str] = &[
    "compiler/rumoca-nested-output-ranges.patch",
    "compiler/rumoca-mixed-history.patch",
    "compiler/rumoca-transpose-settlement.patch",
    "compiler/rumoca-ocean-solver.patch",
];

fn output(command: &mut Command) -> io::Result<Vec<u8>> {
    let result = command.stderr(Stdio::inherit()).output()?;
    if !result.status.success() {
        return Err(io::Error::other(format!("{command:?}: {}", result.status)));
    }
    Ok(result.stdout)
}
fn text(command: &mut Command) -> io::Result<String> {
    String::from_utf8(output(command)?).map_err(io::Error::other)
}
pub(crate) fn checkout(dir: &str, url: &str, revision: &str, sparse: bool) -> io::Result<()> {
    if !Path::new(dir).join(".git").exists() {
        run(Command::new("git").args(["init", "-q", dir]))?;
    }
    let git = || {
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg(dir);
        cmd
    };
    let has = git()
        .args(["cat-file", "-e", &format!("{revision}^{{commit}}")])
        .stderr(Stdio::null())
        .status()?;
    if !has.success() {
        run(git().args(["fetch", "--depth", "1", url, revision]))?;
    }
    if git()
        .args(["rev-parse", "--quiet", "--verify", "HEAD"])
        .output()?
        .stdout
        != format!("{revision}\n").as_bytes()
    {
        if sparse {
            run(git().args(["sparse-checkout", "set", "modelica"]))?;
        }
        run(git().args(["checkout", "-q", "--detach", revision]))?;
    }
    Ok(())
}

fn apply_series(dir: &str, revision: &str, patches: &[&str]) -> io::Result<()> {
    let scratch = Scratch::new("patch-index")?;
    let index = scratch.0.canonicalize()?.join("index");
    let git = || {
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg(dir).env("GIT_INDEX_FILE", &index);
        cmd
    };
    run(git().args(["read-tree", revision]))?;
    let mut trees = vec![text(git().arg("write-tree"))?.trim().to_owned()];
    for path in patches {
        let patch = Path::new(path).canonicalize()?;
        if !git()
            .args(["apply", "--cached", "--reverse", "--check"])
            .arg(&patch)
            .stderr(Stdio::null())
            .status()?
            .success()
        {
            run(git().args(["apply", "--cached"]).arg(patch))?;
        }
        trees.push(text(git().arg("write-tree"))?.trim().to_owned());
    }
    let last = trees.last().unwrap();
    let paths = text(git().args(["diff", "--name-only", "-z", &trees[0], last]))?;
    // git diff-files compares working-tree contents AND mode against each intermediate index.
    let mut pending = Vec::new();
    for path in paths.split_terminator('\0') {
        let mut matched = false;
        for tree in trees.iter().rev() {
            run(git().args(["read-tree", tree]))?;
            let changes = git()
                .args(["diff", "--quiet", "--no-ext-diff", "--", path])
                .status()?;
            let untracked = output(git().args(["ls-files", "--others", "--", path]))?;
            if changes.success() && untracked.is_empty() {
                if tree != last {
                    pending.extend(output(
                        git().args(["diff", "--binary", tree, last, "--", path]),
                    )?);
                }
                matched = true;
                break;
            }
        }
        if !matched {
            return Err(io::Error::other(format!(
                "Unexpected local edits to {dir}/{path}"
            )));
        }
    }
    if !pending.is_empty() {
        let file = scratch.0.canonicalize()?.join("pending.patch");
        fs::write(&file, pending)?;
        run(git().args(["apply", "--check"]).arg(&file))?;
        run(git().arg("apply").arg(file))?;
    }
    Ok(())
}
pub fn libraries() -> io::Result<()> {
    let revision = include_str!("../../compiler/modelica-revision").trim();
    checkout(LIB, RUMOCA_URL, revision, true)?;
    apply_series(LIB, revision, LIB_PATCHES)?;
    checkout(
        MSL,
        "https://github.com/modelica/ModelicaStandardLibrary.git",
        "8ae3d35c24e519cb2996cab20f3b13daf2b0c50a",
        false,
    )
}
pub fn compiler() -> io::Result<PathBuf> {
    if let Some(path) = env::var_os("RUMOCA").filter(|x| !x.is_empty()) {
        return Ok(path.into());
    }
    let revision = include_str!("../../compiler/rumoca-revision").trim();
    checkout(COMPILER, RUMOCA_URL, revision, false)?;
    apply_series(COMPILER, revision, COMPILER_PATCHES)?;
    build_compiler(COMPILER)
}

pub const DUCK_COMPILER: &str = ".deps/rumoca-microduck";

pub fn microduck_compiler() -> io::Result<PathBuf> {
    if let Some(path) = env::var_os("RUMOCA").filter(|x| !x.is_empty()) {
        return Ok(path.into());
    }
    let revision = include_str!("../../compiler/microduck-rumoca-revision").trim();
    checkout(DUCK_COMPILER, RUMOCA_URL, revision, false)?;
    build_compiler(DUCK_COMPILER)
}

fn build_compiler(directory: &str) -> io::Result<PathBuf> {
    run(Command::new("cargo").current_dir(directory).args(["build","--locked","-p","rumoca","--bin","rumoca","--no-default-features","--features","scheduled-sim,scenario-config,input-keyboard,transport-udp,transport-zenoh,viewer-web,process-control,fmu-packaging,component-build"]))?;
    Ok(Path::new(directory).join("target/debug/rumoca"))
}

pub fn patch_file(path: &Path, patch: &str) -> io::Result<()> {
    run(Command::new("patch")
        .args(["--batch", "--forward", "--fuzz=0", "-s"])
        .arg(path)
        .arg("-i")
        .arg(Path::new(patch).canonicalize()?))
}
pub fn sail() -> io::Result<()> {
    let scratch = Scratch::in_directory(Path::new("build/sail-source"), "membrane")?;
    let path = scratch.0.join("SailMembrane.mo");
    fs::write(
        &path,
        output(Command::new("git").args([
            "-C",
            LIB,
            "show",
            "HEAD:modelica/Robotics/Marine/Sailing/PanelSailMembrane.mo",
        ]))?,
    )?;
    patch_file(&path, "compiler/modelica-sail-lattice.patch")?;
    fs::rename(path, "build/sail-source/SailMembrane.mo")
}
