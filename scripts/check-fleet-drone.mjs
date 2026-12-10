import * as T from '../viewer/vendor/three.module.mjs';
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {readFile} from 'node:fs/promises';
import {fleet} from '../viewer/fleet.mjs';
import {packStateFrame,readStateFrame,stateAction} from '../viewer/fleet-state.mjs';
import {loadVehicleShell} from '../viewer/vehicle-assets.mjs';

globalThis.BroadcastChannel=undefined;
const noop=()=>{};
globalThis.document={createElement:()=>({getContext:()=>({fillRect:noop,fillText:noop})})};
const pending=[];
const networks=new Map();
function transport(selfId){
  const actions=new Map();
  const network={
    actions,
    makeAction(name){
      const action={async send(data,{target}={}){
        pending.push({from:selfId,target,name,data:structuredClone(data)});
      }};
      actions.set(name,action);
      return action;
    },
    getPeers:()=>Object.fromEntries([...networks.keys()].filter(id=>id!==selfId).map(id=>[id,{close:noop}])),
    reannounce:noop,leave:noop
  };
  networks.set(selfId,network);
  return {selfId,joinRoom:()=>network};
}
const sent=[];
async function deliver(){
  for(let i=0;pending.length;i++){
    assert(i<300,'Room handshakes must settle');
    const row=pending.shift();
    sent.push(row);
    for(const [id,network] of networks){
      if(id!==row.from&&(!row.target||id===row.target)){
        network.actions.get(row.name)?.onMessage?.(row.data,{peerId:row.from});
      }
    }
  }
  await Promise.resolve();
  await Promise.resolve();
}
const pilot=fleet(T,new T.Scene(),'drone-test');
const remoteScene=new T.Scene();
const observer=fleet(T,remoteScene,'drone-test');
const senderTransport=transport('pilot'),receiverTransport=transport('observer');
transport('second-observer');
// Room authority is elected by join time, with peer ID breaking ties.
// Give the pilot the earlier join even on hosts that run both in one millisecond.
let joinTime=Date.now();
const roomClock=mock.method(Date,'now',()=>joinTime++);
try{
  pilot.join(senderTransport);observer.join(receiverTransport);
}finally{
  roomClock.mock.restore();
}
try{
  networks.get('pilot').onPeerJoin('observer');
  networks.get('pilot').onPeerJoin('second-observer');
  networks.get('observer').onPeerJoin('pilot');
  await deliver();

  pilot.setRaceLeg([100,1,2,30,0]);
  const airframe=new T.Group();airframe.position.set(1,2,7);
  for(let i=0;i<4;i++){
    const rotor=new T.Group();rotor.name='RDD2 rotor '+i;airframe.add(rotor);
  }
  const aircraft={rotorAngles:[0,0,0,0],rotorSpeeds:[740,750,760,770]};
  const start=performance.now();
  const fly=(now,poseTime)=>pilot.frame(now,null,false,null,null,airframe,'drone',false,aircraft,
    undefined,undefined,undefined,undefined,undefined,poseTime);
  const poseMessages=()=>sent.filter(row=>row.from==='pilot'&&row.name===stateAction).length;
  fly(start,1);
  await deliver();
  const combined=sent.filter(row=>row.from==='pilot'&&row.name===stateAction);
  function unpack(bytes){
    const records=readStateFrame(bytes,'pilot',(_id,record)=>({generation:record.generation,
      schema:{revision:1,maxBytes:1000,read:payload=>payload}}));
    assert.equal(records?.length,1);
    return records[0];
  }
  assert.deepEqual(combined.map(({target})=>target),['observer','second-observer']);
  assert.deepEqual(combined[0].data,combined[1].data,'Observers receive the same state format');
  assert.equal(observer.players().find(player=>player.id==='pilot').raceLeg.leg,2,
    'The first model state preserves a separately received race report');
  const initial=unpack(combined[0].data);
  assert.equal(initial.model,'drone');
  assert.equal(initial.fields.length,52,'Drone pose and rotor speeds share a single record');

  const draw=now=>observer.frame(now,null,false,null,null,airframe,'sub');
  draw(start+30);draw(start+63);
  const ghost=remoteScene.children.find(object=>object.getObjectByName('RDD2 rotor 0'));
  assert(ghost?.visible);
  assert(ghost.getObjectByName('RDD2 rotor 0').rotation.z>0);
  assert.deepEqual(Array.from(observer.drones[0].rotorSpeeds),aircraft.rotorSpeeds);
  assert.deepEqual(Array.from(observer.rotorWakes([1,2,6],start+63).slice(8,12)),aircraft.rotorSpeeds);
  assert.equal(observer.droneContacts([1,2,7],start+63)[0],0,'Ignore coincident spawns');
  assert.equal(observer.droneContacts([1,2,6],start+63)[0],1,'A distinct nearby player arms drone contacts');
  assert.deepEqual(Array.from(observer.droneContacts([1.21,2,7],start+63).slice(0,8)),[1,1,2,7,1,0,0,0]);
  const announced=poseMessages();
  for(const elapsed of [150,500,1500,3000])fly(start+elapsed,1);
  await deliver();
  assert.equal(poseMessages(),announced,'A stalled solver cannot renew a pose timestamp');
  draw(start+3600);
  assert(ghost.visible,'A delayed snapshot must not hide a connected peer');
  assert.equal(observer.drones.length,0);
  assert.equal(observer.rotorWakes([1,2,6],start+3600)[0],0,'A frozen visual must not emit stale downwash');

  assert.equal(observer.droneContacts([1,2,7],start+3600)[0],0,'Stale poses must not produce contact');
  fly(start+3700,1.01);
  await deliver();
  assert.equal(poseMessages(),announced+2,'Publishing resumes as soon as the solver completes a new step');

  const receiver=networks.get('observer');
  function inject(model,generation,sequence,sampledAt,values){
    const packet=packStateFrame([{entity:'player',model,revision:1,generation,sequence,sampledAt,payload:new Uint8Array(values.buffer)}]);
    receiver.actions.get(stateAction).onMessage(packet,{peerId:'pilot'});
  }
  receiver.onPeerLeave('pilot');
  draw(performance.now()+100);
  assert(ghost.visible,'Keep the last pose during reconnect grace');
  assert.equal(observer.rotorWakes([1,2,6],performance.now())[0],0);
  receiver.onPeerJoin('pilot');
  await deliver();
  const fresh=new Float32Array([2,.001,4,2,7,0,0,0,1,0,0,0,0]);
  inject('drone',1,1,1,fresh);
  draw(performance.now()+130);
  assert.equal(ghost.position.x,4,'Accept a new sender clock after reconnect');
  assert.equal(observer.droneContacts([4,2,6],performance.now()+130)[0],1,'A stopped drone remains collidable');
  const stopped=ghost.getObjectByName('RDD2 rotor 0').rotation.z;
  draw(performance.now()+160);
  assert.equal(ghost.getObjectByName('RDD2 rotor 0').rotation.z,stopped,'Zero RPM must stop the visual props');
  receiver.onPeerLeave('pilot');
  draw(performance.now()+5200);
  assert(!remoteScene.children.includes(ghost),'Remove a peer after a sustained disconnect');
  // The same remote-pose path clones both Piccard lamp mounts. Clone targets
  // must follow the receiving player's pose independently of the source model.
  receiver.onPeerJoin('pilot');
  await deliver();
  const vehicle=new T.Group();
  const lampNames=['Survey lamp','Starboard survey lamp'];
  for(const [i,name] of lampNames.entries()){
    const light=new T.SpotLight();light.name=name;light.position.set(.24,i?.109:-.109,.071);
    const lens=new T.Object3D();lens.name=name+' lens';
    light.target.name=name+' target';light.target.position.copy(light.position);light.target.position.x+=1;
    vehicle.add(light,lens,light.target);
  }
  const subPose=new Float32Array([1,.002,4,2,-7,0,0,0,1,0,0,0,0,0,0]);
  inject('sub',2,0,2,subPose);
  const showSub=()=>observer.frame(performance.now(),null,false,null,vehicle,airframe,'drone');
  showSub();
  assert.equal(observer.lamps.length,2);
  const proxy=observer.submarines[0];
  for(const light of observer.lamps){
    assert.equal(light.parent,proxy);
    assert.equal(light.target,proxy.getObjectByName(light.name+' target'));
    assert.notEqual(light.target,vehicle.getObjectByName(light.name+' target'));
  }
  const rpm=[1234,-2000,0,5200,-123,586];
  const sendRPM=time=>pilot.frame(time,null,false,null,vehicle,null,'sub',true,
    null,null,null,0,0,rpm,2);
  sendRPM(start+6000);await deliver();showSub();
  assert.deepEqual(proxy.userData.thrusterRPM,rpm);
  const drive=unpack(sent.findLast(row=>row.from==='pilot'&&row.name===stateAction).data);
  assert.equal(drive.model,'sub');
  assert.equal(drive.fields.length,60);
  observer.frame(performance.now()+950,null,false,null,vehicle,airframe,'drone');
  assert.deepEqual(proxy.userData.thrusterRPM,rpm,'A delayed packet must not interrupt a running motor');
  observer.frame(performance.now()+2150,null,false,null,vehicle,airframe,'drone');
  assert.equal(proxy.userData.thrusterRPM,undefined);
  receiver.onPeerLeave('pilot');receiver.onPeerJoin('pilot');
  const rebootPose=new Float32Array(subPose);rebootPose.set(rpm,9);
  inject('sub',1,1,1,rebootPose);
  showSub();
  assert.equal(proxy.userData.thrusterRPM,undefined,'Do not decode state before the reconnect handshake');
  await deliver();
  inject('sub',1,1,1,rebootPose);
  showSub();assert.deepEqual(proxy.userData.thrusterRPM,rpm);
  for(const on of [false,true]){
    receiver.actions.get('sub-lamp').onMessage(on,{peerId:'pilot'});
    showSub();assert.equal(observer.lamps.length,on?2:0);
    for(const name of lampNames){
      assert.equal(proxy.getObjectByName(name).visible,on);
      assert.equal(proxy.getObjectByName(name+' lens').visible,on);
    }
  }
  // Equal join timestamps break ties by peer ID, including on fast runners.
  const clockHost=pilot.npc.host?pilot:observer;
  assert(clockHost.npc.host);
  clockHost.seaTime(2,start+8500,true);
  clockHost.seaTime(2,start+8800,true);
  clockHost.seaTime(2,start+9100,false);
  for(let i=0;pending.length&&i<10;i++)await deliver();
  const hostAnnouncements=sent.filter(row=>row.from===(clockHost===pilot?'pilot':'observer'));
  const pauses=hostAnnouncements.filter(row=>row.name==='sea-clock-pause');
  assert(pauses.some(row=>row.data===true) && pauses.some(row=>row.data===false));
  const clockPackets=hostAnnouncements.filter(row=>row.name==='sea-clock');
  assert(clockPackets.length && clockPackets.every(row=>row.data.length===2),'Keep the existing clock wire shape');

  // Use the real artwork and proxy factory without needing a browser server.
  globalThis.THREE=T;
  globalThis.self=globalThis;
  globalThis.ProgressEvent??=class {constructor(type,fields){Object.assign(this,{type},fields);}};
  const browserFetch=globalThis.fetch;
  globalThis.fetch=async (request,options)=>{
    const url=new URL(request instanceof Request?request.url:request);
    if(url.protocol!=='file:')return browserFetch(request,options);
    const bytes=await readFile(url);
    return new Response(bytes,{headers:{'Content-Length':String(bytes.length)}});
  };
  await loadVehicleShell('boston-whaler-190');
  const whaler=new T.Group();
  whaler.position.set(-18,20,.22);
  whaler.rotation.z=.7;
  const engine={rpm:3350,speed:14,thrust:1000,steering:.15,throttle:.63,
    anchorLowered:true,bilgeOn:false,starterRemaining:0,engineRunning:true,propellerWetFraction:.82};
  pilot.frame(start+9550,null,false,null,null,null,'whaler',false,null,null,null,0,0,null,4,whaler,engine);
  for(let i=0;pending.length&&i<10;i++)await deliver();
  const whalerRecord=unpack(sent.findLast(row=>row.from==='pilot'&&row.name===stateAction).data);
  assert.equal(whalerRecord.model,'whaler');
  assert.equal(whalerRecord.fields.byteLength,68);
  const before=performance.now();
  draw(before);await Promise.resolve();draw(before+20);draw(before+60);
  assert.equal(observer.players().find(player=>player.id==='pilot')?.model,'whaler');
  assert.equal(observer.engineBoats.length,1);
  assert.equal(observer.cruisers.length,0,'A Whaler does not advertise cruiser lights, deck or lift');
  const remoteWhaler=observer.engineBoats[0];
  assert.equal(remoteWhaler.shaftRPM,engine.rpm);
  assert.equal(remoteWhaler.engineRunning,true);
  assert(Math.abs(remoteWhaler.group.rotation.z-.7)<1e-6);
  assert(Math.abs(remoteWhaler.propellerWetFraction-.82)<1e-6);
  const outboard=remoteWhaler.group.getObjectByName('Outboard');
  assert(Math.abs(outboard.rotation.z+.15)<1e-6);
  assert.notEqual(remoteWhaler.group.getObjectByName('Propeller').rotation.x,0);
  assert.equal(remoteWhaler.group.getObjectByName('AnchorSwitch').rotation.y,.22);
  assert.equal(observer.liftCarrier('pilot',before+60),undefined);
  assert.equal(observer.nearbyDecks(-18,20,before+60)[0],0);
  assert.equal(observer.contacts(-20,20,0)[0],0);
  assert.equal(observer.vessels(before+60).find(vessel=>vessel.id==='pilot').hull,0);

  const measuredEngine={...engine,rpm:3600};
  pilot.publishPose(start+9750,{kind:'whaler',poseTime:4.2,engineBoat:whaler,engineBoatState:measuredEngine});
  for(let i=0;pending.length&&i<10;i++)await deliver();
  const measuredRecord=unpack(sent.findLast(row=>row.from==='pilot'&&row.name===stateAction).data);
  assert.equal(measuredRecord.model,'whaler');
  assert(measuredRecord.sampledAt>whalerRecord.sampledAt,'The direct sender publishes a new Whaler sample');
  draw(before+410);
  assert.equal(observer.engineBoats[0].shaftRPM,measuredEngine.rpm,'The receiving boat renders the directly published engine state');
  console.log('Direct Whaler publishPose reached the receiver with the measured engine state.');

  const invalid=new Float32Array(measuredRecord.fields.slice().buffer);
  invalid[9]=9000;
  inject('whaler',measuredRecord.generation+1,1,measuredRecord.sampledAt+100,invalid);
  draw(before+420);
  assert.equal(observer.engineBoats[0].shaftRPM,measuredEngine.rpm);
  draw(before+850);
  assert.equal(observer.engineBoats.length,0,'Stale Whaler snapshots stop producing engine audio');
  assert(remoteWhaler.group.visible,'Retain the last visible hull while updates are delayed');
  console.log('Whaler poses, engine signals, real artwork, stale audio and malformed generations passed.');
  console.log('Unified vehicle state, prop animation, stale poses and reconnect passed.');
}finally{
  observer.leave();
  pilot.leave();
}
