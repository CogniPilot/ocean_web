// Trace the recorded cellwise-constant velocity for display. Cross a shared
// face only at its actual geometry. A hull face or a reversal ends a trace.
import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {matrices} from './read-volume-mat.mjs';
import {join} from 'node:path';
import {cabinPassage,nearCabinRoute} from '../../viewer/wreck-cabin-route.mjs';
const [meshPath,fieldPath,directory,task,wasmPath,xmlPath]=process.argv.slice(2);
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
function sub(a,b){return [a[0]-b[0],a[1]-b[1],a[2]-b[2]];}
function cross(a,b){return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}
function dot(a,b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];}
function triangleTime(pos,v,a,b,c){
  const edge=sub(b,a),side=sub(c,a),h=cross(v,side),det=dot(edge,h);
  if(Math.abs(det)<1e-15)return Infinity;
  const s=sub(pos,a),u=dot(s,h)/det;if(u < -1e-8||u>1+1e-8)return Infinity;
  const q=cross(s,edge),w=dot(v,q)/det;if(w < -1e-8||u+w>1+1e-8)return Infinity;
  const t=dot(side,q)/det;
  return t>1e-8?t:Infinity;
}
const faceCache=new Map();
function faceGeometry(f){
  let geom=faceCache.get(f);
  if(!geom){
    const vertices=[],mid=[0,0,0],area=[0,0,0],n=first[f+1]-first[f];
    for(let j=first[f];j<first[f+1];j++){
      const p=points.subarray(3*corner[j],3*corner[j]+3);vertices.push(p);
      for(let d=0;d<3;d++)mid[d]+=p[d]/n;
    }
    for(let j=0;j<n;j++){const a=cross(sub(vertices[j],mid),sub(vertices[(j+1)%n],mid));for(let d=0;d<3;d++)area[d]+=a[d];}
    geom={mid,area,vertices};faceCache.set(f,geom);
  }
  return geom;
}
function trace(seed,direction){
  const path=[],pos=position(seed);
  let c=seed,entry=-1;
  for(let step=0;step<420;step++){
    const v=[direction*V[3*c],direction*V[3*c+1],direction*V[3*c+2]];
    if(dot(v,v)<1e-10)break;
    path.push([pos[0],pos[1],pos[2],c]);
    let exit=-1,t=Infinity;
    for(let j=offset[c];j<offset[c+1];j++){
      const f=incident[j],{mid,area,vertices}=faceGeometry(f);
      const outward=dot(area,v)*(owner[f]===c?1:-1);
      if(f===entry){if(outward>0)return path;continue;}
      if(outward<=0)continue;
      for(let k=0;k<vertices.length;k++){
        const hit=triangleTime(pos,v,mid,vertices[k],vertices[(k+1)%vertices.length]);
        if(hit<t){exit=f;t=hit;}
      }
    }
    if(exit<0)break;
    for(let d=0;d<3;d++)pos[d]+=t*v[d];
    const dest=owner[exit]===c?other[exit]:owner[exit];
    if(dest<0||step===419){path.push([pos[0],pos[1],pos[2],c]);break;}
    c=dest;entry=exit;
  }
  return path;
}
function packPaths(){
  const bins=new Map();
  for(let c=0;c<count;c++){
    const [x,y,z]=centres.subarray(c*3,c*3+3);
    const near=Math.abs(x+.43)<2.3&&Math.abs(y+1.5)<2.3&&Math.abs(z-1.56)<1.6;
    const passage=nearCabinRoute(x,y,z,cabinPassage,.85);
    let spacing=near ? .3 : 1.4;
    if(passage)spacing=nearCabinRoute(x,y,z,cabinPassage,.45) ? .14 : .20;
    const key=[spacing,Math.floor(x/spacing),Math.floor(y/spacing),Math.floor(z/spacing)].join('/');
    const score=((Math.imul(c,0x45d9f3b)^(c>>>12))>>>0);
    if(!bins.has(key)||score<bins.get(key).score)bins.set(key,{c,score});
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
  writeFileSync(join(directory,'yatush-streamlines.bin.gz'),gzipSync(Buffer.concat(parts)));
  console.log(parts.length+' traces');
}
if(task==='paths')packPaths();
else if(task==='curl'){
  const {evaluateCellCurl}=await import('./sample-fitted-curl.mjs');
  const samples=await evaluateCellCurl({count,offset,incident,owner,other,centres,V,wasmPath,xmlPath});
  writeFileSync(join(directory,'yatush-curl.f32.gz'),gzipSync(Buffer.from(samples.buffer)));
}else throw Error('Expected paths or curl');
