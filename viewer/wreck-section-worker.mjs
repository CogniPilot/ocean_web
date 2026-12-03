// Cut fitted polygon faces in a worker. Incident wet cells share the same cut
// edges, including across mesh refinement boundaries. Solid space has no cells.
let mesh;
async function load(){
  const response=await fetch('./assets/wreck-flow/mesh-inspection/yatush-face-deltas.bin.gz');
  if(!response.ok)throw Error('Section mesh unavailable');
  const raw=await response.blob();
  const magic=new Uint8Array(await raw.slice(0,2).arrayBuffer());
  const b=magic[0]===31&&magic[1]===139?await new Response(raw.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer():await raw.arrayBuffer();
  const [np,nf,nk,nc]=new Uint32Array(b,0,4);
  if(b.byteLength!==4*(5+3*np+3*nf+nk))throw Error('Incomplete section mesh');
  let word=4;
  function take(type,n){const a=new type(b,4*word,n);word+=n;return a;}
  const mesh={xyz:take(Float32Array,3*np),first:take(Uint32Array,nf+1),owner:take(Uint32Array,nf),
    other:take(Uint32Array,nf),corner:take(Uint32Array,nk),dist:new Float64Array(np),cells:nc};
  for(const a of [mesh.first,mesh.owner,mesh.other,mesh.corner])for(let i=1;i<a.length;i++)a[i]+=a[i-1];
  return mesh;
}
export function section(mesh,normal,height){
  const {xyz,first,owner,other,corner,dist}=mesh;
  for(let p=0;p<dist.length;p++)dist[p]=normal[0]*xyz[3*p]+normal[1]*xyz[3*p+1]+normal[2]*xyz[3*p+2]-height;
  const loops=new Map();
  function edge(cell,a,b){
    if(!cell)return;
    let points=loops.get(cell);
    if(!points){points=[];loops.set(cell,points);}
    points.push(...a,...b);
  }
  for(let f=0;f<owner.length;f++){
    const start=first[f],end=first[f+1];
    let lo=Infinity,hi=-Infinity;
    for(let j=start;j<end;j++){const d=dist[corner[j]];lo=Math.min(lo,d);hi=Math.max(hi,d);}
    if(lo>0||hi<=0)continue;
    // Use the same face-centre triangulation as the streamline face tracer.
    const mid=[0,0,0],n=end-start;
    for(let j=start;j<end;j++)for(let d=0;d<3;d++)mid[d]+=xyz[3*corner[j]+d]/n;
    const dm=normal[0]*mid[0]+normal[1]*mid[1]+normal[2]*mid[2]-height;
    for(let j=start;j<end;j++){
      const a=corner[j],b=corner[j+1===end?start:j+1],ds=[dm,dist[a],dist[b]];
      const pts=[mid,xyz.subarray(3*a,3*a+3),xyz.subarray(3*b,3*b+3)],hits=[];
      for(let k=0;k<3;k++){
        const l=(k+1)%3;
        if((ds[k]>0)===(ds[l]>0))continue;
        const t=ds[k]/(ds[k]-ds[l]);hits.push([0,1,2].map(d=>pts[k][d]+t*(pts[l][d]-pts[k][d])));
      }
      if(hits.length===2){edge(owner[f],...hits);edge(other[f],...hits);}
    }
  }
  const pos=[],ids=[];
  for(const [cell,points] of loops){
    const mid=[0,0,0];
    for(let i=0;i<points.length;i++)mid[i%3]+=points[i]/(points.length/3);
    for(let i=0;i<points.length;i+=6){
      pos.push(...mid,...points.slice(i,i+6));ids.push(cell-1);
    }
  }
  return {positions:Float32Array.from(pos),ids:Uint32Array.from(ids)};
}
self.onmessage=async({data})=>{
  try{
    mesh??=load();
    const {positions,ids}=section(await mesh,data.normal,data.height);
    self.postMessage({positions,ids,key:data.key},[positions.buffer,ids.buffer]);
  }catch(error){mesh=null;self.postMessage({error:error.message,key:data.key});}
};
