# MicroDuck chorale

Each simulated singer runs Pollen Robotics’ `robotd::Chorale` state machine at revision `600d1236da80cde78352cdf07cb6efb3da3f2020`. Its virtual radio exchanges Pollen's `0xC1` advertising payload with nearby robots over the fleet data channel. Ducks advertise that they are listening, elect a conductor, and use the conductor’s roster to cast up to four voices by register. Followers lock to beat changes during the silent count-in and can relay a performance. At each round the conductor picks from the two release scores, *Duck Strut* and *Wistful*. [Robot behavior](https://github.com/pollen-robotics/microduck/blob/600d1236da80cde78352cdf07cb6efb3da3f2020/robotd/src/chorale.rs) · [Beat tracker](https://github.com/pollen-robotics/microduck/blob/600d1236da80cde78352cdf07cb6efb3da3f2020/sounds/src/chorale/beat.rs)

The browser synthesizes the singer's PCM with the upstream `sounds::Stream`, seeded by its fleet identity and duck slot. Each part uses its own tuning, vowel formants, vibrato, breath and 300 Hz speaker response. The beak releases during the last 8% of a note and the rendered head follows the robot’s beat-driven `head_expression`. The audio worklet resamples the robot’s 48 kHz signal to the output device. Browsers without AudioWorklet run the same generator in a Web Audio buffer callback. [Voice playback](https://github.com/pollen-robotics/microduck/blob/600d1236da80cde78352cdf07cb6efb3da3f2020/robotd/src/sound.rs) · [Synthesis and scores](https://github.com/pollen-robotics/microduck/tree/600d1236da80cde78352cdf07cb6efb3da3f2020/sounds)

Ocean Web adds a manual solo for the caller while the physical chorale protocol waits for company. NPC patrols approach the caller and take their seats before opting into the chorale. Fleet listeners render each singer’s published score position. WebRTC replaces the physical radio. The simulation models the 125 ms advertising-slot delay and uses the browser’s monotonic clock.

## Rebuild the browser module

Use a checkout of Pollen Robotics’ pinned repository, Node, Cargo, and Rust's `wasm32-unknown-unknown` target. The build script adapts the state machine's clock to the browser, seeds the initial round, and limits the repertoire to the two release scores. The adapter and rendered resources are derived from the Apache-2.0 upstream. [License](LICENSE) · [Dependency notices](DEPENDENCY-LICENSES.txt.gz) · [Rust library notices](RUST-COPYRIGHT.html.gz)

```sh
node scripts/build-microduck-chorale.mjs "$MICRODUCK_SOURCE"
node scripts/check-microduck-chorale.mjs
```

## Reference recordings

The model also includes eight offline reference stems and their beak cues. Bass, tenor, alto, and soprano use voice seeds 7, 100, 42, and 28 respectively. To regenerate them, add FFmpeg to PATH and run from Ocean Web.

```sh
mkdir -p "$MICRODUCK_SOURCE/sounds/examples"
cp scripts/render-microduck-chorale.rs "$MICRODUCK_SOURCE/sounds/examples/ocean.rs"
cargo run --release --manifest-path "$MICRODUCK_SOURCE/Cargo.toml" -p sounds --example ocean -- "$PWD/models/Microduck/Resources/chorale"
```
