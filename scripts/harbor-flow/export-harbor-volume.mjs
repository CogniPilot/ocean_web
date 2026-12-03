// Export the original wet cells, blocked faces and recorded cell velocities.
// Coordinates are translated from harbor ENU to the survey frame of the wreck.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import bed from '../../viewer/bathymetry.js';
import {wreckSites} from '../../viewer/red-sea-sites.mjs';

const [directory,siteId,out]=process.argv.slice(2);
const site=wreckSites.find(s=>s.id===siteId);
if(!site)throw Error('Unknown wreck');
const active=JSON.parse(readFileSync(join(directory,'active.json')));
function checked(name,expected){
  const bytes=readFileSync(join(directory,active.field,name));
  if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Invalid '+name);
  return bytes;
}
const field=JSON.parse(checked('field.json',active.manifestSha256));
if(field.key!==active.field||!field.diagnostics?.converged)throw Error('Invalid harbor recording');
const bytes=checked('velocity.f32',field.sha256['velocity.f32']),mask=checked('walls.u8',field.sha256['walls.u8']);
const axes=field.faces,shape=axes.map(a=>a.length-1);
const origin=[site.east,site.north,bed.height(site.east,site.north)-site.burial];
const limit=[site.halfLength+8,site.halfBeam+10,32];
const vertices=new Map(),points=[[],[],[]],velocity=[[],[],[]],first=[],owner=[],other=[],patch=[],corners=[];
const cellIds=new Map();
const index=([x,y,z])=>x+shape[0]*(y+shape[1]*z);
for(let k=0;k<shape[2];k++)for(let j=0;j<shape[1];j++)for(let i=0;i<shape[0];i++){
  const ijk=[i,j,k],id=index(ijk);
  if(mask[id]&64||ijk.some((v,d)=>Math.max(Math.abs(axes[d][v]-origin[d]),Math.abs(axes[d][v+1]-origin[d]))>limit[d]))continue;
  cellIds.set(id,cellIds.size+1);
  for(let d=0;d<3;d++)velocity[d].push(bytes.readFloatLE(4*(3*id+d)));
}
function point(ijk){
  const key=ijk.join('/');
  if(!vertices.has(key)){
    vertices.set(key,vertices.size+1);
    const [east,north,up]=ijk.map((v,d)=>axes[d][v]);
    points[0].push(east-origin[0]);
    points[1].push(north-origin[1]);
    points[2].push(Math.max(up,bed.surfaceHeight(east,north))-origin[2]);
  }
  return vertices.get(key);
}
for(const [id,cell] of cellIds){
  const ijk=[id%shape[0],Math.floor(id/shape[0])%shape[1],Math.floor(id/(shape[0]*shape[1]))];
  for(let d=0;d<3;d++)for(let side=0;side<2;side++){
    const adj=[...ijk];adj[d]+=side?1:-1;
    const valid=adj[d]>=0&&adj[d]<shape[d],neighbor=valid?cellIds.get(index(adj)):0;
    const wall=mask[id]&(1<<(2*d+side));
    if(neighbor&&!wall&&!side)continue;
    const ids=[];
    for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]){
      const node=[...ijk];node[d]+=side;node[(d+1)%3]+=u;node[(d+2)%3]+=v;ids.push(point(node));
    }
    first.push(corners.length+1);corners.push(...(side?ids:ids.reverse()));
    owner.push(cell);other.push(wall?0:neighbor||0);
    const floor=d===2&&!side&&axes[2][ijk[2]]<=bed.surfaceHeight(axes[0][ijk[0]],axes[1][ijk[1]]);
    const boundaryPatch=floor?5:wall?7:1+2*d+side;
    patch.push(neighbor&&!wall?0:boundaryPatch);
  }
}
function matrix(name,cols){
  const n=cols[0].length,start=21+name.length,b=Buffer.alloc(start+8*n*cols.length);
  [0,n,cols.length,0,name.length+1].forEach((v,i)=>b.writeInt32LE(v,4*i));b.write(name,20);
  cols.forEach((col,j)=>col.forEach((v,i)=>b.writeDoubleLE(v,start+8*(j*n+i))));return b;
}
writeFileSync(join(out,'mesh.mat'),Buffer.concat([matrix('header',[[1],[vertices.size],[owner.length],[corners.length],[cellIds.size]]),
  matrix('points',points),matrix('faces',[first,owner,other,patch]),matrix('corners',[corners])]));
writeFileSync(join(out,'projection.mat'),matrix('velocity',velocity));
console.log(site.name,cellIds.size,'wet cells from',field.key);
