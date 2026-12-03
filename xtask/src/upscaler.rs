// SPDX-License-Identifier: Apache-2.0

use rand::{Rng, SeedableRng, rngs::StdRng};
use rand_distr::StandardNormal;
use std::f32::consts::PI;
use std::fs;
use std::io;
use std::path::Path;

const WIDTH: usize = 12;
const BATCH: usize = 512;

struct Example {
    input: [f32; 9],
    target: [f32; 4],
}

struct Parameters {
    kernel: [[f32; 9]; WIDTH],
    offset: [f32; WIDTH],
    residual: [[f32; 4]; WIDTH],
}

impl Parameters {
    fn zeros() -> Self {
        Self {
            kernel: [[0.0; 9]; WIDTH],
            offset: [0.0; WIDTH],
            residual: [[0.0; 4]; WIDTH],
        }
    }

    fn random(rng: &mut StdRng) -> Self {
        let mut result = Self::zeros();
        for row in &mut result.kernel {
            for weight in row {
                *weight = 0.28 * rng.sample::<f32, _>(StandardNormal);
            }
        }
        result.offset.fill(0.01);
        for row in &mut result.residual {
            for weight in row {
                *weight = 0.07 * rng.sample::<f32, _>(StandardNormal);
            }
        }
        result
    }

    fn values_mut(&mut self) -> impl Iterator<Item = &mut f32> {
        self.kernel
            .iter_mut()
            .flatten()
            .chain(&mut self.offset)
            .chain(self.residual.iter_mut().flatten())
    }

    fn predict(&self, input: &[f32; 9]) -> ([f32; WIDTH], [f32; WIDTH], [f32; 4]) {
        let mut pre_activation = [0.0; WIDTH];
        let mut activation = [0.0; WIDTH];
        let mut predicted = [0.0; 4];
        for k in 0..WIDTH {
            pre_activation[k] = self.offset[k] + dot(input, &self.kernel[k]);
            activation[k] = pre_activation[k].max(0.0) - self.offset[k].max(0.0);
            for (value, weight) in predicted.iter_mut().zip(self.residual[k]) {
                *value += activation[k] * weight;
            }
        }
        (pre_activation, activation, predicted)
    }
}

pub fn train(mut flags: &[&str]) -> io::Result<()> {
    let mut steps: u32 = 2400;
    let mut output = Path::new("viewer/neural-upscaler-model.mjs");
    while !flags.is_empty() {
        flags = match flags {
            ["--steps", value, rest @ ..] => {
                steps = value.parse().map_err(io::Error::other)?;
                rest
            }
            ["--output", value, rest @ ..] => {
                output = Path::new(value);
                rest
            }
            [flag, ..] => {
                return Err(io::Error::other(format!(
                    "Invalid upscaler argument {flag}"
                )));
            }
            [] => unreachable!(),
        };
    }
    if steps == 0 {
        return Err(io::Error::other("Use at least one training step"));
    }
    let training = examples(1201, 65536);
    let validation = examples(4612, 8192);
    let mut rng = StdRng::seed_from_u64(42);
    let mut model = Parameters::random(&mut rng);
    let mut mean = Parameters::zeros();
    let mut variance = Parameters::zeros();
    let (mut mean_power, mut variance_power) = (1.0_f64, 1.0_f64);
    for step in 1..=steps {
        let mut gradient = Parameters::zeros();
        for _ in 0..BATCH {
            let Example { input, target } = &training[rng.random_range(0..training.len())];
            let (hidden, activation, predicted) = model.predict(input);
            let error = std::array::from_fn(|c| (predicted[c] - target[c]) / BATCH as f32);
            for k in 0..WIDTH {
                let backward = dot(&error, &model.residual[k]);
                let slope = if hidden[k] > 0.0 { backward } else { 0.0 };
                gradient.offset[k] += slope - if model.offset[k] > 0.0 { backward } else { 0.0 };
                for (value, &sample) in gradient.kernel[k].iter_mut().zip(input) {
                    *value += sample * slope;
                }
                for (value, delta) in gradient.residual[k].iter_mut().zip(error) {
                    *value += activation[k] * delta;
                }
            }
        }
        let rate = 0.005 * (0.15 + 0.85 * (1.0 - step as f32 / steps as f32));
        mean_power *= 0.9;
        variance_power *= 0.999;
        for (((parameter, gradient), mean), variance) in model
            .values_mut()
            .zip(gradient.values_mut())
            .zip(mean.values_mut())
            .zip(variance.values_mut())
        {
            *mean = 0.9 * *mean + 0.1 * *gradient;
            *variance = 0.999 * *variance + 0.001 * *gradient * *gradient;
            let corrected_mean = *mean / (1.0 - mean_power) as f32;
            let corrected_variance = *variance / (1.0 - variance_power) as f32;
            *parameter -= rate * corrected_mean / (corrected_variance.sqrt() + 1e-8);
        }
    }

    let mut baseline = 0.0;
    let mut residual = 0.0;
    for Example { input, target } in &validation {
        let (_, _, predicted) = model.predict(input);
        for (&target, predicted) in target.iter().zip(predicted) {
            baseline += f64::from(target).powi(2);
            residual += f64::from(target - predicted).powi(2);
        }
    }
    let quality = |sum: f64| 10.0 * ((validation.len() * 4) as f64 / sum).log10();
    println!(
        "Held-out PSNR {:.2} dB bilinear, {:.2} dB neural",
        quality(baseline),
        quality(residual)
    );

    let path = output.parent().unwrap_or_else(|| Path::new("."));
    if !path.as_os_str().is_empty() {
        fs::create_dir_all(path)?;
    }
    let line = |name, value: serde_json::Value| format!("export const {name}={value};\n");
    let round = |value: f32| (f64::from(value) * 1e7).round() / 1e7;
    let source = format!(
        "// SPDX-License-Identifier: Apache-2.0\n// Generated by cargo xtask train-neural-upscaler.\n{}{}{}",
        line(
            "kernel",
            serde_json::json!(model.kernel.map(|row| row.map(round)))
        ),
        line("offset", serde_json::json!(model.offset.map(round))),
        line(
            "residual",
            serde_json::json!(model.residual.map(|row| row.map(round)))
        ),
    );
    fs::write(output, source)
}

fn dot<const N: usize>(left: &[f32; N], right: &[f32; N]) -> f32 {
    left.iter().zip(right).map(|(a, b)| a * b).sum()
}

fn examples(seed: u64, count: usize) -> Vec<Example> {
    let mut rng = StdRng::seed_from_u64(seed);
    (0..count).map(|_| example(&mut rng)).collect()
}

fn example(rng: &mut StdRng) -> Example {
    let mut image = [[0.0; 12]; 12];
    let coordinates = |value| value as f32 * 0.25 - 1.375;
    let mut fill = |sample: &mut dyn FnMut(f32, f32) -> f32| {
        for (y, row) in image.iter_mut().enumerate() {
            for (x, value) in row.iter_mut().enumerate() {
                *value += sample(coordinates(x), coordinates(y));
            }
        }
    };
    let luminance = rng.random_range(0.15..0.85);
    let dx = rng.random_range(-0.09..0.09);
    let dy = rng.random_range(-0.09..0.09);
    fill(&mut |x, y| luminance + dx * x + dy * y);
    for _ in 0..3 {
        let (sin, cos) = rng.random_range(-PI..PI).sin_cos();
        let amplitude = rng.random_range(0.0..0.13);
        let frequency = rng.random_range(0.5..6.0);
        let phase = rng.random_range(-PI..PI);
        fill(&mut |x, y| amplitude * (frequency * (cos * x + sin * y) + phase).sin());
    }
    for _ in 0..2 {
        let (sin, cos) = rng.random_range(-PI..PI).sin_cos();
        let center = rng.random_range(-1.5..1.5);
        let curve = rng.random_range(-0.28..0.28);
        let softness = rng.random_range(0.08..0.55);
        let size = rng.random_range(0.15..1.8);
        let strength = rng.random_range(-0.70..0.70);
        let edge = rng.random_bool(0.55);
        fill(&mut |x, y| {
            let across = -sin * x + cos * y;
            let signed = cos * x + sin * y - center + curve * across * across;
            let distance = if edge { signed } else { size - signed.abs() };
            strength * (distance / softness + 0.5).clamp(0.0, 1.0)
        });
    }
    let high: [[f32; 6]; 6] = halve(image.map(|row| row.map(|value| value.clamp(0.0, 1.0))));
    let low: [[f32; 3]; 3] = halve(high);
    let middle = low[1][1];
    let input = std::array::from_fn(|i| low[i / 3][i % 3] - middle);
    let target = std::array::from_fn(|i| {
        let (row, col) = (2 * (i / 2), 2 * (i % 2));
        let base = (9.0 * middle + 3.0 * (low[1][col] + low[row][1]) + low[row][col]) / 16.0;
        high[2 + i / 2][2 + i % 2] - base
    });
    Example { input, target }
}

fn halve<const N: usize, const HALF: usize>(image: [[f32; N]; N]) -> [[f32; HALF]; HALF] {
    std::array::from_fn(|y| {
        std::array::from_fn(|x| {
            let (x, y) = (2 * x, 2 * y);
            (image[y][x] + image[y][x + 1] + image[y + 1][x] + image[y + 1][x + 1]) * 0.25
        })
    })
}
