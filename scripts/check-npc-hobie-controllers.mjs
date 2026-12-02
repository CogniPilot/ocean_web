import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadInstance} from '../viewer/fmi3/instance.mjs';
import {raceCoursePoints,raceGateEnds} from '../viewer/regatta.mjs';
import {hobieControllers} from '../viewer/hobie-race-policies.mjs';
import {startGate,windBearing,windSpeed} from '../viewer/sailing-start.mjs';
import {drawRacerFrame,racerFrameSize} from '../viewer/npc-sailing-frame.mjs';

const before=new Float64Array(racerFrameSize),after=before.slice(),shown=before.slice();
after[0]=after[14]=4;
after[446]=.6;
const visual={setPose(state){assert.equal(state[0],2);},update(){assert.fail('Pose-only draw rebuilt the rig');}};
drawRacerFrame(visual,before,after,.5,0,shown,undefined,0,undefined,false,false);
assert.equal(shown[0],2,'Deck tracking receives the interpolated hull frame');
assert.equal(shown[446],0,'Distant rig data stays at its last rendered values');

const modes=Object.keys(hobieControllers);
const [mode='all',wind='default']=process.argv.slice(2);
const selected=mode==='all'?modes:[mode];
const speed=wind==='default'?windSpeed:Number(wind);
assert(Number.isFinite(speed)&&speed>0,'Expected a positive wind speed in m/s');
const raceStart=600,launchTime=raceStart-20,batch=2,dt=.05;
globalThis.fetch=async url=>new Response(await readFile(url));
let frame;
globalThis.self={postMessage(message){
  assert.equal(message.error,undefined);
  if(message.frames)frame=message.frames[0]?.data;
}};
await import('../viewer/npc-sailing-worker.mjs');

const committee=await loadInstance('Regatta',{...startGate,windBearing,utc:launchTime,raceStart});
const coursePoints=raceCoursePoints(committee),courseGateEnds=raceGateEnds(committee);
const [height,roll,pitch]=committee.get('launchPose'),deck=committee.get('deckState');
const traffic=[{id:'committee',pose:[1,deck[0],deck[1],deck[3],deck[6],deck[7],deck[11],height,3],tilt:[roll,-pitch]}];
committee.close();

for(const controller of selected){
  assert(Object.hasOwn(hobieControllers,controller),`Unknown controller: ${controller}`);
  const lane=[0,-13,13,-26][modes.indexOf(controller)];
  const upwind=windBearing+Math.PI,initialHeading=upwind+1.04;
  const initialEast=(courseGateEnds[0]+courseGateEnds[2])/2-Math.sin(upwind)*lane-32*Math.cos(initialHeading);
  const initialNorth=(courseGateEnds[1]+courseGateEnds[3])/2+Math.cos(upwind)*lane-32*Math.sin(initialHeading);
  const racer={id:`npc-${controller}`,controller,raceStart,water:0,roll:0,pitch:0,
    wind:[speed*Math.cos(windBearing),speed*Math.sin(windBearing)],
    initial:{...startGate,prevailing:windBearing,lane,initialEast,initialNorth,initialHeading,initialSpeed:2.1}};
  const stages=[];
  let finish;
  try{
    // A started lap remains eligible when the next start signal sounds.
    for(let tick=0;tick*dt<480;tick+=batch){
      const utc=launchTime+tick*dt;
      await self.onmessage({data:{racers:[racer],traffic,utc,step:batch,coursePoints,courseGateEnds}});
      assert(frame?.every(Number.isFinite),`${controller} returned an invalid frame`);
      const [stage,,lapTime,heat,penalty]=frame.slice(8,13);
      if(stage!==stages.at(-1))stages.push(stage);
      if(stage===5&&heat===raceStart){
        assert.equal(penalty,0,`${controller} finished with an outstanding penalty`);
        finish=lapTime;
        break;
      }
    }
    const position=frame?.slice(0,2);
    assert.deepEqual(stages,[0,1,2,3,4,5],
      `${controller} must start, round both marks, and finish (last position ${position}, ${speed} m/s wind)`);
    assert(finish>0,`${controller} must score a lap for the heat in which it started`);
    console.log(`${hobieControllers[controller]}: ${finish.toFixed(2)} s in ${speed.toFixed(2)} m/s wind`);
  }finally{
    await self.onmessage({data:{racers:[]}});
  }
}
