// Run as a Cargo example of Pollen Robotics' sounds crate. See the chorale SOURCE.md.
use sounds::{
    Personality, SR,
    chorale::{Options, Part, Score, render, seat_for},
};
use std::{
    env, fs,
    io::{self, Write},
    path::PathBuf,
    process::{Command, Stdio},
};

fn main() -> io::Result<()> {
    let out = PathBuf::from(env::args_os().nth(1).expect("output directory"));
    fs::create_dir_all(&out)?;
    let mut pieces = Vec::new();
    for (name, score) in [
        ("duck-strut", Score::duck_strut()),
        ("wistful", Score::wistful()),
    ] {
        let mut lines = Vec::new();
        for (part, seed) in Part::ALL.into_iter().zip([7, 100, 42, 28]) {
            let singer = seat_for(&Personality::from_seed(seed), part);
            let wave = render(
                &score,
                std::slice::from_ref(&singer),
                &Options {
                    room: 0.0,
                    ..Default::default()
                },
            );
            let path = out.join(format!("{name}-{}.ogg", part.as_str()));
            let mut encoder = Command::new("ffmpeg")
                .args([
                    "-v",
                    "error",
                    "-y",
                    "-f",
                    "f32le",
                    "-ar",
                    &SR.to_string(),
                    "-ac",
                    "1",
                    "-i",
                    "pipe:0",
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "40k",
                ])
                .arg(path)
                .stdin(Stdio::piped())
                .spawn()?;
            let mut pipe = io::BufWriter::new(encoder.stdin.take().unwrap());
            for sample in wave {
                pipe.write_all(&sample.to_le_bytes())?;
            }
            drop(pipe);
            assert!(encoder.wait()?.success());
            let notes: Vec<_> = score.line(part).collect();
            let low = notes.iter().map(|n| n.midi).min().unwrap();
            let high = notes.iter().map(|n| n.midi).max().unwrap();
            let mut cues = Vec::new();
            for n in notes {
                let start = n.start_beat * score.beat_s() + singer.onset_offset_s;
                let duration = n.beats * score.beat_s();
                let reach = f64::from(n.midi - low) / f64::from((high - low).max(1));
                let open = (n.vowel.open() + 0.12 * reach).min(1.);
                cues.push(format!("[{start:.4},{duration:.4},{open:.3}]"));
            }
            lines.push(format!("\"{}\":[{}]", part.as_str(), cues.join(",")));
        }
        pieces.push(format!(
            "{{\"name\":\"{name}\",\"beat\":{:.8},\"duration\":{:.6},\"parts\":{{{}}}}}",
            score.beat_s(),
            score.duration_s(),
            lines.join(",")
        ));
    }
    fs::write(
        out.join("scores.json"),
        format!("[{}]\n", pieces.join(",\n")),
    )
}
