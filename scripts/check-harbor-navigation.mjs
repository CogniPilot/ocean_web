import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadInstance} from '../viewer/fmi3/instance.mjs';

const read=async url=>new Response(await readFile(url));
const island=[36,40];
const distance=([x,y],[east,north])=>Math.hypot(x-east,y-north);
const trafficRow=(east,north,heading,ve,vn,kind)=>[1,east,north,heading,ve,vn,0,0,kind];

for(const [name,position,goal,heading,obstacle,clearance] of [
  ['eastbound island',[0,40],[93,40],0,undefined,22],
  ['westbound island',[76,40],[-20,40],Math.PI,undefined,22],
  ['race mark',[0,-70],[100,-70],0,trafficRow(35,-70,0,0,0,4),4.5],
  ['committee launch',[0,-70],[100,-70],0,trafficRow(35,-70,0,0,0,3),7.6],
  ['crossing sailboat',[0,-70],[100,-70],0,trafficRow(35,-91,Math.PI/2,0,2.7,1),6],
  ['crossing motorboat',[0,-70],[100,-70],0,trafficRow(35,-91,Math.PI/2,0,2.7,2),9],
]){
  const boat=await loadInstance('Hobie16',{launchEast:position[0],launchNorth:position[1],launchHeading:heading,launchSpeed:4.5,
    raceGoal:[1,...goal],windEast:0,windNorth:-10,currentEast:0,currentNorth:0,manualHelm:0},read);
  const mark=obstacle?.[8]===4,rows=new Float64Array(mark?72:36);
  let closest=Infinity,reached=false;
  try{
    for(let tick=0;tick<1000;tick++){
      const t=tick*.05;
      if(obstacle){
        rows.set(obstacle);
        rows[1]+=t*rows[4];rows[2]+=t*rows[5];
        boat.set(mark?'navigationMarks':'traffic',rows);
      }
      boat.advance(.05);
      const hull=boat.getMany(['east','north']);
      closest=Math.min(closest,distance(hull,obstacle?rows.subarray(1,3):island));
      if(distance(hull,goal)<8){reached=true;break;}
    }
  }finally{boat.close();}
  assert(reached,name+' did not reach the far side of its route');
  assert(closest>=clearance,name+' minimum separation was '+closest.toFixed(2)+' m');
  console.log(name+' · '+closest.toFixed(2)+' m minimum separation');
}

// The player RL policy supplies rudder rather than a race bearing. Inject a
// heading controller that keeps asking to sail straight through the island.
const learned=await loadInstance('Hobie16',{launchEast:0,launchNorth:40,launchHeading:0,launchSpeed:4.5,
  windEast:0,windNorth:-10,currentEast:0,currentNorth:0,manualHelm:1,learnedSailing:1,trimInput:0},read);
let learnedEast=0;
try{
  for(let i=0;i<360&&learnedEast<74;i++){
    const [heading,rate]=learned.getMany(['heading','yawRate']);
    const error=Math.atan2(-Math.sin(heading),Math.cos(heading));
    learned.set('rudderInput',Math.max(-1,Math.min(1,(1.35*error-.45*rate)/.54)));
    learned.advance(.05);
    learnedEast=learned.get('east');
    assert(Math.hypot(...learned.get('shoreWrench'))<1e-6,'The learned helm hit the shoreline');
  }
  assert(learnedEast>=74,'The learned helm did not sail past the island');
}finally{learned.close();}

// Every NPC controller supplies either a VMG bearing or a heading override.
// An override aimed directly at the island must not bypass the shared guard.
for(const model of ['HobieFleetPilot','HobieFleetPilotRace'])for(const predictiveHelm of [0,1]){
  const boat=await loadInstance(model,{initialEast:0,initialNorth:40,initialHeading:0,initialSpeed:4.5,
    gateEast:53,gateNorth:27,prevailing:0,raceStart:100,windEast:0,windNorth:-10,
    predictiveHelm,predictedHeading:0,seaHeight:.25},read);
  let closest=Infinity,east=0;
  try{
    for(let i=0;i<600&&east<74;i++){
      boat.set('utc',i*.05);
      boat.advance(.05);
      const hull=boat.getMany(['east','north']);
      east=hull[0];
      closest=Math.min(closest,distance(hull,island));
    }
  }finally{boat.close();}
  assert(east>=74&&closest>=22,model+' missed the island detour with steering override '+predictiveHelm);
}

async function crossing(powersOwnBoat,peerKind,upwind,peerNorth=-16){
  const patrol=await loadInstance('PatrolNavigation',{initialSpeed:4.5,cruiseSpeed:4.5,target:[100,0],
    powered:Number(powersOwnBoat),upwind},read);
  const traffic=new Float64Array(14*9);
  let closest=Infinity,startsTurning=Infinity;
  try{
    for(let tick=0;tick<150;tick++){
      const time=tick*.1,peer=[36,peerNorth+2*time];
      traffic.set(trafficRow(...peer,Math.PI/2,0,2,peerKind));
      patrol.set('traffic',traffic);
      patrol.advance(.1);
      const [x,y,heading]=patrol.getMany(['east','north','heading']);
      closest=Math.min(closest,distance([x,y],peer));
      if(Math.abs(heading)>.075)startsTurning=Math.min(startsTurning,time);
    }
  }finally{patrol.close();}
  return {closest,startsTurning};
}
const powered=await crossing(true,1,Math.PI/4);
const port=await crossing(false,1,Math.PI/4);
const starboard=await crossing(false,1,-Math.PI/4);
const defensive=await crossing(false,2,Math.PI/4,-18);
assert(powered.closest>=6&&powered.startsTurning<1,'Motorboat failed to give way early to sail');
assert(port.closest>=6&&starboard.closest>=6&&port.startsTurning<starboard.startsTurning,
  'Port tack must give way before a stand-on starboard boat acts to avoid contact');
assert(defensive.closest>=9&&defensive.startsTurning>1&&defensive.startsTurning<4,
  'Sailboat must turn away when a motorboat fails to give way');
console.log({powered,port,starboard,defensive});
