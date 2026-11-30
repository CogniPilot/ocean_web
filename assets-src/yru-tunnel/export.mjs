import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import * as T from '../../viewer/vendor/three.module.mjs';
import {yruFacilityParts,finishes} from '../../viewer/yru-tunnel-geometry.mjs';

const directory=resolve(process.argv[2]??'build/yru-cad');
mkdirSync(directory,{recursive:true});
const cpp=[],obj=['mtllib yru-tunnel.mtl'],materials=[];
const metal=new Set(['beam','edge','black']);
for(const [finish,rgb] of Object.entries(finishes)){
  const color=[16,8,0].map(shift=>((rgb>>shift)&255)/255);
  materials.push('newmtl '+finish,'Kd '+color.join(' '),'Ks '+(metal.has(finish)?'.3 .3 .3':'.07 .07 .07'));
}
let nextVertex=1;
const values=points=>points.flat().map(value=>Number(value.toFixed(11))).join(',');
for(const [index,part] of yruFacilityParts().entries()){
  obj.push('o '+part.name.replaceAll(' ','_')+'_'+(index+1),'usemtl '+part.finish);
  let geometry;
  if(part.size){
    cpp.push('box('+values([part.at,part.size,part.yaw,part.tilt])+');');
    geometry=new T.BoxGeometry(...part.size).rotateX(part.tilt).rotateZ(part.yaw).translate(...part.at);
  }else if(part.path){
    for(let i=1;i<part.path.length;i++)cpp.push('tube('+values([part.path[i-1],part.path[i],part.radius])+');');
    const path=new T.CatmullRomCurve3(part.path.map(point=>new T.Vector3(...point)));
    geometry=new T.TubeGeometry(path,24,part.radius,5,false);
  }else if(part.radius){
    cpp.push('tube('+values([part.start,part.end,part.radius])+');');
    const a=new T.Vector3(...part.start),b=new T.Vector3(...part.end),axis=b.clone().sub(a);
    geometry=new T.CylinderGeometry(part.radius,part.radius,axis.length(),part.radius>1?64:10);
    const q=new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),axis.normalize());
    geometry.applyQuaternion(q).translate(...a.add(b).multiplyScalar(.5).toArray());
  }else{
    const points=part.positions;
    for(const face of part.triangles)cpp.push('face('+values(face.map(vertex=>points[vertex]))+');');
    geometry=new T.BufferGeometry();
    geometry.setAttribute('position',new T.Float32BufferAttribute(points.flat(),3));
    geometry.setIndex(part.triangles.flat());
  }
  obj.push(part.positions&&['sail','housing','vane','blade'].includes(part.finish)?'s 1':'s off');
  const positions=geometry.getAttribute('position');
  const indices=geometry.getIndex();
  for(let i=0;i<positions.count;i++){
    // OBJ Y-up maps to Blender's Z-up under the default importer axes.
    obj.push('v '+[positions.getX(i),positions.getZ(i),-positions.getY(i)].join(' '));
  }
  for(let i=0;i<indices.count;i+=3)obj.push('f '+[0,1,2].map(j=>indices.getX(i+j)+nextVertex).join(' '));
  nextVertex+=positions.count;
}
writeFileSync(resolve(directory,'parts.inc'),cpp.join('\n')+'\n');
writeFileSync(resolve(directory,'yru-tunnel.obj'),obj.join('\n')+'\n');
writeFileSync(resolve(directory,'yru-tunnel.mtl'),materials.join('\n')+'\n');
