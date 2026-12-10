import assert from 'node:assert/strict';
import {cabinCruiser} from '../viewer/motorboat.mjs';
import * as T from '../viewer/vendor/three.module.mjs';

const {group}=cabinCruiser(T);
for(const name of ['Port sterndrive','Starboard sterndrive']){
  const drive=group.getObjectByName(name);
  assert(drive,name);
  const sides=drive.children.filter(part=>part.isMesh).flatMap(mesh=>{
    const positions=mesh.geometry.getAttribute('position');
    return Array.from({length:positions.count},(_,index)=>index)
      .filter(index=>Math.abs(positions.getZ(index)-.66)<1e-5)
      .map(index=>positions.getY(index));
  });
  assert(sides.length>0,name+' has a housing at its widest station');
  // The station's 0.118 m scale times the sampled foil ordinate at x/c=.25.
  const expected=.118*.4950625;
  const halfWidth=Math.max(...sides);
  console.log(name+' generated housing half-width: '+halfWidth.toFixed(6)+' m');
  assert(Math.abs(halfWidth-expected)<1e-6,name+' housing is wider than its designed foil');
  assert(Math.abs(Math.min(...sides)+expected)<1e-6,name+' housing is asymmetric');
}
