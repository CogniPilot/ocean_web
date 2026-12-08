import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadInstance} from '../viewer/fmi3/instance.mjs';
import {rdd2Patrol,dispatchTaxis,taxiGripOffset} from '../viewer/rdd2-patrol.mjs';
const rope=await loadInstance('Rdd2TaxiRope',{},async url=>new Response(await readFile(url)));
const home=[36,34,3.9],duck={id:'player/0',beak:[36,36.9,4.1],beakHeight:.2,grab:false,pickupYaw:Math.PI/2,pickupReady:true};
function fly(action){
  let mission=rdd2Patrol(home,undefined,0,undefined,rope),prior,offered,picked,dropped,peakSpeed=0,peakRope=0;
  // The duck calls the air taxi, except on a patrol with no passenger and for a duck that never calls: the RDD2 then
  // observes it from above but must not come for it or lower its rope.
  const calls=['ride','open beak','walk away'].includes(action);
  const d={...duck,unavailable:action==='patrol',call:calls};
  for(let i=0;i<7000;i++){
    const time=i*.04,deck=[-39+.2*Math.sin(time*.1),-5,1];
    const f=mission(time,{deck,ducks:[d],actors:[d.beak],wind:[2,0,0],dispatch:d.call&&!d.unavailable?d.id:undefined});
    assert(f.nodes.every(Number.isFinite));peakSpeed=Math.max(peakSpeed,f.motor);peakRope=Math.max(peakRope,f.rope);
    if(f.phase===3){
      offered??=time;
      if(time-offered>27&&f.handleReady){
        if(action==='walk away'){d.beak=[50,44,4.1];d.unavailable=true;d.call=false;}
        else{
          assert(Math.abs(f.pickup[2]-3.924)<1e-9);
          assert(Math.abs(f.handleAxis[0]+1)<1e-9);
          d.beak=[...f.tip];d.grab=true;d.pickupReady=false;
        }
      }
    }
    if(f.phase===4||f.phase===5){
      // Once aboard, the call is answered (microduck-play clears it at pickup).
      if(!picked){mission=rdd2Patrol(home,undefined,time,f,rope);picked=time;d.call=false;}
      d.force=[0,0,7.23];d.beak=[...f.tip];d.supported=f.tip[2]<deck[2]+.25;
      if(action==='open beak'&&time-picked>3)d.release=true;
    }
    if(prior?.phase===5&&f.phase===6)dropped=Math.hypot(d.beak[0]-deck[0],d.beak[1]-deck[1]);
    if(f.phase===8){
      assert(peakSpeed>750);assert.deepEqual([f.east,f.north],home.slice(0,2));
      assert.equal(!!picked,['ride','open beak'].includes(action));
      if(!calls)assert(offered===undefined&&peakRope===0,'the RDD2 offered its rope to a MicroDuck that did not call ('+action+')');
      if(picked)assert(picked-offered>=27);
      if(action==='ride')assert(dropped<.4,String(dropped));
      const parked=mission(time+.5,{deck,ducks:[],actors:[]});assert(parked.motor<f.motor);
      return;
    }
    prior=f;
  }
  assert.fail('Unfinished flight '+action+' phase '+prior.phase);
}
for(const action of ['ride','open beak','walk away','patrol','uncalled'])fly(action);
assert.equal(taxiGripOffset([0,0,0],[0,1,0],[0,.05,.01]),.05);
assert.equal(taxiGripOffset([0,0,0],[0,1,0],[.03,.05,0]),undefined);
assert.equal(taxiGripOffset([0,0,0],[0,1,0],[0,.11,0]),undefined);
const available=[{id:'far',east:32,north:40,height:9},{id:'near',east:36,north:36,height:4}];
assert.deepEqual([...dispatchTaxis(available,[{...duck,call:true}])],[['near',duck.id]]);
assert.equal(dispatchTaxis(available,[{...duck,beak:[250,300,5],call:true}]).size,0);
console.log('Passed wind-driven rope, delayed pickup, dispatch, open-beak release, deck delivery, rotor shutdown, patrol return, and no rope for a MicroDuck that did not call.');
