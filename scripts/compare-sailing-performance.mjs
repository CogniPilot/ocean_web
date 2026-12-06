// Compare the shipped physics in fresh processes, sequentially on the same CPU.
import {spawnSync} from 'node:child_process';
import {appendFileSync, writeFileSync} from 'node:fs';
import {arch, cpus, platform} from 'node:os';
import {fileURLToPath} from 'node:url';
import {comparisonVerdict, median} from './comparison-verdict.mjs';

const [reference, candidate, output, ...roles] = process.argv.slice(2);
if (!output) throw Error('Expected reference directory, candidate directory, and output JSON path');
const sailing = roles.length === 0;
const profile = fileURLToPath(new URL(sailing ? './profile-world.mjs' : './profile-physics.mjs', import.meta.url));
const limit = 1.25;
// A healthy run ends well inside a minute. A candidate run that passes this limit fails the
// comparison at once, so that slow physics is reported by name and does not run out the job's time.
// A reference that fails its own run cannot be compared from then on. Pairs that both builds
// finished are still judged. With none, the change is judged by the limits alone, so that the
// change which repairs a slow base can pass.
const runLimitSeconds = 120;
const report = {cpu: cpus()[0].model, arch: arch(), platform: platform(), node: process.version,
  ticks: 400, pairs: 3, maximumCostRatio: limit, runLimitSeconds, modes: {}};
const summary = [sailing ? '## Hobie physics performance in Swell' : '## Physics performance by model', '',
  `| ${sailing ? 'Wakes' : 'Model'} | Reference speed | Candidate speed | Median paired step-cost ratio | Candidate p95 step |`,
  '| --- | ---: | ---: | ---: | ---: |'];
let passed = true;
const notes = [];
function stop(mode, reason) {
  const message = `${mode}: the candidate build ${reason}.`;
  console.error(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
  report.stopped = {mode, build: 'candidate', reason};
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
  let referenceFailure;
  for (let round = 0; round < report.pairs; round++) {
    const pair = {};
    const order = round % 2 ? ['candidate', 'reference'] : ['reference', 'candidate'];
    for (const build of order) {
      if (build === 'reference' && referenceFailure) continue;
      const dir = build === 'reference' ? reference : candidate;
      // Benchmark warmed optimized code. V8 tier-up can otherwise move a
      // long physics kernel between baseline and optimized code mid-sample.
      const args = [...flags, profile, dir,
        ...(sailing ? [String(report.ticks), '--swell', ...(mode === 'off' ? ['--low'] : [])] : [mode, String(report.ticks)])];
      const label = sailing ? 'Wakes ' + mode : mode;
      console.log('%s, pair %d, %s', label, round + 1, build);
      const run = spawnSync(process.execPath, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        timeout: runLimitSeconds * 1000, killSignal: 'SIGKILL'});
      process.stderr.write(run.stderr ?? '');
      if (run.status === 0) { pair[build] = JSON.parse(run.stdout); continue; }
      if (run.error?.code !== 'ETIMEDOUT' && !run.status) throw run.error ?? Error(label + ' ended on signal ' + run.signal);
      // The first error line of the run says what failed, such as the step that was too slow.
      const detail = /^\w*Error(?: \[\w+\])?: (.+)$/m.exec(run.stderr ?? '')?.[1];
      const reason = run.error?.code === 'ETIMEDOUT' ? `did not finish ${report.ticks} timed steps within ${runLimitSeconds} s` :
        'failed its run' + (detail ? ': ' + detail : ' with exit code ' + run.status);
      if (build === 'candidate') stop(label, reason);
      referenceFailure = reason;
      console.error(`${label}: the reference build ${reason}. It is not run again. The candidate must still pass the limits.`);
    }
    // Include the bound pose read that the worker needs after stepping.
    const stepCost = run => sailing ? run.milliseconds.all.mean + run.milliseconds.readPose.mean :
      run.timing.step.mean + run.timing.read.mean;
    if (pair.reference && pair.candidate) pair.ratio = stepCost(pair.candidate) / stepCost(pair.reference);
    runs.push(pair);
  }
  const typical = (build, metric) => median(runs.filter(run => run[build]).map(run => metric(run[build])));
  const speed = run => sailing ? run.simulationSecondsPerWallSecond : run.realTimeFactor;
  const p95 = typical('candidate', run => sailing ? run.milliseconds.all.p95 : run.timing.step.p95);
  const {compared, ratio, passed: withinLimit} = comparisonVerdict(runs, limit);
  report.modes[mode] = {runs, comparedPairs: compared, ...(compared ? {medianRatio: ratio} : {}), ...(referenceFailure ? {referenceFailure} : {}), wasmTier};
  summary.push(`| ${mode} | ${compared ? typical('reference', speed).toFixed(2) + '×' : 'failed'} | ${typical('candidate', speed).toFixed(2)}× | ` +
    `${compared ? ratio.toFixed(2) + '×' + (compared < report.pairs ? ` (${compared} of ${report.pairs} pairs)` : '') : 'not compared'} | ${p95.toFixed(1)} ms |`);
  if (referenceFailure) {
    const warning = `${mode} was ${compared ? `compared in ${compared} of ${report.pairs} pairs only` : 'not compared'}: the reference build ${referenceFailure}. ` +
      (compared ? 'The finished pairs were judged.' : 'Every candidate run passed the step and run limits, and no cost ratio is available.');
    notes.push('> [!WARNING]', '> ' + warning, '');
    // A workflow command, so that the run's summary page carries the warning too.
    if (process.env.GITHUB_ACTIONS) console.log('::warning title=Physics reference failed::' + warning);
  }
  if (!withinLimit) passed = false;
}
summary.push('', ...notes, `A median paired cost increase above ${(limit - 1) * 100}% fails the comparison. Speeds are simulated seconds per wall second on ${report.cpu} (${report.node}).`, '');
writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(summary.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n'));
if (!passed) process.exitCode = 1;
