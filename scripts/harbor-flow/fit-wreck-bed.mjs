// Import the surveyed mesh and the Rumoca edge-intersection FMU. Preserve shared
// face ownership while removing buried cells and closing each wet cell at the bed.
// Two things follow from the cut. Water that no chain of shared faces joins to an
// open boundary cannot flow, so those cells are left out and read as solid. And the
// bed can leave a sliver of a cell wet: a cell that keeps less than `least` of its
// volume joins the neighbour it shares the most area with, the usual treatment of
// small cells in a cut-cell mesh.
// node fit-wreck-bed.mjs HULL_MESH.mat OUT.mat BED.wasm modelDescription.xml [SITE]
import {readFileSync,writeFileSync} from 'node:fs';
import {WASI} from 'node:wasi';
import {matrices} from './read-volume-mat.mjs';
import terrain from '../../viewer/bathymetry.js';
import {wreckSites} from '../../viewer/red-sea-sites.mjs';
const [input,output,wasm,description,siteId='yatush']=process.argv.slice(2);
/** The share of its volume before the cut that a cell has to keep to stay a cell of its own. */
const least=.1;
const site=wreckSites.find(site=>site.id===siteId);
if(!site)throw Error('Unknown wreck '+siteId);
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
let bedFaces=0;
for(const [c,links] of caps){
  // A fitted cell can meet the bed in more than one polygon, as where its lower face folds along a diagonal.
  while(links.size){
    const loop=[],start=links.keys().next().value;let p=start;
    do{loop.push(p);const q=links.get(p);if(!q)throw Error('Open bed perimeter for cell '+c);links.delete(p);p=q;}while(p!==start);
    if(loop.length<3)throw Error('Invalid bed polygon for cell '+c);
    face(loop,c,0,5);bedFaces++;
  }
}
f.fmi3FreeInstance(model);
// Face areas and middles, cell volumes and centres, the way the flow solver computes them.
function measure(cells,faces,loopOf,ownerOf,otherOf){
  const area=new Float64Array(3*faces),middle=new Float64Array(3*faces),volume=new Float64Array(cells+1),centre=new Float64Array(3*cells+3);
  for(let i=0;i<faces;i++){
    const loop=loopOf(i),anchor=[0,1,2].map(d=>loop.reduce((sum,point)=>sum+point[d],0)/loop.length),o=ownerOf(i),n=otherOf(i);
    let weight=0;
    for(let j=0;j<loop.length;j++){
      const p=loop[j],q=loop[(j+1)%loop.length],u=p.map((v,d)=>v-anchor[d]),w=q.map((v,d)=>v-anchor[d]);
      const half=[(u[1]*w[2]-u[2]*w[1])/2,(u[2]*w[0]-u[0]*w[2])/2,(u[0]*w[1]-u[1]*w[0])/2],size=Math.hypot(...half);
      const third=(anchor[0]*half[0]+anchor[1]*half[1]+anchor[2]*half[2])/3;
      weight+=size;volume[o]+=third;if(n)volume[n]-=third;
      for(let d=0;d<3;d++){
        const sum=anchor[d]+p[d]+q[d];
        area[3*i+d]+=half[d];middle[3*i+d]+=size/3*sum;
        centre[3*o+d]+=third/4*sum;if(n)centre[3*n+d]-=third/4*sum;
      }
    }
    for(let d=0;d<3;d++)middle[3*i+d]/=weight;
  }
  for(let c=1;c<=cells;c++)for(let d=0;d<3;d++)centre[3*c+d]/=volume[c];
  return {area,middle,volume,centre};
}
const wetLoop=i=>corners.slice(first[i]-1,i+1<first.length?first[i+1]-1:corners.length).map(p=>[xs[p-1],ys[p-1],zs[p-1]]);
const whole=measure(cellIds.length-1,F.rows,i=>{
  const loop=[],end=i+1<F.rows?F.at(i+1)-1:K.rows;
  for(let j=F.at(i)-1;j<end;j++){const id=K.at(j)-1;loop.push([P.at(id),P.at(id,1),P.at(id,2)]);}
  return loop;
},i=>F.at(i,1),i=>F.at(i,2)).volume;
const {area,middle,volume,centre}=measure(nCells,first.length,wetLoop,i=>owners[i],i=>others[i]);
const share=new Float64Array(nCells+1).fill(1);
for(let c=1;c<cellIds.length;c++)if(cellIds[c])share[cellIds[c]]=volume[cellIds[c]]/whole[c];
const sets=()=>{
  const root=Uint32Array.from({length:nCells+1},(_,c)=>c);
  const find=c=>{while(root[c]!==c)c=root[c]=root[root[c]];return c;};
  return {find,join(a,b){root[find(a)]=find(b);}};
};
// Cells that a chain of shared faces joins to a face on the sides or the top of the box.
const water=sets(),open=new Uint8Array(nCells+1),reached=new Uint8Array(nCells+1);
for(let i=0;i<first.length;i++){
  if(others[i])water.join(owners[i],others[i]);
  else if(patch[i]!==5&&patch[i]!==7)open[owners[i]]=1;
}
for(let c=1;c<=nCells;c++)if(open[c])reached[water.find(c)]=1;
const flows=c=>reached[water.find(c)];
// The faces of each cell, and the area that each small cell shares with each neighbour.
const offset=new Uint32Array(nCells+2);
for(let i=0;i<first.length;i++){offset[owners[i]+1]++;if(others[i])offset[others[i]+1]++;}
for(let c=1;c<=nCells+1;c++)offset[c]+=offset[c-1];
const facesOf=new Uint32Array(offset[nCells+1]),fill=offset.slice();
for(let i=0;i<first.length;i++){facesOf[fill[owners[i]]++]=i;if(others[i])facesOf[fill[others[i]]++]=i;}
const shared=new Map();
for(let i=0;i<first.length;i++){
  const a=owners[i],b=others[i];
  if(!b||!flows(a)||share[a]>=least&&share[b]>=least)continue;
  const size=Math.hypot(area[3*i],area[3*i+1],area[3*i+2]);
  for(const [cell,next] of [[a,b],[b,a]])if(share[cell]<least){
    const row=shared.get(cell)??shared.set(cell,new Map()).get(cell);
    row.set(next,(row.get(next)??0)+size);
  }
}
// The flow solver takes a cell only if every wall face of it faces away from its centre and every
// face it shares with a neighbour faces from the owner's centre to the other's. A sliver joins the
// neighbour it shares the most area with among those that leave the joined cell that way.
const cells=sets(),members=new Map(),membersOf=set=>members.get(set)??[set];
function fits(set,into){
  const both=volume[set]+volume[into],mid=[0,1,2].map(d=>(volume[set]*centre[3*set+d]+volume[into]*centre[3*into+d])/both);
  for(const cell of [...membersOf(set),...membersOf(into)])for(let k=offset[cell];k<offset[cell+1];k++){
    const i=facesOf[k],a=cells.find(owners[i]),b=others[i]?cells.find(others[i]):0,mine=a===set||a===into;
    if(b&&mine&&(b===set||b===into))continue;
    if(!b&&patch[i]!==5&&patch[i]!==7)continue;
    const to=b?(mine?b:a):0;
    let along=0;
    for(let d=0;d<3;d++)along+=area[3*i+d]*(b?(mine?1:-1)*(centre[3*to+d]-mid[d]):middle[3*i+d]-mid[d]);
    if(!(along>0))return false;
  }
  return true;
}
let joined=0;
const kept=[];
// Smallest first. A set of slivers carries the neighbours of all its members, so it goes on
// joining until it holds a cell that is not small.
for(const cell of [...shared.keys()].sort((a,b)=>volume[a]-volume[b]||a-b)){
  const set=cells.find(cell);
  if(share[set]>=least)continue;
  const into=[...shared.get(set)].sort((a,b)=>b[1]-a[1]||a[0]-b[0]).map(([next])=>cells.find(next)).find(next=>next!==set&&fits(set,next));
  if(!into){kept.push(set);continue;}
  if(share[into]<least)for(const [next,size] of shared.get(set))shared.get(into).set(next,(shared.get(into).get(next)??0)+size);
  for(let d=0;d<3;d++)centre[3*into+d]=(volume[set]*centre[3*set+d]+volume[into]*centre[3*into+d])/(volume[set]+volume[into]);
  volume[into]+=volume[set];
  members.set(into,[...membersOf(into),...membersOf(set)]);members.delete(set);
  cells.join(set,into);joined++;
}
// A later join moves a centre that an earlier one was tested against, so test every face once more.
for(let i=0;i<first.length;i++){
  if(!flows(owners[i]))continue;
  const a=cells.find(owners[i]),b=others[i]?cells.find(others[i]):0;
  if(a===b||!b&&patch[i]!==5&&patch[i]!==7)continue;
  let along=0;
  for(let d=0;d<3;d++)along+=area[3*i+d]*(b?centre[3*b+d]-centre[3*a+d]:middle[3*i+d]-centre[3*a+d]);
  if(!(along>0))throw Error('Joining left a face of cell '+a+' that the flow solver does not take');
}
// Leave out the cut-off cells and the faces inside a joined cell, and number the cells again in their first order.
const number=new Uint32Array(nCells+1),keptFirst=[],keptCorners=[],keptOwners=[],keptOthers=[],keptPatch=[];
let count=0,cutOff=0;
for(let c=1;c<=nCells;c++){
  if(!flows(c))cutOff++;
  else if(cells.find(c)===c)number[c]=++count;
}
for(let i=0;i<first.length;i++){
  if(!flows(owners[i]))continue;
  const a=number[cells.find(owners[i])],b=others[i]?number[cells.find(others[i])]:0;
  if(a===b)continue;
  keptFirst.push(keptCorners.length+1);
  const end=i+1<first.length?first[i+1]-1:corners.length;
  for(let j=first[i]-1;j<end;j++)keptCorners.push(corners[j]);
  keptOwners.push(a);keptOthers.push(b);keptPatch.push(patch[i]);
}
first.length=0;corners.length=0;owners.length=0;others.length=0;patch.length=0;
for(const [to,from] of [[first,keptFirst],[corners,keptCorners],[owners,keptOwners],[others,keptOthers],[patch,keptPatch]])
  for(const value of from)to.push(value);
nCells=count;bedFaces=patch.reduce((sum,tag)=>sum+(tag===5?1:0),0);
function matrix(name,columns){
  const rows=columns[0].length,offset=21+name.length,bytes=Buffer.allocUnsafe(offset+8*rows*columns.length);
  [0,rows,columns.length,0,name.length+1].forEach((n,i)=>bytes.writeInt32LE(n,4*i));
  bytes.write(name+'\0',20);
  columns.forEach((col,j)=>{for(let i=0;i<rows;i++)bytes.writeDoubleLE(col[i],offset+8*(j*rows+i));});
  return bytes;
}
writeFileSync(output,Buffer.concat([matrix('header',[[1],[xs.length],[first.length],[corners.length],[nCells]]),
  matrix('points',[xs,ys,zs]),matrix('faces',[first,owners,others,patch]),matrix('corners',[corners])]));
console.log(nCells+' wet cells, '+bedFaces+' fitted bed faces at '+bed+' m; '+cutOff+' cells cut off from open water left out, '+joined+' small cells joined to a neighbour, '+kept.length+' small cells kept because no neighbour could take them');
if(process.env.SMALL_CELLS)console.log(kept.map(c=>c+' share '+share[c].toExponential(2)+' volume '+volume[c].toExponential(2)).join('\n'));
