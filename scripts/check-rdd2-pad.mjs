// Exercise the published OceanFlight component with the motors off in a crosswind.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openFmuSession} from '../.deps/microduck_web/site/fmu-session.js';
import {fileFetch} from '../.deps/microduck_web/scripts/fmu-test-support.mjs';

const base=pathToFileURL(resolve(process.argv[2]??'build/pages/flight')+'/');
const {index:file}=JSON.parse(await readFile(new URL('manifest.json',base)));
const index=JSON.parse(await readFile(new URL(file,base)));
assert.equal(index.modelName,'OceanFlight');

const world=await openFmuSession({index,base,fetch:fileFetch,parameters:{'drone.islandLaunch':true}});
try{
  const set=inputs=>world.set_inputs(JSON.stringify(Object.entries(inputs)));
  const binding=world.bind_outputs(JSON.stringify([
    'drone.position[1]','drone.position[2]','drone.position[3]',
    'drone.islandPadWrench[1]','drone.islandPadWrench[2]','drone.islandPadWrench[3]',
    'drone.velocityENU[1]','drone.velocityENU[2]',
  ]));
  const advance=ticks=>{
    for(let i=0;i<ticks;i++)world.step(.01);
    return world.read_bound(binding);
  };
  set({motorCut:1,epoch:100,windSpeed:12,windBearing:1.3});
  const initial=world.read_bound(binding);
  const resting=advance(1400);
  const drift=Math.hypot(resting[0]-initial[0],resting[1]-initial[1]);
  const shear=Math.hypot(resting[3],resting[4]);
  const slip=Math.hypot(resting[6],resting[7]);
  assert(drift<.05,'The disarmed drone crept '+drift+' m on the island pad.');
  assert(slip<.02,'The resting aircraft still moved at '+slip+' m/s.');
  assert(resting[5]>17&&resting[5]<22,'The island pad did not support the aircraft.');
  assert(shear>.1&&shear<=.9*resting[5],'The resting feet did not supply bounded tangential force.');

  set({motorCut:0,'flightPilot[3]':1});
  const airborne=advance(400);
  assert(airborne[2]>resting[2]+1,'The drone did not lift off the island pad.');
  assert.deepEqual([...airborne.slice(3,6)], [0,0,0], 'Pad friction must release at liftoff.');
  console.log({drift,slip,shear,support:resting[5],climb:airborne[2]-resting[2]});
}finally{world.free();}
