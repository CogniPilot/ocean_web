import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadInstance} from '../viewer/fmi3/instance.mjs';
import {hobieRace,nextFleetStart} from '../viewer/npc-hobie-race.mjs';
import {startGate,windBearing} from '../viewer/sailing-start.mjs';
import {drawRacerFrame,racerFrameSize} from '../viewer/npc-sailing-frame.mjs';

assert.equal(nextFleetStart(579.97,20),600);
assert.equal(nextFleetStart(600.01,299.99),900);
const read=async url=>new Response(await readFile(url));
for(let lane=0;lane<5;lane++){
  const committee=await loadInstance('Regatta',{...startGate,windBearing,utc:595},read);
  const boat=hobieRace(committee,lane,600,11);
  const stages=[];
  // Send the NPC's actual trajectory through the same Modelica gate scorer
  // used for a player and compare lap times at its 20 Hz scoring resolution.
  for(let i=0;i<5880;i++){
    const utc=595+.05*i,{east,north,status}=boat.sample(utc);
    committee.set('utc',utc);
    committee.set('east',east);committee.set('north',north);
    committee.advance(.05);
    const stage=committee.get('stage');
    if(stage!==stages.at(-1))stages.push(stage);
    if(stage===status.stage&&stage>=2)assert(Math.abs(status.lapTime-committee.get('lapTime'))<.051);
  }
  assert.deepEqual(stages,[0,1,2,3,4,5]);
  const result={...boat.sample(885).status};
  assert.equal(result.heatStart,600);
  assert(result.startDelay>0&&result.startDelay<1.1&&result.lapTime>220&&result.lapTime<270);
  assert.equal(boat.sample(899.9).status.stage,0);
  assert.equal(boat.sample(900).status.stage,1);
  assert.equal(boat.sample(901.1).status.stage,2);
  assert.equal(boat.sample(901.1).status.heatStart,900);
  console.log({lane,startDelay:result.startDelay,lapTime:result.lapTime,scored:committee.get('lapTime')});
}

// The displayed boat can round off its track without changing the scored lap.
const committee=await loadInstance('Regatta',{...startGate,windBearing},read);
const route=hobieRace(committee,0,600,11);
let previous,velocity,peakChange=0;
for(let i=0;i<14000;i++){
  const utc=590+i*.02;
  const official={...route.sample(utc).status};
  const {east,north,status}=route.sample(utc,utc);
  assert.deepEqual(status,official);
  if(previous){
    const next=[(east-previous[0])/.02,(north-previous[1])/.02];
    if(velocity)peakChange=Math.max(peakChange,Math.hypot(next[0]-velocity[0],next[1]-velocity[1]));
    velocity=next;
  }
  previous=[east,north];
}
assert(peakChange<.4,'Rounded NPC tacks must avoid abrupt velocity changes');
console.log({peakSpeedChangePer20ms:peakChange});

const prior=new Float64Array(racerFrameSize),sample=prior.slice();
prior[16]=Math.PI-.04;
sample[5]=4;sample[6]=-.5;sample[7]=.20;
sample[14]=10;sample[15]=2;sample[16]=-Math.PI+.06;sample[17]=.22;
const visual={update(){}};
const halfway=drawRacerFrame(visual,prior,sample,.5,0);
assert(Math.abs(halfway[2]-(Math.PI+.01))<1e-12,'Headings interpolate across the shortest arc');
const delayed=drawRacerFrame(visual,prior,sample,1,0,undefined,undefined,.18);
assert.deepEqual(Array.from(delayed.slice(0,2)),[10.72,1.91]);
assert.equal(delayed[3],.22);
assert.equal(sample[14],10,'Presentation never changes the committed physics snapshot');

// A port-tack NPC touched by a starboard-tack Hobie owes the Two-Turns Penalty (RRS 10, 44.1) on either course build,
// and turns one way until it is done (44.2).
async function portStarboard(name,turns){
  const kn=1852/3600,port=Math.PI/2-.8,starboard=Math.PI/2+.8,speed=2;
  const npc=await loadInstance(name,{initialEast:0,initialNorth:0,initialHeading:port,initialSpeed:speed,
    windEast:0,windNorth:-12*kn,traffic:new Float64Array(90),utc:0,raceStart:600},read);
  let owed,last=npc.get('heading');
  const turned=[0,0];
  for(let i=0;i<turns;i++){
    if(i===20){
      const peer=new Float64Array(90),east=npc.get('east'),north=npc.get('north');
      peer.set([1,east+2.5*Math.cos(port)+.3,north+2.5*Math.sin(port),starboard,speed*Math.cos(starboard),speed*Math.sin(starboard),0,.2,1]);
      npc.set('traffic',peer);
    }
    if(i===30)npc.set('traffic',new Float64Array(90));
    npc.advance(.05);
    const status=npc.get('raceStatus'),heading=npc.get('heading'),step=Math.atan2(Math.sin(heading-last),Math.cos(heading-last));
    last=heading;
    if(i===40)owed=status[4];
    if(status[4]>0&&status[5]>0)turned[step>0?0:1]+=Math.abs(step);
  }
  npc.close();
  assert.equal(owed,2,name+' owes two turns after fouling a starboard boat on port tack');
  return turned.map(angle=>Math.round(angle*180/Math.PI));
}
await portStarboard('HobieFleetPilotRace',41);
const [left,right]=await portStarboard('HobieFleetPilot',1600);
assert(Math.max(left,right)>360&&Math.min(left,right)<20,
  'While it owes turns the NPC turns one way only, not '+left+'° left and '+right+'° right');
console.log({penaltyTurnsOwed:2,turnedWhileOwing:{left,right}});
