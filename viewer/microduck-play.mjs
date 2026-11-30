import {loadMicroduckModel} from './microduck-model.mjs';
import {openPolicyActor} from './live-policy-actor.mjs';
import {getAppliedPolicy} from './live-training-tasks.mjs';
import {walkCommand,walkFeatures} from './microduck-training.mjs';
import {microduckDt} from './microduck-physics.mjs';
import {islandObstacleInput} from './island-obstacles.mjs';

const actionKeys={KeyC:'sit',KeyT:'sit',KeyK:'kick',KeyQ:'kickLeft',KeyE:'kickRight',KeyZ:'rollers',KeyR:'reset'};
const fastKeys=['ShiftLeft','ShiftRight'];
const keys=new Set(['KeyW','KeyA','KeyS','KeyD','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight',...fastKeys,...Object.keys(actionKeys)]);
const behaviorLabels={falling:'MicroDuck fell',settle:'Waiting to stand',stand:'Getting up',down:'MicroDuck is down · C retry · R reset',
  rollerDown:'MicroDuck fell · R reset · Z walk',wet:'MicroDuck is in the water · R reset',balance:'Preparing to sit',
  sit:'Sitting · C stand',rise:'Standing up',kick:'Kicking',crouch:'Crouch-glide'};
const behaviorMotions={falling:'hold',settle:'hold',stand:'stand',down:'hold',rollerDown:'hold',wet:'hold',
  balance:'sit',sit:'sit',rise:'sit',crouch:'crouch'};

export function boardwalkSurface(group,roof){
  let layout;
  group.traverse(object=>{if(object.userData.centerline)layout=object.userData;});
  const {deckHeight,halfWidth,helipadSpurBounds}=layout,points=JSON.parse(layout.centerline);
  const segments=points.map(([x,y,z=deckHeight],i)=>{
    const [nx,ny,nz=deckHeight]=points[(i+1)%points.length],dx=nx-x,dy=ny-y;
    return {x,y,z,dx,dy,dz:nz-z,lengthSquared:dx*dx+dy*dy,
      xMin:Math.min(x,nx)-halfWidth,xMax:Math.max(x,nx)+halfWidth,
      yMin:Math.min(y,ny)-halfWidth,yMax:Math.max(y,ny)+halfWidth};
  });
  const normals=layout.deckNormals?JSON.parse(layout.deckNormals):segments.map(({dx,dy,lengthSquared})=>{
    const length=Math.sqrt(lengthSquared);return [dy/length,-dx/length];
  });
  const sections=points.map(([x,y,z=deckHeight],i)=>{
    const [nx,ny]=normals[i];
    return [-1,1].map(side=>[x+side*halfWidth*nx,y+side*halfWidth*ny,z]);
  });
  const wire=[];
  sections.forEach(([left,right],i)=>{
    const [nextLeft,nextRight]=sections[(i+1)%sections.length];
    wire.push(...left,...right,...left,...nextLeft,...right,...nextRight);
  });
  function rectangle(west,east,south,north,z){
    wire.push(west,south,z,east,south,z,east,south,z,east,north,z,east,north,z,west,north,z,west,north,z,west,south,z);
  }
  if(helipadSpurBounds)rectangle(...helipadSpurBounds,deckHeight);
  if(roof)rectangle(roof.x-roof.width/2,roof.x+roof.width/2,roof.y-roof.length/2,roof.y+roof.length/2,roof.height);
  function heightAt(x,y){
    if(roof&&Math.abs(x-roof.x)<=roof.width/2&&Math.abs(y-roof.y)<=roof.length/2)return roof.height;
    if(helipadSpurBounds){
      const [west,east,south,north]=helipadSpurBounds;
      if(x>=west&&x<=east&&y>=south&&y<=north)return deckHeight;
    }
    let nearest=halfWidth*halfWidth,height=null;
    for(const segment of segments){
      if(x<segment.xMin||x>segment.xMax||y<segment.yMin||y>segment.yMax)continue;
      const {x:sx,y:sy,z,dx,dy,dz,lengthSquared}=segment,rx=x-sx,ry=y-sy;
      const u=Math.min(1,Math.max(0,(rx*dx+ry*dy)/lengthSquared)),ex=rx-u*dx,ey=ry-u*dy;
      const d=ex*ex+ey*ey;
      if(d<=nearest){nearest=d;height=z+u*dz;}
    }
    return height;
  }
  return {deckHeight,heightAt,centerline:points,wire,contains:(x,y)=>heightAt(x,y)!==null};
}

export async function playMicroduck(T,scene,site,walk,ground,footstep,canAdvance,signal,controller,rollers=false){
  const robot=await loadMicroduckModel(T);
  if(rollers){
    try{await robot.prepareRollers(signal);}
    catch(error){robot.dispose();throw error;}
  }
  if(signal.aborted){robot.dispose();throw signal.reason;}
  const top=walk.heightAt(site.x,site.y)??walk.deckHeight;
  const subject=new T.Group(),pressed=new Set();
  scene.add(robot.group,subject);
  let viewSignal,mayStep,reportStep;
  const stepping=()=>!viewSignal?.aborted&&canAdvance();
  const worker=new Worker(new URL('./microduck-worker.mjs',import.meta.url),{type:'module'});
  let state,drawnState,start,pending=false,failure,modeError,next=0,speed=0,requestedAction,obstaclesAt;
  let behavior='walk',behaviorStart=0,tippedAt,uprightSince,kick='kickLeft';
  let mouth=0,mouthTime,touchForward=0,touchTurn=0;
  const planted=[false,false],lastStrike=[-Infinity,-Infinity];
  let policyActor,loadingPolicy;
  let sentAt;
  function setController(next){
    pressed.clear();touchForward=touchTurn=0;
    requestedAction=undefined;
    controller=next;
    if(controller&&['balance','sit','crouch'].includes(behavior))enter(behavior==='crouch'?'walk':'rise');
    if(!controller&&!loadingPolicy)loadingPolicy=openPolicyActor().then(value=>{policyActor=value;})
      .catch(error=>console.warn('MicroDuck policy corrections:',error));
  }
  setController(controller);
  const ready=new Promise((resolve,reject)=>{
    worker.onmessage=({data})=>{
      const wallMs=performance.now()-sentAt;
      pending=false;
      if(data.error){
        if(data.recoverable){modeError=data.error;return;}
        failure=data.error;reject(Error(failure));return;
      }
      const dt=data.time-(state?.time??0);
      speed=dt>0 ? .84*speed+.16*Math.hypot(data.rig[0]-state.rig[0],data.rig[1]-state.rig[1])/dt : 0;
      state=data;
      reportStep?.({time:data.time,dt,wallMs,serviceMs:data.serviceMs,rollers:!!data.rollers,motion:data.motion});
      if(!start){
        start=data.rig.slice(0,2);
        robot.group.position.set(site.x-start[0],site.y-start[1],top);
        obstaclesAt=islandObstacleInput(walk.obstacles,robot.group.position);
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
      if(data.groundShapes||data.selfShapes)subject.userData.microduckCollision={
        time:data.time,origin:robot.group.position,groundShapes:data.groundShapes,
        headGroundWire:data.headGroundWire,selfShapes:data.selfShapes,status:data.selfContactStatus,
        wheelPose:data.wheelPose,wheelDimensions:data.wheelDimensions
      };
      resolve();
      if(timer!==undefined)tick();
    };
    worker.onerror=event=>{failure=event.message||'MicroDuck physics worker failed';reject(Error(failure));};
  });
  const send=request=>{pending=true;sentAt=performance.now();worker.postMessage(request);};
  send({rollers,warmAlternate:!controller});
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
    worker.terminate();scene.remove(robot.group,subject);
    robot.dispose();
  },{once:true});
  await ready;
  return {subject,setController,setTouchDrive(forward,turn){touchForward=forward;touchTurn=turn;},get rollers(){return Boolean(state.rollers);},get failed(){return Boolean(failure);},clock:()=>state?.time,setClockRate(rate){
    if(rate===clockRate)return;
    clockRate=rate;next=0;
    clearTimeout(deadlineTimer);deadlineTimer=undefined;
    if(timer!==undefined)tick();
  },attachView(view){
    ({scene,ground,footstep,canAdvance,signal:viewSignal}=view);
    ({mayStep,reportStep}=view);
    scene.add(robot.group,subject);
    clear();
  },startClock(){
    if(timer===undefined)timer=setInterval(tick,8);
  },draw(now){
    if(state!==drawnState){
      robot.pose(state.rig);
      robot.rollerPose(state.wheelPose);
      drawnState=state;
    }
    const dt=Math.min(.10,(now-(mouthTime??now))/1000),target=Number(pressed.has('Space'));
    mouthTime=now;
    mouth+=(target-mouth)*-Math.expm1(-dt/(target?.026:.038));
    robot.setMouth(mouth);
  },status(){
    const keys=state.rollers?'W/S skate · A/D turn · C crouch · Space mouth · Z walk · R reset':
      'W/S walk · A/D turn · Shift 2× · C sit · Q/E kick · Space mouth · Z skates · R reset';
    return failure??modeError??behaviorLabels[behavior]??speed.toFixed(2)+' m/s · '+keys;
  }};
  function enter(nextBehavior){
    behavior=nextBehavior;
    behaviorStart=state.time;
  }
  // Pollen's fall debounce, settle and upright confirmation use simulation time.
  function updateBehavior(support,z,up){
    const time=state.time,elapsed=time-behaviorStart,aboveGround=z-support.height;
    const tipped=up<.5||aboveGround<.035&&['walk','kick','kickPause'].includes(behavior);
    if(top+z<=0){if(behavior!=='wet')enter('wet');return;}
    if(behavior==='wet'||behavior==='down'||behavior==='rollerDown')return;
    if(behavior==='falling'){
      if(aboveGround<.16&&support.height+top>0)enter('settle');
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
      if(tippedAt!==undefined&&time-tippedAt>=.2)enter(state.rollers?'rollerDown':'falling');
      else if(behavior==='balance'&&elapsed>=.8)enter('sit');
      else if(behavior==='rise'&&elapsed>=2)enter('walk');
      else if(behavior==='kick'&&elapsed>=.5){kick=kick==='kickLeft'?'kickRight':'kickLeft';enter('kickPause');}
      else if(behavior==='kickPause'&&elapsed>=.4)enter('walk');
      else if(behavior==='crouch'&&elapsed>=3.5)enter('walk');
    }
  }
  function surface(localX,localY,localZ){
    const x=site.x+localX-start[0],y=site.y+localY-start[1];
    const support=walk.heightAt(x,y);
    const elevated=support!==null&&top+localZ>=support-.055;
    const worldHeight=elevated?support:ground(x,y);
    return {x,y,height:worldHeight-top,worldHeight,wood:elevated};
  }
  function walkTwist(){
    if(controller){
      const heading=Math.atan2(state.rig[6],state.rig[3]);
      return controller({position:subject.position,heading,time:state.time});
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
    if(pending||failure||!stepping())return;
    const now=performance.now();
    if(now<next){
      if(clockRate>1&&deadlineTimer===undefined)deadlineTimer=setTimeout(()=>{
        deadlineTimer=undefined;tick();
      },next-now);
      return;
    }
    const action=requestedAction;
    requestedAction=undefined;
    if(action==='reset'){modeError=undefined;send({reset:true});return;}
    if(action==='rollers'){
      modeError=undefined;
      if(state.rollers){send({rollers:false});return;}
      pending=true;
      robot.prepareRollers(signal).then(()=>{if(!signal.aborted)send({rollers:true});}).catch(error=>{
        pending=false;
        if(!signal.aborted)modeError=error.message;
      });
      return;
    }
    if(mayStep&&!mayStep(state.time+microduckDt)){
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
    const probeHeights=probes=>Array.from({length:probes.length/3},(_,i)=>surface(...probes.subarray(i*3,i*3+3)).height);
    const heights=Float64Array.from(state.wheelProbe?[...probeHeights(state.probes),...probeHeights(state.wheelProbe)]:probeHeights(state.probes));
    send({twist,heights,motion,obstacles:obstaclesAt(subject.position)});
    const period=1000*microduckDt/clockRate;
    next=Math.max(now-period,next)+period;
  }
}
