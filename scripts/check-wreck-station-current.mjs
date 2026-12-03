import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadVehicleCurrent,stationSampler} from '../viewer/harbor-current.mjs';
import {loadInstance} from '../viewer/fmi3/instance.mjs';
import {fieldBytes} from '../viewer/wreck-field-bytes.mjs';

// Exercise the shipped descriptors, decompressor, checksums and point-location code.
globalThis.fetch=async url=>new Response(await readFile(url));
const field=await loadVehicleCurrent();
assert.deepEqual(field.patches.map(p=>p.meta.site),['yatush','satil']);
let checked=0;
for(const patch of field.patches){
  const meta=patch.meta,velocity=new Int16Array(await fieldBytes(meta.velocityFile));
  const east=new Float32Array(await fieldBytes(meta.site+'-east.f32.gz'));
  const north=new Float32Array(await fieldBytes(meta.site+'-north.f32.gz'));
  // The startup projection is linear in the inlet. Independently check the
  // entire packaged field against the two unit-inlet solutions, to 0.501 mm/s.
  for(let cell=0;cell<meta.cells;cell++)for(let d=0;d<3;d++){
    const expected=meta.incident[0]*east[6*cell+d]+meta.incident[1]*north[6*cell+d];
    assert(Math.abs(expected-velocity[6*cell+3+d]/1000)<.000501);
  }
  for(let cell=0;cell<meta.cells;cell+=31){
    const i=cell*6;
    assert.equal(patch.locate(velocity[i]/1000,velocity[i+1]/1000,velocity[i+2]/1000),cell+1);
    checked++;
  }
}
const out=new Float64Array(3);
field.sample([2000,2000,-2],out);
assert.deepEqual(Array.from(out),field.incident);

const position=[-24.43,25.36,-10.4]; // Inside the Yatush cabin entrance
const plant=await loadInstance('Wreck_Plant',{spawnPosition:position,spawnHeading:0,manual:1});
const center=stationSampler(field,1).sample(plant.get('position'));
const local=stationSampler(field,6).sample(plant.get('stationPosition'));
plant.set('mappedCurrent',center);
plant.set('stationCurrent',local);
plant.advance(.01);
const doorway=plant.get('differentialLoad');
assert(doorway.every(Number.isFinite)&&doorway.slice(3).some(v=>Math.abs(v)>1e-5));

// Apply a lateral gradient to a stationary, fully submerged hull. Swapping the
// bow and stern vectors reverses yaw while preserving the summed force.
async function gradient(sign){
  const plant=await loadInstance('Wreck_Plant',{spawnPosition:[0,0,-5],spawnHeading:0,manual:1});
  plant.set('mappedCurrent',[1,0,0,0]);
  const samples=[];
  for(const lateral of [sign,sign,0,0,-sign,-sign])samples.push(1,0,.2*lateral,0);
  plant.set('stationCurrent',samples);
  plant.advance(.01);
  return plant.get('differentialLoad');
}
assert.deepEqual(await gradient(0),[0,0,0,0,0,0]);
const forward=await gradient(1),reverse=await gradient(-1);
assert(forward[5]>.01&&reverse[5]<-.01);
assert(Math.abs(forward[5]+reverse[5])<.01);
console.log(checked+' wet-cell IDs verified across both wrecks. Doorway moment, uniform flow and reversed shear passed.');
