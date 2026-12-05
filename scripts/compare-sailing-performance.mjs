// Compare the shipped physics in fresh processes, sequentially on the same CPU.
import {execFileSync} from 'node:child_process';
import {appendFileSync, writeFileSync} from 'node:fs';
import {arch, cpus, platform} from 'node:os';
import {fileURLToPath} from 'node:url';

const [reference, candidate, output, ...roles] = process.argv.slice(2);
if (!output) throw Error('Expected reference directory, candidate directory, and output JSON path');
const sailing = roles.length === 0;
const profile = fileURLToPath(new URL(sailing ? './profile-world.mjs' : './profile-physics.mjs', import.meta.url));
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const limit = 1.25;
// A healthy run ends well inside a minute. One that passes this limit fails the comparison at once,
// so that slow physics is reported by name and does not run out the job's time.
const runLimitSeconds = 120;
const report = {cpu: cpus()[0].model, arch: arch(), platform: platform(), node: process.version,
  ticks: 400, pairs: 3, maximumCostRatio: limit, runLimitSeconds, modes: {}};
const summary = [sailing ? '## Hobie physics performance in Swell' : '## Physics performance by model', '',
  `| ${sailing ? 'Wakes' : 'Model'} | Reference speed | Candidate speed | Median paired step-cost ratio | Candidate p95 step |`,
  '| --- | ---: | ---: | ---: | ---: |'];
let passed = true;
function stop(mode, build, reason) {
  const message = `${mode}: the ${build} build ${reason}.` +
    (build === 'reference' ? ' The reference is the base of this comparison, so the fault was there before this change.' : '');
  console.error(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
  report.stopped = {mode, build, reason};
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  process.exit(1);
}
for (const mode of sailing ? ['off', 'on'] : roles) {
  // Avoid V8's TurboFan zone OOM compiling the large MicroDuck roller kernel.
  // Both releases use the baseline tier for the corresponding comparison.
  const robot = mode.startsWith('microduck-');
  const flags = robot ? ['--liftoff-only'] :
    ['--no-liftoff', '--no-wasm-lazy-compilation', '--no-wasm-async-compilation'];
  const wasmTier = robot ? 'baseline (Liftoff)' : 'optimized, eager compilation';
  const runs = [];
  for (let round = 0; round < report.pairs; round++) {
    const pair = {};
    const order = round % 2 ? ['candidate', 'reference'] : ['reference', 'candidate'];
    for (const build of order) {
      const dir = build === 'reference' ? reference : candidate;
      // Benchmark warmed optimized code. V8 tier-up can otherwise move a
      // long physics kernel between baseline and optimized code mid-sample.
      const args = [...flags, profile, dir,
        ...(sailing ? [String(report.ticks), '--swell', ...(mode === 'off' ? ['--low'] : [])] : [mode, String(report.ticks)])];
      const label = sailing ? 'Wakes ' + mode : mode;
      console.log('%s, pair %d, %s', label, round + 1, build);
      try {
        pair[build] = JSON.parse(execFileSync(process.execPath, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
          timeout: runLimitSeconds * 1000, killSignal: 'SIGKILL'}));
      } catch (error) {
        if (error.code === 'ETIMEDOUT') stop(label, build, `did not finish ${report.ticks} timed steps within ${runLimitSeconds} s`);
        if (!error.status) throw error;
        stop(label, build, 'failed its run with the error above');
      }
    }
    // Include the bound pose read that the worker needs after stepping.
    const stepCost = run => sailing ? run.milliseconds.all.mean + run.milliseconds.readPose.mean :
      run.timing.step.mean + run.timing.read.mean;
    pair.ratio = stepCost(pair.candidate) / stepCost(pair.reference);
    runs.push(pair);
  }
  const ratio = median(runs.map(run => run.ratio));
  report.modes[mode] = {runs, medianRatio: ratio, wasmTier};
  const typical = (build, metric) => median(runs.map(run => metric(run[build])));
  const speed = run => sailing ? run.simulationSecondsPerWallSecond : run.realTimeFactor;
  const p95 = typical('candidate', run => sailing ? run.milliseconds.all.p95 : run.timing.step.p95);
  summary.push(`| ${mode} | ${typical('reference', speed).toFixed(2)}× | ${typical('candidate', speed).toFixed(2)}× | ${ratio.toFixed(2)}× | ${p95.toFixed(1)} ms |`);
  if (!(ratio <= limit)) passed = false;
}
summary.push('', `A median paired cost increase above ${(limit - 1) * 100}% fails the comparison. Speeds are simulated seconds per wall second on ${report.cpu} (${report.node}).`, '');
writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(summary.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n'));
if (!passed) process.exitCode = 1;
