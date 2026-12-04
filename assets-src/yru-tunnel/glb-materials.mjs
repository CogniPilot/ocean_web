// Add the tunnel PBR maps to the Blender geometry export using core glTF images.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {yruFacilityParts} from '../../viewer/yru-tunnel-geometry.mjs';

const [source,output]=process.argv.slice(2);
assert(source&&output,'Pass input Blender GLB and output GLB paths');
const bytes=readFileSync(source),jsonLength=bytes.readUInt32LE(12);
assert.equal(bytes.toString('ascii',0,4),'glTF');
const document=JSON.parse(bytes.subarray(20,20+jsonLength));
const original=bytes.subarray(28+jsonLength);
const bin=[original];let length=original.length;
const textureScale={floor:1.15,wood:.68,sail:.26,beam:.41,wall:.92};
const parts=yruFacilityParts();
for(const node of document.nodes){
  if(node.mesh===undefined)continue;
  const part=parts[Number(node.name.match(/_(\d+)$/)?.[1])-1];
  assert(part,`Unrecognized Blender node ${node.name}`);
  node.extras={...node.extras,tunnelGroup:part.group,castsShadow:
    part.group!=='roof'&&part.group!=='stations'&&Boolean(part.size||part.finish==='sail')};
}
document.images??=[];document.textures??=[];
function append(blob,target){
  const index=document.bufferViews.length;
  document.bufferViews.push({buffer:0,byteOffset:length,byteLength:blob.length,...(target?{target}:{})});
  const padding=(4-blob.length%4)%4;
  bin.push(blob,Buffer.alloc(padding));length+=blob.length+padding;
  return index;
}
function pngTexture(name,png){
  const image=document.images.length,index=document.textures.length;
  document.images.push({name,bufferView:append(png),mimeType:'image/png'});
  document.textures.push({source:image});
  return {index};
}
const maps=new Map();
function texture(name,type){
  const imageName=name+'-'+type;
  if(!maps.has(imageName)){
    const path=fileURLToPath(new URL('../../viewer/assets/yru-tunnel/materials/'+imageName+'.webp',import.meta.url));
    const png=execFileSync('ffmpeg',['-v','error','-i',path,'-frames:v','1','-c:v','png','-f','image2pipe','-'],{maxBuffer:2e6});
    maps.set(imageName,pngTexture(imageName,png));
  }
  return maps.get(imageName);
}
const linear=value=>((value/255+.055)/1.055)**2.4;
for(const material of document.materials){
  const name=material.name,settings=material.pbrMetallicRoughness;
  if(textureScale[name]){
    settings.baseColorFactor=name==='sail'?[...Array.from([228,224,218],linear),1]:
      name==='wall'?[1,.82,.65,1]:name==='floor'?[.55,.76,1,1]:[1,1,1,1];
    settings.roughnessFactor=1;settings.metallicFactor=0;
    const source=name==='wall'?'wood':name;
    settings.baseColorTexture=texture(source,'base');
    settings.metallicRoughnessTexture=texture(source,'roughness');
    material.normalTexture=texture(source,'normal');
  }
  if(['housing','blade','screen','vane','sail','sign','wall'].includes(name))material.doubleSided=true;
  if(name==='sign'){
    const font=execFileSync('fc-match',['-f','%{file}','Liberation Serif'],{encoding:'utf8'});
    const png=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=0xf3eee4:s=1600x96',
      '-vf','drawtext=fontfile='+font+':text=TWISTED FLOW WIND TUNNEL:fontsize=79:fontcolor=0x253f58:x=(w-tw)/2:y=(h-th)/2',
      '-frames:v','1','-c:v','png','-f','image2pipe','-'],{maxBuffer:1e6});
    settings.baseColorFactor=[1,1,1,1];
    settings.baseColorTexture=pngTexture('Twisted Flow Wind Tunnel nameplate',png);
    settings.metallicFactor=0;
  }
  if(name==='pvc'){
    settings.baseColorFactor[3]=.80;settings.roughnessFactor=.44;
    material.alphaMode='BLEND';
  }
}
function attribute(index){
  const field=document.accessors[index],view=document.bufferViews[field.bufferView];
  const start=(view.byteOffset??0)+(field.byteOffset??0),stride=view.byteStride??12;
  assert.equal(field.componentType,5126);assert.equal(field.type,'VEC3');
  return [field.count,index=>[0,1,2].map(axis=>original.readFloatLE(start+stride*index+4*axis))];
}
for(const {primitives} of document.meshes)for(const spec of primitives){
  const name=document.materials[spec.material]?.name,tile=textureScale[name];
  if(!tile&&name!=='sign')continue;
  const [count,point]=attribute(spec.attributes.POSITION),[,normal]=attribute(spec.attributes.NORMAL);
  const uv=Buffer.alloc(8*count);
  const {min,max}=document.accessors[spec.attributes.POSITION];
  for(let i=0;i<count;i++){
    const p=point(i),n=normal(i).map(Math.abs);
    if(name==='sign'){
      uv.writeFloatLE((max[2]-p[2])/(max[2]-min[2]),8*i);
      uv.writeFloatLE((max[1]-p[1])/(max[1]-min[1]),8*i+4);
      continue;
    }
    const fixed=n.indexOf(Math.max(...n));
    const axes=name==='sail'?[0,2]:[0,1,2].filter(axis=>axis!==fixed);
    if(name==='wood'&&axes.includes(2))axes.reverse();
    uv.writeFloatLE(p[axes[0]]/tile,8*i);
    uv.writeFloatLE(-p[axes[1]]/tile,8*i+4);
  }
  spec.attributes.TEXCOORD_0=document.accessors.length;
  document.accessors.push({bufferView:append(uv,34962),componentType:5126,count,type:'VEC2'});
}
document.buffers[0].byteLength=length;
const json=Buffer.from(JSON.stringify(document));
const jsonPad=Buffer.alloc((4-json.length%4)%4,32);
const header=Buffer.alloc(20),binHeader=Buffer.alloc(8);
header.write('glTF');header.writeUInt32LE(2,4);
header.writeUInt32LE(28+json.length+jsonPad.length+length,8);
header.writeUInt32LE(json.length+jsonPad.length,12);header.write('JSON',16);
binHeader.writeUInt32LE(length,0);binHeader.write('BIN\0',4);
writeFileSync(output,Buffer.concat([header,json,jsonPad,binHeader,...bin]));
