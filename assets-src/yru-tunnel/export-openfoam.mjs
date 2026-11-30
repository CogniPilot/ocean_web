// Package the fixed-sail OpenFOAM wall field and streamline samples for the viewer.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const [directory,iteration='400',sliceDirectory]=process.argv.slice(2);
if(!directory)throw Error('Pass the OpenFOAM case directory');
const density=1.225,dynamicPressure=32.5,speed=Math.sqrt(2*dynamicPressure/density);
function solutionHash(root){
  const hash=createHash('sha256');
  const fields=['constant/polyMesh/points','constant/polyMesh/faces',
    'constant/polyMesh/owner','constant/polyMesh/neighbour',`${iteration}/p`,`${iteration}/U`];
  for(const field of fields){
    const bytes=readFileSync(join(root,field));
    hash.update(`${field}:${bytes.length}\n`).update(bytes);
  }
  return hash.digest('hex');
}
function numbers(document,name){
  const match=[...document.matchAll(/<DataArray\b([^>]*)>([\s\S]*?)<\/DataArray>/g)]
    .find(([,attributes])=>attributes.includes(`Name='${name}'`));
  assert(match,`Missing VTK field ${name}`);
  const [,descriptor,data]=match;
  if(descriptor.includes("format='ascii'"))return data.trim().split(/\s+/).map(Number);
  const bytes=Buffer.from(data,'base64');
  const reportedLength=Number(bytes.readBigUInt64LE()),payloadLength=bytes.length-8;
  // The v2412 streamline writer reports the label count as a byte count
  // multiplied twice for this array. Geometry indices are still Int32.
  assert(reportedLength===payloadLength||(name==='connectivity'&&reportedLength===4*payloadLength));
  const read=descriptor.includes("type='Float32'")?'readFloatLE':'readInt32LE';
  return Array.from({length:(bytes.length-8)/4},(_,i)=>bytes[read](8+4*i));
}
function primitives(document,tag){
  const sections=document.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
  assert(sections,`Missing VTK ${tag}`);
  const vertices=numbers(document,'Points'),indices=numbers(sections[1],'connectivity'),offsets=numbers(sections[1],'offsets');
  return {vertices,indices,offsets};
}

const wall=readFileSync(join(directory,`VTK/case_${iteration}/boundary/body.vtp`),'utf8');
const {vertices,indices,offsets}=primitives(wall,'Polys');
const pressure=numbers(wall.match(/<CellData[\s\S]*?<\/CellData>/)[0],'p');
const rounded=value=>Math.round(value*1e5)/1e5;
assert.equal(pressure.length,offsets.length);
const coefficient=pressure.map(value=>rounded(value*density/dynamicPressure));
function readTracks(root,seed){
  const line=readFileSync(join(root,`postProcessing/sets/${seed}/${iteration}/track0.vtp`),'utf8');
  const {vertices,indices,offsets}=primitives(line,'Lines');
  const velocity=numbers(line,'U'),energy=numbers(line,'k');
  const tracks=[];
  let start=0;
  for(const end of offsets){
    const track=[];
    for(let i=start;i<end;i+=4){
      const vertex=indices[i],offset=3*vertex;
      const p=vertices.slice(offset,offset+3),u=Math.hypot(...velocity.slice(offset,offset+3));
      track.push(...[...p,u,energy[vertex]].map(rounded));
    }
    if(track.length>=10)tracks.push(track);
    start=end;
  }
  return tracks;
}
const tracks=['085','128','172','218','261'].flatMap(level=>readTracks(directory,'stream'+level));
assert(tracks.length>=60);
const checked=[...vertices,...coefficient,...tracks.flat()];
assert(checked.every(Number.isFinite));
const solution=solutionHash(directory);
if(sliceDirectory)assert.equal(solutionHash(sliceDirectory),solution,'Pressure and velocity slices must use the displayed OpenFOAM solution');
const data={iteration:Number(iteration),solution,inletSpeed:speed,
  wall:{vertices:vertices.map(rounded),indices,offsets,coefficient},tracks};
writeFileSync(new URL('../../viewer/assets/yru-tunnel/rigid-openfoam.json',import.meta.url),JSON.stringify(data));
if(sliceDirectory){
  const {slotLevels,...grid}=JSON.parse(readFileSync(join(sliceDirectory,'slice-grid.json'),'utf8'));
  const {nx,ny,nz,x0,y0,z0,dx,dy,dz}=grid;
  const planes=Array.from({length:nz},(_,k)=>{
    const path=join(sliceDirectory,`postProcessing/volumeSlices/${iteration}/slice${k}_p_U.xy`);
    const samples=Array(nx*ny).fill(null);
    for(const line of readFileSync(path,'utf8').trim().split('\n')){
      const row=line.trim().split(/\s+/).map(Number);
      assert(row.length===7&&row.every(Number.isFinite),path);
      const [x,y,z,p,u,v,w]=row,i=Math.round((x-x0)/dx),j=Math.round((y-y0)/dy);
      assert(i>=0&&i<nx&&j>=0&&j<ny&&Math.abs(z-(z0+k*dz))<1e-6,path);
      assert.equal(samples[j*nx+i],null,path);
      samples[j*nx+i]=[rounded(p*density/dynamicPressure),rounded(Math.hypot(u,v,w))];
    }
    return samples;
  });
  const slotTracks=slotLevels.flatMap(level=>readTracks(sliceDirectory,'slot'+level.replace('.','')));
  assert(slotTracks.length>=40&&slotTracks.flat().every(Number.isFinite));
  const volume={solver:'OpenFOAM',iteration:Number(iteration),solution,grid,inletSpeed:speed,planes,slotTracks,
    slotLevels:slotLevels.map(Number)};
  writeFileSync(new URL('../../viewer/assets/yru-tunnel/openfoam-volume.json',import.meta.url),JSON.stringify(volume));
}
