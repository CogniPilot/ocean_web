use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;
use std::process::Command;

pub fn check_no_scripts() -> io::Result<()> {
    let violations = tracked_scripts(Path::new("."))?;
    for path in &violations {
        eprintln!("Python or shell script: {path:?}");
    }
    if !violations.is_empty() {
        return Err(io::Error::other(format!(
            "{} prohibited scripts in the tracked tree. Use Rust and Cargo xtask for tooling.",
            violations.len()
        )));
    }
    println!("No Python or shell scripts in the tracked tree");
    Ok(())
}

fn tracked_scripts(root: &Path) -> io::Result<Vec<std::path::PathBuf>> {
    let tracked = Command::new("git")
        .args(["ls-files", "-z"])
        .current_dir(root)
        .output()?;
    if !tracked.status.success() {
        return Err(io::Error::other(
            String::from_utf8_lossy(&tracked.stderr).into_owned(),
        ));
    }
    let mut violations = Vec::new();
    for name in tracked
        .stdout
        .split(|&b| b == 0)
        .filter(|name| !name.is_empty())
    {
        #[cfg(unix)]
        let path = {
            use std::os::unix::ffi::OsStrExt;
            Path::new(std::ffi::OsStr::from_bytes(name))
        };
        #[cfg(not(unix))]
        let path = Path::new(std::str::from_utf8(name).map_err(io::Error::other)?);

        if script_name(path) || script_contents(&root.join(path))? {
            violations.push(path.to_owned());
        }
    }
    Ok(violations)
}

fn script_name(path: &Path) -> bool {
    let extension = path.extension().unwrap_or_default().to_string_lossy();
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "py" | "pyw" | "pyi" | "pyx" | "pxd" | "pyc" | "pyo" | "sh" | "bash" | "bats"
    ) || matches!(
        path.file_name().and_then(|name| name.to_str()),
        Some(".bashrc" | ".bash_profile" | ".bash_login" | ".bash_logout")
    )
}

fn script_contents(path: &Path) -> io::Result<bool> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() {
        return Ok(false);
    }
    let mut prefix = Vec::with_capacity(1024);
    File::open(path)?.take(1024).read_to_end(&mut prefix)?;
    let line = prefix.split(|&b| b == b'\n').next().unwrap_or_default();
    let line = line.strip_prefix(b"\xef\xbb\xbf").unwrap_or(line);
    let Some(line) = line.strip_prefix(b"#!") else {
        return Ok(false);
    };
    Ok(script_interpreter(&String::from_utf8_lossy(line)))
}

fn executable(command: &str) -> &str {
    command
        .trim_matches(['\'', '"'])
        .rsplit('/')
        .next()
        .unwrap_or_default()
}

fn script_interpreter(command: &str) -> bool {
    let mut words = command.split_ascii_whitespace();
    let mut interpreter = executable(words.next().unwrap_or_default());
    if interpreter == "env" {
        while let Some(word) = words.next() {
            match word {
                "-u" | "--unset" | "-C" | "--chdir" => {
                    words.next();
                }
                _ if word.starts_with('-') || word.contains('=') => {}
                _ => {
                    interpreter = executable(word);
                    break;
                }
            }
        }
    }
    let interpreter = interpreter.trim_end_matches(|ch: char| ch.is_ascii_digit() || ch == '.');
    matches!(
        interpreter,
        "python" | "pypy" | "bash" | "sh" | "dash" | "ash" | "ksh" | "zsh"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_scripts_by_name() {
        for name in [
            "asset generator.PY",
            "foo.pyw",
            "tools/build.bash",
            "build.sh",
            ".bashrc",
        ] {
            assert!(script_name(Path::new(name)), "{name}");
        }
        for name in [
            "design.json",
            "README.md",
            "python-description.txt",
            "foo.sh.example",
        ] {
            assert!(!script_name(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn detects_script_interpreters() {
        for command in [
            "/usr/bin/python3.12 -u",
            "/usr/bin/env -S python3 -I",
            "/usr/bin/env -S \"bash -e\"",
            "/usr/bin/env -u PYTHONPATH NAME=value /bin/bash",
            "/usr/bin/env pypy3",
            "/bin/bash",
            "/bin/sh",
        ] {
            assert!(script_interpreter(command), "{command}");
        }
        for command in [
            "/usr/bin/node python3",
            "/usr/bin/env node ./bash",
            "/usr/bin/env",
        ] {
            assert!(!script_interpreter(command), "{command}");
        }
    }

    #[test]
    fn examines_existing_tracked_files_and_passes_once_they_are_removed() -> io::Result<()> {
        let scratch = crate::Scratch::new("source-policy-test")?;
        let run = |args: &[&str]| {
            let mut git = Command::new("git");
            git.current_dir(&scratch.0).args(args);
            crate::run(&mut git)
        };
        run(&["init", "--quiet"])?;
        fs::write(scratch.0.join("README.md"), "Setup instructions\n")?;
        fs::write(scratch.0.join("ignored.py"), "")?;
        run(&["add", "README.md"])?;
        assert!(tracked_scripts(&scratch.0)?.is_empty());

        fs::write(scratch.0.join("build data.PY"), "")?;
        fs::write(scratch.0.join("export.sh"), "# no shebang\n")?;
        fs::write(scratch.0.join("generate"), "#!/usr/bin/env -S bash -e\n")?;
        run(&["add", "build data.PY", "export.sh", "generate"])?;
        run(&[
            "-c",
            "user.name=Policy Test",
            "-c",
            "user.email=policy@example.test",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
            "commit",
            "--quiet",
            "-m",
            "Fixtures",
        ])?;
        assert_eq!(
            tracked_scripts(&scratch.0)?,
            [
                Path::new("build data.PY"),
                Path::new("export.sh"),
                Path::new("generate"),
            ]
        );
        run(&["rm", "--quiet", "build data.PY", "export.sh", "generate"])?;
        assert!(tracked_scripts(&scratch.0)?.is_empty());
        Ok(())
    }
}
