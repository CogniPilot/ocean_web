import {registerModelContacts,nearbyModelCapsules} from './model-contacts.mjs';
import {towelOrigin} from './boardwalk-towel.mjs';
import {addSpawnedModel} from './model-spawn.mjs';
import {createProfiledWorker} from './worker-profile.mjs';
import {loadMicroduckModel} from './microduck-model.mjs';
import {openPolicyActor} from './live-policy-actor.mjs';
import {getAppliedPolicy} from './live-training-tasks.mjs';
import {walkCommand,walkFeatures} from './microduck-training.mjs';
import {microduckDt,microduckWalkingBatch} from './microduck-physics.mjs';
import {boardwalkSurfaceFromLayout,microduckSurface,microduckTipped,taxiDeckHeight} from './microduck-ground.mjs';

const actionKeys={KeyC:'sit',KeyT:'sit',KeyK:'kick',KeyQ:'kickLeft',KeyE:'kickRight',KeyZ:'rollers'};
const fastKeys=['ShiftLeft','ShiftRight'];
const keys=new Set(['KeyW','KeyA','KeyS','KeyD','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight',...fastKeys,...Object.keys(actionKeys)]);
const behaviorLabels={falling:'MicroDuck fell',settle:'Waiting to stand',stand:'Getting up',down:'Resting before another stand-up attempt',
  wet:'MicroDuck is in the water · Menu → Respawn',balance:'Preparing to sit',
  sit:'Sitting · C stand',rise:'Standing up',skateSeat:'Crouched on skates',kick:'Kicking',crouch:'Crouch-glide'};
const behaviorMotions={falling:'hold',settle:'hold',stand:'stand',down:'hold',wet:'hold',
  balance:'sit',sit:'sit',rise:'sit',crouch:'crouch',skateSeat:'crouch'};

export function boardwalkSurface(group,roof,site){
  let layout;
  group.traverse(object=>{if(object.userData.centerline)layout=object.userData;});
  const {centerline,deckHeight,halfWidth,helipadSpurBounds,deckNormals}=layout;
  const terrain={layout:{centerline,deckHeight,halfWidth,helipadSpurBounds,deckNormals,towel:site&&towelOrigin(site)},roof};
  return {...boardwalkSurfaceFromLayout(terrain.layout,roof),terrain};
}

export async function playMicroduck(T,scene,site,walk,ground,footstep,canAdvance,signal,controller,rollers=false,positionServo=false){
  const robot=await loadMicroduckModel(T);
  if(rollers){
    try{await robot.prepareRollers(signal);}
    catch(error){robot.dispose();throw error;}
  }
  if(signal.aborted){robot.dispose();throw signal.reason;}
  site={...site};
  let ride,landedOn,deckFrame,ropeOffer,touchGrab=false,alertUntil=0;
  const beakPoint=new T.Vector3();
  let top=walk.heightAt(site.x,site.y)??walk.deckHeight;
  const subject=new T.Group(),pressed=new Set();
  addSpawnedModel(scene,robot.group);scene.add(subject);
  let viewSignal,mayStep,reportStep,onActuatorChange,requestedServo;
  const stepping=()=>!viewSignal?.aborted&&canAdvance();
  const worker=createProfiledWorker(new URL('./microduck-worker.mjs',import.meta.url),"MicroDuck");
  let state,drawnState,start,preparing=false,failure,modeError,next=0,speed=0,requestedAction;
  let behavior='walk',behaviorStart=0,tippedAt,uprightSince,kick='kickLeft';
  const songHead=new Float64Array(4),drawnHead=new Float64Array(4);
  let musicMouth=0,singingMouth=0,singingPart,choraleTarget,choraleSlot,choraleRank,seatedNear;
  let unregisterContacts;
  function joinContacts(){
    unregisterContacts?.();
    unregisterContacts=registerModelContacts(scene,subject,{frame:robot.group,center:subject.position,radius:.34,capsules:()=>state?.selfShapes,
      spheres:()=>state?.groundShapes,time:()=>state?.time});
  }
  joinContacts();
  let mouth=0,mouthTime,touchForward=0,touchTurn=0;
  const planted=[false,false],lastStrike=[-Infinity,-Infinity];
  let policyActor,loadingPolicy;
  let lastReplyAt;
  const requests=[];
  function setController(next){
    pressed.clear();touchForward=touchTurn=0;
    requestedAction=undefined;
    leaveChoraleSeat();
    seatedNear=choraleTarget=undefined;
    controller=next;
    if(controller&&['balance','sit','crouch'].includes(behavior))enter(behavior==='crouch'?'walk':'rise');
    if(!controller&&!loadingPolicy)loadingPolicy=openPolicyActor().then(value=>{policyActor=value;})
      .catch(error=>console.warn('MicroDuck policy corrections:',error));
  }
  setController(controller);
  const ready=new Promise((resolve,reject)=>{
    worker.onmessage=({data})=>{
      if(failure)return;
      const replyAt=performance.now();
      const request=data.batchMore?requests[0]:requests.shift();
      const wallMs=replyAt-(data.batchIndex>0?lastReplyAt:request?.sentAt??replyAt);
      lastReplyAt=replyAt;
      if(data.error){
        if(data.recoverable){
          modeError=data.error;
          if(request?.servoSwitch)onActuatorChange?.(Boolean(state.positionServo));
          return;
        }
        failure=data.error;reject(Error(failure));return;
      }
      if(data.skipped){
        next-=1000*request.steps*microduckDt/clockRate;
        if(timer!==undefined)tick();
        return;
      }
      const dt=data.time-(state?.time??0);
      if(data.batchMore===false&&request?.endsAt>data.time){
        next-=1000*(request.endsAt-data.time)/clockRate;
      }
      speed=dt>0 ? .84*speed+.16*Math.hypot(data.rig[0]-state.rig[0],data.rig[1]-state.rig[1])/dt : 0;
      state=data;
      if(request?.servoSwitch)onActuatorChange?.(Boolean(data.positionServo));
      if(!start){
        start=data.rig.slice(0,2);
        robot.group.position.set(site.x-start[0],site.y-start[1],top);
      }
      const [x,y,z]=data.rig;
      if(dt<=0){
        enter('walk');tippedAt=uprightSince=undefined;kick='kickLeft';
        planted.fill(false);lastStrike.fill(-Infinity);
      }else updateBehavior(surface(x,y,z),z,data.rig[11]);
      if(dt>0&&!data.rollers&&stepping()){
        for(let i=0;i<2;i++){
          const load=data.soleForces[i];
          if(load<.18)planted[i]=false;
          if(load<.72||planted[i])continue;
          planted[i]=true;
          if(data.time-lastStrike[i]<.12)continue;
          lastStrike[i]=data.time;
          const contact=surface(...data.probes.subarray(i*3,i*3+3));
          if(contact.worldHeight>=0)footstep(contact,load);
        }
      }
      subject.position.set(site.x+x-start[0],site.y+y-start[1],top+z+.05);
      reportStep?.({time:data.time,dt,wallMs,serviceMs:data.serviceMs,rollers:!!data.rollers,motion:data.motion});
      if(data.groundShapes||data.selfShapes)subject.userData.microduckCollision={
        time:data.time,origin:robot.group.position,groundShapes:data.groundShapes,
        drawGroundHulls:data.fittedGround?robot.drawGroundHulls:undefined,
        headGroundWire:data.headGroundWire,selfShapes:data.selfShapes,status:data.selfContactStatus,
        wheelPose:data.wheelPose,wheelDimensions:data.wheelDimensions
      };
      resolve();
      if(timer!==undefined)tick();
    };
    worker.onerror=event=>{failure=event.message||'MicroDuck physics worker failed';reject(Error(failure));};
  });
  function send(request,endsAt){
    if(request.twist&&(ride||deckFrame))request.transport={base:robot.group.position.toArray(),support:ride?.floor,deck:deckFrame};
    if(request.twist)request.modelCapsules=nearbyModelCapsules(scene,subject,subject.position,.36);
    requests.push({sentAt:performance.now(),endsAt,steps:request.steps,servoSwitch:request.positionServo!==undefined});
    worker.postMessage(request);
  }
  send({rollers,positionServo,warmAlternate:!controller,terrain:{...walk.terrain,shelfSamples:globalThis.harborBed?.shelf.samples,obstacles:walk.obstacles,site:{x:site.x,y:site.y},top}});
  const clear=()=>{pressed.clear();touchForward=touchTurn=0;};
  window.addEventListener('keydown',event=>{
    if(controller||viewSignal?.aborted||!keys.has(event.code)||event.ctrlKey||event.metaKey||event.altKey||document.querySelector('dialog[open]:not(.ground-station-side)')||
       event.target.closest?.('input,textarea,select,[contenteditable]'))return;
    if(event.code==='Space'&&event.target.closest?.('button,summary,a,[role=button]'))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(Object.hasOwn(actionKeys,event.code)){if(!event.repeat)requestedAction=actionKeys[event.code];}
    else pressed.add(event.code);
  },{signal,capture:true});
  window.addEventListener('keyup',event=>pressed.delete(event.code),{signal,capture:true});
  window.addEventListener('blur',clear,{signal});
  document.addEventListener('visibilitychange',clear,{signal});
  document.addEventListener('focusin',event=>{
    if(event.target.closest?.('input,textarea,select,dialog,[contenteditable]'))clear();
  },{signal});
  let timer,deadlineTimer,clockRate=1;
  signal.addEventListener('abort',()=>{
    clearInterval(timer);
    clearTimeout(deadlineTimer);
    unregisterContacts?.();worker.terminate();scene.remove(robot.group,subject);
    robot.dispose();
  },{once:true});
  await ready;
  function beak(){return robot.tofMount.localToWorld(beakPoint.set(.025,0,0));}
  function shift(x,y,z){
    robot.group.position.x+=x;robot.group.position.y+=y;robot.group.position.z+=z;
    site.x+=x;site.y+=y;top+=z;subject.position.x+=x;subject.position.y+=y;subject.position.z+=z;
  }
  return {subject,
    setTouchGrab(value){touchGrab=value;},
    riderReport(){
      const point=beak(),floor=surface(...state.rig.subarray(0,3)).worldHeight;
      return {beak:point.toArray(),beakHeight:ride?.height??Math.max(.08,Math.min(.45,point.z-floor)),
        grab:Boolean(controller||touchGrab||pressed.has('Space'))};
    },
    taxi(frame,deck){
      if(ropeOffer&&frame?.phase!==3&&frame?.phase!==4&&frame?.phase!==5)touchGrab=false;
      ropeOffer=frame?.phase===3;
      if(frame?.phase===4||frame?.phase===5){
        if(!ride){
          const floor=surface(...state.rig.subarray(0,3));
          ride={floor:floor.height,height:Math.max(.08,Math.min(.45,beak().z-floor.worldHeight))};
        }
        const p=beak();shift(frame.east-p.x,frame.north-p.y,frame.height-frame.rope-p.z);
        landedOn=undefined;
      }else{
        if(ride){
          const p=beak();
          if(Math.hypot(p.x-deck[0],p.y-deck[1])<.6&&Math.abs(p.z-deck[2])<.7){
            shift(deck[0]-p.x,deck[1]-p.y,deck[2]+ride.height-p.z);
            landedOn=deck;
          }
          ride=undefined;touchGrab=false;
        }
        if(landedOn){
          if(taxiDeckHeight(landedOn,subject.position.x,subject.position.y)===undefined)landedOn=undefined;
          else{
            const dx=subject.position.x-landedOn[0],dy=subject.position.y-landedOn[1];
            const yaw=deck[3]-landedOn[3],c=Math.cos(yaw),s=Math.sin(yaw);
            const x=c*dx-s*dy,y=s*dx+c*dy;
            shift(deck[0]+x-subject.position.x,deck[1]+y-subject.position.y,
              deck[2]+deck[4]*x+deck[5]*y-landedOn[2]-landedOn[4]*dx-landedOn[5]*dy);
            landedOn=deck;
          }
        }
      }
      // The worker needs the new world registration even after disembarking.
      if(ride||landedOn||deckFrame)deckFrame=deck;
    },
    get hasTaxiFrame(){return !!deckFrame;},
    hearEvent(){alertUntil=performance.now()+1400;},
    get ropeOffered(){return ropeOffer;},
    setMusicMouth(open){musicMouth=open;},tofMount:robot.tofMount,acceptTof(frame){worker.postMessage({tof:frame});},setController,setProfileName:worker.setProfileName,setSingingMouth(value,part,head){
      singingMouth=value;singingPart=part;
      if(head)songHead.set(head);else songHead.fill(0);
    },
    get choraleActivity(){return singingPart?'Singing '+singingPart:choraleTarget?'Approaching singer':undefined;},
    setChoraleTarget(target,slot,rank){
      choraleTarget=controller?target:undefined;
      choraleSlot=slot;choraleRank=rank;
      if(seatedNear&&(!choraleTarget||Math.hypot(target.x-seatedNear.x,target.y-seatedNear.y)>.48)){
        leaveChoraleSeat();
      }
    },
    get seatedForChorale(){return !!seatedNear&&(behavior==='sit'||behavior==='skateSeat')&&state.time-behaviorStart>.65;},
    get positionServo(){return Boolean(state.positionServo);},
    setPositionServo(enabled){requestedServo=enabled;},
    setTouchDrive(forward,turn){touchForward=forward;touchTurn=turn;},get rollers(){return Boolean(state.rollers);},get failed(){return Boolean(failure);},clock:()=>state?.time,setClockRate(rate){
    if(rate===clockRate)return;
    clockRate=rate;next=0;
    clearTimeout(deadlineTimer);deadlineTimer=undefined;
    if(timer!==undefined)tick();
  },attachView(view){
    ({scene,ground,footstep,canAdvance,signal:viewSignal}=view);
    ({mayStep,reportStep,onActuatorChange}=view);
    addSpawnedModel(scene,robot.group);scene.add(subject);joinContacts();
    clear();
  },startClock(){
    if(timer===undefined)timer=setInterval(tick,8);
  },draw(now){
    if(state!==drawnState){
      robot.pose(state.rig);
      robot.rollerPose(state.wheelPose,drawnState&&drawnState.rollers!==state.rollers?scene:undefined);
      drawnState=state;
    }
    const dt=Math.min(.10,(now-(mouthTime??now))/1000),target=ride?0:ropeOffer&&controller?1:singingPart?singingMouth:Math.max(musicMouth,Number(touchGrab||pressed.has('Space')));
    mouthTime=now;
    mouth+=(target-mouth)*-Math.expm1(-dt/(singingPart?.09:target?.026:.038));
    const attentive=now<alertUntil&&!singingPart&&!ride&&!ropeOffer;
    if(singingPart||attentive||drawnHead.some(v=>v!==0)){
      const alpha=-Math.expm1(-dt/.09);
      for(let i=0;i<4;i++){
        const targetAngle=attentive&&i===1?.12:songHead[i];
        drawnHead[i]+=(targetAngle-drawnHead[i])*alpha;
        if(!singingPart&&Math.abs(drawnHead[i])<.0001)drawnHead[i]=0;
      }
      robot.setSingingHead(state.rig,drawnHead);
    }
    robot.setMouth(mouth);
  },status(){
    const keys=state.rollers?'W/S skate · A/D turn · C crouch · Space mouth · Z walk':
      'W/S walk · A/D turn · Shift 2× · C sit · Q/E kick · Space mouth · Z skates';
    if(failure||modeError)return failure??modeError;
    if(ride)return 'RDD2 rope taxi · holding with beak';
    if(ropeOffer)return 'RDD2 rope nearby · hold Space or tap Grab rope';
    const activity=behaviorLabels[behavior]??keys;
    if(singingPart)return 'Singing '+singingPart+' · '+activity;
    return behaviorLabels[behavior]??speed.toFixed(2)+' m/s · '+keys;
  }};
  function leaveChoraleSeat(){
    if(!seatedNear)return;
    seatedNear=undefined;
    if(behavior==='balance'||behavior==='sit')enter('rise');
    if(behavior==='skateSeat')enter('walk');
  }
  function enter(nextBehavior){
    behavior=nextBehavior;
    behaviorStart=state.time;
  }
  // Pollen's fall debounce, settle and upright confirmation use simulation time.
  function updateBehavior(support,z,up){
    const time=state.time,elapsed=time-behaviorStart,aboveGround=z-support.height;
    const tipped=microduckTipped(up,aboveGround,['walk','kick','kickPause'].includes(behavior));
    if(top+z<=0){if(behavior!=='wet')enter('wet');return;}
    if(behavior==='wet')enter('falling');
    if(behavior==='down'){if(elapsed>=2)enter('settle');return;}
    if(behavior==='falling'){
      if(aboveGround<.16||state.soleForces.some(load=>load>.5))enter('settle');
    }else if(behavior==='settle'){
      if(elapsed>=.30){uprightSince=undefined;enter('stand');}
    }else if(behavior==='stand'){
      const weightOnFeet=state.soleForces[0]+state.soleForces[1]>1;
      if(up>.85&&aboveGround>.065&&weightOnFeet)uprightSince??=time;
      else uprightSince=undefined;
      if(uprightSince!==undefined&&time-uprightSince>=1){tippedAt=undefined;enter('walk');}
      else if(elapsed>=6)enter('down');
    }else{
      if(tipped)tippedAt??=time;
      else tippedAt=undefined;
      if(tippedAt!==undefined&&time-tippedAt>=.2)enter('falling');
      else if(behavior==='balance'&&elapsed>=.8)enter('sit');
      else if(behavior==='rise'&&elapsed>=2)enter('walk');
      else if(behavior==='kick'&&elapsed>=.5){kick=kick==='kickLeft'?'kickRight':'kickLeft';enter('kickPause');}
      else if(behavior==='kickPause'&&elapsed>=.4)enter('walk');
      else if(behavior==='crouch'&&elapsed>=3.5)enter('walk');
    }
  }
  function surface(localX,localY,localZ){
    const sample=microduckSurface(walk,ground,site,start,top,localX,localY,localZ);
    const z=ride?ride.floor+top:taxiDeckHeight(deckFrame,sample.x,sample.y);
    if(z!==undefined&&z>sample.worldHeight-.05)return {...sample,height:z-top,worldHeight:z,wood:true};
    return sample;
  }
  function walkTwist(){
    if(ride||ropeOffer&&controller||landedOn&&controller)return [0,0,0];
    if(controller){
      const heading=Math.atan2(state.rig[6],state.rig[3]);
      return controller({position:subject.position,heading,time:state.time,choraleTarget,choraleSlot,choraleRank,
        sitNearby(){
          if(behavior!=='walk'||!choraleTarget)return;
          seatedNear={x:choraleTarget.x,y:choraleTarget.y};
          enter(state.rollers?'skateSeat':'balance');
        }});
    }
    const up=pressed.has('KeyW')||pressed.has('ArrowUp'),back=pressed.has('KeyS')||pressed.has('ArrowDown');
    const left=pressed.has('KeyA')||pressed.has('ArrowLeft'),right=pressed.has('KeyD')||pressed.has('ArrowRight');
    const forward=Math.max(-1,Math.min(1,Number(up)-Number(back)+touchForward));
    const turn=Math.max(-1,Math.min(1,Number(left)-Number(right)+touchTurn));
    if(state.rollers)return [(forward>=0?.6:.5)*forward,0,.3*turn];
    let twist=[(forward>=0?.30:.35)*forward,0,1.4*turn];
    const checkpoint=getAppliedPolicy('microduck');
    if(checkpoint&&policyActor&&twist.some(Boolean))
      twist=walkCommand(twist,policyActor.decide(checkpoint.weights,walkFeatures(twist),undefined,0,true));
    if(fastKeys.some(key=>pressed.has(key)))return twist.map(value=>2*value);
    return twist;
  }
  function tick(){
    if(preparing||failure||!stepping()||requests.length>1)return;
    const inFlight=requests[0];
    if(requestedServo!==undefined){
      if(inFlight)return;
      const enabled=requestedServo;
      requestedServo=undefined;modeError=undefined;
      if(enabled!==Boolean(state.positionServo)){send({positionServo:enabled});return;}
    }
    const walking=behavior==='walk'&&!controller&&!state?.rollers&&tippedAt===undefined&&!requestedAction;
    // Queue one continuation while the worker finishes the current walk batch.
    // Wait until at most two steps remain, then reserve under the same clock limit.
    if(inFlight&&(!walking||inFlight.endsAt===undefined||inFlight.endsAt-state.time>2*microduckDt+1e-9))return;
    const now=performance.now();
    if(now<next){
      if(deadlineTimer===undefined)deadlineTimer=setTimeout(()=>{
        deadlineTimer=undefined;tick();
      },next-now);
      return;
    }
    const action=requestedAction;
    requestedAction=undefined;
    if(action==='rollers'){
      if(behavior!=='walk'||tippedAt!==undefined||state.rig[11]<.85)return;
      modeError=undefined;
      if(state.rollers){send({rollers:false});return;}
      preparing=true;
      robot.prepareRollers(signal).then(()=>{if(!signal.aborted)send({rollers:true});}).catch(error=>{
        if(!signal.aborted)modeError=error.message;
      }).finally(()=>{preparing=false;});
      return;
    }
    const from=inFlight?.endsAt??state.time;
    if(mayStep&&!mayStep(from+microduckDt)){
      requestedAction=action;
      return;
    }
    if(action==='sit'){
      if(behavior==='walk'&&tippedAt===undefined)enter(state.rollers?'crouch':'balance');
      else if(behavior==='sit'||behavior==='balance')enter('rise');
      else if(behavior==='down')enter('settle');
    }else if(!state.rollers&&(action==='kick'||action==='kickLeft'||action==='kickRight')&&behavior==='walk'&&tippedAt===undefined){
      if(action!=='kick')kick=action;
      enter('kick');
    }
    const motion=behavior==='kick'?kick:behaviorMotions[behavior]??'walk';
    const phase=(state.time-behaviorStart)*2*Math.PI/5;
    const twist=behavior==='walk'&&tippedAt===undefined?walkTwist():behavior==='crouch'?[Math.cos(phase),Math.sin(phase),0]:
      [Number(behavior==='sit'),0,0];
    let steps=1;
    // Accelerated manual walking can reuse the same helm input for a short run.
    // Terrain and obstacle inputs are still sampled from every committed pose.
    if(walking&&clockRate>1){
      while(steps<microduckWalkingBatch&&(!mayStep||mayStep(from+(steps+1)*microduckDt)))steps++;
    }
    const endsAt=from+steps*microduckDt;
    send({twist,motion,steps,continueAt:inFlight?from:undefined},walking?endsAt:undefined);
    const period=1000*microduckDt/clockRate;
    next=Math.max(now-period,next)+steps*period;
  }
}
