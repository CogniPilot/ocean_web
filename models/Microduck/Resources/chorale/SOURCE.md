# MicroDuck chorale

The performances of *Duck Strut* and *Wistful* use Pollen Robotics’ original scores and the robot's Rust voice synthesizer at revision `600d1236da80cde78352cdf07cb6efb3da3f2020`, licensed under Apache-2.0. Each mono Opus file contains one part, rendered with the upstream speaker response, choral stream, tuning spread, and articulation. The bass, tenor, alto, and soprano use voice seeds 7, 100, 42, and 28. Ocean Web generated the compressed stems and vowel timing data from those sources. [Scores and synthesizer](https://github.com/pollen-robotics/microduck/tree/600d1236da80cde78352cdf07cb6efb3da3f2020/sounds) · [License](LICENSE)

The hardware uses BLE advertisements for discovery, conductor election, roster distribution, and beat tracking. Its follower averages the arrival phase of up to 25 beats at the score's fixed tempo. Ocean Web distributes the conductor's elapsed performance time and roster over its fleet data channel. Each browser renders the shared parts on its Web Audio clock. The boardwalk patrol's approach and sitting behavior is specific to Ocean Web. [Robot behavior](https://github.com/pollen-robotics/microduck/blob/600d1236da80cde78352cdf07cb6efb3da3f2020/docs/robot/cheatsheet.md#the-duck-chorale) · [Beat tracking](https://github.com/pollen-robotics/microduck/blob/600d1236da80cde78352cdf07cb6efb3da3f2020/sounds/src/chorale/beat.rs)

To regenerate from Ocean Web, set `MICRODUCK_SOURCE` to a checkout of the pinned Pollen repository and put Cargo and FFmpeg on PATH.

```sh
mkdir -p "$MICRODUCK_SOURCE/sounds/examples"
cp scripts/render-microduck-chorale.rs "$MICRODUCK_SOURCE/sounds/examples/ocean.rs"
cargo run --release --manifest-path "$MICRODUCK_SOURCE/Cargo.toml" -p sounds --example ocean -- "$PWD/models/Microduck/Resources/chorale"
```
