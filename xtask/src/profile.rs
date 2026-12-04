use crate::{Scratch, run};
use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

pub fn physics(args: &[&str]) -> io::Result<()> {
    let site = args.first().copied().unwrap_or("build/pages");
    let role = args.get(1).copied().unwrap_or("sailing");
    let out = args
        .get(2)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("build/physics-profiles").join(role));
    let out = std::path::absolute(out)?;
    let ticks = args.get(3).copied().unwrap_or("400");
    fs::create_dir_all(&out)?;
    let pipes = Scratch::new("perf-pipes")?;
    let controls = pipes.0.join("control");
    let ack = pipes.0.join("ack");
    run(Command::new("mkfifo").arg(&controls).arg(&ack))?;
    let perf = env::var_os("PERF").unwrap_or_else(|| "perf".into());
    let node = env::var_os("NODE").unwrap_or_else(|| "node".into());
    let lazy_default = if matches!(
        role,
        "submarine" | "sailing" | "microduck-island" | "microduck-rollers"
    ) {
        "1"
    } else {
        "0"
    };
    let lazy = env::var("OCEAN_WASM_LAZY").unwrap_or_else(|_| lazy_default.into());

    let samples = out.join("perf.data");
    let mut record = Command::new(&perf);
    record
        .args(["record", "-o"])
        .arg(&samples)
        .args([
            "-e",
            "cycles:u",
            "-k",
            "mono",
            "-F",
            "499",
            "--no-inherit",
            "--mmap-pages",
            "16",
            "--delay=-1",
        ])
        .arg(format!(
            "--control=fifo:{},{}",
            controls.display(),
            ack.display()
        ))
        .arg("--")
        .arg(node)
        .arg("--perf-prof")
        .arg(format!("--perf-prof-path={}", out.display()))
        .arg(format!("--logfile={}", out.join("v8.log").display()))
        .arg("--no-liftoff");
    // The larger guests need lazy optimized compilation to reach warmup.
    if lazy != "1" {
        record.arg("--no-wasm-lazy-compilation");
    }
    record
        .args(["scripts/profile-physics.mjs", site, role, ticks])
        .args(args.get(4..).unwrap_or_default())
        .env("OCEAN_PERF_CONTROL", &controls)
        .env("OCEAN_PERF_ACK", &ack)
        .env("OCEAN_PHYSICS_TRACE", out.join("trace.json"))
        .stdout(Stdio::piped());
    let mut timing = File::create(out.join("timing.json"))?;
    let mut child = record.spawn()?;
    let read_result: io::Result<()> = (|| {
        let mut reader = child.stdout.take().expect("piped perf stdout");
        let mut terminal = io::stdout().lock();
        let mut buffer = [0; 8192];
        loop {
            let size = reader.read(&mut buffer)?;
            if size == 0 {
                return Ok(());
            }
            timing.write_all(&buffer[..size])?;
            terminal.write_all(&buffer[..size])?;
            terminal.flush()?;
        }
    })();
    if read_result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    read_result?;
    if !status.success() {
        return Err(io::Error::other(format!("perf record returned {status}")));
    }
    let indexed = out.join("perf.jit.data");
    run(Command::new(&perf)
        .args(["inject", "--jit", "-i"])
        .arg(samples)
        .arg("-o")
        .arg(&indexed))?;
    let report = File::create(out.join("hotspots.txt"))?;
    run(Command::new(&perf)
        .args(["report", "-i"])
        .arg(indexed)
        .args([
            "--stdio",
            "--no-children",
            "--no-call-graph",
            "--sort",
            "symbol",
            "--percent-limit",
            "1",
        ])
        .stdout(Stdio::from(report)))
}
