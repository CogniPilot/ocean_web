import {duckChoirRadio} from './microduck-chorale.mjs';
import {addSpawnedModel} from './model-spawn.mjs';
import {fleetLifts,seatRider} from './stern-lift.mjs';
import {measuredPoseInCarrier} from './piccard-hoist.mjs';
import {showInLowWaterCapture} from './render-layers.mjs';
import {deckTwist,interpolateDeckPose} from './deck-traffic.mjs';
import {cabinCruiser} from './motorboat.mjs';
import {fleetRepositoryModels} from './fleet-repository-models.mjs';
import {npcRoom} from './npc-room.mjs';
import {joinFleetRoom} from './fleet-room.mjs';
// Snapshot transport only. Each boat owns its local Rumoca FMU.
import {PeerTimeline,ReceiveDeadline} from './fleet-timeline.mjs';
import {fleetFinishes} from './lap-board.mjs';
import {playerDisplayName,storedPlayerName} from './fleet-name.mjs';
import {fleetNumbers} from './fleet-numbers.mjs';
import {FleetSeaClock} from './fleet-sea-clock.mjs';
import {loadVehicleShell,vehicleShell} from './vehicle-assets.mjs';
import {sailboatMesh} from './board/boat.mjs';
import {classicBuoyFrameSize,createWhaler,raceBuoyFrameSize,raceCourseFrame,raceCourseFrameSize} from './regatta.mjs';
import {vehicleCatalog,vehicleForRole} from './vehicle-catalog.mjs';
import {fleetNetwork,fleetTurnLoader,suggestFleetRelays} from './fleet-network.mjs';
import {packSailContact,unpackSailContact,sailContactSlots,drawSailContact,sailCollisionRank} from './sail-contact-data.mjs';
import {packSailView,unpackSailView,blendSailView,sailViewPeriod,sailViewFarPeriod,sailViewNear} from './fleet-sail-view.mjs';
import {mpDebug,mpLog} from './fleet-debug.mjs';
import {readRaceLeg} from './race-panel.mjs';
import {readSailPanels} from './board/sail-battens.mjs';
import {loadInstance} from './fmi3/instance.mjs';
const channels=4;
const visiblePeerLimit=9;
const sailFloats=216;
const packetFloats=sailFloats+16; // two presence flags and two xyz/xyzw poses
const dronePoseFloats=13,poseFormat=2,rigFormat=1,sailViewFormat=1,raceLegFormat=1;
const whalerPoseFloats=17,whalerPoseFormat=1,whalerPacketKind=4,whalerWetIndex=packetFloats;
const reconnectGrace=5000,posePeriod=100,anchorPeriod=200;
// A MicroDuck player's pose: a time, the model's world position and rotation, then 15 bodies of 12 numbers each.
const duckPoseLength=8+15*12,duckPoseWithMouthLength=duckPoseLength+1,duckSkatePoseLength=1+4*12,duckPoseTimeout=2000;
// Metres within which a boat sends its mast and sail shape at all. Farther away its last shape stays.
const sailViewRange=400;
// Deployed copies use this wire identifier to discover the same rooms.
const fleetAppId='pelagic-sailing-v1';

// Sailboats keep the full rig snapshot format. A rigid vehicle needs only
// its kind, sender time, position and orientation.
function posePacket(kind,now,object,rotors){
  const packet=new Float32Array(rotors?dronePoseFloats:9);
  packet[0]=kind==='drone'?2:1;
  packet[1]=now/1000;
  object.position.toArray(packet,2);object.quaternion.toArray(packet,5);
  if(rotors)packet.set(rotors,9);
  return packet;
}
function whalerPacket(now,group,state){
  const packet=new Float32Array(whalerPoseFloats);
  packet.set(posePacket('whaler',now,group));
  packet[0]=whalerPacketKind;
  const flags=Number(state.anchorLowered===true)+2*Number(state.bilgeOn===true)+4*Number(state.engineRunning===true);
  packet.set([state.rpm,state.speed,Math.sign(state.thrust),state.steering,state.throttle,flags,
    state.starterRemaining,state.propellerWetFraction??1],9);
  return validWhalerPacket(packet)?packet:undefined;
}
function validWhalerPacket(packet){
  const [kind,stamp,,,,qx,qy,qz,qw,rpm,speed,thrust,steering,throttle,flags,starter,wet]=packet;
  const norm=Math.hypot(qx,qy,qz,qw);
  return kind===whalerPacketKind && stamp>0 && norm>.9 && norm<1.1 &&
    rpm>=0 && rpm<=8000 && speed>=0 && speed<=65 &&
    (thrust===-1 || thrust===0 || thrust===1) && Math.abs(steering)<.56 &&
    Math.abs(throttle)<=1 && Number.isInteger(flags) && flags>=0 && flags<=7 &&
    starter>=0 && starter<=5 && wet>=0 && wet<=1;
}
function validRotorSpeeds(speeds){
  return speeds.length===4&&speeds.every(speed=>Number.isFinite(speed)&&speed>=0&&speed<=1400);
}
function receivedRotorSpeeds(peer,now,limit){
  const exact=peer.rotorSpeedSample;
  if(exact&&now-exact.received<limit)return exact.speeds;
  if(peer.rotorAudio&&peer.rotorTimeline.age(now)<limit)return peer.rotorAudio.rotorSpeeds;
  return null;
}
function spinPeerRotors(peer,now,speeds){
  const dt=Math.min(.12,Math.max(0,(now-(peer.lastRotorDraw??now))*.001));
  peer.lastRotorDraw=now;
  if(!speeds||!peer.rotors)return;
  peer.rotors.forEach((rotor,i)=>{
    // A visible spin at display refresh rates. Sound and airflow use the
    // unscaled physics rotor speed.
    if(rotor)rotor.rotation.z=(rotor.rotation.z+(i%2?-1:1)*Math.min(27,speeds[i])*dt)%(2*Math.PI);
  });
}
function interpolateRigidPose(position,quaternion,target,endRotation,offset,p,d,f){
  const old=p[offset]===1?p:d;
  position.fromArray(old,offset+1).lerp(target.fromArray(d,offset+1),f);
  quaternion.fromArray(old,offset+4).normalize().slerp(endRotation.fromArray(d,offset+4).normalize(),f);
}
function drawGhost(T,scene,peer,kind,template,offset,p,d,f){
  if(!template||d[offset]!==1){if(peer[kind])peer[kind].visible=false;return;}
  if(!peer[kind]){
    const ghost=template.clone(true);
    const lights=[];
    if(kind==='sub')peer.surveyLamps=[];
    ghost.traverse(o=>{
      o.layers.set(1);
      if(kind==='sub'&&o.isMesh)showInLowWaterCapture(o);
      if(kind==='sub'&&o.isSpotLight&&['Survey lamp','Starboard survey lamp'].includes(o.name)){
        o.target=ghost.getObjectByName(o.name+' target');
        peer.surveyLamps.push({light:o,lens:ghost.getObjectByName(o.name+' lens')});
      }else if(o.isLight)lights.push(o);
    });
    if(kind==='drone')peer.rotors=Array.from({length:4},(_,i)=>ghost.getObjectByName('RDD2 rotor '+i));
    lights.forEach(o=>o.removeFromParent());
    addSpawnedModel(scene,ghost);peer[kind]=ghost;
  }
  const ghost=peer[kind];ghost.visible=true;
  interpolateRigidPose(ghost.position,ghost.quaternion,peer.target,peer.rotation,offset,p,d,f);
}
export function fleet(T,scene,roomName,status,weather,crew,laps,onImagingHit,chat,onFinish,onKicked,onDuckFootstep){
  let remoteAirframe,loadingAirframe,remoteSub,loadingSub,retrySubAt=0,retryAirframeAt=0;
  let whalerReady=false,loadingWhaler,retryWhalerAt=0;
  const duckRadio=duckChoirRadio();
  let selfId,room,action,participants=new Set();
  let nextPoseAt=-Infinity,lastPoseSent,poseCount=0,missedPoseSlots=0;
  const poseLateness=[];
  let localAnchor,localPosePosition;
  let kickPending=false,roomClosing;
  let sharedCourse,nextCourseSend=-Infinity;
  function reportKick(){
    if(!kickPending||!onKicked)return;
    kickPending=false;
    onKicked();
  }
  let lastPoseTime,lastPoseKind;
  let lastEngineStatus,lastStarterActive,nextEngineStatusAt=-Infinity;
  let connectionIssue='',unanswered=false,beforeUnanswered='',turnLoads=false;
  // The unanswered message, with a TURN provider set and without one.
  const unansweredText=['Peer found · Connection failed. Retrying…','Peer found · Direct connection failed. Add a TURN provider in Network settings.'];
  let waitingForPrivateHost=false;
  const failedPeers=new Map();
  let resetChannel,resetHandler,pendingReset,lastReset;
  let resetSequence=0;
  function setResetHandler(handler){
    resetHandler=handler;
    if(handler&&pendingReset!==undefined){
      const slot=pendingReset;
      pendingReset=undefined;
      queueMicrotask(()=>resetHandler===handler&&handler(slot));
    }
  }
  function resetFleet(){
    if(!resetChannel||!npc.host)return undefined;
    const sequence=++resetSequence;
    const order=[selfId,...participants].sort();
    const sent=Promise.allSettled(order.map((id,slot)=>id===selfId?undefined:
      resetChannel.send([sequence,slot],{target:id})));
    return {slot:order.indexOf(selfId),sent};
  }
  const npc=npcRoom();
  const repositoryModels=fleetRepositoryModels(T,scene,npc,()=>participants.size>0,id=>participants.has(id));
  let leaderboardHost;
  function clearLeaderboard(){
    if(!lapChannel||!npc.host||!laps)return;
    const epoch=Math.max(Date.now(),(npc.habitat.leaderboardEpoch??0)+1,laps.roomEpoch+1);
    if(npc.setLeaderboardEpoch(epoch))laps.setRoomEpoch(epoch);
  }
  function syncLeaderboard(){
    if(!lapChannel||!laps)return;
    if(leaderboardHost!==npc.host){
      leaderboardHost=npc.host;
      laps.setClearHandler(npc.host?clearLeaderboard:null);
    }
    const epoch=npc.habitat.leaderboardEpoch??0;
    if(npc.host&&laps.roomEpoch>epoch)npc.setLeaderboardEpoch(laps.roomEpoch);
    else if(epoch>laps.roomEpoch)laps.setRoomEpoch(epoch,npc.host?undefined:npc.owner);
  }
  function connectLeaderboard(){
    leaderboardHost=undefined;
    laps?.connect(lapChannel,roomName,id=>participants.has(id),()=>npc.host);
    syncLeaderboard();
  }
  const offlineNumbers=fleetNumbers(String(Math.random()),['you']);
  let numbers=offlineNumbers;
  const fleetNumber=id=>numbers.get(id??(room?selfId:'you'));
  const peerNames=new Map(),playerPositions=new Map(),remoteDucks=new Map();
  if(mpDebug)globalThis.oceanRemoteDucks=remoteDucks;
  let duckPoseChannel,duckPoseWithMouthChannel,duckSkateChannel,duckFootstepChannel,lastDuckPoseSend=-Infinity;
  const outgoingDuckPose=new Float32Array(duckPoseWithMouthLength);
  const outgoingDuckSkates=new Float32Array(duckSkatePoseLength);
  function removeRemoteDuck(id){
    const duck=remoteDucks.get(id);
    remoteDucks.delete(id);
    duck?.skateLoad?.abort();
    duck?.robot?.group.removeFromParent();
    duck?.robot?.dispose();
  }
  let localName=storedPlayerName(),nameChannel,positionChannel,lastPositionSend=-Infinity;
  const playerName=id=>((id===undefined||id===selfId)?localName:peerNames.get(id))||numberedName('Player',fleetNumber(id));
  function setPlayerName(value){
    const name=playerDisplayName(value);
    if(name===undefined||name===localName)return;
    localName=name;
    if(participants.size)nameChannel?.send(name).catch(()=>{});
    report();
  }
  const npcName=id=>numberedName('NPC',fleetNumber(id));
  function numberedName(role,number){return Number.isInteger(number)?role+' #'+number:role;}
  const finishes=fleetFinishes();
  let finishChannel;
  function recordFinish(heat,at,npcNumber){
    if(npcNumber&&room&&!npc.host)return;
    if(!room||npc.host)finishes.propose(heat,at,npcNumber?'npc-'+npcNumber:selfId??'you',
      npcNumber?npcName('npc-'+npcNumber):playerName(),performance.now());
    else finishChannel.send(['crossed',heat,at],{target:npc.owner}).catch(()=>{});
  }
  function tickFinishes(now){
    if(room&&!npc.host)return;
    finishes.settle(now,room&&participants.size?1100:0,(heat,at,name)=>{
      onFinish?.();
      if(room&&participants.size)finishChannel.send(['winner',heat,at,name]).catch(()=>{});
    });
  }
  const lifts=fleetLifts();
  const peers=new Map();
  if(mpDebug)globalThis.oceanFleetPeers=peers;
  const currentPosePeers=new Set(),whalerPosePeers=new Set(),packedRigPeers=new Set(),
    lamps=[],cruisers=[],whalers=[],drones=[],submarines=[],lampStates=new Map();
  let starterChannel,engineChannel,encounterChannel,encounter,lastEncounterSend=-Infinity;
  function sendEncounter(now,snapshot){
    if(!room||!npc.host||!participants.size||now-lastEncounterSend<85)return;
    lastEncounterSend=now;
    encounterChannel.send(snapshot.map(row=>Array.from(row))).catch(()=>{});
  }
  function receiveEncounter(now){
    return encounter&&encounter.owner===npc.owner&&now-encounter.at<2000?encounter.rows:undefined;
  }
  const starters=new Map(),engineStates=new Map();
  // Peers that have announced they read the sail shape. The transport keeps every packet of an action
  // the receiver has not registered, so a shape is sent to no one else.
  // Each is sent the next shape when its own time comes: often when close, seldom when far.
  const sailViewPeers=new Map();
  // Where each player stands in the race. A player sends it once a second to those who announce that they read it.
  const raceLegPeers=new Set(),raceLegs=new Map();
  // A peer's first report proves that it has our announcement (and that it reads reports). Until then the announcement
  // is sent again once a second, at most `raceLegAnnouncements` times (an older client keeps every one it is sent), so
  // one lost message cannot leave two players blind to each other.
  const raceLegHeard=new Set(),raceLegAsked=new Map(),raceLegAnnouncements=8;
  let raceLegChannel,raceLegProtocol,ourRaceLeg=null,lastRaceLegSend=-Infinity,raceLegTargets;
  let sailViewChannel,sailViewTargets,hobiePanels;
  // The Hobie's sail panel layout, read once from the model, so another player's sails are cut like the player's own.
  const hobieSailPanels=()=>hobiePanels??=loadInstance('Hobie16',{windEast:0,windNorth:8}).then(model=>{
    try{return readSailPanels(model);}finally{model.close();}
  });
  let lampChannel,subDriveChannel,sentLamp,rotorChannel,rotorSpeedChannel,imagingChannel,imagingSequence=0,rigContactChannel;
  function rememberRotorSpeeds(peer,time,speeds,received){
    if(time>(peer.rotorSpeedSample?.time??0))peer.rotorSpeedSample={time,received,speeds};
  }
  const imagingSource=new T.Vector3();
  function imagingHit(range,position){
    if(room&&participants.size)imagingChannel.send([++imagingSequence,range,...position.toArray()]).catch(()=>{});
  }

  let trafficChanged=false,boatCount=0;
  let roster=new Map();
  let seaClock,clockChannel,clockPauseChannel,lastClockSend=-Infinity,retainedOffset=0,clockPaused=false,publishedClockPause;
  let shownHost,chatChannel,lapChannel,penaltyChannel,ourPenalty=0,lastPenaltySend=-Infinity;
  const penalties=new Map();
  const controlPolicies=new Map();
  let policyChannel,ourPolicy,lastPolicySend=-Infinity;
  let weatherChannel,weatherRows,weatherChanged=false,lastWeatherSend=-Infinity;
  const weatherValid={
    wind:v=>Number.isFinite(v)&&v>=0&&v<=12.86,
    bearing:v=>Number.isFinite(v)&&Math.abs(v)<=Math.PI*2,
    sea:v=>['0','.45','1.1','1.5'].includes(v),
    sky:v=>['Day','Sunset','Moonlit','Cycle'].includes(v),
    storm:v=>typeof v==='boolean'
  };
  function changeWeather(key,value){
    if(!room||!npc.host||!weatherRows||!weatherValid[key](value)||weatherRows[key][2]===value)return;
    const revision=Math.max(0,weatherRows[key][0])+1;
    weatherRows[key]=[revision,selfId,value];
    weatherChanged=true;
  }
  const gustReports=new Map();
  const anchor=new Float64Array(5);
  let appliedReport,gustChannel,lastGustSend=-Infinity;
  const wakeRows=new Float64Array(4*38),wakeSlots=Array(4).fill(null);
  let wakeChannel,wakeSequence=0,lastWakeStamp=-Infinity;
  const wakeOptOut=new Set();
  let acceptsWakes=true,wakePreference;
  function setWakeReception(enabled){
    if(enabled===acceptsWakes)return;
    acceptsWakes=enabled;
    if(!enabled)for(const entry of wakeSlots)if(entry)clearWake(entry.id);
    if(room && participants.size)wakePreference.send(Number(enabled)).catch(()=>{});
  }
  function clearWake(id){
    const slot=wakeSlots.findIndex(entry=>entry?.id===id);
    if(slot<0)return;
    wakeSlots[slot]=null;wakeRows.fill(0,slot*38,(slot+1)*38);
  }
  function receiveWake(packet,id){
    if(!['boat','motorboat'].includes(peers.get(id)?.kind)||!(packet instanceof Uint8Array)||packet.byteLength!==37*4)return;
    const data=new Float32Array(packet.slice().buffer);
    if(!data.every(Number.isFinite)||data[0]<0)return;
    for(let i=1;i<data.length;i+=3){
      if(Math.abs(data[i])>1e7||Math.abs(data[i+1])>1e7||data[i+2]<0||data[i+2]>5)return;
    }
    let slot=wakeSlots.findIndex(entry=>entry?.id===id);
    if(slot<0){
      slot=wakeSlots.indexOf(null);if(slot<0)return;
      wakeSlots[slot]={id,stamp:-1,seen:0};
      wakeRows[slot*38]=++wakeSequence;
    }
    const entry=wakeSlots[slot];
    if(data[0]<=entry.stamp)return;
    wakeRows.set(data,slot*38+1);entry.stamp=data[0];entry.seen=performance.now();
  }
  function wakeSources(now,source,stamp){
    for(const entry of wakeSlots)if(entry&&now-entry.seen>1000)clearWake(entry.id);
    if(room&&participants.size>wakeOptOut.size&&source&&stamp!==lastWakeStamp){
      const packet=new Float32Array(37);
      packet[0]=now/1000;packet.set(source,1);
      const bytes=new Uint8Array(packet.buffer);
      if(!wakeOptOut.size)wakeChannel.send(bytes).catch(()=>{});
      else for(const id of participants)if(!wakeOptOut.has(id))wakeChannel.send(bytes,{target:id}).catch(()=>{});
      lastWakeStamp=stamp;
    }
    return wakeRows;
  }
  async function sendChat(message){
    const active=chatChannel;
    if(!active)return false;
    if(!participants.size){room?.recover(0);return false;}
    try{
      await active.send(message);
    }catch{return false;}
    return active===chatChannel;
  }
  function report(){
    const ids=room?[selfId,...participants].sort():[];
    numbers=room?fleetNumbers(roomName,ids):offlineNumbers;
    roster=new Map(ids.map(id=>[id,playerName(id)]));
    for(const peer of peers.values())if(peer.cat)peer.mesh?.setSailNumber(fleetNumber(peer.id));
    if(!status)return;
    const partial=failedPeers.size?' · '+failedPeers.size+
      (failedPeers.size===1?' peer connection failed':' peer connections failed'):'';
    const history=room?.historyConflict?' · Separate room histories detected':'';
    status.textContent=room?roomName+' · '+roster.get(selfId)+' · '+roster.size+' online'+(npc.host?' · Host':'')+
      (roster.size===1?' · '+(connectionIssue||(waitingForPrivateHost?'Waiting for host · Check the password if nobody joins':'Waiting for peers')):partial)+history:'Offline';
    for(const id of ['wind','sky','storm','seaState']){
      const el=document.getElementById(id);
      el.disabled=Boolean(room&&!npc.host);
      el.title=el.disabled?'The room host controls the weather':'';
    }
    chat?.connected(room?roomName:null,participants.size,room?connectionIssue:'');
    crew.hidden=!room;
    if(!room)crew.open=false;
    const list=crew.querySelector('ul');
    list.replaceChildren();
    for(const [id,name] of roster){
      const entry=document.createElement('li');
      entry.textContent=name+(id===selfId?' (you)':'')+(id===npc.owner?' · Host':'');
      list.append(entry);
    }
  }
  function discardPeerBoat(peer){
    if(!peer.mesh)return;
    peer.mesh.group.removeFromParent();
    const geometries=new Set(),materials=new Set(),textures=new Set();
    peer.mesh.group.traverse(o=>{if(o.userData.sharedVehicleAsset)return;if(o.geometry)geometries.add(o.geometry);if(o.material)materials.add(o.material);});
    for(const m of materials){if(m.map&&!m.map.userData.sharedSubsea)textures.add(m.map);m.dispose();}
    for(const item of [...textures,...geometries])item.dispose();
  }
  function showPeerBoat(id,peer,mesh){
    const shown=peer.mesh?.group.visible??false;
    discardPeerBoat(peer);
    peer.mesh=mesh;peer.rigFrame=undefined;
    if(peer.cat)mesh.setSailNumber(fleetNumber(id));
    mesh.group.traverse(o=>{o.layers.disable(0);o.layers.enable(1);});
    mesh.group.visible=shown;
    addSpawnedModel(scene,mesh.group);
  }
  // A boat that sends its mast and sail shape is redrawn with sails cut in the model's own panels,
  // which that shape is given in. Until then, and for a client that sends none, it keeps the mesh
  // that is drawn from the pose alone.
  async function cutPeerSails(id,peer){
    if(peer.sailPanels||peer.cuttingSails||!peer.mesh)return;
    peer.cuttingSails=true;
    try{
      const panels=await hobieSailPanels();
      if(peers.get(id)!==peer||!peer.mesh||!peer.cat||!panels)return;
      showPeerBoat(id,peer,sailboatMesh(T,true,undefined,panels));
      peer.sailPanels=true;
      mpLog('peer',String(id).slice(0,6),'is drawn with its own mast and sails');
    }catch(error){
      console.warn('Hobie sail panels',error);
    }finally{peer.cuttingSails=false;}
  }
  async function loadPeerBoat(id,peer){
    peer.loadingHull=true;
    try{
      await loadVehicleShell(peer.vehicle.asset);
      if(peers.get(id)!==peer)return;
      showPeerBoat(id,peer,sailboatMesh(T,peer.cat));
      peer.mesh.group.visible=false;
    }catch(error){
      peer.retryHullAt=performance.now()+10000;
      console.warn('Remote sailboat mesh',error);
    }finally{
      peer.loadingHull=false;
    }
  }
  function drawPeerWhaler(peer,p,d,f,now){
    if(!whalerReady){
      if(!loadingWhaler&&now>=retryWhalerAt){
        loadingWhaler=Promise.resolve(loadVehicleShell(peer.vehicle.asset))
          .then(()=>{whalerReady=true;})
          .catch(error=>{retryWhalerAt=performance.now()+10000;console.warn('Remote Whaler mesh',error);})
          .finally(()=>{loadingWhaler=null;});
      }
      return;
    }
    if(!peer.whaler){
      peer.whaler=createWhaler(T,scene);
      peer.whaler.group.traverse(node=>{node.layers.disable(0);node.layers.enable(1);});
    }
    const boat=peer.whaler;
    interpolateRigidPose(boat.group.position,boat.group.quaternion,peer.target,peer.rotation,216,p,d,f);
    const fresh=peer.leftAt===undefined&&!peer.awaitingPose&&peer.timeline.age(now)<=650;
    const dt=fresh?Math.max(0,Math.min(.12,(now-(peer.whalerFrameAt??now))/1000)):0;
    peer.whalerFrameAt=now;
    const blend=Math.min(1,f),value=index=>p[index]+blend*(d[index]-p[index]);
    const sample=blend===1?d:p;
    const flags=sample[213];
    boat.throttle=value(212);
    boat.engineRunning=Boolean(flags&4);
    boat.starterRemaining=value(214);
    boat.propellerWetFraction=value(whalerWetIndex);
    boat.draw([value(208),value(209),sample[210],value(211)],dt,boat.throttle,Boolean(flags&1),Boolean(flags&2));
    if(fresh)whalers.push(boat);
  }
  function remove(id){
    lifts.leave(id);
    penalties.delete(id);starters.delete(id);engineStates.delete(id);raceLegs.delete(id);raceLegHeard.delete(id);raceLegAsked.delete(id);
    clearWake(id);
    const peer=peers.get(id);
    if(peer){discardPeerBoat(peer);peer.sub?.removeFromParent();peer.drone?.removeFromParent();peer.motorboat?.removeFromParent();
      peer.cruiser?.dispose();
      peer.whaler?.dispose();
      if(peer.vehicle.capabilities.peerHullClass){boatCount--;trafficChanged=true;}
      peers.delete(id);}
  }
  function leave(){duckRadio.bind(null);repositoryModels.connect(null);lifts.bind(null);resetChannel=null;lastReset=pendingReset=undefined;finishes.clear();finishChannel=null;if(seaClock)retainedOffset=seaClock.offset;const old=room;npc.connect(null);laps?.connect(null);chatChannel=null;lapChannel=null;starterChannel=null;engineChannel=null;starters.clear();engineStates.clear();encounterChannel=null;encounter=undefined;lastEncounterSend=-Infinity;penaltyChannel=null;lastPenaltySend=-Infinity;ourPenalty=0;penalties.clear();lampStates.clear();lamps.length=0;sentLamp=undefined;room=null;action=null;lastPoseTime=lastPoseKind=undefined;seaClock=null;clockChannel=clockPauseChannel=null;lastClockSend=-Infinity;lastWakeStamp=-Infinity;wakeChannel=null;wakeOptOut.clear();weatherChannel=null;weatherRows=null;gustChannel=null;gustReports.clear();lastGustSend=-Infinity;if(old){
      const closing=old.leave().catch(error=>console.warn('Room cleanup failed',error));
      roomClosing=closing;
      void closing.then(()=>{if(roomClosing===closing)roomClosing=null;});
    }
    for(const id of remoteDucks.keys())removeRemoteDuck(id);
    duckPoseChannel=duckPoseWithMouthChannel=duckSkateChannel=duckFootstepChannel=null;lastDuckPoseSend=-Infinity;
    for(const id of peers.keys())remove(id);participants.clear();peerNames.clear();playerPositions.clear();nameChannel=positionChannel=null;lastPositionSend=-Infinity;currentPosePeers.clear();whalerPosePeers.clear();packedRigPeers.clear();sailViewPeers.clear();raceLegPeers.clear();raceLegs.clear();raceLegHeard.clear();raceLegAsked.clear();failedPeers.clear();
    nextPoseAt=-Infinity;lastPoseSent=localAnchor=localPosePosition=undefined;
    poseCount=missedPoseSlots=poseLateness.length=0;report();}
  function setControlPolicy(kind,label){
    if(typeof kind!=='string'||typeof label!=='string')return;
    if(ourPolicy?.[0]===kind&&ourPolicy[1]===label)return;
    ourPolicy=[kind,label.slice(0,80)];
    lastPolicySend=-Infinity;
  }
  function join(transport,name=roomName,options={},channel=name){
    if(room)return;
    const {signal,isCurrent,locked}=options;
    const network=options.network??fleetNetwork();
    const relays=network.signaling==='torrent'?network.torrentTrackers:network.discoveryRelays;
    const settings=options.endpoint?{...network,turnProviders:[...network.turnProviders,options.endpoint]}:network;
    const turn=fleetTurnLoader(settings,options.servers,signal);
    const config={appId:fleetAppId,relayConfig:{urls:relays},
      rtcConfig:{iceServers:network.stunServers.map(urls=>({urls}))}};
    const start=()=>{
      if(!room&&!signal?.aborted&&isCurrent?.()!==false)startRoom(transport,name,network,channel,config,turn,locked);
    };
    const afterPreviousRoom=()=>roomClosing?roomClosing.then(start):start();
    // Tracker SDP is forwarded by a fixed announce protocol. Include any
    // explicitly configured relay candidates in its original ICE exchange.
    if(network.signaling==='torrent'&&turn.load){
      return turn.load().then(servers=>{config.turnConfig=servers;return afterPreviousRoom();});
    }
    if(turn.load)config.loadTurnServers=turn.load;
    return afterPreviousRoom();
  }
  function startRoom(transport,name,network,channel,config,turn,locked){
    finishes.clear();
    sharedCourse=undefined;nextCourseSend=-Infinity;
    if(name!==roomName)retainedOffset=0;
    roomName=name;
    selfId=transport.selfId;
    connectionIssue='';unanswered=false;turnLoads=Boolean(turn.load);
    waitingForPrivateHost=Boolean(locked);
    let active;
    active=room=joinFleetRoom(transport,config,channel,{
      onJoinError({error,peerId}){
        if(!active||room!==active||participants.has(peerId)||!String(error).includes('after exchanging SDP'))return;
        const firstFailure=!failedPeers.has(peerId);
        failedPeers.set(peerId,performance.now()+60000);
        connectionIssue=turn.load?'Peer found · Connection failed. Retrying…':
          'Peer found · Direct connection failed. Add a TURN provider in Network settings.';
        report();
        if(firstFailure)active.recover(12000);
      }
    });
    room.onRecover=()=>{
      if(!failedPeers.size)connectionIssue='Rediscovering peers';
      report();
    };
    room.turnStatus=turn.status;
    const courseFrames=room.makeAction('race-course-v1',{latest:true});
    const classicFrameSize=classicBuoyFrameSize+12;
    room.publishCourse=frame=>{
      let data=frame;
      if(!npc.habitat.raceCourse){
        data=new Float32Array(classicFrameSize);
        data.set(frame.subarray(0,classicBuoyFrameSize));
        data.set(frame.subarray(raceBuoyFrameSize),classicBuoyFrameSize);
      }
      return courseFrames.send(new Uint8Array(data.buffer)).catch(()=>{});
    };
    courseFrames.onMessage=(packet,{peerId})=>{
      if(room!==active||npc.host||peerId!==npc.owner||!participants.has(peerId)||
        !(packet instanceof Uint8Array)||![classicFrameSize,raceCourseFrameSize].includes(packet.byteLength/4))return;
      const frame=new Float32Array(packet.slice().buffer);
      if(!frame.every(value=>Number.isFinite(value)&&Math.abs(value)<5000))return;
      if(frame.length===raceCourseFrameSize)sharedCourse=frame;
      else{
        sharedCourse=new Float32Array(raceCourseFrameSize);
        sharedCourse.set(frame.subarray(0,classicBuoyFrameSize));
        sharedCourse.set(frame.subarray(classicBuoyFrameSize),raceBuoyFrameSize);
      }
    };
    const knownRelays=room.makeAction('discovery-list');
    knownRelays.onMessage=(addresses,{peerId})=>{
      if(room===active&&participants.has(peerId))suggestFleetRelays(addresses);
    };
    // A host that established a room with other players shares its history ID.
    // Connected clients keep it through host migration and distinguish a second
    // independently established room when the two partitions meet.
    const histories=room.makeAction('room-history');
    let historyId,lastHistory=-Infinity,membershipChanged=performance.now();
    histories.onMessage=(id,{peerId})=>{
      if(room!==active||!participants.has(peerId)||typeof id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))return;
      if(!historyId&&peerId===npc.owner)historyId=id;
      else if(historyId&&id!==historyId&&!active.historyConflict){
        active.historyConflict=true;
        report();
      }
    };
    room.updateHistory=now=>{
      if(!participants.size||now-lastHistory<3000)return;
      if(!historyId&&npc.host&&now-membershipChanged>2500)historyId=crypto.randomUUID();
      if(!historyId)return;
      lastHistory=now;
      histories.send(historyId).catch(()=>{});
    };
    npc.connect(room.makeAction('harbor-npcs'),selfId,id=>{
      if(room!==active)return;
      if(id===selfId){
        kickPending=true;
        leave();
        reportKick();
      }else{
        active.exclude(id);
        remove(id);
      }
    });
    repositoryModels.connect(room);
    resetChannel=room.makeAction('fleet-reset');
    resetChannel.onMessage=(message,{peerId})=>{
      if(room!==active||npc.owner!==peerId||!participants.has(peerId)||
        !Array.isArray(message)||message.length!==2)return;
      const [sequence,slot]=message;
      if(!Number.isSafeInteger(sequence)||sequence<1||!Number.isInteger(slot)||slot<0||slot>99||
        (lastReset?.peerId===peerId&&sequence<=lastReset.sequence))return;
      lastReset={peerId,sequence};
      if(resetHandler)resetHandler(slot);
      else pendingReset=slot;
    };
    encounterChannel=room.makeAction('shark-scene',{latest:true});
    encounterChannel.onMessage=(rows,{peerId})=>{
      if(room!==active||npc.host||peerId!==npc.owner||!participants.has(peerId))return;
      const sizes=[10,8,6,30,18,48,3,10];
      if(!Array.isArray(rows)||(rows.length!==7&&rows.length!==8)||!rows.every((row,i)=>
        Array.isArray(row)&&row.length===sizes[i]&&row.every(Number.isFinite)))return;
      const previous=encounter?.owner===peerId&&encounter.rows[7]?{at:encounter.at,rows:encounter.rows}:null;
      encounter={owner:peerId,at:performance.now(),rows,previous};
    };
    lifts.bind(room,participants,id=>{
      const capabilities=peers.get(id)?.vehicle.capabilities;
      return capabilities?.sternLift?'motorboat':capabilities?.liftRider?'sub':undefined;
    },selfId);
    engineChannel=room.makeAction('engine-run');
    engineChannel.onMessage=(running,{peerId})=>{
      if(room===active&&participants.has(peerId)&&typeof running==='boolean')engineStates.set(peerId,running);
    };
    starterChannel=room.makeAction('engine-start');
    starterChannel.onMessage=(remaining,{peerId})=>{
      if(room!==active||!participants.has(peerId)||!Number.isFinite(remaining)||remaining<0||remaining>1)return;
      if(remaining===0){starters.delete(peerId);return;}
      // A delayed countdown packet belongs to the same crank until the driver
      // reports zero. Once it has ended locally, it cannot restart the sample.
      const end=performance.now()+1000*remaining;
      starters.set(peerId,Math.min(end,starters.get(peerId)??Infinity));
    };
    penaltyChannel=room.makeAction('race-flag');
    penaltyChannel.onMessage=(turns,{peerId})=>{
      if(room!==active||!participants.has(peerId)||!Number.isInteger(turns)||turns<0||turns>100)return;
      if(turns)penalties.set(peerId,turns);
      else penalties.delete(peerId);
    };
    controlPolicies.clear();
    duckRadio.bind(room.makeAction('duck-choir-v2',{latest:true}),selfId,id=>npc.peerPingMs(id,performance.now()),id=>participants.has(id));
    policyChannel=room.makeAction('seat-policy');
    policyChannel.onMessage=(policy,{peerId})=>{
      if(room!==active||!participants.has(peerId)||!Array.isArray(policy)||policy.length!==2)return;
      const [kind,label]=policy;
      if(typeof kind==='string'&&/^[a-z]{1,12}$/.test(kind)&&typeof label==='string'&&label.length<=80&&label.trim())
        controlPolicies.set(peerId,[kind,label.trim()]);
    };
    positionChannel=room.makeAction('player-anchor',{latest:true});
    positionChannel.onMessage=(packet,{peerId})=>{
      if(room!==active||!participants.has(peerId)||!(packet instanceof Uint8Array)||packet.byteLength!==16)return;
      const [stamp,x,y,z]=new Float32Array(packet.slice().buffer);
      if(![stamp,x,y,z].every(Number.isFinite)||stamp<=0||Math.max(Math.abs(x),Math.abs(y),Math.abs(z))>1e6)return;
      let anchor=playerPositions.get(peerId);
      if(anchor&&stamp<=anchor.stamp)return;
      if(!anchor){
        anchor={position:new T.Vector3(),deadline:new ReceiveDeadline(anchorPeriod)};
        playerPositions.set(peerId,anchor);
      }
      anchor.stamp=stamp;anchor.arrival=performance.now();anchor.position.set(x,y,z);
      anchor.deadline.receive(anchor.arrival);
    };
    duckPoseChannel=room.makeAction('duck-pose-v1',{latest:true});
    duckPoseWithMouthChannel=room.makeAction('duck-pose-v2',{latest:true});
    const receiveDuckPose=length=>(bytes,{peerId})=>{
      if(room!==active||!participants.has(peerId)||!(bytes instanceof Uint8Array)||
          bytes.byteLength!==length*Float32Array.BYTES_PER_ELEMENT)return;
      const pose=new Float32Array(bytes.slice().buffer);
      if(pose[0]<=0||!pose.every(value=>Number.isFinite(value)&&Math.abs(value)<=1e6))return;
      let duck=remoteDucks.get(peerId);
      const mouth=pose[duckPoseLength];
      if(mouth!==undefined&&(mouth<0||mouth>1))return;
      // Prefer the extended packet when both actions deliver the same sample.
      if(duck&&(pose[0]<duck.pose[0]||pose[0]===duck.pose[0]&&length<=duck.pose.length))return;
      if(!duck){
        duck={};
        remoteDucks.set(peerId,duck);
      }
      duck.pose=pose;
      if(mouth!==undefined)duck.mouth=mouth;
      duck.arrival=performance.now();
    };
    duckPoseChannel.onMessage=receiveDuckPose(duckPoseLength);
    duckPoseWithMouthChannel.onMessage=receiveDuckPose(duckPoseWithMouthLength);
    duckSkateChannel=room.makeAction('duck-skates-v1',{latest:true});
    duckSkateChannel.onMessage=(bytes,{peerId})=>{
      if(room!==active||!(bytes instanceof Uint8Array))return;
      const duck=remoteDucks.get(peerId),length=bytes.byteLength/Float32Array.BYTES_PER_ELEMENT;
      if(!duck||(length!==1&&length!==duckSkatePoseLength))return;
      const pose=new Float32Array(bytes.slice().buffer);
      if(pose[0]<=0||pose[0]<=(duck.skateTime??0)||!pose.every(value=>Number.isFinite(value)&&Math.abs(value)<=1e6))return;
      duck.skateTime=pose[0];
      const wheelPose=length===duckSkatePoseLength?pose.subarray(1):undefined;
      if(duck.wheelPose||wheelPose)duck.drawn=undefined;
      duck.wheelPose=wheelPose;
    };
    duckFootstepChannel=room.makeAction('duck-footstep');
    duckFootstepChannel.onMessage=(event,{peerId})=>{
      if(room!==active||!participants.has(peerId)||!Array.isArray(event)||event.length!==5)return;
      const [x,y,worldHeight,wood,load]=event;
      if(![x,y,worldHeight].every(value=>Number.isFinite(value)&&Math.abs(value)<=1e6)||
          typeof wood!=='boolean'||!Number.isFinite(load)||load<=0)return;
      onDuckFootstep?.({x,y,worldHeight,wood},load);
    };
    nameChannel=room.makeAction('player-name');
    nameChannel.onMessage=(value,{peerId})=>{
      if(room!==active||!participants.has(peerId))return;
      const name=playerDisplayName(value);
      if(name===undefined||name===(peerNames.get(peerId)??''))return;
      if(name)peerNames.set(peerId,name);else peerNames.delete(peerId);
      report();
    };
    chatChannel=room.makeAction('room-chat');
    chatChannel.onMessage=(message,{peerId})=>{
      if(room===active&&participants.has(peerId)&&typeof message==='string'&&message.length<=400&&message.trim())
        chat?.receive(roster.get(peerId)??'Player',message.trim());
    };
    lapChannel=room.makeAction('best-laps');
    connectLeaderboard();
    finishChannel=room.makeAction('race-finish');
    finishChannel.onMessage=(packet,{peerId})=>{
      if(room!==active||!participants.has(peerId)||!Array.isArray(packet))return;
      const [type,heat,at,name]=packet;
      if(type==='crossed'&&npc.host&&packet.length===3)
        finishes.propose(heat,at,peerId,roster.get(peerId)??'Player',performance.now());
      else if(peerId===npc.owner&&packet.length===4&&(type==='winner'||type==='history')){
        if(finishes.accept(heat,at,name)&&type==='winner')onFinish?.();
      }
    };
    seaClock=new FleetSeaClock(selfId);
    publishedClockPause=undefined;
    seaClock.offset=retainedOffset;
    clockChannel=room.makeAction('sea-clock');
    clockChannel.onMessage=(sample,{peerId})=>{
      if(room===active)seaClock.observe(peerId,sample,performance.now());
    };
    // Leave the two-field clock message readable by existing clients.
    clockPauseChannel=room.makeAction('sea-clock-pause');
    clockPauseChannel.onMessage=(paused,{peerId})=>{
      if(room===active)seaClock.observePause(peerId,paused,performance.now());
    };
    if(weather){
      weatherRows={};
      for(const [key,value] of Object.entries(weather.read())){
        weatherRows[key]=[-seaClock.joined,selfId,value];
      }
      weatherChannel=room.makeAction('weather');
      weatherChannel.onMessage=(sample,{peerId})=>{
        if(room!==active||peerId!==npc.owner||npc.host||!sample||typeof sample!=='object')return;
        // Older hosts advertised storm as a time-of-day preset.
        if(Array.isArray(sample.timeOfDay))sample={...sample,sky:sample.timeOfDay};
        else if(!sample.storm&&Array.isArray(sample.sky)&&sample.sky.length===3){
          const [rev,host,sky]=sample.sky;
          sample={...sample,sky:[rev,host,sky==='Storm'?'Day':sky],storm:[rev,host,sky==='Storm']};
        }
        const changes={};
        for(const [key,valid] of Object.entries(weatherValid)){
          const row=sample[key],prior=weatherRows[key];
          if(!Array.isArray(row)||row.length!==3)continue;
          const [revision,id,value]=row;
          if(!Number.isSafeInteger(revision)||typeof id!=='string'||id.length>128||!valid(value))continue;
          if(prior[1]===peerId&&revision<prior[0])continue;
          weatherRows[key]=row;
          if(value!==prior[2])changes[key]=value;
        }
        if(Object.keys(changes).length)weather?.apply(changes);
      };
    }
    gustChannel=room.makeAction('wind-travel');
    gustChannel.onMessage=(report,{peerId})=>{
      if(room===active && Array.isArray(report) && report.length===3 && report.every(Number.isFinite))
        gustReports.set(peerId,report);
    };
    wakePreference=room.makeAction('wake-pref');
    wakePreference.onMessage=(value,{peerId})=>{
      if(room!==active||!participants.has(peerId))return;
      if(value===0)wakeOptOut.add(peerId);
      else if(value===1)wakeOptOut.delete(peerId);
    };
    wakeChannel=room.makeAction('hull-wake',{latest:true});
    wakeChannel.onMessage=(packet,{peerId})=>{if(room===active&&acceptsWakes)receiveWake(packet,peerId);};
    imagingChannel=room.makeAction('imaging-hit');
    imagingChannel.onMessage=(sample,{peerId})=>{
      const peer=peers.get(peerId),now=performance.now();
      if(room!==active||peer?.kind!=='motorboat'||!Array.isArray(sample)||!(sample.length===2||sample.length===5))return;
      const [sequence,range]=sample;
      if(!Number.isSafeInteger(sequence)||sequence<=(peer.lastHitSequence??0)||!Number.isFinite(range)||range<0||range>36)return;
      if(sample.length===5){
        if(!sample.slice(2).every(x=>Number.isFinite(x)&&Math.abs(x)<1e7))return;
        imagingSource.fromArray(sample,2);
      }else if(peer.motorboat?.visible)imagingSource.copy(peer.motorboat.position);
      else return;
      peer.lastHitSequence=sequence;
      if(now-(peer.lastHitAt??-Infinity)<650)return;
      peer.lastHitAt=now;onImagingHit?.(imagingSource);
    };
    lampChannel=room.makeAction('sub-lamp');
    lampChannel.onMessage=(on,{peerId})=>{
      if(room===active && participants.has(peerId) && typeof on==='boolean')lampStates.set(peerId,on);
    };
    subDriveChannel=room.makeAction('sub-drive',{latest:true});
    subDriveChannel.onMessage=(sample,{peerId})=>{
      const peer=peers.get(peerId);
      if(room!==active||peer?.kind!=='sub'||peer.awaitingPose||peer.leftAt!==undefined||!(sample instanceof Uint8Array)||sample.byteLength!==16)return;
      const view=new DataView(sample.buffer,sample.byteOffset,sample.byteLength),time=view.getFloat32(0,true);
      if(!Number.isFinite(time)||time<=(peer.driveTime??0))return;
      peer.driveTime=time;peer.driveAt=performance.now();
      peer.driveRPM=Array.from({length:6},(_,i)=>view.getInt16(4+2*i,true));
    };
    rotorChannel=room.makeAction('rdd2-rotors',{latest:true});
    rotorChannel.onMessage=(sample,{peerId})=>{
      const peer=peers.get(peerId);
      if(room!==active || peer?.kind!=='drone' || !Array.isArray(sample) ||
        sample.length!==5 || !sample.every(Number.isFinite) || sample[0]<=0)return;
      const previous=peer.rotorTimeline.latest;
      if(!peer.rotorTimeline.receive(sample,performance.now()))return;
      const dt=sample[0]-(previous?.data[0]??sample[0]);
      peer.rotorAudio=dt>.02&&dt<.7?{group:peer.drone,
        rotorSpeeds:sample.slice(1).map((angle,i)=>Math.min(1400,Math.abs(angle-previous.data[i+1])/dt))}:null;
    };
    rotorSpeedChannel=room.makeAction('rdd2-speed',{latest:true});
    rotorSpeedChannel.onMessage=(sample,{peerId})=>{
      const peer=peers.get(peerId);
      if(room!==active||peer?.kind!=='drone'||!Array.isArray(sample)||sample.length!==5||
        !Number.isFinite(sample[0])||!validRotorSpeeds(sample.slice(1)))return;
      rememberRotorSpeeds(peer,sample[0],sample.slice(1),performance.now());
    };
    const poseProtocol=room.makeAction('pose-format');
    poseProtocol.onMessage=(format,{peerId})=>{
      if(room===active&&participants.has(peerId)&&format===poseFormat)currentPosePeers.add(peerId);
    };
    const whalerProtocol=room.makeAction('whaler-format');
    whalerProtocol.onMessage=(format,{peerId})=>{
      if(room===active&&participants.has(peerId)&&format===whalerPoseFormat)whalerPosePeers.add(peerId);
    };
    const sailViewProtocol=room.makeAction('view-format');
    sailViewProtocol.onMessage=(format,{peerId})=>{
      if(room===active&&participants.has(peerId)&&format===sailViewFormat&&!sailViewPeers.has(peerId))sailViewPeers.set(peerId,-Infinity);
    };
    raceLegProtocol=room.makeAction('leg-format');
    raceLegProtocol.onMessage=(format,{peerId})=>{
      if(room===active&&participants.has(peerId)&&format===raceLegFormat)raceLegPeers.add(peerId);
    };
    raceLegChannel=room.makeAction('race-leg');
    raceLegChannel.onMessage=(message,{peerId})=>{
      if(room!==active||!participants.has(peerId))return;
      raceLegHeard.add(peerId);
      const leg=readRaceLeg(message);
      if(leg)raceLegs.set(peerId,leg);
      else raceLegs.delete(peerId);
      // A report in this format (or the empty list of a player not racing) shows that the peer reads reports too,
      // so it is sent ours even if its announcement never arrived.
      if(leg||Array.isArray(message)&&!message.length)raceLegPeers.add(peerId);
    };
    const rigProtocol=room.makeAction('rig-format');
    rigProtocol.onMessage=(format,{peerId})=>{
      if(room===active&&participants.has(peerId)&&format===rigFormat)packedRigPeers.add(peerId);
    };
    rigContactChannel=room.makeAction('sail-contact',{latest:true});
    rigContactChannel.onMessage=(packet,{peerId})=>{
      const peer=peers.get(peerId);
      if(room!==active||!peer?.cat||peer.leftAt!==undefined||peer.awaitingPose)return;
      const rig=unpackSailContact(packet);
      if(!rig||rig.stamp<=(peer.rigContacts?.stamp??0))return;
      peer.rigContacts=rig;
      trafficChanged=true;
    };
    // The mast and sails of another player's boat, as that boat's own solver shapes them. A client
    // that does not announce this channel is sent none, and its own boat is drawn from the pose alone as before.
    sailViewChannel=room.makeAction('sail-view',{latest:true});
    sailViewChannel.onMessage=(packet,{peerId})=>{
      const peer=peers.get(peerId);
      if(room!==active||!peer?.cat||peer.leftAt!==undefined)return;
      const view=unpackSailView(packet);
      if(!view||view.stamp<=(peer.sailView?.stamp??0))return;
      view.at=performance.now();
      // The copy reaches a new shape in the time the sender left between the last two.
      view.span=Math.max(sailViewPeriod,Math.min(sailViewFarPeriod,view.at-(peer.sailView?.at??-Infinity)));
      const shown=peer.sailShape;
      peer.sailViewBefore=shown?{rig:shown.rig.map(part=>part.slice()),cloth:shown.cloth.map(part=>part.slice())}:peer.sailView;
      peer.sailView=view;
      cutPeerSails(peerId,peer);
    };
    action=room.makeAction('sail-pose',{latest:true});
    room.onPeerJoin=id=>{
      if(room!==active)return;
      failedPeers.delete(id);
      if(!failedPeers.size)connectionIssue='';
      nextPoseAt=-Infinity;
      nextEngineStatusAt=-Infinity;
      lastPolicySend=-Infinity;
      participants.add(id);npc.join(id);lifts.publish(id);repositoryModels.sync(id);
      membershipChanged=performance.now();
      if(network.discoveryRelays.length)knownRelays.send(network.discoveryRelays,{target:id}).catch(()=>{});
      if(npc.host&&clockPaused)clockPauseChannel.send(true,{target:id}).catch(()=>{});
      const peer=peers.get(id);
      if(peer){peer.leftAt=undefined;peer.lastRotorDraw=undefined;peer.awaitingPose=true;peer.driveTime=peer.driveRPM=undefined;}
      poseProtocol.send(poseFormat,{target:id}).catch(()=>{});
      whalerProtocol.send(whalerPoseFormat,{target:id}).catch(()=>{});
      rigProtocol.send(rigFormat,{target:id}).catch(()=>{});
      sailViewProtocol.send(sailViewFormat,{target:id}).catch(()=>{});
      raceLegHeard.delete(id);raceLegAsked.set(id,1);
      raceLegProtocol.send(raceLegFormat,{target:id}).catch(()=>{});
      if(localName)nameChannel.send(localName,{target:id}).catch(()=>{});
      laps?.send(id);
      if(npc.host)for(const {heat,at,name} of finishes.history())
        finishChannel.send(['history',heat,at,name],{target:id}).catch(()=>{});
      sentLamp=undefined;
      wakePreference.send(Number(acceptsWakes),{target:id}).catch(()=>{});
      lastWeatherSend=-Infinity;
      report();
    };
    room.onPeerLeave=id=>{
      if(room!==active)return;
      duckRadio.forget(id);lifts.leave(id);participants.delete(id);currentPosePeers.delete(id);whalerPosePeers.delete(id);packedRigPeers.delete(id);sailViewPeers.delete(id);raceLegPeers.delete(id);raceLegs.delete(id);raceLegHeard.delete(id);raceLegAsked.delete(id);npc.leave(id);lampStates.delete(id);
      membershipChanged=performance.now();
      wakeOptOut.delete(id);seaClock.remove(id);gustReports.delete(id);
      controlPolicies.delete(id);peerNames.delete(id);playerPositions.delete(id);removeRemoteDuck(id);
      clearWake(id);
      const peer=peers.get(id);
      if(peer){peer.leftAt=performance.now();trafficChanged=true;}
      report();
    };
    action.onMessage=(packet,{peerId})=>{
      if(room!==active||!(packet instanceof Uint8Array)||
        ![packetFloats,9,15,dronePoseFloats,whalerPoseFloats].includes(packet.byteLength/4))return;
      const values=new Float32Array(packet.slice().buffer);
      if(!values.every(v=>Number.isFinite(v)&&Math.abs(v)<1e8))return;
      let kind='boat',data=values;
      let rotorSpeeds;
      if(values.length!==packetFloats){
        if(values.length===dronePoseFloats){
          rotorSpeeds=values.slice(9);
          if(values[0]!==2||!validRotorSpeeds(rotorSpeeds))return;
        }else if(values.length===whalerPoseFloats){
          if(!validWhalerPacket(values))return;
        }else if(values.length===15?values[0]!==3:values[0]!==1&&values[0]!==2)return;
        if(values[1]<=0)return;
        kind=values[0]===whalerPacketKind?'whaler':values[0]===3?'motorboat':values[0]===1?'sub':'drone';
        data=new Float32Array(packetFloats+Number(kind==='whaler'));
        const offset=kind==='drone'?224:216;
        data[offset]=1;data.set(values.subarray(2,9),offset+1);if(kind==='motorboat')data.set(values.subarray(9),208);data[215]=values[1];
        if(kind==='whaler'){
          data.set(values.subarray(9,16),208);
          data[whalerWetIndex]=values[16];
        }
      }else if(data[207]!==0&&data[207]!==1)return;
      let peer=peers.get(peerId);
      if(peer&&!peer.awaitingPose&&data[215]>0&&data[215]*1000<=peer.timeline.latest.sent){
        peer.timeline.reordered++;return;
      }
      if(peer&&(peer.kind!==kind||peer.cat!==!!data[207])){remove(peerId);peer=null;}
      if(!peer){
        if(peers.size>=visiblePeerLimit){
          const departed=[...peers].find(([,candidate])=>candidate.leftAt!==undefined);
          if(departed)remove(departed[0]);
        }
        if(peers.size>=visiblePeerLimit)return;
        const vehicle=vehicleForRole(kind,Boolean(data[207]));
        peer={id:peerId,vehicle,state:kind==='boat'?new Float32Array(207):null,kind,timeline:new PeerTimeline(215,posePeriod),cat:!!data[207],
          retryHullAt:0,target:new T.Vector3(),rotation:new T.Quaternion()};
        if(vehicle.capabilities.peerHullClass)boatCount++;
        if(kind==='drone')peer.rotorTimeline=new PeerTimeline(0);
        peers.set(peerId,peer);
      }else if(peer.awaitingPose){
        peer.awaitingPose=false;
        peer.timeline=new PeerTimeline(215,posePeriod);
        peer.droneContactArmed=false;
        peer.rotorSpeedSample=peer.rotorAudio=peer.rigContacts=null;
        peer.sailView=peer.sailViewBefore=undefined;
        if(kind==='drone')peer.rotorTimeline=new PeerTimeline(0);
      }
      if(kind==='boat'&&!peer.mesh&&!peer.loadingHull&&performance.now()>=peer.retryHullAt)loadPeerBoat(peerId,peer);
      const now=performance.now();
      if(peer.timeline.receive(data,now)){
        if(peer.vehicle.capabilities.peerHullClass)trafficChanged=true;
        if(rotorSpeeds){
          currentPosePeers.add(peerId);
          rememberRotorSpeeds(peer,data[215],rotorSpeeds,now);
        }
      }
    };report();
  }
  function poseDue(now,kind,time){
    return room&&participants.size&&now>=nextPoseAt&&Number.isFinite(time)&&
      (time!==lastPoseTime||kind!==lastPoseKind);
  }
  function publishPose(now,{s,cat,extra,sub,drone,kind,aircraft,motor,motorState,mastRotation,subRPM,poseTime,whaler,whalerState,localRig,sailView}){
    // Packet stamps are still the sender's monotonic wall time. A stalled
    // physics sample may remain visible locally, but it cannot renew a peer's contacts.
    if(!poseDue(now,kind,poseTime))return;
    let packet;
    if(kind==='boat'&&s){
      packet=new Float32Array(packetFloats);packet.set(s.subarray?s.subarray(0,207):s.slice(0,207));
      packet[207]=Number(cat);packet.set(extra,208);packet[215]=now/1000;
      // Standalone sailboats have no sub pose. Use two of its inactive
      // slots so earlier clients can continue reading the same packet.
      if(Number.isFinite(mastRotation)){packet[217]=mastRotation;packet[218]=1;}
    }else{
      if(kind==='motorboat'&&motor){
        packet=new Float32Array(15);packet.set(posePacket(kind,now,motor));packet[0]=3;packet.set(motorState.slice(0,6),9);
        const starter=motorState[6],engine=motorState[7],starting=starter>0;
        if(now>=nextEngineStatusAt||starting!==lastStarterActive||engine!==lastEngineStatus){
          nextEngineStatusAt=now+2000;lastStarterActive=starting;lastEngineStatus=engine;
          starterChannel.send(starter).catch(()=>{});
          if(typeof engine==='boolean')engineChannel.send(engine).catch(()=>{});
        }
      }
      if(kind==='whaler'&&whaler&&whalerState&&whalerPosePeers.size)packet=whalerPacket(now,whaler,whalerState);
      const vehicle=kind==='drone'?drone:kind==='sub'?sub:null;
      if(vehicle)packet=posePacket(kind,now,vehicle);
    }
    if(packet){
      const late=Number.isFinite(nextPoseAt)?now-nextPoseAt:0,missed=Math.floor(late/posePeriod);
      nextPoseAt=Math.max(now+posePeriod/2,now+posePeriod-late%posePeriod);
      poseCount++;missedPoseSlots+=missed;
      poseLateness.push(late);
      if(poseLateness.length>32)poseLateness.shift();
      lastPoseSent=now;lastPoseTime=poseTime;lastPoseKind=kind;
      (localPosePosition??=new T.Vector3()).set(...(kind==='boat'?[packet[0],packet[1],packet[3]]:packet.subarray(2,5)));
    }
    if(packet&&kind==='sub'&&subRPM?.length===6&&subRPM.every(Number.isFinite)){
      // Optional telemetry keeps rigid pose packets compatible with older rooms.
      const data=new Uint8Array(16),view=new DataView(data.buffer);
      view.setFloat32(0,now/1000,true);
      subRPM.forEach((rpm,i)=>view.setInt16(4+2*i,Math.max(-32767,Math.min(32767,Math.round(rpm))),true));
      subDriveChannel.send(data).catch(()=>{});
    }
    if(kind==='drone'&&packet&&aircraft){
      const speeds=aircraft.rotorSpeeds;
      const combined=speeds&&validRotorSpeeds(speeds)?posePacket(kind,now,drone,speeds):null;
      if(combined&&[...participants].every(id=>currentPosePeers.has(id))){
        action.send(new Uint8Array(combined.buffer)).catch(()=>{});
      }else{
        const rigid=new Uint8Array(packet.buffer);
        const updated=combined&&new Uint8Array(combined.buffer);
        for(const id of participants){
          const target={target:id};
          if(updated&&currentPosePeers.has(id)){action.send(updated,target).catch(()=>{});continue;}
          action.send(rigid,target).catch(()=>{});
          rotorChannel.send([now/1000,...aircraft.rotorAngles],target).catch(()=>{});
          if(combined)rotorSpeedChannel.send([now/1000,...speeds],target).catch(()=>{});
        }
      }
    }else if(kind==='whaler'&&packet){
      const bytes=new Uint8Array(packet.buffer);
      for(const target of whalerPosePeers)action.send(bytes,{target}).catch(()=>{});
    }else if(packet){
      action.send(new Uint8Array(packet.buffer)).catch(()=>{});
    }
    if(packet&&kind==='boat'&&cat&&sailViewPeers.size){
      // A boat close by is sent the shape often, one farther off seldom, and one too far away to
      // show it keeps the last it was sent.
      let within=0;
      const targets=[];
      for(const [id,dueAt] of sailViewPeers){
        if(!participants.has(id))continue;
        const data=peers.get(id)?.timeline.latest?.data,range=data?Math.hypot(s[0]-data[0],s[1]-data[1]):0;
        if(range>sailViewRange)continue;
        within++;
        if(now>=dueAt){targets.push(id);sailViewPeers.set(id,now+(range<=sailViewNear?sailViewPeriod:sailViewFarPeriod));}
      }
      const shape=targets.length?sailView?.():undefined,bytes=shape&&packSailView(packet[215],shape.rig,shape.cloth);
      if(bytes){
        if(targets.length===participants.size)sailViewChannel.send(bytes).catch(()=>{});
        else for(const target of targets)sailViewChannel.send(bytes,{target}).catch(()=>{});
      }
      if(mpDebug&&sailViewTargets!==within+'/'+participants.size){
        sailViewTargets=within+'/'+participants.size;
        mpLog('sail shape sent to',within,'of',participants.size,'peers');
      }
    }else if(mpDebug&&packet&&kind==='boat'&&cat&&participants.size&&sailViewTargets!=='0/'+participants.size){
      sailViewTargets='0/'+participants.size;
      mpLog('sail shape sent to 0 of',participants.size,'peers');
    }
    if(packet&&kind==='boat'&&cat){
      const hostNeedsRig=npc.habitat.vessels.some(row=>row.kind==='hobie');
      const targets=[...participants].filter(id=>{
        if(hostNeedsRig&&id===npc.owner)return true;
        const peer=peers.get(id);
        if(!peer?.timeline.latest||peer.awaitingPose||peer.timeline.age(now)>650)return true;
        const {data}=peer.timeline.latest;
        // Leave room for relative motion and packet delay beyond the solver's
        // 18.5 m radius. Remote sail visuals use the independent pose packet.
        return peer.cat&&Math.hypot(s[0]-data[0],s[1]-data[1])<=80;
      });
      const rig=targets.length&&localRig?.();
      if(rig){
        if(targets.length===participants.size&&(!packedRigPeers.size||packedRigPeers.size===targets.length)){
          rigContactChannel.send(packSailContact(packet[215],rig,packedRigPeers.size>0)).catch(()=>{});
        }else{
          let packed,legacy;
          for(const target of targets){
            const payload=packedRigPeers.has(target)?(packed??=packSailContact(packet[215],rig,true)):
              (legacy??=packSailContact(packet[215],rig,false));
            rigContactChannel.send(payload,{target}).catch(()=>{});
          }
        }
      }
    }
  }
  function publishAnchor(now,position,zOffset=0){
    if(!room||!participants.size||now-lastPositionSend<anchorPeriod)return;
    lastPositionSend=now;
    const {x,y,z}=position;
    (localAnchor??=new T.Vector3()).set(x,y,z+zOffset);
    positionChannel.send(new Uint8Array(Float32Array.of(now/1000,x,y,z+zOffset).buffer)).catch(()=>{});
  }
  function frame(now,s,cat,extra,sub,drone,kind,lampOn,aircraft,motor,motorState,radarTime,mastRotation,subRPM,poseTime,whaler,whalerState,{localRig,sailView,cameraPosition,playerPosition,microduck,workerPose}={}){
    lamps.length=cruisers.length=whalers.length=drones.length=submarines.length=0;
    tickFinishes(now);
    if(!room)return;
    if(playerPosition)publishAnchor(now,playerPosition);
    if(microduck&&participants.size&&now-lastDuckPoseSend>=posePeriod){
      lastDuckPoseSend=now;
      outgoingDuckPose[0]=now/1000;
      // The action can queue its payload, so each send owns its bytes.
      if(microduck.writeFleetPose(outgoingDuckPose)){
        // Keep sending the original action and packet size for older viewers.
        const bytes=new Uint8Array(outgoingDuckPose.buffer.slice(0));
        duckPoseChannel.send(bytes.slice(0,duckPoseLength*Float32Array.BYTES_PER_ELEMENT)).catch(()=>{});
        duckPoseWithMouthChannel.send(bytes).catch(()=>{});
        outgoingDuckSkates[0]=outgoingDuckPose[0];
        const wheels=microduck.fleetWheelPose;
        const skateLength=wheels?.length===duckSkatePoseLength-1?duckSkatePoseLength:1;
        if(skateLength>1)outgoingDuckSkates.set(wheels,1);
        duckSkateChannel.send(new Uint8Array(outgoingDuckSkates.buffer.slice(0,skateLength*Float32Array.BYTES_PER_ELEMENT))).catch(()=>{});
      }
    }
    for(const [id,duck] of remoteDucks){
      if(now-duck.arrival>=duckPoseTimeout){removeRemoteDuck(id);continue;}
      const {robot,pose}=duck;
      if(!robot){
        if(!duck.loading&&now>=(duck.retryAt??0)){
          duck.loading=import('./microduck-model.mjs').then(({loadMicroduckModel})=>loadMicroduckModel(T)).then(model=>{
            if(remoteDucks.get(id)!==duck){model.dispose();return;}
            duck.robot=model;
            model.group.visible=false;
            addSpawnedModel(scene,model.group);
          }).catch(error=>{
            duck.retryAt=performance.now()+10000;
            console.warn('Remote MicroDuck mesh',error);
          }).finally(()=>{duck.loading=null;});
        }
        continue;
      }
      if(duck.wheelPose&&!duck.skatesReady&&!duck.skateLoad&&now>=(duck.skateRetryAt??0)){
        const load=new AbortController();
        duck.skateLoad=load;
        robot.prepareRollers(load.signal).then(()=>{
          if(load.signal.aborted)return;
          duck.skatesReady=true;
          duck.drawn=undefined;
        }).catch(error=>{
          if(load.signal.aborted)return;
          duck.skateRetryAt=performance.now()+10000;
          console.warn('Remote MicroDuck skates',error);
        }).finally(()=>{duck.skateLoad=undefined;});
      }
      if(duck.drawn===pose)continue;
      robot.group.position.fromArray(pose,1);
      robot.group.quaternion.fromArray(pose,4);
      robot.pose(pose.subarray(8,duckPoseLength));
      robot.setMouth(duck.mouth??0);
      robot.rollerPose(duck.wheelPose);
      robot.group.visible=true;
      duck.drawn=pose;
    }
    let failuresChanged=false;
    for(const [id,until] of failedPeers)if(now>=until){
      failedPeers.delete(id);failuresChanged=true;
    }
    if(failuresChanged){
      if(!failedPeers.size)connectionIssue='';
      report();
    }
    npc.tick(now);
    repositoryModels.frame(now,radarTime);
    room?.updateHistory(now);
    if(npc.host&&participants.size>visiblePeerLimit){
      // All links use the existing host moderation protocol so overflow peers
      // are removed by the same authority that manages the running fleet.
      const newcomer=[...participants].slice(visiblePeerLimit).find(id=>npc.canKick(id));
      if(newcomer)void npc.kick(newcomer);
    }
    syncLeaderboard();
    if(participants.size&&now-lastRaceLegSend>=1000){
      lastRaceLegSend=now;
      if(mpDebug&&raceLegTargets!==raceLegPeers.size+'/'+participants.size){
        raceLegTargets=raceLegPeers.size+'/'+participants.size;
        mpLog('race leg sent to',raceLegPeers.size,'of',participants.size,'peers');
      }
      // An empty list says that this player is not racing.
      for(const target of raceLegPeers)raceLegChannel.send(ourRaceLeg??[],{target}).catch(()=>{});
      for(const id of participants){
        const asked=raceLegAsked.get(id)??0;
        if(raceLegHeard.has(id)||asked>=raceLegAnnouncements)continue;
        raceLegAsked.set(id,asked+1);
        raceLegProtocol.send(raceLegFormat,{target:id}).catch(()=>{});
      }
    }
    if(participants.size&&now-lastPenaltySend>=1500){
      lastPenaltySend=now;
      penaltyChannel.send(ourPenalty).catch(()=>{});
    }
    if(ourPolicy&&participants.size&&now-lastPolicySend>=3000){
      lastPolicySend=now;
      policyChannel.send(ourPolicy).catch(()=>{});
    }
    if(shownHost!==npc.owner){
      shownHost=npc.owner;report();
      if(weatherRows&&npc.host){
        for(const row of Object.values(weatherRows))row[1]=selfId;
        lastWeatherSend=-Infinity;
      }
    }
    if(npc.host && weatherChannel && participants.size && now-lastWeatherSend>=(weatherChanged?125:3000)){
      lastWeatherSend=now;weatherChanged=false;
      // A combined sky preset lets earlier clients display rain. Their revision
      // must advance when either of the two independent settings changes.
      const {sky,storm}=weatherRows;
      const version=sky[0]<0&&storm[0]<0?Math.max(sky[0],storm[0]):Math.max(0,sky[0])+Math.max(0,storm[0]);
      const legacySky=[version,selfId,storm[2]?'Storm':sky[2]];
      weatherChannel.send({...weatherRows,timeOfDay:sky,sky:legacySky}).catch(()=>{});
    }
    if(kind==='sub' && participants.size && lampOn!==sentLamp){
      sentLamp=lampOn;
      lampChannel.send(lampOn).catch(()=>{if(room && sentLamp===lampOn)sentLamp=undefined;});
    }
    if(!workerPose&&poseDue(now,kind,poseTime))
      publishPose(now,{s,cat,extra,sub,drone,kind,aircraft,motor,motorState,mastRotation,subRPM,poseTime,whaler,whalerState,localRig,sailView});
    for(const [id,peer] of peers){
      if(peer.leftAt!==undefined&&now-peer.leftAt>=reconnectGrace){remove(id);continue;}
      if(peer.mesh)peer.mesh.group.visible=true;
      const {left:p,right:d,fraction:f}=peer.timeline.presentationAt(now);
      if(peer.kind==='motorboat'){
        if(!peer.cruiser){peer.cruiser=cabinCruiser(T);peer.motorboat=peer.cruiser.group;addSpawnedModel(scene,peer.motorboat);}
        drawGhost(T,scene,peer,'motorboat',peer.motorboat,216,p,d,f);
        const blend=Math.max(0,Math.min(1,f));
        peer.cruiser.update(now/1000,p[208]+blend*(d[208]-p[208]),d[209],d.subarray(210,214),radarTime);
        const starter=starters.get(peer.id);
        peer.cruiser.engineRunning=engineStates.get(peer.id);
        peer.cruiser.starterRemaining=starter===undefined?0:Math.max(0,(starter-now)/1000);
        const hoist=lifts.remote.get(id);
        peer.cruiser.setLift(hoist?.level??1,hoist?.cable,hoist?.poseCarrier,Boolean(hoist?.rider),hoist?.pose,hoist?.goal);
        cruisers.push(peer.cruiser);
        continue;
      }
      if(peer.kind==='whaler'){
        drawPeerWhaler(peer,p,d,f,now);
        continue;
      }
      if(d[216]===1 && !sub && !remoteSub && !loadingSub && now>=retrySubAt){
        loadingSub=Promise.resolve(loadVehicleShell(vehicleCatalog.sub.asset))
          .then(()=>{remoteSub=surveyVehicle(T,vehicleShell(vehicleCatalog.sub.asset));})
          .catch(error=>{retrySubAt=performance.now()+10000;console.warn('Remote submarine mesh',error);})
          .finally(()=>{loadingSub=null;});
      }
      drawGhost(T,scene,peer,'sub',sub??remoteSub,216,p,d,f);
      if(peer.sub?.visible){
        peer.sub.userData.thrusterRPM=peer.leftAt===undefined&&now-peer.driveAt<2000?peer.driveRPM:undefined;
        submarines.push(peer.sub);
        const on=lampStates.get(peer.id)??true;
        for(const {light,lens} of peer.surveyLamps){
          light.visible=on;
          if(lens)lens.visible=on;
          if(on)lamps.push(light);
        }
      }
      if(d[224]===1&&!drone&&!remoteAirframe&&!loadingAirframe&&now>=retryAirframeAt){
        loadingAirframe=import('./drone.mjs').then(({remoteDroneMesh})=>remoteDroneMesh(T))
          .then(mesh=>{remoteAirframe=mesh;})
          .catch(error=>{retryAirframeAt=performance.now()+10000;console.warn('Remote drone mesh',error);})
          .finally(()=>{loadingAirframe=null;});
      }
      drawGhost(T,scene,peer,'drone',drone??remoteAirframe,224,p,d,f);
      if(peer.drone?.visible){
        spinPeerRotors(peer,now,receivedRotorSpeeds(peer,now,2200));
        const rotorSpeeds=receivedRotorSpeeds(peer,now,650);
        if(rotorSpeeds&&peer.leftAt===undefined){
          drones.push({group:peer.drone,rotorSpeeds});
        }
      }
      if(!peer.mesh)continue;
      // A remote hull's pose still interpolates every frame. Reduce sail
      // deformation work when its screen footprint is small.
      const measured=peer.timeline.latest.data;
      const range=kind==='boat'&&s&&peer.leftAt===undefined&&peer.timeline.age(now)<650?
        Math.hypot(measured[0]-s[0],measured[1]-s[1]):Infinity;
      // Ease toward the current solver pose as the two hulls approach.
      const contactBlend=1-T.MathUtils.smoothstep(range,5.8,9);
      const rig=contactBlend>.5?measured:d;
      const distant=cameraPosition&&Math.hypot(rig[0]-cameraPosition.x,rig[1]-cameraPosition.y)>160;
      if(peer.rigFrame!==rig&&(!distant||now-(peer.rigDrawAt??-Infinity)>=400)){
        peer.rigDrawAt=now;
        // With a shape from the sender the copy has the sender's own mast and cloth. Without one it is drawn from the pose alone.
        const view=peer.sailPanels?peer.sailView:undefined;
        const shape=view?(peer.sailShape=blendSailView(peer.sailViewBefore,view,(now-view.at)/view.span,peer.sailShape)):
          peer.sailPanels?peer.sailShape:undefined;
        peer.mesh.update(rig,rig.subarray(208,210),peer.cat?rig.subarray(210,212):null,null,
          null,null,null,undefined,{mastRotation:rig[216]===0&&rig[218]===1&&Math.abs(rig[217])<2?rig[217]:undefined,
            rig:shape?.rig,cloth:shape?.cloth});
        peer.rigFrame=rig;
      }
      const state=peer.state;
      for(const i of [0,1,3,4,5]){
        const presented=p[i]+(d[i]-p[i])*f;
        state[i]=presented+(measured[i]-presented)*contactBlend;
      }
      const heading=p[2]+Math.atan2(Math.sin(d[2]-p[2]),Math.cos(d[2]-p[2]))*f;
      const correction=measured[2]-heading;
      state[2]=heading+Math.atan2(Math.sin(correction),Math.cos(correction))*contactBlend;
      peer.mesh.setPose(state);
    }
  }
  const traffic=new Float64Array(9*channels),contactTilts=new Float64Array(2*channels);
  const contactPeers=Array(channels).fill(null);
  const contactRigs=sailContactSlots(channels);
  const collisionRank=()=>sailCollisionRank(selfId??'local');
  function peerRig(peer,now){
    const rig=peer.rigContacts,pose=peer.timeline.latest;
    if(peer.cat&&rig&&pose&&peer.timeline.age(now)<650&&Math.abs(rig.stamp-pose.sent)<230)return rig.values;
  }
  function drawRigContacts(painter,now){
    for(const peer of peers.values())drawSailContact(painter,peer.mesh?.group,peerRig(peer,now));
  }
  function contacts(e,n){
    trafficChanged=false;traffic.fill(0);contactTilts.fill(0);contactPeers.fill(null);
    contactRigs.clear();
    const now=performance.now();
    const nearby=[];
    for(const peer of peers.values()){
      if(!peer.vehicle.capabilities.peerHullClass||peer.leftAt!==undefined||peer.awaitingPose||!peer.timeline.latest)continue;
      const data=peer.timeline.latest.data,offset=peer.kind==='motorboat'?217:0;
      nearby.push({peer,distance:(data[offset]-e)**2+(data[offset+1]-n)**2});
    }
    nearby.sort((a,b)=>a.distance-b.distance);
    let slot=0;
    for(const {peer} of nearby){
      if(slot===channels)break;
      if(!peer.timeline.writeTraffic(now,traffic,9*slot,peer.kind==='motorboat'))continue;
      const data=peer.timeline.latest.data;
      contactPeers[slot]={id:peer.id,sheet:data[6]};
      if(peer.kind==='motorboat'){
        hullEuler.setFromQuaternion(hullQuarter.fromArray(data,220),'ZYX');
        contactTilts.set([hullEuler.x,hullEuler.y],2*slot);
      }else{
        traffic[9*slot]=1+sailCollisionRank(peer.id);
        contactTilts.set([data[4],data[5]],2*slot);
        contactRigs.set(slot,peerRig(peer,now));
      }
      slot++;
    }
    return traffic;
  }
  const rotorWakeRows=new Float64Array(48);
  function rotorWakes(position,now,patrols=[]){
    const nearby=[];
    function add(row){
      const distance2=(row[1]-position[0])**2+(row[2]-position[1])**2+(row[3]-position[2])**2;
      if(distance2<144)nearby.push({row,distance2});
    }
    for(const row of patrols)add(row);
    for(const peer of peers.values()){
      if(peer.kind!=='drone'||peer.leftAt!==undefined||peer.awaitingPose||peer.timeline.age(now)>650)continue;
      const speeds=receivedRotorSpeeds(peer,now,650);
      if(!speeds||!speeds.some(speed=>speed>0))continue;
      const data=peer.timeline.latest.data;
      const quaternionNorm=Math.hypot(data[228],data[229],data[230],data[231]);
      if(quaternionNorm<.5||quaternionNorm>1.5)continue;
      add([1,data[225],data[226],data[227],data[231],data[228],data[229],data[230],...speeds]);
    }
    rotorWakeRows.fill(0);
    nearby.sort((a,b)=>a.distance2-b.distance2).slice(0,4).forEach(({row},i)=>rotorWakeRows.set(row,12*i));
    return rotorWakeRows;
  }
  const droneContactRows=new Float64Array(4*14);
  const contactPosition=new T.Vector3(),contactTarget=new T.Vector3();
  const contactRotation=new T.Quaternion(),contactTurn=new T.Quaternion();
  function droneContacts(position,now,patrols=[]){
    const nearby=[];
    function add(row){
      const distance2=(row[1]-position[0])**2+(row[2]-position[1])**2+(row[3]-position[2])**2;
      if(distance2<2.25)nearby.push({row,distance2});
    }
    for(const row of patrols)add(row);
    for(const peer of peers.values()){
      if(peer.kind!=='drone'||peer.leftAt!==undefined||peer.awaitingPose||peer.timeline.age(now)>650)continue;
      const {left,right,fraction}=peer.timeline.at(now);
      contactPosition.fromArray(left,225).lerp(contactTarget.fromArray(right,225),fraction);
      const distance2=(contactPosition.x-position[0])**2+(contactPosition.y-position[1])**2+
        (contactPosition.z-position[2])**2;
      // Clients can start at the same coordinates. Enable contact once they
      // have separated so the overlapping initial poses produce no impact.
      if(distance2>.60**2)peer.droneContactArmed=true;
      if(!peer.droneContactArmed||distance2>=2.25)continue;
      contactRotation.fromArray(left,228).normalize().slerp(contactTurn.fromArray(right,228).normalize(),fraction);
      const {x,y,z}=contactPosition,{w,x:qx,y:qy,z:qz}=contactRotation;
      const latest=peer.timeline.latest,prior=peer.timeline.samples.at(-2);
      const from=left===right?prior?.data:left,to=left===right?latest.data:right;
      const dt=from&&(to[215]>0&&from[215]>0?to[215]-from[215]:(latest.sent-(prior?.sent??latest.sent))*.001);
      let ve=0,vn=0,vu=0,we=0,wn=0,wu=0;
      if(dt>.005&&dt<.5){
        ve=(to[225]-from[225])/dt;vn=(to[226]-from[226])/dt;vu=(to[227]-from[227])/dt;
        if(Math.hypot(ve,vn,vu)>40)ve=vn=vu=0;
        contactTurn.fromArray(to,228).normalize().multiply(contactRotation.fromArray(from,228).normalize().invert());
        const {x,y,z,w}=contactTurn,norm=Math.hypot(x,y,z);
        if(norm>1e-7){
          const rate=Math.min(30,2*Math.atan2(norm,Math.abs(w))/dt)*Math.sign(w||1)/norm;
          we=x*rate;wn=y*rate;wu=z*rate;
        }
      }
      add([1,x,y,z,w,qx,qy,qz,ve,vn,vu,we,wn,wu]);
    }
    droneContactRows.fill(0);
    nearby.sort((a,b)=>a.distance2-b.distance2).slice(0,4).forEach(({row},i)=>droneContactRows.set(row,14*i));
    return droneContactRows;
  }
  const deck=new Float64Array(14);
  function nearbyDeck(east,north,now){
    let nearest,limit=10;
    for(const peer of peers.values()){
      const {landingDeck,peerPose}=peer.vehicle.capabilities;
      if(!landingDeck||peerPose!=='rigged'||peer.leftAt!==undefined||peer.awaitingPose||!peer.timeline.latest||peer.timeline.age(now)>650)continue;
      const {data}=peer.timeline.latest;
      const distance=Math.hypot(east-data[0],north-data[1]);
      if(distance<limit){nearest=data;limit=distance;}
    }
    deck.fill(0);
    if(nearest){
      const [e,n,yaw,z,roll,pitch]=nearest;
      deck.set([1,nearest[207],e,n,z,yaw,roll,-pitch,nearest[212],nearest[213],0,0,0,nearest[214]]);
    }
    return deck;
  }
  const vesselDecks=new Float64Array(4*14);
  const deckRotation=new T.Quaternion(),deckEuler=new T.Euler(0,0,0,'ZYX');
  function peerDeckPose(data,cruiser){
    if(!cruiser)return [data[0],data[1],data[3],data[2],data[4],-data[5]];
    deckEuler.setFromQuaternion(deckRotation.fromArray(data,220).normalize(),'ZYX');
    return [data[217],data[218],data[219],deckEuler.z,deckEuler.x,-deckEuler.y];
  }
  function nearbyDecks(east,north,now,patrols,parked,local){
    const nearby=[];
    function add(row){
      const distance2=(east-row[2])**2+(north-row[3])**2;
      if(distance2<36)nearby.push({row,distance2});
    }
    if(parked&&encounter?.rows[7]&&encounter.owner===npc.owner&&now-encounter.at<650){
      const {previous,at,rows}=encounter;
      const pose=values=>[values[0],values[1],values[2],values[5],values[3],-values[4]];
      const deck=pose(rows[7]);
      add([1,3,...deck,...deckTwist(deck,previous&&pose(previous.rows[7]),deck,(at-(previous?.at??at))*.001)]);
    }
    for(const row of patrols??[])add(row);
    for(const peer of peers.values()){
      const {landingDeck,peerPose,peerHullClass}=peer.vehicle.capabilities;
      if(!landingDeck||peer.leftAt!==undefined||peer.awaitingPose||!peer.timeline.latest||peer.timeline.age(now)>650)continue;
      const cruiser=peerPose==='rigid';
      const {left,right,fraction}=peer.timeline.at(now);
      const k=cruiser?217:0;
      if((east-left[k])**2+(north-left[k+1])**2>=64)continue;
      const leftPose=peerDeckPose(left,cruiser),rightPose=left===right?leftPose:peerDeckPose(right,cruiser);
      const pose=interpolateDeckPose(leftPose,rightPose,fraction);
      const latest=peer.timeline.latest,prior=peer.timeline.samples.at(-2);
      const before=left===right?(left===latest.data&&prior?peerDeckPose(prior.data,cruiser):null):leftPose;
      const after=left===right?leftPose:rightPose;
      const dt=left===right?(latest.sent-(prior?.sent??latest.sent))*.001:
        left[215]>0&&right[215]>0?right[215]-left[215]:(latest.sent-(prior?.sent??latest.sent))*.001;
      const known=cruiser?undefined:[212,213,214].map(i=>left[i]+fraction*(right[i]-left[i]));
      add([1,peerHullClass,...pose,...deckTwist(pose,before,after,dt,known)]);
    }
    vesselDecks.fill(0);
    // Reserve slot zero while this client owns a cruiser simulation, so
    // delayed FMU reactions can never be applied to the wrong vessel.
    if(local)vesselDecks.set([1,3,...local]);
    const reserved=local===null?0:1;
    nearby.sort((a,b)=>a.distance2-b.distance2).slice(0,4-reserved)
      .forEach(({row},i)=>vesselDecks.set(row,14*(i+reserved)));
    return vesselDecks;
  }
  function seaTime(local,now,paused){
    if(typeof paused==='boolean')clockPaused=paused;
    if(!room)return local+retainedOffset;
    const phase=seaClock.sample(local,now,npc.owner);
    if(!npc.host){
      publishedClockPause=undefined;lastClockSend=-Infinity;
      return phase;
    }
    if(participants.size&&publishedClockPause!==clockPaused){
      publishedClockPause=clockPaused;
      clockPauseChannel.send(clockPaused).catch(()=>{});
    }
    if(participants.size&&now-lastClockSend>=250){
      lastClockSend=now;
      clockChannel.send([seaClock.joined,phase]).catch(()=>{});
    }
    return phase;
  }
  function windAnchor(phase,now,east,north,localEast,localNorth){
    const report=room&&seaClock.leader!==selfId?gustReports.get(seaClock.leader):undefined;
    if(report && report!==appliedReport){
      anchor.set([phase-report[0],report[1],report[2],localEast,localNorth]);
      appliedReport=report;
    }else if(!report && appliedReport){
      // Preserve the committed position on handover. The FMU keeps integrating wind travel.
      anchor.set([0,east,north,localEast,localNorth]);
      appliedReport=undefined;
    }
    if(room && seaClock.leader===selfId && participants.size && now-lastGustSend>=250){
      gustChannel.send([phase,east,north]).catch(()=>{});
      lastGustSend=now;
    }
    return anchor;
  }
  const hullEuler=new T.Euler(0,0,0,'ZYX'),hullQuarter=new T.Quaternion();
  function players(){
    return [...participants].map(id=>{
      const model=peers.get(id)?.vehicle.id;
      return {id,name:roster.get(id)??'Player',model,penalty:penalties.get(id)??0,raceLeg:raceLegs.get(id),controlPolicy:controlPolicies.get(id)};
    });
  }
  const carrierPosition=new T.Vector3(),carrierTarget=new T.Vector3();
  const carrierRotation=new T.Quaternion(),carrierTurn=new T.Quaternion();
  function rigidPose(id,kind,now,latest=false){
    const peer=peers.get(id);
    if(peer?.kind!==kind||peer.leftAt!==undefined||peer.awaitingPose||
      !peer.timeline.latest||peer.timeline.age(now)>2500)return;
    // Rendering uses the buffered pose. A new free launch needs the most recent
    // carrier measurement after loading finishes.
    const {left,right,fraction}=latest?{left:peer.timeline.latest.data,right:peer.timeline.latest.data,fraction:0}:
      peer.timeline.at(now);
    if(right[216]!==1)return;
    interpolateRigidPose(carrierPosition,carrierRotation,carrierTarget,carrierTurn,216,left,right,fraction);
    hullEuler.setFromQuaternion(carrierRotation,'ZYX');
    const {x,y,z}=carrierPosition,yaw=hullEuler.z,heel=hullEuler.x,pitch=hullEuler.y;
    const {x:qx,y:qy,z:qz,w:qw}=carrierRotation;
    let ve=0,vn=0,vu=0,we=0,wn=0,wu=0;
    const span=peer.timeline.motionSpan(left,right);
    if(span&&span.from[216]===1&&span.to[216]===1){
      const {from,to,dt}=span;
      ve=(to[217]-from[217])/dt;vn=(to[218]-from[218])/dt;vu=(to[219]-from[219])/dt;
      // SLERP has constant world angular velocity through each snapshot interval.
      carrierTurn.fromArray(to,220).normalize().multiply(carrierRotation.fromArray(from,220).normalize().invert());
      const norm=Math.hypot(carrierTurn.x,carrierTurn.y,carrierTurn.z);
      if(norm>1e-8){
        const rate=Math.sign(carrierTurn.w||1)*2*Math.atan2(norm,Math.abs(carrierTurn.w))/(norm*dt);
        we=carrierTurn.x*rate;wn=carrierTurn.y*rate;wu=carrierTurn.z*rate;
      }
    }
    const cy=Math.cos(yaw),sy=Math.sin(yaw);
    const rollRate=(cy*we+sy*wn)/Math.max(.0001,Math.cos(pitch));
    const pitchRate=cy*wn-sy*we,yawRate=wu+Math.sin(pitch)*rollRate;
    return {id,kind,hull:kind==='motorboat'?3:0,player:true,x,y,z,qw,qx,qy,qz,yaw,heel,pitch,ve,vn,vu,we,wn,wu,rollRate,pitchRate,yawRate};
  }
  function liftCarrier(id,now,latest=false){return rigidPose(id,'motorboat',now,latest);}
  function collisionBodies(kind,position,now,rows,exclude,liftStates){
    rows.fill(0);liftStates?.fill(0);
    if(!position)return;
    let offset=0;
    for(const [id,peer] of peers){
      if(peer.kind!==kind||id===exclude||offset+14>rows.length)continue;
      if(kind==='sub'){
        if(lifts.local.rider===id)continue;
        let carried=false;
        for(const state of lifts.remote.values())if(state.rider===id){carried=true;break;}
        if(carried)continue;
      }else if(selfId&&lifts.remote.get(id)?.rider===selfId)continue;
      const body=rigidPose(id,kind,now,true);
      if(!body||Math.hypot(position.x-body.x,position.y-body.y,position.z-body.z)>12)continue;
      const {x,y,z,qw,qx,qy,qz,ve,vn,vu,we,wn,wu}=body;
      // A spawn/disconnect discontinuity cannot supply a physical relative velocity.
      if(![x,y,z,qw,qx,qy,qz,ve,vn,vu,we,wn,wu].every(Number.isFinite)||Math.hypot(ve,vn,vu)>18)continue;
      if(liftStates){
        const lift=lifts.remote.get(id),index=2*(offset/14);
        liftStates[index]=lift?.level??0;liftStates[index+1]=lift?.rate??0;
      }
      // Contact runs on the physics clock. Advance at most one transmit
      // interval from the last measurement while waiting for its successor.
      const dt=Math.min(.1,Math.max(0,.001*peer.timeline.age(now)));
      carrierRotation.set(qx,qy,qz,qw);
      const spin=Math.hypot(we,wn,wu);
      if(spin>1e-8){
        carrierTarget.set(we/spin,wn/spin,wu/spin);
        carrierRotation.premultiply(carrierTurn.setFromAxisAngle(carrierTarget,spin*dt));
      }
      rows.set([1,x+dt*ve,y+dt*vn,z+dt*vu,carrierRotation.w,carrierRotation.x,
        carrierRotation.y,carrierRotation.z,ve,vn,vu,we,wn,wu],offset);offset+=14;
    }
  }
  function vessels(now){
    const result=[];
    for(const [id,peer] of peers){
      if(peer.leftAt!==undefined||peer.awaitingPose||!peer.timeline.latest||peer.timeline.age(now)>2500)continue;
      const {peerHullClass:hull,peerPose}=peer.vehicle.capabilities;
      const rigid=peerPose==='rigid',aircraft=peer.vehicle.category==='aircraft';
      const d=peer.timeline.latest.data,k=rigid?(aircraft?225:217):0;
      let ve=k?0:d[212],vn=k?0:d[213],yaw=d[2],heel=d[4],pitch=d[5],yawRate=k?0:d[214];
      if(rigid&&!aircraft){
        hullEuler.setFromQuaternion(hullQuarter.fromArray(d,k+3),'ZYX');
        yaw=hullEuler.z;heel=hullEuler.x;pitch=hullEuler.y;
        const old=peer.timeline.samples.at(-2),dt=old?(peer.timeline.latest.sent-old.sent)*.001:0;
        if(dt>.005&&dt<1){
          ve=(d[k]-old.data[k])/dt;vn=(d[k+1]-old.data[k+1])/dt;
          hullEuler.setFromQuaternion(hullQuarter.fromArray(old.data,k+3),'ZYX');
          const angle=yaw-hullEuler.z;
          yawRate=Math.atan2(Math.sin(angle),Math.cos(angle))/dt;
        }
      }
      result.push({id,kind:peer.kind,player:true,x:d[k],y:d[k+1],z:d[k+(k?2:3)],hull,yaw,heel,pitch,yawRate,ve,vn,rig:peerRig(peer,now),rank:sailCollisionRank(id)});
    }
    return result;
  }
  function sendDuckFootstep({x,y,worldHeight,wood},load){
    if(participants.size)duckFootstepChannel?.send([x,y,worldHeight,Boolean(wood),load]).catch(()=>{});
  }
  function detachView(){
    setResetHandler(undefined);
    status=weather=crew=laps=onImagingHit=chat=onFinish=onKicked=onDuckFootstep=undefined;
  }
  function attachView(bindings){
    ({scene,status,weather,crew,laps,onImagingHit,chat,onFinish,onKicked,onDuckFootstep}=bindings);
    repositoryModels.attachScene(scene);
    for(const peer of peers.values()){
      for(const part of [peer.mesh?.group,peer.sub,peer.drone,peer.motorboat,peer.whaler?.group]){
        if(part)scene.add(part);
      }
    }
    connectLeaderboard();
    if(weatherRows)weather?.apply(Object.fromEntries(Object.entries(weatherRows).map(([key,row])=>[key,row[2]])));
    report();
    reportKick();
  }
  function resumeClock(phase){
    retainedOffset=phase;
    seaClock?.resume(phase);
    lastPoseTime=lastPoseKind=undefined;
    lastWakeStamp=-Infinity;
  }
  function seatRemoteRiders(localCruiser){
    function seat(carrier,lift){
      const peer=peers.get(lift.rider);
      if(!carrier?.visible||!peer?.sub?.visible)return;
      seatRider(T,peer.sub,carrier,lift.level,measuredPoseInCarrier(T,carrier,lift));
    }
    if(lifts.local.rider)seat(localCruiser,lifts.local);
    for(const [id,lift] of lifts.remote)if(lift.rider)seat(peers.get(id)?.motorboat,lift);
  }
  function nameplateSubject(id,kind,now){
    if(!participants.has(id))return;
    const peer=peers.get(id);
    if(kind==='microduck'){
      const anchor=playerPositions.get(id);
      if(anchor&&now-anchor.arrival<2000&&anchor.stamp*1000>=(peer?.timeline.latest?.sent??0))return anchor.position;
    }
    if(peer?.vehicle.id!==kind||peer.awaitingPose||peer.timeline.age(now)>2500)return;
    if(peer.kind==='boat')return peer.mesh?.group;
    if(peer.kind==='whaler')return peer.whaler?.group;
    return peer[peer.kind];
  }
  function playerAnchor(id,latest){
    const anchor=playerPositions.get(id),kind=controlPolicies.get(id)?.[0];
    if(kind)return ['microduck','whale','shark','manta','diver','gull'].includes(kind)?anchor:undefined;
    return anchor&&(!latest||anchor.stamp*1000>=latest.sent-650)?anchor:undefined;
  }
  function peerDistance(id,now){
    const local=now-lastPositionSend<=650?localAnchor:localPosePosition;
    if(!local)return;
    const peer=peers.get(id),latest=peer?.timeline.latest,anchor=playerAnchor(id,latest);
    if(anchor)return local.distanceTo(anchor.position);
    if(!latest)return;
    const {data}=latest;
    if(peer.kind==='boat')return Math.hypot(local.x-data[0],local.y-data[1],local.z-data[3]);
    const offset=peer.kind==='drone'?225:217;
    return Math.hypot(local.x-data[offset],local.y-data[offset+1],local.z-data[offset+2]);
  }
  function overdueNearbyPoseSlots(id,now){
    if(!(peerDistance(id,now)<=80))return 0;
    const peer=peers.get(id),latest=peer?.timeline.latest;
    const anchor=playerAnchor(id,latest);
    if(anchor)return anchor.deadline.overdue(now);
    return latest&&!peer.awaitingPose?peer.timeline.receiveDeadline.overdue(now):0;
  }
  function networkPerformance(now){
    let pingMs,poseAgeMs,nearbyPeers=0,missedSlots=0,overdueSlots=0;
    const recentStart=now-2000;
    for(const id of participants){
      const ping=npc.peerPingMs(id,now);
      if(Number.isFinite(ping))pingMs=Math.max(pingMs??0,ping);
      if(!(peerDistance(id,now)<=80))continue;
      const peer=peers.get(id),timeline=peer?.awaitingPose?undefined:peer?.timeline;
      const anchor=playerAnchor(id,timeline?.latest);
      const deadline=anchor?.deadline??timeline?.receiveDeadline;
      if(!Number.isFinite(deadline?.lastArrival))continue;
      nearbyPeers++;
      poseAgeMs=Math.max(poseAgeMs??0,now-deadline.lastArrival);
      const overdue=deadline.overdue(now);
      overdueSlots+=overdue;
      missedSlots+=overdue-deadline.overdue(recentStart);
      for(const gap of deadline.receiveGaps)if(gap.endMs>=recentStart){
        missedSlots+=gap.missedSlots-deadline.missedSlots(recentStart-gap.startMs);
      }
    }
    return {peerCount:participants.size,nearbyPeers,pingMs,poseAgeMs,missedSlots,overdueSlots};
  }
  async function diagnostics(){
    const active=room;
    if(!active)return null;
    const summary=await active.diagnostics();
    if(room!==active)return null;
    const now=performance.now(),late=poseLateness.slice().sort((a,b)=>a-b);
    const pendingSlots=Number.isFinite(nextPoseAt)?Math.max(0,Math.floor((now-nextPoseAt)/posePeriod)):0;
    const poses={periodMs:posePeriod,sent:poseCount,missed:missedPoseSlots+pendingSlots,pendingSlots,p95LateMs:late[Math.ceil(.95*late.length)-1],
      lastSendMs:lastPoseSent===undefined?undefined:now-lastPoseSent};
    return {...summary,poses,paths:summary.paths.map(path=>{
      const peer=peers.get(path.id),distanceM=peerDistance(path.id,now);
      const nearby=distanceM!==undefined&&distanceM<=80;
      const timeline=peer?.awaitingPose?undefined:peer?.timeline;
      const latest=timeline?.latest,anchor=playerAnchor(path.id,latest);
      const pose=anchor?anchor.deadline.diagnostics(now):latest?timeline.diagnostics(now):undefined;
      return {...path,name:playerName(path.id),distanceM,nearby,pose};
    }),
      turn:active.turnStatus(),failure:failedPeers.size?connectionIssue:undefined};
  }
  function syncCourse(now,race){
    if(!room)return;
    if(!npc.host){
      nextCourseSend=-Infinity;
      return sharedCourse;
    }
    sharedCourse=undefined;
    if(!participants.size||now<nextCourseSend)return;
    const frame=raceCourseFrame(race);
    if(frame){
      nextCourseSend=now+100;
      room.publishCourse(frame);
    }
  }
  return {duckRadio,sendDuckFootstep,repositoryModels,diagnostics,networkPerformance,overdueNearbyPoseSlots,measureBandwidth:enabled=>room?.measureBandwidth(enabled),lifts,liftCarrier,collisionBodies,seatRemoteRiders,nameplateSubject,join,leave,recover:()=>room?.recover(),setResetHandler,resetFleet,poseDue,publishPose,publishAnchor,frame,sendChat,sendEncounter,receiveEncounter,recordFinish,fleetNumber,playerName,setPlayerName,npcName,raceWinner:finishes.get,syncCourse,hostCruiser:()=>peers.get(npc.owner)?.cruiser,detachView,attachView,resumeClock,get connected(){return Boolean(room);},get peerCount(){return participants.size;},setPenalty(turns){
    if(ourPenalty!==turns){ourPenalty=turns;lastPenaltySend=-Infinity;}
  },setRaceLeg(leg){ourRaceLeg=leg;},
  // The room is listed but no peer has connected (fleet-peer-expectation.mjs): tell the player as for a failed join.
  setUnanswered(value){
    if(!room||value===unanswered)return;
    unanswered=value;
    // Clearing it puts back what was shown before (e.g. 'Rediscovering peers') while no peer is connected.
    if(value){beforeUnanswered=connectionIssue;if(!participants.size)connectionIssue=unansweredText[turnLoads?0:1];}
    // Only while the unanswered message is still showing: a newer status (e.g. a recovery's) stays.
    else if(!failedPeers.size&&unansweredText.includes(connectionIssue))connectionIssue=participants.size?'':beforeUnanswered;
    report();
  },setControlPolicy,lamps,cruisers,whalers,drones,submarines,imagingHit,contacts,rotorWakes,droneContacts,nearbyDeck,nearbyDecks,npc,vessels,players,contactPeers,contactTilts,contactRigs,collisionRank,drawRigContacts,get hasPeers(){return participants.size>0;},needsTraffic(periodic){return trafficChanged || (periodic && boatCount>0);},seaTime,changeWeather,windAnchor,wakeSources,setWakeReception,get wantsWakeSource(){return !!room && participants.size>wakeOptOut.size;},get visible(){return [...peers.values()].filter(peer=>peer.mesh?.group.visible||peer.drone?.visible||peer.motorboat?.visible||peer.whaler?.group.visible||peer.sub?.visible).length;}};
}
