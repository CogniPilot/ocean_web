import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {sourceDescription} from './fmi-source-description.mjs';

const {positionals, values} = parseArgs({allowPositionals: true, options: {
  headers: {type: 'string', default: '.deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers'},
}});
if (positionals.length !== 2) throw new Error('Usage: build-survey-slam-native.mjs source.fmu output.fmu [--headers directory]');
const [source, output] = positionals.map(path => resolve(path));
const arch = {x64: 'x86_64', arm64: 'aarch64'}[process.arch];
if (process.platform !== 'linux' || !arch) throw new Error('This builder supports native x86_64 and aarch64 Linux');
if (source === output) throw new Error('Choose a separate path for the native artifact');
const unzip = (...args) => execFileSync('unzip', args, {maxBuffer: 64 * 1024 * 1024});
const {modelName, modelIdentifier} = sourceDescription(unzip('-p', source, 'modelDescription.xml').toString());
if (modelName !== 'Wreck_SurveySLAM' || !/^[A-Za-z_]\w*$/.test(modelIdentifier)) {
  throw new Error('Expected the measurement-only Wreck.SurveySLAM export');
}
await mkdir(dirname(output), {recursive: true});
const work = await mkdtemp(join(tmpdir(), 'survey-slam-'));
const staging = await mkdtemp(join(dirname(output), '.survey-slam-'));
try {
  const files = unzip('-Z1', source).toString().trimEnd().split('\n')
    .filter(path => /^sources\/[\w.-]+\.[ch]$/.test(path)).sort();
  const sources = files.filter(path => path.endsWith('.c'));
  if (!sources.length) throw new Error('The FMU contains no C sources');
  await mkdir(join(work, 'sources'));
  await Promise.all(files.map(path => writeFile(join(work, path), unzip('-p', source, path))));
  const directory = `binaries/${arch}-linux`;
  const binary = `${directory}/${modelIdentifier}.so`;
  await mkdir(join(work, directory), {recursive: true});
  execFileSync(process.env.CC ?? 'cc', ['-std=c11', '-DFMI3_OVERRIDE_FUNCTION_PREFIX', '-O2', '-fPIC', '-shared',
    '-I', resolve(values.headers), ...sources.map(path => join(work, path)), '-lm', '-o', join(work, binary)], {stdio: 'inherit'});
  const archive = join(staging, 'output.fmu');
  await copyFile(source, archive);
  // Update an existing library even if the source archive has a newer timestamp.
  if (unzip('-Z1', source).toString().split('\n').includes(binary)) {
    execFileSync('zip', ['-q', '-d', archive, binary], {cwd: work});
  }
  execFileSync('zip', ['-q', archive, binary], {cwd: work});
  await rename(archive, output);
} finally {
  await rm(work, {recursive: true, force: true});
  await rm(staging, {recursive: true, force: true});
}
console.log(output);
