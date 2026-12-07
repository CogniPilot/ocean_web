import {createHash} from 'node:crypto';
import {cp,copyFile,mkdir,readFile,stat,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {requireComponentCoSimulation} from '../viewer/fmi3/co-simulation.mjs';
import {capOrtMemory} from './ort-memory.mjs';

const [output,modelRoot='viewer/fmi3']=process.argv.slice(2);
if(!output)throw Error('Usage: node scripts/prepare-microduck.mjs OUTPUT [MODEL_ROOT]');
const configuredBrowserSource=process.env.MICRODUCK_DIRECT_RUNTIME;
const browserSource=configuredBrowserSource||resolve(modelRoot,'microduck-browser');
const browserFiles=[['module','mjs'],['wasm','wasm'],['metadata','json']];
async function boardwalkAssets(){
  const readOptional=name=>readFile(resolve(modelRoot,name)).catch(error=>{
    if(error.code!=='ENOENT')throw error;
  });
  const [archive,hulls]=await Promise.all([
    readOptional('MicroDuckBoardwalkSystem.fmu'),
    readOptional('MicroDuckBoardwalkHulls.json')
  ]);
  if(!archive&&!hulls)return;
  if(!archive||!hulls)throw Error('MicroDuck boardwalk packaging requires MicroDuckBoardwalkSystem.fmu and MicroDuckBoardwalkHulls.json in '+resolve(modelRoot));
  return {archive,hulls};
}
async function browserAssets(directory,archive){
  const from=resolve(browserSource,directory);
  const archiveHash=createHash('sha256').update(archive).digest('hex');
  let sourceHash;
  try{sourceHash=(await readFile(resolve(from,'reference.sha256'),'utf8')).trim();}
  catch(error){if(error.code!=='ENOENT')throw error;}
  if(sourceHash!==archiveHash){
    const reason=sourceHash?'reference.sha256 belongs to a different FMU':'reference.sha256 is missing';
    if(configuredBrowserSource)throw Error('MicroDuck '+directory+' direct runtime at '+from+' cannot be packaged because '+reason);
    console.warn('MicroDuck '+directory+' will use the FMI component because '+reason+' at '+from);
    return;
  }
  return readBrowserFiles(from);
}
async function readBrowserFiles(from){
  return Promise.all(browserFiles.map(async ([name,extension])=>({
    name,extension,data:await readFile(resolve(from,'MicroduckWholeSystem.'+extension))
  })));
}
async function positionAssets(directory){
  const relative=directory+'-position';
  const committed=resolve(modelRoot,'microduck-browser',relative);
  for(const from of new Set([resolve(browserSource,relative),committed])){
    const exists=await stat(from).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(exists)return readBrowserFiles(from);
  }
  // Historical benchmark checkouts can predate the separate position plant.
  if(resolve(modelRoot)===resolve('viewer/fmi3'))throw Error('Missing MicroDuck position plant at '+committed);
}
const articulated=await boardwalkAssets();
const variants=await Promise.all([['island','MicroduckIsland'],['rollers','MicroduckRollers']].map(async ([directory,model])=>{
  const archive=await readFile(resolve(modelRoot,model+'.fmu'));
  return {directory,archive,browser:await browserAssets(directory,archive)};
}));
const source=new URL('site/',process.env.MICRODUCK_WEB?
  pathToFileURL(resolve(process.env.MICRODUCK_WEB)+'/'):new URL('../.deps/microduck_web/',import.meta.url));
const manifest=JSON.parse(await readFile(new URL('prebuilt/manifest.json',source)));
const {index}=manifest.models.MicroduckJawLocked.fmu;
const meta=JSON.parse(await readFile(new URL('prebuilt/'+index,source)));
const directory=dirname('prebuilt/'+index);
const files=[
  'fmu-session.js','simulation-options.js','fmu-page-contract.js','sha256.js','MICRODUCK-LICENSE','robot.xml',
  'prebuilt/manifest.json','prebuilt/'+index,'fmu/TRANSPILE-LICENSE',
  directory+'/'+meta.glue.file,...Object.values(meta.coreModules).map(({file})=>directory+'/'+file),
  'policies/velstand.onnx','policies/LICENSE','policies/DOWNLOADS.json',
  ...['ort.js','ort-wasm-simd-threaded.js','ort-wasm-simd-threaded.wasm','LICENSE'].map(name=>'vendor/onnxruntime-1.31.1/'+name)
];
await cp(new URL('../models/Microduck/Resources/',import.meta.url),resolve(output,'Resources'),{recursive:true});
const copies=files.map(name=>[name,name]);
copies.push(['pollen/microduck.glb','microduck.glb'],['pollen/MESH-LICENSE.txt','MESH-LICENSE.txt'],
  ['pollen/SOURCE.json','SOURCE.json'],['third_party/microduck_rl/LICENSE-MODELS.md','LICENSE-MODELS.md']);
await Promise.all(copies.map(async ([from,to])=>{
  const target=resolve(output,to);
  await mkdir(dirname(target),{recursive:true});
  await copyFile(new URL(from,source),target);
}));
// iOS cannot reserve the 4 GiB shared memory ORT's glue asks for (see ort-memory.mjs).
const ortGlue=resolve(output,'vendor/onnxruntime-1.31.1/ort-wasm-simd-threaded.js');
await writeFile(ortGlue,capOrtMemory(await readFile(ortGlue,'utf8')));

const {buildFmu,writeBuildFiles}=await import(new URL('../scripts/build-fmu.mjs',source));
const jco=process.env.JCO_TRANSPILE||new URL('../.deps/ocean-component/node_modules/@bytecodealliance/jco-transpile/dist/index.js',import.meta.url).pathname;
async function copyBrowser(target,assets){
  if(!assets)return;
  const files={};
  for(const {name,extension,data} of assets){
    const hash=createHash('sha256').update(data);
    const file='browser.'+hash.copy().digest('hex').slice(0,16)+'.'+extension;
    files[name]={file,integrity:'sha256-'+hash.digest('base64')};
    await writeFile(resolve(target,file),data);
  }
  return files;
}
async function copyBoardwalk(target,{archive,hulls}){
  const digest=createHash('sha256').update(hulls);
  const file='boardwalk-hulls.'+digest.copy().digest('hex').slice(0,16)+'.json';
  const {files,index,indexFile,indexSha256}=await buildFmu(archive,{jco});
  requireComponentCoSimulation(index);
  if(index.stateSerialization!==true)throw Error('MicroDuck boardwalk handoff requires FMI 3 state serialization and the MicroDuck browser state patch');
  await writeBuildFiles(target,files);
  await writeFile(resolve(target,file),hulls);
  return {index:indexFile,sha256:indexSha256,hulls:{file,integrity:'sha256-'+digest.digest('base64')}};
}
for(const {directory,archive,browser:assets} of variants){
  const target=resolve(output,directory);
  const {indexFile,files:runtimeFiles}=await buildFmu(archive,{jco});
  await writeBuildFiles(target,runtimeFiles);
  const sha256=createHash('sha256').update(await readFile(resolve(target,indexFile))).digest('hex');
  const browser=await copyBrowser(target,assets);
  const positionServo=await copyBrowser(target,await positionAssets(directory));
  const boardwalk=directory==='island'&&articulated?await copyBoardwalk(target,articulated):undefined;
  await writeFile(resolve(target,'manifest.json'),JSON.stringify({index:indexFile,sha256,browser,positionServo,boardwalk})+'\n');
}
