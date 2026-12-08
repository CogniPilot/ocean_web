// Drive the real world client with a worker whose replies can be delayed.
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {openWorld} from '../viewer/world-view.mjs';
import {simulationProgress} from '../viewer/simulation-progress.mjs';

let worker;
globalThis.document={hidden:false};
globalThis.window={addEventListener(){}};
globalThis.Worker=class {
  requests=[];
  time=0;
  constructor(){worker=this;}
  terminate(){}
  postMessage(data,ports){
    if(data.oceanWorkerTelemetry){ports[0].close();return;}
    this.requests.push(structuredClone(data));
  }
  reply(){
    const request=this.requests.shift();
    this.time+=(request.steps??0)*.01;
    const frame={id:request.id,time:this.time,values:new Float64Array(),sampled:[Float64Array.of(1)]};
    if(request.type==='open')frame.layout={
      inputs:[...request.inputs,'omitWake',...(request.inputs.includes('flightPilot')?['stationUp']:[])].map((name,offset)=>({name,offset,count:1})),outputs:[],
      sampled:[[{name:'waves.height',offset:0,count:1,shape:[1]}]]
    };
    this.onmessage({data:frame});
    return nextTurn();
  }
};
const progress=[];
const opening=openWorld('sailing',.45,0,1,{onProgress:report=>progress.push(report)});
assert.equal(worker.requests[0].initial.seaState,.45);
assert.equal(worker.requests[0].reportProgress,true);
const download={phase:'download',received:5,total:10};
worker.onmessage({data:{progress:download}});
assert.deepEqual(progress,[download]);
const seaIndex=worker.requests[0].inputs.indexOf('seaState');
await worker.reply();
const world=await opening;
assert.equal(world.advance(4),4);
world.set('seaState',0);
assert.equal(world.advance(4),4);
assert.equal(world.advance(4),2);
assert.equal(world.advance(1),0);
assert.deepEqual(worker.requests.map(r=>r.steps),[4,4]);

assert.equal(worker.requests[0].values[seaIndex],.45);
assert.equal(worker.requests[1].values[seaIndex],0);
await worker.reply();
assert.equal(world.time,.04);
assert.deepEqual(worker.requests.map(r=>r.steps),[4,2]);
await worker.reply();
await worker.reply();
assert.equal(world.time,.10);

assert.deepEqual(world.get('waves.height'),Float64Array.of(1));
world.setWakeEnabled(false);
assert.equal(world.get('waves.height'),undefined);
world.advance(3);
assert.equal(worker.requests[0].surveyView.wakeSurface,false);
world.advance(3);
world.advance(3);
world.clearQueued();
document.hidden=true;
assert.equal(world.advance(5),0);
await worker.reply();
await worker.reply();
assert.equal(worker.requests.length,0);
assert.equal(world.time,.16);
assert.equal(world.get('waves.height'),undefined,'An earlier snapshot must not restore a hidden grid');
document.hidden=false;
world.setWakeEnabled(true);
assert.equal(world.advance(20),10);
assert.equal(worker.requests[0].surveyView.wakeSurface,true);
assert.deepEqual(worker.requests.map(r=>r.steps),[5,5]);
worker.onmessage({data:{id:worker.requests[0].id,error:'FMU step failed'}});
await nextTurn();
assert.throws(()=>world.advance(1),/FMU step failed/);

const openingMobile=openWorld('sailing',.45,0,2);
assert.equal(worker.requests[0].stepTicks,2);
await worker.reply();
const mobile=await openingMobile;
assert.equal(mobile.advance(1),0);
assert.equal(mobile.advance(5),4);
assert.equal(mobile.advance(10),8);
assert.deepEqual(worker.requests.map(request=>request.steps),[4,6]);
await worker.reply();
assert.deepEqual(worker.requests.map(request=>request.steps),[6,2]);
await worker.reply();
await worker.reply();
assert(Math.abs(mobile.time-.12)<1e-9);

// A flight world waits for the island's solids (a promise, as the game passes it) before it asks the worker to open.
const openingStandby=openWorld('flight',.45,0,1,{islandSolids:Promise.resolve({})});
await nextTurn();
assert.deepEqual(worker.requests[0].islandSolids,{},'A flight world must send the island solids when it opens');
const seaStateIndex=worker.requests[0].inputs.indexOf('seaState');
await worker.reply();
const standby=await openingStandby;
assert.equal(standby.time,0);
assert.equal(worker.requests.length,0,'A standby must stay at its initial communication point');
const handoff=standby.seedFlight({position:[2,3,4],quaternion:[1,0,0,0],velocity:[5,6,7],angularVelocity:[0,0,.1]},
  {seaState:.2,windSpeed:10,windBearing:0,epoch:100});
assert.equal(worker.requests[0].type,'seedFlight');
assert.deepEqual(worker.requests[0].initial.slice(-3),[['station[1]',2],['station[2]',3],['stationUp',4]]);
assert.deepEqual(worker.requests[0].initial.slice(0,2),[['seaState',.2],['windSpeed',10]]);
await worker.reply();
await handoff;
assert.equal(standby.time,0);
assert.equal(standby.advance(1),1);
assert.equal(worker.requests[0].values[seaStateIndex],.2);
await worker.reply();
assert.equal(standby.time,.01);
// A fast worker waits for the slowest committed peer, possibly at a different
// local origin. It may queue its next batch in the same turn as that reply.
const pacing=simulationProgress(.12);
pacing.add('world',80,80);
pacing.add('duck',0,80);
pacing.add('wildlife',12,80);
let wakes=0;
const resume=()=>wakes++;
assert(pacing.canStep('duck',.12));
assert.equal(pacing.canStep('duck',.14,resume),false);
assert.equal(pacing.canStep('duck',.16),false);
pacing.update('world',80.02,80.02);
await Promise.resolve();
assert.equal(wakes,0);
pacing.update('wildlife',12.02,80.02);
pacing.update('world',80.04,80.04);
await Promise.resolve();
assert.equal(wakes,1);
assert(pacing.canStep('duck',.14));
assert.equal(pacing.canStep('duck',.16,resume),false);
pacing.remove('wildlife');
pacing.remove('duck');
pacing.add('duck',0,80.04);
await Promise.resolve();
assert.equal(wakes,1,'A retired worker cannot wake its replacement');
console.log('Worker scheduling, control snapshots, pause, visibility, faults and flight handoff passed.');
