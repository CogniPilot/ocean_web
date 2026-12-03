// Slice existing volume faces for display. Coordinates are local survey ENU in metres.
import {matrices} from "./read-volume-mat.mjs";
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';

const [kind,input,output,velocityFile]=process.argv.slice(2);
const pitch=.125,lower=-1,slices=Array.from({length:64},()=>[]);
function cutFace(vertices,wall,sample){
  if(vertices.every(v=>v[0]<-16)||vertices.every(v=>v[0]>16)||
     vertices.every(v=>v[1]<-8)||vertices.every(v=>v[1]>8))return;
  const heights=vertices.map(v=>v[2]), zMin=Math.min(...heights),zMax=Math.max(...heights);
  const first=Math.max(0,Math.ceil((zMin-lower)/pitch-.5));
  const last=Math.min(slices.length-1,Math.floor((zMax-lower)/pitch-.5));
  for(let k=first;k<=last;k++){
    const z=lower+(k+.5)*pitch,cuts=[];
    for(let e=0;e<vertices.length;e++){
      const a=vertices[e],b=vertices[(e+1)%vertices.length];
      if((a[2]>z)===(b[2]>z))continue;
      const t=(z-a[2])/(b[2]-a[2]);
      for(let d=0;d<2;d++)cuts.push(Math.round(1000*(a[d]+t*(b[d]-a[d]))));
    }
    for(let i=0;i+3<cuts.length;i+=4){
      if(cuts[i]===cuts[i+2]&&cuts[i+1]===cuts[i+3])continue;
      if(sample)sample(k,cuts,i);
      else slices[k].push(cuts[i],cuts[i+1],cuts[i+2],cuts[i+3],wall?1:0);
    }
  }
}
function readMatrix(path,name){
  const bytes=readFileSync(path),rows=bytes.readInt32LE(4),cols=bytes.readInt32LE(8);
  const nameLength=bytes.readInt32LE(16),start=20+nameLength;
  if(bytes.readInt32LE(0)!==0 || bytes.readInt32LE(12)!==0 ||
     bytes.toString('ascii',20,start-1)!==name || start+8*rows*cols!==bytes.length)
    throw Error('Invalid MAT v4 matrix '+path);
  const values=new Float64Array(rows*cols);
  for(let i=0;i<values.length;i++)values[i]=bytes.readDoubleLE(start+i*8);
  return values;
}
// The volume and velocity MAT files contain multiple column-major matrices.
function velocitySections(volume=false){
  const mesh=matrices(input),points=mesh.get('points'),faces=mesh.get('faces'),corners=mesh.get('corners');
  const velocity=matrices(velocityFile).get('velocity'),cells=mesh.get('header').at(0,4);
  if(velocity.rows!==cells||velocity.cols!==3||faces.cols!==4||points.cols!==3)
    throw Error('Mesh and cell velocities disagree');
  // One glyph anchor per cell, obtained from its incident polygon corners.
  const anchors=volume?new Float64Array(cells*4):null;
  const crossings=slices.map(()=>new Map());
  for(let f=0;f<faces.rows;f++){
    const face=[],end=f+1<faces.rows?faces.at(f+1)-1:corners.rows;
    for(let j=faces.at(f)-1;j<end;j++){
      const p=corners.at(j)-1;
      face.push([points.at(p),points.at(p,1),points.at(p,2)]);
    }
    const owner=faces.at(f,1),neighbour=faces.at(f,2);
    if(kind==='wet-edges'){cutFace(face,[5,7].includes(faces.at(f,3)));continue;}
    if(volume){
      for(const id of [owner,neighbour]){
        if(!id)continue;
        const start=4*(id-1);
        for(const point of face){
          for(let d=0;d<3;d++)anchors[start+d]+=point[d];
        }
        anchors[start+3]+=face.length;
      }
      continue;
    }
    cutFace(face,false,(k,cuts,i)=>{
      for(const id of [owner,neighbour]){
        if(!id)continue;
        const map=crossings[k];
        let centroid=map.get(id);
        if(!centroid){centroid=[0,0,0,Infinity,-Infinity,Infinity,-Infinity];map.set(id,centroid);}
        centroid[0]+=cuts[i]+cuts[i+2];centroid[1]+=cuts[i+1]+cuts[i+3];centroid[2]+=2;
        centroid[3]=Math.min(centroid[3],cuts[i],cuts[i+2]);centroid[4]=Math.max(centroid[4],cuts[i],cuts[i+2]);
        centroid[5]=Math.min(centroid[5],cuts[i+1],cuts[i+3]);centroid[6]=Math.max(centroid[6],cuts[i+1],cuts[i+3]);
      }
    });
  }
  if(volume){
    const data=Buffer.alloc(12*cells);
    for(let c=0;c<cells;c++){
      for(let d=0;d<6;d++){
        const value=d<3?anchors[c*4+d]/anchors[c*4+3]:velocity.at(c,d-3);
        const encoded=Math.round(1000*value);
        if(!Number.isFinite(value)||Math.abs(encoded)>32767)throw Error('Invalid volume sample in cell '+(c+1));
        data.writeInt16LE(encoded,12*c+2*d);
      }
    }
    writeFileSync(output,gzipSync(data));return;
  }
  for(const [k,map] of crossings.entries()){
    for(const [id,[x,y,n,left,right,bottom,top]] of map){
      const components=[0,1,2].map(d=>Math.round(1000*velocity.at(id-1,d)));
      if(!components.every(Number.isFinite))throw Error('Nonfinite velocity in cell '+id);
      slices[k].push(Math.round(x/n),Math.round(y/n),...components,Math.min(right-left,top-bottom));
    }
    map.clear();
  }
}
if(kind==='volume'){velocitySections(true);process.exit(0);}
if(kind==='velocity'||kind==='wet-edges')velocitySections();
else if(kind==='modelica'||kind==='modelica-original'){
  const points=readMatrix(kind==='modelica'?input:input+'.original','points');
  const first=readMatrix(input+'.first','first'),corners=readMatrix(input+'.corners','corners');
  const patch=readMatrix(input+'.patch','patch'),count=points.length/3;
  if(!Number.isInteger(count)||first.length!==patch.length+1||first[0]!==1||first.at(-1)!==corners.length+1)
    throw Error('Incomplete Modelica face connectivity');
  for(let f=0;f<patch.length;f++){
    const face=[];
    for(let j=first[f]-1;j<first[f+1]-1;j++){
      const i=corners[j]-1;
      if(i<0 || i>=count)throw Error('Face points outside mesh');
      face.push([points[i],points[i+count],points[i+2*count]]);
    }
    cutFace(face,patch[f]===7);
  }
}else if(kind==='openfoam'){
  function list(name){return readFileSync(join(input,name),'utf8').split(/\n\d+\s*\n\(\s*\n/)[1].split('\n)')[0];}
  const points=list('points').split('\n').map(line=>{
    const p=line.slice(1,-1).trim().split(/\s+/).map(Number);
    p[2]+=.12; // Undo the site burial applied to the reference case.
    return p;
  });
  const patch=readFileSync(join(input,'boundary'),'utf8').match(/wreck\s*\{([^}]*)\}/)[1];
  const first=Number(patch.match(/startFace\s+(\d+)/)[1]),count=Number(patch.match(/nFaces\s+(\d+)/)[1]);
  let f=0;
  for(const m of list('faces').matchAll(/\d+\(([^)]+)\)/g)){
    cutFace(m[1].trim().split(/\s+/).map(i=>points[Number(i)]),f>=first&&f<first+count);f++;
  }
}else throw Error('Use modelica MAT_FILE or openfoam POLYMESH_DIRECTORY, followed by an output path');
// Each height is independently compressed. The browser inflates only the visible plane.
const header=Buffer.alloc(4*(slices.length+1)),parts=[header];let offset=header.length;
slices.forEach((section,k)=>{
  header.writeUInt32LE(offset,k*4);
  const raw=Buffer.alloc(section.length*2);
  section.forEach((v,i)=>{if(Math.abs(v)>32767)throw Error('Section exceeds encoding range');raw.writeInt16LE(v,2*i);});
  const packed=gzipSync(raw);parts.push(packed);offset+=packed.length;
});
header.writeUInt32LE(offset,4*slices.length);
writeFileSync(output,Buffer.concat(parts));
