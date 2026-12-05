// Browser boundary for Pollen's robotd/chorale and sounds. All times are seconds.
#![allow(dead_code)]
mod chorale;
use chorale::Chorale;
use duck_ipc_proto::{ChoraleBeacon, ChoraleHeard};
use sounds::{
    Personality, Stream,
    chorale::{Note, Part, Score, midi_hz, seat_for},
};
use std::{cell::RefCell, time::Duration};

thread_local! {
    static MACHINES: RefCell<Vec<Option<Chorale>>> = const { RefCell::new(Vec::new()) };
    static BEACON: RefCell<[u8;22]> = const { RefCell::new([0;22]) };
    static FRAME: RefCell<[f64;5]> = const { RefCell::new([0.;5]) };
    static POSE: RefCell<[f64;6]> = const { RefCell::new([0.;6]) };
    static CATALOG: [Score;2] = [Score::wistful(),Score::duck_strut()];
    static SYNTH: RefCell<Option<Voice>> = const { RefCell::new(None) };
    static PCM: RefCell<[f32;1024]> = const { RefCell::new([0.;1024]) };
}
fn at(now: f64) -> Duration {
    Duration::from_secs_f64(now.max(0.))
}
#[unsafe(no_mangle)]
pub extern "C" fn machine_new(seed: u32, round: u8) -> usize {
    let register = Personality::from_seed(seed).pitch_center_hz;
    let machine = Chorale::with_round(register, seed, None, round);
    MACHINES.with_borrow_mut(|all| {
        if let Some(i) = all.iter().position(Option::is_none) {
            all[i] = Some(machine);
            i
        } else {
            all.push(Some(machine));
            all.len() - 1
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn machine_free(i: usize) {
    MACHINES.with_borrow_mut(|all| all[i] = None);
}
#[unsafe(no_mangle)]
pub extern "C" fn active(i: usize, on: bool, now: f64) {
    MACHINES.with_borrow_mut(|all| all[i].as_mut().unwrap().set_active(on, at(now), None));
}
#[unsafe(no_mangle)]
pub extern "C" fn beacon() -> *mut u8 {
    BEACON.with_borrow_mut(|b| b.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn heard(i: usize, from: u32, n: usize, now: f64) {
    let b = BEACON.with_borrow(|b| ChoraleBeacon::from_bytes(b.get(..n)?));
    if let Some(beacon) = b {
        let heard = ChoraleHeard {
            beacon,
            from: from.to_string(),
            age_us: 0,
        };
        MACHINES.with_borrow_mut(|all| all[i].as_mut().unwrap().heard(&heard, at(now)));
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn tick(i: usize, now: f64) -> *const f64 {
    MACHINES.with_borrow_mut(|all| {
        let machine = all[i].as_mut().unwrap();
        let tick = machine.tick(at(now));
        let size = tick
            .advertise
            .map(|message| {
                message
                    .beacon
                    .map(|beacon| {
                        let bytes = beacon.to_bytes();
                        BEACON.with_borrow_mut(|b| b[..bytes.len()].copy_from_slice(&bytes));
                        bytes.len()
                    })
                    .unwrap_or(0) as f64
            })
            .unwrap_or(-1.);
        let (part, beat) = tick
            .singing
            .map(|(p, b)| (p as u8 as f64, b))
            .unwrap_or((-1., 0.));
        FRAME.with_borrow_mut(|f| {
            *f = [
                size,
                part,
                beat,
                if machine.score().name == "wistful" {
                    1.
                } else {
                    2.
                },
                tick.joining as u8 as f64,
            ];
            f.as_ptr()
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn expression(piece: usize, part: usize, beat: f64) -> *const f64 {
    CATALOG.with(|scores| {
        let score = &scores[piece - 1];
        let mut low = 127u8;
        let mut high = 0u8;
        let mut current = None;
        for n in score.line(Part::ALL[part]) {
            low = low.min(n.midi);
            high = high.max(n.midi);
            if beat >= n.start_beat && beat < n.end_beat() {
                current = Some(n);
            }
        }
        // robotd's servo targets, including its short note release.
        let (mouth, reach, level) = current
            .map(|n| {
                let reach = f64::from(n.midi - low) / f64::from((high - low).max(1));
                let held = beat - n.start_beat < 0.92 * n.beats;
                (
                    n.vowel.open() * if held { 1. } else { 0.2 },
                    reach,
                    if held {
                        0.55 * n.level * n.vowel.level_scale()
                    } else {
                        0.
                    },
                )
            })
            .unwrap_or((0., 0., 0.));
        let head = chorale::head_expression(beat, reach);
        POSE.with_borrow_mut(|f| {
            *f = [mouth, head[0], head[1], head[2], head[3], level];
            f.as_ptr()
        })
    })
}
struct Voice {
    stream: Stream,
    line: Vec<Note>,
    beat_s: f64,
    detune: f64,
    onset: f64,
}
#[unsafe(no_mangle)]
pub extern "C" fn voice_start(seed: u32, piece: usize, part: usize, solo: bool) {
    let p = Personality::from_seed(seed);
    let role = Part::ALL[part];
    let seat = seat_for(&p, role);
    let mut stream = if solo {
        Stream::new(&p, "song", 0)
    } else {
        Stream::choral(&p, part as u32)
    };
    stream.set_speaker_rolloff(Some(300.));
    CATALOG.with(|scores| {
        let score = &scores[piece - 1];
        SYNTH.with_borrow_mut(|v| {
            *v = Some(Voice {
                stream,
                line: score.line(role).copied().collect(),
                beat_s: score.beat_s(),
                detune: 2f64.powf(seat.detune_cents / 1200.),
                onset: seat.onset_offset_s,
            })
        });
    });
}
// Mirrors robotd/src/sound.rs sing_start. An AudioWorklet supplies the DAC clock.
#[unsafe(no_mangle)]
pub extern "C" fn voice_block(beat: f64, count: usize) -> *const f32 {
    PCM.with_borrow_mut(|pcm| {
        SYNTH.with_borrow_mut(|v| {
            let v = v.as_mut().unwrap();
            let pos = beat - v.onset / v.beat_s;
            if let Some(n) = v
                .line
                .iter()
                .find(|n| pos >= n.start_beat && pos < n.end_beat())
            {
                v.stream.set_formant_shift(n.vowel.formant_shift());
                let held = pos - n.start_beat < 0.92 * n.beats;
                v.stream.set(
                    midi_hz(f64::from(n.midi)) * v.detune,
                    if held {
                        0.55 * n.level * n.vowel.level_scale()
                    } else {
                        0.
                    },
                    n.vowel.open(),
                );
            } else {
                v.stream.set_level(0.);
            }
            v.stream.block(&mut pcm[..count]);
            pcm.as_ptr()
        })
    })
}

// Music-follow mode drives the same voice continuously from its note detector.
#[unsafe(no_mangle)]
pub extern "C" fn voice_pitch_block(
    midi: f64,
    level: f64,
    open: f64,
    formant: f64,
    count: usize,
) -> *const f32 {
    PCM.with_borrow_mut(|pcm| {
        SYNTH.with_borrow_mut(|v| {
            let v = v.as_mut().unwrap();
            v.stream.set_formant_shift(formant);
            v.stream.set(
                midi_hz(midi),
                level.clamp(0., 1.) * 0.55,
                open.clamp(0., 1.),
            );
            v.stream.block(&mut pcm[..count]);
            pcm.as_ptr()
        })
    })
}
