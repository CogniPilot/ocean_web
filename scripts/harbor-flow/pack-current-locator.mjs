// Index the solved wet-cell boundaries for eastward point-location rays.
// All velocities stay in the same cell order as the 3D viewer's baked field.
import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {matrices} from './read-volume-mat.mjs';
import {wreckSites} from '../../viewer/red-sea-sites.mjs';
import terrain from '../../viewer/bathymetry.js';

const [siteId,meshPath,velocityFile,out,activeFile]=process.argv.slice(2);
const site=wreckSites.find(s=>s.id===siteId), mesh=matrices(meshPath);
const p=mesh.get('points'),f=mesh.get('faces'),k=mesh.get('corners'),cells=mesh.get('header').at(0,4);
const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
for(let i=0;i<p.rows;i++)for(let d=0;d<3;d++){
  const v=p.at(i,d);lo[d]=Math.min(lo[d],v);hi[d]=Math.max(hi[d],v);
}
const pitch=site.id==='yatush'?.25:.75,ny=Math.ceil((hi[1]-lo[1])/pitch),nz=Math.ceil((hi[2]-lo[2])/pitch);
const bins=Array.from({length:ny*nz},()=>[]),parts=[];
const blockSize=32768;let buf,records=0;
function add(a,b,c,cell,rect){
  if(records%blockSize===0){buf=new Float32Array(blockSize*10);parts.push(buf);}
  const base=10*(records%blockSize);buf.set(a,base);buf.set(b,base+3);buf.set(c,base+6);buf[base+9]=cell;
  if(rect)buf[base+6]=NaN;
  const ranges=[1,2].map((axis,i)=>{
    const v=[a[axis],b[axis],c[axis]].map(Math.fround),n=i?nz:ny;
    const bin=x=>Math.min(n-1,Math.max(0,Math.floor((x-lo[axis])/pitch)));
    return [bin(Math.min(...v)),bin(Math.max(...v))];
  });
  for(let z=ranges[1][0];z<=ranges[1][1];z++)for(let y=ranges[0][0];y<=ranges[0][1];y++)bins[z*ny+y].push(records);
  records++;
}
const orient=(a,b,c)=>(b[1]-a[1])*(c[2]-a[2])-(b[2]-a[2])*(c[1]-a[1]);
for(let i=0;i<f.rows;i++){
  const first=f.at(i)-1,end=i+1<f.rows?f.at(i+1)-1:k.rows;
  const v=[];
  for(let j=first;j<end;j++){
    const id=k.at(j)-1;v.push([p.at(id,0),p.at(id,1),p.at(id,2)]);
  }
  const ys=v.map(a=>a[1]),zs=v.map(a=>a[2]),y0=Math.min(...ys),y1=Math.max(...ys),z0=Math.min(...zs),z1=Math.max(...zs);
  if(y0===y1||z0===z1)continue;
  const a=f.at(i,1),b=f.at(i,2),x=v[0][0];
  const area=v.reduce((sum,q,j)=>sum+orient(v[0],q,v[(j+1)%v.length]),0);
  if(v.every(q=>q[0]===x)&&Math.abs(Math.abs(area)-2*(y1-y0)*(z1-z0))<1e-12&&area!==0){
    add([x,y0,z0],[x,y1,z1],[x,y0,z1],area>0?a:b,true);continue;
  }
  const mid=[0,1,2].map(d=>v.reduce((sum,q)=>sum+q[d],0)/v.length);
  for(let j=0;j<v.length;j++){
    const q=v[j],r=v[(j+1)%v.length],det=orient(mid,q,r);
    if(Math.abs(det)>1e-14)add(mid,q,r,det>0?a:b,false);
  }
}
const faces=new Float32Array(records*10);
parts.forEach((p,i)=>faces.set(p.subarray(0,Math.min(p.length,faces.length-i*p.length)),i*p.length));
const xmin=new Float32Array(records);
for(let i=0;i<records;i++){const a=10*i;xmin[i]=Number.isNaN(faces[a+6])?faces[a]:Math.min(faces[a],faces[a+3],faces[a+6]);}
const offsets=new Uint32Array(bins.length+1);
for(let i=0;i<bins.length;i++)offsets[i+1]=offsets[i]+bins[i].length;
const ids=new Uint32Array(offsets.at(-1));
for(let i=0;i<bins.length;i++){const bin=bins[i];bin.sort((a,b)=>xmin[a]-xmin[b]);ids.set(bin,offsets[i]);}
const raw=Buffer.concat([Uint32Array.of(1,cells,records,ny,nz),faces,offsets,ids].map(a=>Buffer.from(a.buffer)));
const file=site.id+'-locator.bin.gz';writeFileSync(join(out,file),gzipSync(raw));
const vel=gunzipSync(readFileSync(velocityFile));if(vel.length!==12*cells)throw Error('Mismatched velocity field');
const sha=b=>createHash('sha256').update(b).digest('hex'),active=JSON.parse(readFileSync(activeFile));
const meta={site:site.id,harborField:active.field,incident:active.incident,origin:[site.east,site.north,terrain.height(site.east,site.north)-site.burial],
  lo,hi,pitch,cells,file,locatorSha256:sha(raw),velocityFile:site.id+'-velocity.i16.gz',velocitySha256:sha(vel)};
writeFileSync(join(out,site.id+'-game.json'),JSON.stringify(meta)+'\n');
console.log(site.name,records,'indexed faces and triangles,',ids.length,'bin references');
