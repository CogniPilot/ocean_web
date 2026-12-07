import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openFmuSession} from '../.deps/microduck_web/site/fmu-session.js';
import {scalarNames} from '../.deps/microduck_web/site/fmu-page-contract.js';
import {fileFetch} from '../.deps/microduck_web/scripts/fmu-test-support.mjs';
import {boardwalkSolids} from '../viewer/island-obstacles.mjs';
import {boardwalkSurfaceFromLayout} from '../viewer/microduck-ground.mjs';

const base=pathToFileURL(resolve(process.argv[2]??'build/pages/flight')+'/');
const {index:file}=JSON.parse(await readFile(new URL('manifest.json',base)));
const index=JSON.parse(await readFile(new URL(file,base)));
const glb=await readFile(new URL('../viewer/assets/island/boardwalk.glb',import.meta.url));
const scene=JSON.parse(glb.toString('utf8',20,20+glb.readUInt32LE(12)));
const {extras:layout}=scene.nodes.find(node=>node.extras?.centerline);
const walk=boardwalkSurfaceFromLayout(layout);
const structures=boardwalkSolids(layout,walk.sections,JSON.parse(layout.postBoxes));
const [east,north,deck]=walk.centerline[0];
const sampleNames=[
  'drone.position[1]','drone.position[2]','drone.position[3]',
  'drone.terrainWrench[1]','drone.terrainWrench[2]','drone.terrainWrench[3]',
];

function shapeInputs(name,shapes){
  const dimensions=index.variables.find(variable=>variable.name===name).dimensions;
  const keys=scalarNames(name,dimensions);
  return shapes.flat().map((value,i)=>[keys[i],value]);
}

async function run({position,velocity=[0,0,0],quaternion=[1,0,0,0],boards=[],trunks=[],ticks=120}){
  const parameters={'drone.airborneStartAltitude':position[2]};
  for(const [name,values] of Object.entries({origin:position.slice(0,2),airborneStartVelocity:velocity,airborneStartQuaternion:quaternion})){
    values.forEach((value,i)=>{parameters['drone.'+name+'['+(i+1)+']']=value;});
  }
  const session=await openFmuSession({index,base,fetch:fileFetch,parameters});
  try{
    const outputs=session.bind_outputs(JSON.stringify(sampleNames));
    session.set_inputs(JSON.stringify([
      ['motorCut',1],['epoch',100],['windSpeed',0],
      ...shapeInputs('islandStructures',boards),...shapeInputs('islandTrunks',trunks),
    ]));
    let minimumHeight=position[2],maximumHeight=position[2],minimumEastForce=0,minimumUpForce=0,maximumUpForce=0,final;
    for(let i=0;i<ticks;i++){
      session.step(.01);
      final=[...session.read_bound(outputs)];
      minimumHeight=Math.min(minimumHeight,final[2]);
      maximumHeight=Math.max(maximumHeight,final[2]);
      minimumEastForce=Math.min(minimumEastForce,final[3]);
      minimumUpForce=Math.min(minimumUpForce,final[5]);
      maximumUpForce=Math.max(maximumUpForce,final[5]);
    }
    return {minimumHeight,maximumHeight,minimumEastForce,minimumUpForce,maximumUpForce,final};
  }finally{session.free();}
}

const landing=await run({position:[east,north,deck+.42],boards:structures});
assert(landing.minimumHeight>deck+.045&&landing.maximumUpForce>15,JSON.stringify(landing));
const underneath=await run({position:[east,north,deck-.34],velocity:[0,0,4],boards:structures,ticks:24});
assert(underneath.minimumUpForce<-5&&underneath.maximumHeight<deck,JSON.stringify(underneath));
const [outerEast,outerNorth,outerDeck]=walk.centerline[40];
const raisedSpan=await run({position:[outerEast,outerNorth,outerDeck-.4],velocity:[0,0,5],boards:structures,ticks:45});
assert(raisedSpan.minimumUpForce<-5&&raisedSpan.maximumHeight<outerDeck,JSON.stringify(raisedSpan));
const inverted=await run({position:[38,40,4.65],quaternion:[0,1,0,0]});
assert(inverted.minimumHeight>4.02&&inverted.maximumUpForce>15,JSON.stringify(inverted));
// The trunk is clear of the frame and feet. The leading props meet it first.
const trunk=await run({position:[31.54,43,6],velocity:[2,0,0],trunks:[[32,43,5,32,43,7,.14]],ticks:10});
assert(trunk.minimumEastForce<-5&&trunk.final[0]<31.72,JSON.stringify(trunk));
console.log({landing,underneath,raisedSpan,inverted,trunk});
