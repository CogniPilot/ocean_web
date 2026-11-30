// Check the shipped Blender mesh in metres. glTF is Y-up, with +X forward.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const glb=await readFile(new URL('../viewer/assets/hobie-hulls.glb',import.meta.url));
const jsonLength=glb.readUInt32LE(12);
const scene=JSON.parse(glb.toString('utf8',20,20+jsonLength));
const binary=glb.subarray(28+jsonLength);
function vertices(name){
  const mesh=scene.meshes.find(mesh=>mesh.name===name);
  assert.equal(mesh.primitives.length,1,name+' draw count');
  const accessor=scene.accessors[mesh.primitives[0].attributes.POSITION];
  const view=scene.bufferViews[accessor.bufferView];
  assert.equal(accessor.componentType,5126);
  const start=(view.byteOffset??0)+(accessor.byteOffset??0);
  return Array.from({length:accessor.count},(_,i)=>{
    const p=start+i*(view.byteStride??12);
    return [binary.readFloatLE(p),binary.readFloatLE(p+4),binary.readFloatLE(p+8)];
  });
}
const close=(a,b)=>Math.abs(a-b)<.00015;
const hulls=[...vertices('Port hull'),...vertices('Starboard hull')];
const floor=Math.min(...hulls.map(p=>p[1]));
const halfBeam=Math.max(...hulls.map(p=>Math.abs(p[2])));
assert(close(2*halfBeam,2.41));
for(const [end,height] of [[-2.52,.6096],[2.52,.5969]]){
  const deck=Math.max(...hulls.filter(p=>close(p[0],end)).map(p=>p[1]));
  assert(close(deck-floor,height),'deck height at '+end);
}
const frame=vertices('Hobie trampoline frame');
// Confirm the centre post reaches the tension rod and both arms reach the front beam.
for(const [lateral,height] of [[0,.112],[0,.391],[-.995,.363],[.995,.363]]){
  assert(frame.some(p=>Math.abs(p[0]-(.44-.035*Math.abs(lateral)/1.02))<.022&&close(p[1],height)&&close(p[2],lateral)));
}
// Keep the mast pad fixed and check the crown of both extrusions and their sleeves.
assert(frame.some(p=>close(p[0],.44)&&close(p[1],.493)&&close(p[2],0)));
for(const [x,height] of [[.44,.493],[-1.40,.460]]){
  assert(frame.some(p=>close(p[0],x)&&close(p[1],height)&&close(p[2],0)),
    'crossbeam crown at the centre');
}
// Sample the bow extrusion around the former steep bend and across the crown.
for(const step of [0,13,22,24,25,26]){
  const y=1.02*step/26,crown=1-(y/1.02)**2;
  const x=.405+.035*crown,z=.375+.068*crown;
  for(const side of [-1,1])for(const [dx,dz] of [[0,.050],[0,-.050],[.057,0],[-.057,0]]){
    assert(frame.some(p=>close(p[0],x+dx)&&close(p[1],z+dz)&&close(p[2],side*y)),
      'constant bow beam section at '+side*y);
  }
}
for(const [x,bottom] of [[1.96,-.25766],[.018,-.37],[-1.829,-.19662]]){
  assert(close(Math.min(...hulls.filter(p=>close(p[0],x)).map(p=>p[1])),bottom),'rocker at '+x);
}
for(const x of [-1.40,.405]){
  for(const z of [-1.02,1.02]){
    const corner=frame.filter(p=>Math.abs(p[0]-x)<.10&&Math.abs(p[2]-z)<.10);
    // The elliptical upright has vertices at its two fore/aft extrema.
    // Find the lower ring and verify its axis also passes through the top ring.
    const foot=corner.find(p=>close(p[0],x+.053)&&close(p[2],z)&&p[1]<.32);
    assert(foot,'upright seated above the hull centreline');
    assert(corner.some(p=>close(p[0],x-.053)&&close(p[1],foot[1])&&close(p[2],z)));
    for(const dx of [-.054,.054]){
      assert(corner.some(p=>close(p[0],x+dx)&&close(p[1],.350)&&close(p[2],z)),'upright top inside casting');
    }
    const collar=frame.find(p=>close(p[0],x+.178)&&close(p[2],z)&&p[1]<foot[1]);
    assert(collar&&frame.some(p=>close(p[0],x)&&close(p[1],collar[1])&&
      close(p[2],z+Math.sign(z)*.122)),'wide molded collar seated in the hull');
    const railEnd=x<0?-1.315:.320;
    assert(frame.filter(p=>close(p[0],railEnd)&&close(p[1],.409)&&close(p[2],z)).length>=2,
      'sidebar and casting have the same section at the join');
    assert(corner.filter(p=>close(p[0],x)&&close(p[1],.425)&&close(p[2],z)).length>=2,
      'lower crossbeam end meets the casting');
    assert(corner.some(p=>close(p[0],x)&&close(p[2],Math.sign(z)*1.107)),'crossbeam overhang');
  }
}
console.log('Verified Hobie hull profile, support collars, crowned crossbeams, flush rails and dolphin striker.');
