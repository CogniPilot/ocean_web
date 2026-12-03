// Serialize the solved mesh for interactive sectioning; wet cell IDs index the velocity field.
import {writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {join} from 'node:path';
import {matrices} from './read-volume-mat.mjs';
const [file,out,site="yatush"]=process.argv.slice(2),mesh=matrices(file);
const p=mesh.get('points'),f=mesh.get('faces'),k=mesh.get('corners'),cells=mesh.get('header').at(0,4);
const xyz=new Float32Array(3*p.rows),first=new Uint32Array(f.rows+1),owner=new Uint32Array(f.rows),other=new Uint32Array(f.rows);
const corners=Uint32Array.from({length:k.rows},(_,i)=>k.at(i)-1);
for(let i=0;i<p.rows;i++)for(let d=0;d<3;d++)xyz[3*i+d]=p.at(i,d);
for(let i=0;i<f.rows;i++){first[i]=f.at(i)-1;owner[i]=f.at(i,1);other[i]=f.at(i,2);}
first[f.rows]=k.rows;
const seabed=[];
let bedFaces=0,bedMin=Infinity,bedMax=-Infinity;
for(let i=0;i<f.rows;i++)if(f.at(i,3)===5){
  bedFaces++;
  const start=first[i],end=first[i+1],center=[0,0,0];
  for(let j=start;j<end;j++){
    const id=3*corners[j];
    for(let d=0;d<3;d++)center[d]+=xyz[id+d]/(end-start);
    bedMin=Math.min(bedMin,xyz[id+2]);bedMax=Math.max(bedMax,xyz[id+2]);
  }
  for(let j=start;j<end;j++){
    seabed.push(...center);
    for(const id of [corners[j],corners[j+1===end?start:j+1]])seabed.push(xyz[3*id],xyz[3*id+1],xyz[3*id+2]);
  }
}
function pack(name,arrays){writeFileSync(join(out,name),gzipSync(Buffer.concat(arrays.map(a=>Buffer.from(a.buffer)))));}
// Store successive connectivity differences. The worker reverses this in place.
for(const a of [first,owner,other,corners])for(let i=a.length-1;i>0;i--)a[i]-=a[i-1];
pack(site+'-face-deltas.bin.gz',[Uint32Array.of(p.rows,f.rows,k.rows,cells),xyz,first,owner,other,corners]);
pack(site+'-bed.f32.gz',[Float32Array.from(seabed)]);
writeFileSync(join(out,site+'-domain.json'),JSON.stringify({cells,bedFaces,bedElevationRangeM:[bedMin,bedMax]})+'\n');
