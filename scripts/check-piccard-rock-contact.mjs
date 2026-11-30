import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as T from '../viewer/vendor/three.module.mjs';
import {readIslandAsset} from './read-island-asset.mjs';
import bed from '../viewer/bathymetry.js';

const runtime=process.argv[2]?pathToFileURL(resolve(process.argv[2])+'/'):new URL('../viewer/fmi3/',import.meta.url);
const {loadInstance}=await import(new URL('instance.mjs',runtime));
const read=async url=>new Response(await readFile(url));
const scene=await readIslandAsset(),rocks=scene.children.filter(node=>node.userData.shoreRock);
const north=41.75,up=-.44;
const ray=new T.Raycaster(new T.Vector3(58,north,up),new T.Vector3(-1,0,0));
const hit=ray.intersectObjects(rocks)[0];
assert(hit,'Expected a rendered boulder on the eastern shore');
const east=hit.point.x;
const normal=hit.face.normal.clone().applyNormalMatrix(new T.Matrix3().getNormalMatrix(hit.object.matrixWorld));
assert(normal.x>.85);
assert(up-bed.surfaceHeight(east-.5,north)>.6,'Pick rock exposed above the sand shelf');

const open=(offset,velocity)=>loadInstance('Wreck_Plant',{
  spawnPosition:[east+offset,north,up],spawnVelocity:[velocity,0,0],spawnHeading:Math.PI,
  windSpeed:0,windDirection:0,manual:1,manualMode:2,pilot:[0,0,0,0]
},read);

const clear=await open(.80,0);
for(let tick=0;tick<20;tick++)clear.advance(.01);
assert.deepEqual(clear.get('rockContactForce'),[0,0,0]);

const overlap=await open(.20,0);
let magnitude=0;
for(let tick=0;tick<60;tick++){
  overlap.advance(.01);
  const position=overlap.get('position');
  assert(position.every(Number.isFinite));
  magnitude=Math.max(magnitude,new T.Vector3(...overlap.get('rockContactForce')).dot(normal));
}
assert(magnitude>20,'A cold overlap should load the exposed boulder face');
assert(overlap.get('position')[0]>east+.28,'Piccard should move outward from the overlap');

const approach=await open(.66,-1.4);
let peak=0,closest=Infinity;
for(let tick=0;tick<130;tick++){
  approach.advance(.01);
  const position=approach.get('position');
  assert(position[2]-bed.surfaceHeight(position[0],position[1])>.3,'The sand shelf must not stop the test');
  closest=Math.min(closest,new T.Vector3(...position).sub(hit.point).dot(normal));
  peak=Math.max(peak,new T.Vector3(...approach.get('rockContactForce')).dot(normal));
}
assert(peak>20&&closest>.10,'Piccard should remain outside the boulder while glancing off its face');
console.log('Piccard clears the boulder, leaves a cold overlap and glances off the rendered face.',
  {rock:rocks.indexOf(hit.object)+1,overlapForce:magnitude,peak,closest});
