// Emit the viewer's closed, metre-scale CAD surface for Meshing.readAsciiSTL.
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {Triangle,Vector3} from '../../../viewer/vendor/three.module.mjs';

const output=process.argv[2];
if(!output)throw Error('Pass an output STL path');
const file=new URL('../../../viewer/assets/onrt/port-surface.bin.gz',import.meta.url);
const buffer=gunzipSync(readFileSync(file));
const vertexCount=buffer.readUInt32LE(0),indexCount=buffer.readUInt32LE(4);
const points=new Float32Array(buffer.buffer,buffer.byteOffset+12,3*vertexCount);
const index=new Uint32Array(buffer.buffer,buffer.byteOffset+12+points.byteLength,indexCount);
const lines=['solid port'];
for(let i=0;i<indexCount;i+=3){
  const vertices=[index[i],index[i+1],index[i+2]].map(id=>new Vector3().fromArray(points,3*id));
  const normal=Triangle.getNormal(...vertices,new Vector3());
  lines.push('facet normal '+normal.toArray().join(' '),'outer loop');
  for(const vertex of vertices)lines.push('vertex '+vertex.toArray().join(' '));
  lines.push('endloop','endfacet');
}
lines.push('endsolid port');
writeFileSync(output,lines.join('\n')+'\n');
