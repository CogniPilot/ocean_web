// Import the surveyed mesh and the Rumoca edge-intersection FMU. Preserve shared
// face ownership while removing buried cells and closing each wet cell at the bed.
import {readFileSync,writeFileSync} from 'node:fs';
import {WASI} from 'node:wasi';
import {matrices} from './read-volume-mat.mjs';
import terrain from '../../viewer/bathymetry.js';
import {wreckSites} from '../../viewer/red-sea-sites.mjs';
const [input,output,wasm,description]=process.argv.slice(2);
const site=wreckSites.find(site=>site.id==='yatush');
const originZ=terrain.height(site.east,site.north)-site.burial;
const bed=Number((terrain.surfaceHeight(site.east,site.north)-originZ).toFixed(9));
const xml=readFileSync(description,'utf8'),wasi=new WASI({version:'preview1'});
const {instance}=await WebAssembly.instantiate(readFileSync(wasm),wasi.getImportObject());
wasi.initialize(instance);
const f=instance.exports;
function string(s){const p=f.malloc(s.length+1);new Uint8Array(f.memory.buffer,p,s.length+1).set(new TextEncoder().encode(s+'\0'));return p;}
const model=f.fmi3InstantiateCoSimulation(string('bed'),string(xml.match(/instantiationToken="([^"]+)"/)[1]),0,0,0,0,0,0,0,0,0,0);
if(!model||f.fmi3EnterInitializationMode(model,0,0,0,0,0)||f.fmi3ExitInitializationMode(model))throw Error('Bed FMU initialization failed');
const refs=f.malloc(16),values=f.malloc(128*8),buffer=new Float64Array(f.memory.buffer,values,128);
new Uint32Array(f.memory.buffer,refs,4).set(['vertices','count','bed','polygon'].map(name=>Number(xml.match(new RegExp('name="'+name+'" valueReference="(\\d+)"'))[1])));
const mesh=matrices(input),P=mesh.get('points'),F=mesh.get('faces'),K=mesh.get('corners');
for(let p=0;p<P.rows;p++){
  if(Math.abs(terrain.surfaceHeight(site.east+P.at(p,0),site.north+P.at(p,1))-originZ-bed)>1e-6)
    throw Error('Terrain varies across the wreck mesh and needs a nonplanar bed clip');
}
const xs=[],ys=[],zs=[],first=[],owners=[],others=[],patch=[],corners=[];
const pointIds=new Uint32Array(P.rows),cellIds=new Uint32Array(mesh.get('header').at(0,4)+1);
const heights=Float64Array.from({length:P.rows},(_,p)=>P.at(p,2));
const intersections=new Map(),caps=new Map();
let nCells=0;
function point(x,y,z){xs.push(x);ys.push(y);return zs.push(z);}
function wetVertex(i){return pointIds[i]||=point(P.at(i),P.at(i,1),heights[i]);}
function clippedFace(ids){
  if(ids.length>16)throw Error('Face exceeds the Modelica clip kernel extent');
  for(let j=0;j<ids.length;j++)for(let d=0;d<3;d++)buffer[3*j+d]=P.at(ids[j],d);
  buffer[48]=ids.length;buffer[49]=bed;
  if(f.fmi3SetFloat64(model,refs,3,values,50)||f.fmi3GetFloat64(model,refs+12,1,values,128))
    throw Error('Rumoca could not clip the bed face');
  const wet=[];
  for(let k=0;k<128&&buffer[k];k+=4){
    const tag=buffer[k];
    if(tag>0){wet.push(wetVertex(ids[tag-1]));continue;}
    const x=buffer[k+1],y=buffer[k+2];
    if(buffer[k+3]!==bed)throw Error('Intersection above or below bed');
    // Coarse and fine neighbours may reach the same vertex via split edges.
    const key=Math.round(x*1e10)+','+Math.round(y*1e10);
    if(!intersections.has(key))intersections.set(key,point(x,y,bed));
    wet.push(intersections.get(key));
  }
  return wet;
}
function face(loop,a,b,tag){
  first.push(corners.length+1);corners.push(...loop);
  owners.push(cellIds[a]||=++nCells);others.push(b?(cellIds[b]||=++nCells):0);patch.push(tag);
}
function capEdge(c,a,b){
  if(!c)return;
  let links=caps.get(c);if(!links){links=new Map();caps.set(c,links);}
  if(links.has(a))throw Error('Branch in bed perimeter for cell '+c);
  links.set(a,b);
}
for(let i=0;i<F.rows;i++){
  const begin=F.at(i)-1,end=i+1<F.rows?F.at(i+1)-1:K.rows;
  const ids=[];let above=false,below=false;
  for(let j=begin;j<end;j++){
    const id=K.at(j)-1;ids.push(id);
    if(heights[id]>=bed)above=true;else below=true;
  }
  if(!above)continue;
  const loop=below?clippedFace(ids):ids.map(wetVertex);
  if(loop.length<3)continue;
  const a=F.at(i,1),b=F.at(i,2);
  face(loop,a,b,F.at(i,3));
  if(below)for(let j=0;j<loop.length;j++){
    const u=loop[j],v=loop[(j+1)%loop.length];
    if(zs[u-1]===bed&&zs[v-1]===bed){capEdge(a,v,u);capEdge(b,u,v);}
  }
}
for(const [c,links] of caps){
  const loop=[],start=links.keys().next().value;let p=start;
  do{loop.push(p);const q=links.get(p);if(!q)throw Error('Open bed perimeter for cell '+c);links.delete(p);p=q;}while(p!==start);
  if(loop.length<3||links.size)throw Error('Invalid bed polygon for cell '+c);
  face(loop,c,0,5);
}
f.fmi3FreeInstance(model);
function matrix(name,columns){
  const rows=columns[0].length,offset=21+name.length,bytes=Buffer.allocUnsafe(offset+8*rows*columns.length);
  [0,rows,columns.length,0,name.length+1].forEach((n,i)=>bytes.writeInt32LE(n,4*i));
  bytes.write(name+'\0',20);
  columns.forEach((col,j)=>{for(let i=0;i<rows;i++)bytes.writeDoubleLE(col[i],offset+8*(j*rows+i));});
  return bytes;
}
writeFileSync(output,Buffer.concat([matrix('header',[[1],[xs.length],[first.length],[corners.length],[nCells]]),
  matrix('points',[xs,ys,zs]),matrix('faces',[first,owners,others,patch]),matrix('corners',[corners])]));
console.log(nCells+' wet cells, '+caps.size+' fitted bed faces at '+bed+' m');
