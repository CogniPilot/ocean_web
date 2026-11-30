import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';

// Refine the four corner castings in the Blender-exported frame. Preserve the
// hulls, tracks, pylons and dolphin striker in the same single draw mesh.
const [source,destination]=process.argv.slice(2);
if(!source||!destination)throw Error('Usage: node tools/refine-hobie-frame.mjs INPUT.glb OUTPUT.glb');
const glb=await readFile(source),jsonSize=glb.readUInt32LE(12);
assert.equal(glb.toString('ascii',0,4),'glTF');
const asset=JSON.parse(glb.toString('utf8',20,20+jsonSize));
const binary=glb.subarray(28+jsonSize);
const frame=asset.meshes.find(mesh=>mesh.name==='Hobie trampoline frame');
assert.equal(frame.primitives.length,1);
if(frame.extras?.roundedCastings){await writeFile(destination,glb);process.exit(0);}
const primitive=frame.primitives[0];
const accessor=id=>asset.accessors[id];
const view=id=>asset.bufferViews[accessor(id).bufferView];
const offset=id=>(view(id).byteOffset??0)+(accessor(id).byteOffset??0);
const columns=Object.values(primitive.attributes).concat(primitive.indices);
assert.equal(view(primitive.indices).byteOffset+view(primitive.indices).byteLength,asset.buffers[0].byteLength);
assert.deepEqual(columns.map(id=>accessor(id).componentType),[5126,5126,5126,5123]);
const attribute=(name)=>{
  const id=primitive.attributes[name];
  return Array.from({length:3*accessor(id).count},(_,i)=>binary.readFloatLE(offset(id)+4*i));
};
const positions=attribute('POSITION'),normals=attribute('NORMAL'),colors=attribute('COLOR_0'),indices=[];
function oldCasting(index){
  const at=3*index,[x,z,y]=positions.slice(at,at+3),red=colors[at];
  const corner=Math.min(Math.abs(x-.405),Math.abs(x+1.4))<.08&&Math.abs(y)>.94;
  return corner&&(red<.02&&z<.45||red>.40&&red<.44&&z>.36&&z<.384);
}
const start=offset(primitive.indices);
for(let i=0;i<accessor(primitive.indices).count;i+=3){
  const triangle=[0,1,2].map(j=>binary.readUInt16LE(start+2*(i+j)));
  if(!triangle.every(oldCasting))indices.push(...triangle);
}

const sides=24;
function loft(rings,tint,vertical=false){
  const start=positions.length/3;
  const sign=vertical?-1:Math.sign(rings.at(-1)[1]-rings[0][1]);
  const vertex=(ring,i)=>{
    const [x,y,z,rx,radial]=rings[ring],angle=2*Math.PI*i/sides;
    return [x+rx*Math.cos(angle),z+(vertical?0:radial*Math.sin(angle)),y+(vertical?radial*Math.sin(angle):0)];
  };
  for(let r=0;r<rings.length;r++)for(let i=0;i<sides;i++){
    const p=vertex(r,i),left=vertex(r,i-1),right=vertex(r,i+1);
    const lower=vertex(Math.max(0,r-1),i),upper=vertex(Math.min(rings.length-1,r+1),i);
    const [ax,ay,az]=right.map((v,j)=>v-left[j]),[bx,by,bz]=upper.map((v,j)=>v-lower[j]);
    const nx=sign*(ay*bz-az*by),
      ny=sign*(az*bx-ax*bz),nz=sign*(ax*by-ay*bx);
    const length=Math.hypot(nx,ny,nz);
    positions.push(...p);normals.push(nx/length,ny/length,nz/length);colors.push(...tint);
    if(r<rings.length-1){
      const a=start+r*sides+i,b=start+r*sides+(i+1)%sides,c=a+sides,d=b+sides;
      if(sign>0)indices.push(a,b,d,a,d,c);else indices.push(a,d,b,a,c,d);
    }
  }
  const end=start+(rings.length-1)*sides;
  for(let i=1;i<sides-1;i++){
    if(sign>0)indices.push(start,start+i+1,start+i,end,end+i,end+i+1);
    else indices.push(start,start+i,start+i+1,end,end+i+1,end+i);
  }
}

const casting=[.105,.113,.127],throat=[.062,.068,.078],pin=[.30,.33,.36];
for(const x of [-1.4,.405])for(const side of [-1,1]){
  loft([[x,side*1.02,.352,.057,.042],[x,side*1.02,.367,.066,.052],
    [x,side*1.02,.390,.082,.063],[x,side*1.02,.414,.082,.064]],throat,true);
  loft([[x,side*.962,.414,.064,.047],[x,side*.975,.415,.075,.053],
    [x,side*1.007,.415,.082,.055],[x,side*1.057,.416,.081,.051],
    [x,side*1.083,.416,.075,.044],[x,side*1.101,.416,.055,.032],
    [x,side*1.107,.416,.015,.011]],casting);
  const railX=x+(x>0?-.047:.047);
  loft([[railX,side*.927,.409,.023,.019],[railX,side*.940,.412,.046,.032],
    [railX,side*.976,.417,.051,.039],[railX,side*.999,.417,.044,.034]],casting);
  for(const boltX of [x-.046,x+.042]){
    loft([[boltX,side*1.069,.396,.006,.006],[boltX,side*1.075,.396,.007,.007],
      [boltX,side*1.079,.396,.005,.005]],pin);
  }
}

const prefix=binary.subarray(0,offset(primitive.attributes.POSITION));
const chunks=[prefix];let length=prefix.length;
for(const [i,values] of [positions,normals,colors,indices].entries()){
  const width=i===3?2:4,content=Buffer.alloc(values.length*width);
  values.forEach((value,j)=>{if(width===2)content.writeUInt16LE(value,j*2);else content.writeFloatLE(value,j*4);});
  const id=columns[i],bufferView=view(id);
  accessor(id).count=values.length/(i===3?1:3);
  bufferView.byteOffset=length;bufferView.byteLength=content.length;
  chunks.push(content);length+=content.length;
}
const position=accessor(primitive.attributes.POSITION);
for(let axis=0;axis<3;axis++){
  const values=positions.filter((_,i)=>i%3===axis);
  position.min[axis]=Math.min(...values);position.max[axis]=Math.max(...values);
}
asset.buffers[0].byteLength=length;
frame.extras={...frame.extras,roundedCastings:true};
const json=Buffer.from(JSON.stringify(asset)),header=Buffer.alloc(12),jsonHeader=Buffer.alloc(8),binHeader=Buffer.alloc(8);
const jsonChunk=Buffer.alloc((json.length+3)&~3,32);
json.copy(jsonChunk);
const binPadding=Buffer.alloc((-length)&3);
header.write('glTF');header.writeUInt32LE(2,4);header.writeUInt32LE(28+jsonChunk.length+length+binPadding.length,8);
jsonHeader.writeUInt32LE(jsonChunk.length);jsonHeader.write('JSON',4);
binHeader.writeUInt32LE(length+binPadding.length);binHeader.write('BIN\0',4);
await writeFile(destination,Buffer.concat([header,jsonHeader,jsonChunk,binHeader,...chunks,binPadding]));
