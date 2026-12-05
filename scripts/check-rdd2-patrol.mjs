import assert from 'node:assert/strict';
import {rdd2Patrol} from '../viewer/rdd2-patrol.mjs';
const home=[36,34,3.9];
function fly(grab,blocked=false){
  let mission=rdd2Patrol(home,undefined,0),last,latched=false;
  const phases=new Set();
  const duck={id:'pilot/0',beak:[36,36.9,3.2],beakHeight:.25,grab,unavailable:blocked};
  for(let tick=0;tick<6200;tick++){
    const time=tick*.05,deck=[-39+.5*Math.sin(time*.1),-5,.79+.035*Math.sin(time)];
    const f=mission(time,{deck,ducks:[duck],actors:[duck.beak]});
    phases.add(f.phase);
    if(last&&last.phase!==4&&f.phase===4){
      assert(Math.hypot(f.east-duck.beak[0],f.north-duck.beak[1],f.height-f.rope-duck.beak[2])<.09);
      // A new host resumes the rope and passenger from the published state.
      mission=rdd2Patrol(home,undefined,time,f);latched=true;
    }
    if(f.phase===4||f.phase===5)duck.beak=[f.east,f.north,f.height-f.rope];
    if(last?.phase===5&&f.phase===6)
      assert(Math.hypot(last.east-deck[0],last.north-deck[1],last.height-last.rope-.25-deck[2])<.08);
    if(last)assert(Math.hypot(f.east-last.east,f.north-last.north,f.height-last.height)<.2);
    if(f.phase===8){assert.deepEqual([f.east,f.north],home.slice(0,2));break;}
    last=f;
  }
  assert(phases.has(8));assert.equal(latched,grab&&!blocked);
  return [...phases];
}
assert.deepEqual(fly(true),[0,1,2,3,4,5,6,7,8]);
assert.deepEqual(fly(false),[0,1,2,3,6,7,8]);
assert.deepEqual(fly(true,true),[0,1,2,6,7,8]);
console.log('RDD2 patrol, rope pickup, transfer, moving-deck delivery and island landing passed');
