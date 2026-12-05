import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {sourceDescription} from './fmi-source-description.mjs';

const [source, destination, ...flags] = process.argv.slice(2);
if (!source || !destination || (flags.length && !['--microduck','--microduck-island'].includes(flags.join(' ')))) {
  throw new Error('Usage: browser-fmi3.mjs source destination [--microduck | --microduck-island]');
}
const microduck = flags.length === 1;
const {modelName, token, variables} = sourceDescription(await readFile(join(source, 'modelDescription.xml'), 'utf8'));
await mkdir(destination, {recursive: true});
const headers = join(process.env.RUMOCA_FMI_SOURCE ?? '.deps/rumoca-upstream', 'crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers');
const c = join(source, 'sources');
const spectral = ['WakeSpectrum', 'OnrtWake'].includes(modelName);
const optimization = spectral || ['SwimmerWake', 'Wreck_SurveySLAM', 'Wreck_PiccardPositionHold'].includes(modelName)
  ? '-O1' : ['HarborTraffic', 'HerringGull'].includes(modelName) ? '-O3' : '-O2';
// The walking plant was profiled with this combination on its compiled articulated dynamics.
const optimizationFlags = flags[0] === '--microduck-island'
  ? ['-O3', '-flto', '-msimd128', '-mno-bulk-memory-opt'] : [optimization];
const symbols = ['current_instance', 'select_instance', 'release_instance',
  'create_instance', 'initialize', 'set_real', 'set_reals', 'read_real', 'read_integer',
  'advance', 'buffer', 'reference_buffer', 'read_batch'];
if (microduck) symbols.push('set_boolean', 'set_booleans', 'read_boolean', 'free_current_instance');
const sources = (await readdir(c)).filter(name => name.endsWith('.c')).sort().map(name => join(c, name));
const wasm = modelName + '.wasm';
const compiler = process.env.WASI_CC ?? 'wasm32-unknown-wasi-clang';
// Rumoca emits large unrolled accessors for the room volume. Optimize the numerical kernels separately.
const scratch = modelName === 'TunnelRoom' ? await mkdtemp(join(tmpdir(), 'room-reactor-')) : undefined;
try {
  if (scratch) {
    const index = sources.indexOf(join(c, 'model.c'));
    const object = join(scratch, 'bindings.o');
    execFileSync(compiler, ['-O0', '-I' + headers, '-I' + c, '-c', sources[index], '-o', object], {stdio: 'inherit'});
    sources[index] = object;
  }
  execFileSync(compiler, [
  ...(process.env.WASM_LD ? ['-fuse-ld=' + process.env.WASM_LD] : []),
  ...optimizationFlags,
  '-mexec-model=reactor', `-Wl,-z,stack-size=${spectral ? 8388608 : 4194304}`,
  ...symbols.map(name => '-Wl,--export=' + name), '-I' + headers, '-I' + c, ...sources,
  'scripts/browser-fmi3.c', '-o', join(destination, wasm),
  ], {stdio: 'inherit'});
} finally {
  if (scratch) await rm(scratch, {recursive:true, force:true});
}
const imports = WebAssembly.Module.imports(new WebAssembly.Module(await readFile(join(destination, wasm))));
const supported = new Set(['fd_close', 'fd_seek', 'fd_write', 'proc_exit']);
if (imports.some(({module, name}) => module !== 'wasi_snapshot_preview1' || !supported.has(name))) {
  throw new Error('Unsupported browser reactor imports: ' + JSON.stringify(imports));
}
if (!microduck) {
  for (const variable of Object.values(variables)) variable[2] = variable[2].reduce((n, size) => n * size, 1);
}
await writeFile(join(destination, modelName + '.json'), JSON.stringify({profile: 'fmi3-co-simulation', token, variables}));
await writeFile(join(destination, modelName + '.mjs'), `export default async function create({locateFile,wasmBinary,wasmModule}={}){
  const filename=${JSON.stringify(wasm)};
  const url=new URL(locateFile?.(filename)??filename,import.meta.url);
  const imports={wasi_snapshot_preview1:{
    fd_close(){return 8;},fd_seek(){return 8;},fd_write(){return 8;},proc_exit(code){throw Error('FMI reactor exited '+code);}
  }};
  async function loadBytes(){
    if(wasmBinary)return wasmBinary;
    if(url.protocol==='file:')return (await import('node:fs/promises')).readFile(url);
    const response=await fetch(url);
    if(!response.ok)throw Error('Could not load '+url);
    return response.arrayBuffer();
  }
  const instance=wasmModule?await WebAssembly.instantiate(wasmModule,imports):
    (await WebAssembly.instantiate(await loadBytes(),imports)).instance;
  const e=instance.exports;e._initialize?.();
  const api={get HEAPF64(){return new Float64Array(e.memory.buffer);},get HEAPU32(){return new Uint32Array(e.memory.buffer);},
    ccall(name,_type,argTypes,args){
      if(name!=='create_instance'||argTypes[0]!=='string')throw Error('Unexpected FMI binding '+name);
      const text=new TextEncoder().encode(args[0]+'\\0');
      if(text.length>1024)throw Error('FMI token is too long');
      new Uint8Array(e.memory.buffer,e.buffer(),text.length).set(text);
      return e.create_instance(e.buffer());
    }};
  for(const name of ${JSON.stringify(symbols)})api['_'+name]=e[name];
  return api;
}
`);
