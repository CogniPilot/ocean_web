// Native benchmark entry points. Run from any directory with the SDK paths below.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {diverSkin} from '../../viewer/scuba-triangles.mjs';

const [mode,...args]=process.argv.slice(2);
process.chdir(fileURLToPath(new URL('../..',import.meta.url)));
const {env}=process;
const cc=env.CC || 'cc', cxx=env.CXX || 'c++', compiler=env.RUMOCA || '.deps/rumoca-upstream/target/debug/rumoca';
const node=process.execPath, bench='tools/collision-benchmark', duckBench=bench+'/microduck';
const diver='scripts/benchmarks/diver-dynamics', fmi=env.FMI_INCLUDE || '.deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers';
const run=(command,argv)=>execFileSync(command,argv,{stdio:'inherit'});
const read=path=>readFileSync(path,'utf8');
const capture=(cmd,argv)=>execFileSync(cmd,argv,{encoding:'utf8',stdio:['ignore','pipe','inherit'],maxBuffer:64*1024*1024});
const includes=(...dirs)=>dirs.map(dir=>'-I'+dir);
function required(key) {assert(env[key], 'Set '+key);return env[key];}
function directory(path) {mkdirSync(path,{recursive:true});return resolve(path);}
function library(sdk) {
  for(const path of [sdk+'/libmujoco.so.4.0.1',sdk+'/lib/libmujoco.so.4.0.1',sdk+'/lib/libmujoco.so']) if(existsSync(path)) return path;
  throw Error('Cannot find MuJoCo shared library in '+sdk);
}
function compile(modelFile,model,out,roots=[]) {
  run(compiler,['compile',modelFile,'-m',model,...roots.flatMap(p=>['--source-root',p]),'--target','fmi3','-o',out]);
  return join(out,model,'sources');
}
function sphere(out,sdk) {
  const src=compile(bench+'/SphereBoxProbe.mo','SphereBoxProbe',out,[env.MODELICA_MODELS||'.deps/rumoca-modelica/modelica','.deps/msl']);
  const lib=library(sdk);
  run(cc,['-O3','-std=c11','-D_POSIX_C_SOURCE=200809L',...includes(src,fmi,sdk+'/include'),bench+'/compare.c',src+'/rmc_functions.c',lib,'-Wl,-rpath,'+dirname(lib),'-lm','-o',out+'/compare']);
  run(out+'/compare',[]);
}
function planes(out) {
  const sdk=required('COAL_DIR'),mj=required('MUJOCO_DIR'),lib=library(mj);
  const base=['-std=c++17','-O3','-DNDEBUG'],file=bench+'/diver/plane.cpp';
  run(cxx,[...base,'-DUSE_COAL',file,...includes(sdk+'/include',sdk+'/include/eigen3'),'-L'+sdk+'/lib','-L'+sdk+'/lib64','-Wl,-rpath,'+sdk+'/lib:'+sdk+'/lib64','-Wl,-rpath-link,'+sdk+'/lib64','-Wl,--no-as-needed','-lcoal','-lz','-o',out+'/coal-plane']);
  run(cxx,[...base,file,...includes(mj+'/include'),lib,'-Wl,-rpath,'+dirname(lib),'-o',out+'/mujoco-plane']);
  run('cargo',['build','--release','--locked','--manifest-path','tools/bench-wreck-parry/Cargo.toml','--bin','diver-plane','--target-dir',out+'/parry']);
  const vertices=new Set(diverSkin.triangles.filter((_, i)=>i%4!==3)).size;
  assert(vertices>0,'The diver collision mesh has no referenced vertices');
  const probe=out+'/DiverSkinPlane.mo';
  writeFileSync(probe,'model DiverSkinPlane = DiverPlaneProbe(vertexCount='+vertices+');\n');
  const src=compile(probe,'DiverSkinPlane',out+'/rumoca',[bench+'/diver/DiverPlaneProbe.mo']);
  run(cc,['-O3','-std=c11',...includes(src,fmi),'-c',src+'/rmc_functions.c','-o',out+'/diver-plane.o']);
  run(cxx,[...base,'-DUSE_RUMOCA','-DDIVER_VERTICES='+vertices,file,...includes(src,fmi),out+'/diver-plane.o','-lm','-o',out+'/rumoca-plane']);
}
function walking(out,sdk) {
  const site=resolve(env.MICRODUCK_WEB||'.deps/microduck_web','site');
  for(const [file,hash] of [
    ['sources/GroundContact.mo','c8c27ec96a8f92a011da9ff7e617d5e65ea44004b80bf13e73bdb28882a6131c'],
    ['sources/MicroduckComponents.mo','5c2e2b26682c37d02c2bd58532a07723e33b18b61a2f389181b7641cf305ca4a'],
    ['robot.xml','ec9d2f731596cfc847a7fc3898ef8b5e67a548928abc23216537f1da8af2729c']]) {
    assert.equal(createHash('sha256').update(readFileSync(join(site,file))).digest('hex'),hash,'Unmatched walking fixture '+file);
  }
  const ground=read(site+'/sources/GroundContact.mo').match(/^function groundWrench\b[\s\S]*/m);
  assert(ground,'Missing groundWrench');
  writeFileSync(out+'/WalkingSole.mo',ground[0]+'\n'+read(duckBench+'/WalkingSole.mo'));
  const src=compile(out+'/WalkingSole.mo','WalkingSole',out);
  const names=[...new Set([...read(src+'/rmc_assign.c').matchAll(/status=(rumoca_scalar_pure_\d+)\(/g)].map(m=>m[1]))];
  assert.equal(names.length,1,'Cannot resolve generated walking function');
  const lib=library(sdk),ld=[lib,'-Wl,-rpath,'+dirname(lib),'-lm'];
  const flags=['-O3','-DNDEBUG','-std=c11','-ffp-contract=off',...includes(sdk+'/include',fmi)];
  writeFileSync(out+'/walk.txt',capture(node,[duckBench+'/fixture.mjs',dirname(site)]));
  run(cc,[...flags,'-fopenmp','-DWALKING_SOLE='+names[0],...includes(src),duckBench+'/walk.c',src+'/rmc_functions.c',...ld,'-o',out+'/walk']);
  env.OMP_NUM_THREADS ||= '1';
  run(out+'/walk',[out+'/walk.txt']);
  const dynamics=compile(diver+'/DryDiverDynamics.mo','DryDiverDynamics',out,[env.MODELICA_MODELS||'.deps/rumoca-modelica/modelica']);
  run(node,[diver+'/fixture.mjs',out]);run(node,[duckBench+'/robot.mjs',site,out]);
  const kernel=read(out+'/fixture.h').match(/^#define TREE_FORWARD (\w+)$/m)?.[1];assert(kernel);
  writeFileSync(out+'/walking.c','#include "rmc_functions.c"\nint walking_force(const double *x,double *y) { return '+names[0]+'((const double*[]){x},y,NULL); }\n');
  writeFileSync(out+'/exports.map','{global: walking_force; local: *;};\n');
  run(cc,[...flags,'-fPIC','-shared',...includes(src),out+'/walking.c','-Wl,--version-script='+out+'/exports.map','-lm','-o',out+'/libwalking.so']);
  run(cc,[...flags,...includes(dynamics),'-fopenmp','-DTREE_FORWARD='+kernel,duckBench+'/articulated.c','-L'+out,'-lwalking','-Wl,-rpath,'+out,...ld,'-o',out+'/articulated']);
  run(out+'/articulated',[out+'/duck.xml',out+'/controls.txt']);
  run(cc,[...flags,'-fopenmp',...includes(out,dynamics),diver+'/trajectory.c',...ld,'-o',out+'/diver-trajectory']);
  run(out+'/diver-trajectory',[out+'/diver.xml']);
}
function recorded(log,program,argv) {
  const result=capture(program,argv);
  writeFileSync(log,result);process.stdout.write(result);
}
function bindingFlags() {
  const config=env.PYTHON_CONFIG||'python3-config';
  const flags=argv=>capture(config,argv).trim().split(/\s+/).filter(Boolean);
  return {includes:[...includes(required('PYBIND11_INCLUDE')),...flags(['--includes'])],
    libs:[...flags(['--embed','--ldflags']),'-Wl,-rpath,'+capture(config,['--prefix']).trim()+'/lib']};
}
function newton(sdk,out,mode='verify') {
  assert(['time','verify'].includes(mode));
  env.MICRODUCK_REFERENCE=out+'/rumoca-reference.bin'; env.NEWTON_MJCF=out+'/newton.xml';
  recorded(out+'/native.log',node,[fileURLToPath(import.meta.url),'walking',sdk]);
  const flags=bindingFlags(), lib=library(sdk), dir=duckBench+'/newton';
  const cuda=env.CUDA_DRIVER_DIR ? ['-L'+env.CUDA_DRIVER_DIR,'-Wl,-rpath,'+env.CUDA_DRIVER_DIR] : [];
  run(cxx,['-std=c++17','-O2',...includes(sdk+'/include'),...flags.includes,...(env.CUDA_INCLUDE?includes(env.CUDA_INCLUDE):[]),...cuda,dir+'/bench.cc',...flags.libs,'-lcuda',lib,'-Wl,-rpath,'+dirname(lib),'-o',out+'/newton-bench']);
  recorded(out+'/newton.log',out+'/newton-bench',[env.MICRODUCK_REFERENCE,env.NEWTON_MJCF,dir+'/foot.cu',out+'/foot.cubin',mode]);
}
function warp(fmu,out) {
  const dir=diver+'/mjwarp',src=join(fmu,'sources'),mj=required('MUJOCO_DIR'),llvm=required('LLVM_BIN');
  required('RUMOCA_ROOT');required('CUDA_LIBDEVICE');required('FMI_INCLUDE');
  const lib=env.MUJOCO_LIBRARY||mj+'/libmujoco.so',cuda=required('CUDA_INCLUDE'),driver=env.CUDA_DRIVER_LIB||'/usr/lib/x86_64-linux-gnu';
  env.CLANG ||= 'clang';env.CUDA_ARCH ||= 'sm_86';
  run(node,[dir+'/submerged.mjs',out+'/submerged.xml']);run(node,[dir+'/prepare.mjs',src,out]);
  run(cc,['-std=c11','-O2','-ffp-contract=off','-DRMC_FMI3_INLINE_FACTORS',...includes(mj+'/include',fmi,src,out),dir+'/loads.c',out+'/capture.c',lib,'-Wl,-rpath,'+dirname(lib),'-lm','-o',out+'/loads']);
  run(out+'/loads',[out+'/submerged.xml',out+'/cases.bin',out+'/rigid.bin']);
  recorded(out+'/build-rigid.log',node,[dir+'/build-device.mjs',src,out]);
  const flags=bindingFlags();
  run(cxx,['-O2','-std=c++17',dir+'/warp.cc',...flags.includes,...flags.libs,'-o',out+'/warp']);
  run(cxx,['-O2','-std=c++17',...includes(cuda),dir+'/rigid.cc','-L'+driver,'-Wl,-rpath,'+driver,'-lcuda','-o',out+'/rigid']);
  for(const [i,order] of [['1',['warp','rigid']],['2',['rigid','warp']]]) for(const engine of order) {
    const input=engine==='warp'?['submerged.xml','cases.bin','warp-graph.dot']:['rigid.cubin','rigid.bin'];
    recorded(out+'/'+engine+'-'+i+'.log',out+'/'+engine,input.map(f=>join(out,f)));
  }
}
if (['sphere','walking'].includes(mode) && args.length===1) {
  const scratch=mkdtempSync(join(tmpdir(),'ocean-collision-'));
  try { (mode==='sphere'?sphere:walking)(scratch,resolve(args[0])); } finally {rmSync(scratch,{recursive:true,force:true});}
} else if(mode==='planes' && args.length===1) planes(directory(args[0]));
else if(mode==='newton' && [2,3].includes(args.length)) newton(resolve(args[0]),directory(args[1]),args[2]);
else if(mode==='warp' && args.length===2) warp(resolve(args[0]),directory(args[1]));
else throw Error('Usage: node tools/collision-benchmark/run.mjs sphere|walking MUJOCO_SDK / planes OUT / newton MUJOCO_SDK OUT [verify|time] / warp EXTRACTED_FMU OUT');
