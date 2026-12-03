// Trace the recorded cellwise-constant velocity for display. Cross a shared
// face only at its actual geometry. A hull face or a reversal ends a trace.
import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {matrices} from './read-volume-mat.mjs';
import {cellTracer} from '../../viewer/wreck-trace-cells.mjs';
import {join} from 'node:path';
import {cabinPassage,satilRoute,nearCabinRoute} from '../../viewer/wreck-cabin-route.mjs';
const args=process.argv.slice(2),site=args.includes('--satil')?'satil':'yatush';
const [meshPath,fieldPath,directory,task,wasmPath,xmlPath]=args.filter(a=>a!=='--satil');
const passageRoute=site==='satil'?satilRoute.slice(1,-1):cabinPassage;
const mesh=matrices(meshPath),field=matrices(fieldPath).get('velocity');
const F=mesh.get('faces'),P=mesh.get('points'),K=mesh.get('corners'),count=field.rows;
const V=new Float64Array(count*3),centres=new Float64Array(count*3),weights=new Uint32Array(count);
const owner=new Int32Array(F.rows),other=new Int32Array(F.rows),offset=new Uint32Array(count+1);
const first=new Uint32Array(F.rows+1),corner=new Uint32Array(K.rows),points=new Float64Array(3*P.rows);
for(let j=0;j<K.rows;j++)corner[j]=K.at(j)-1;
for(let p=0;p<P.rows;p++)for(let d=0;d<3;d++)points[3*p+d]=P.at(p,d);
for(let f=0;f<F.rows;f++){
  const a=F.at(f,1)-1,b=F.at(f,2)-1;
  owner[f]=a;other[f]=b;offset[a+1]++;if(b>=0)offset[b+1]++;
  first[f]=F.at(f)-1;
}
first[F.rows]=corner.length;
for(let c=0;c<count;c++)offset[c+1]+=offset[c];
const next=offset.slice(),incident=new Uint32Array(offset[count]);
for(let f=0;f<F.rows;f++){
  for(const c of [owner[f],other[f]]){
    if(c<0)continue;
    incident[next[c]++]=f;
    for(let j=first[f];j<first[f+1];j++){
      for(let d=0;d<3;d++)centres[3*c+d]+=points[3*corner[j]+d];
      weights[c]++;
    }
  }
}
for(let c=0;c<count;c++)for(let d=0;d<3;d++){
  centres[3*c+d]/=weights[c];V[3*c+d]=field.at(c,d);
}
function position(c){return centres.slice(c*3,c*3+3);}
const trace=cellTracer({first,corner,points,owner,other,offset,incident,V,position});
function packPaths(){
  const bins=new Map();
  for(let c=0;c<count;c++){
    const [x,y,z]=centres.subarray(c*3,c*3+3);
    const near=Math.abs(x+.43)<2.3&&Math.abs(y+1.5)<2.3&&Math.abs(z-1.56)<1.6;
    const passage=nearCabinRoute(x,y,z,passageRoute,.85);
    let spacing=near ? .3 : 1.4;
    if(passage)spacing=nearCabinRoute(x,y,z,passageRoute,.45) ? .14 : .20;
    const key=[spacing,Math.floor(x/spacing),Math.floor(y/spacing),Math.floor(z/spacing)].join('/');
    const score=((Math.imul(c,0x45d9f3b)^(c>>>12))>>>0);
    if(!bins.has(key)||score<bins.get(key).score)bins.set(key,{c,score});
  }
  if(task==='seeds'){
    // Retain full-precision start positions even in thin snapped wall cells.
    const seeds=[...bins.values()].sort((a,b)=>a.score-b.score);
    const bytes=Buffer.alloc(seeds.length*16);
    seeds.forEach(({c},i)=>{
      bytes.writeUInt32LE(c,16*i);
      for(let d=0;d<3;d++)bytes.writeFloatLE(centres[3*c+d],16*i+4+4*d);
    });
    writeFileSync(join(directory,site+'-seeds.bin.gz'),gzipSync(bytes));
    return;
  }
  const parts=[];
  for(const {c} of bins.values()){
    const upstream=trace(c,-1),path=[];
    // Each segment carries its starting cell. After reversing the upstream
    // leg its endpoints swap, so copy the cell from the previous waypoint.
    for(let j=upstream.length-1;j>0;j--){
      const [x,y,z]=upstream[j];
      path.push([x,y,z,upstream[j-1][3]]);
    }
    const seedIndex=path.length;
    path.push(...trace(c,1));
    if(path.length<2)continue;
    const buf=Buffer.alloc(4+10*path.length);buf.writeUInt16LE(path.length);buf.writeUInt16LE(seedIndex,2);
    path.forEach(([x,y,z,id],j)=>{
      const at=4+10*j;[x,y,z].forEach((v,d)=>buf.writeInt16LE(Math.round(v*1000),at+2*d));
      buf.writeUInt32LE(id,at+6);
    });
    parts.push(buf);
  }
  writeFileSync(join(directory,site+'-streamlines.bin.gz'),gzipSync(Buffer.concat(parts)));
  console.log(parts.length+' traces');
}
if(task==='paths'||task==='seeds')packPaths();
else if(['curl','east','north'].includes(task)){
  const {evaluateCellCurl}=await import('./sample-fitted-curl.mjs');
  const samples=await evaluateCellCurl({count,offset,incident,owner,other,centres,V,wasmPath,xmlPath,components:task!=='curl'});
  if(task==='curl')writeFileSync(join(directory,site+'-curl.f32.gz'),gzipSync(Buffer.from(samples.buffer)));
  else {
    const basis=new Float32Array(6*count);
    for(let c=0;c<count;c++){
      basis.set(V.subarray(3*c,3*c+3),6*c);
      basis.set(samples.subarray(3*c,3*c+3),6*c+3);
    }
    writeFileSync(join(directory,site+'-'+task+'.f32.gz'),gzipSync(Buffer.from(basis.buffer)));
  }
}else throw Error('Expected paths or curl');
