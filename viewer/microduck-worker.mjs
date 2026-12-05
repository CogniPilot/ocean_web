import {beginWorkerJob} from './worker-profile.mjs';
import {microduckDt,microduckWalkingBatch,openMicroduck,preloadMicroduck} from './microduck-physics.mjs';
import {boardwalkSurfaceFromLayout,microduckSurface,microduckTipped,microduckEquipmentFrame} from './microduck-ground.mjs';
import {islandObstacleInput} from './island-obstacles.mjs';
import './bathymetry.js';

let session,obstacles,rollers=false,positionServo=false,terrain,contactPose,equipment;

function terrainFor({layout,roof,site,top,obstacles},frame){
  const walk=boardwalkSurfaceFromLayout(layout,roof),start=frame.rig.slice(0,2);
  const ground=(x,y)=>globalThis.harborBed.surfaceHeight(x,y);
  const surface=(x,y,z)=>microduckSurface(walk,ground,site,start,top,x,y,z);
  const nearby=islandObstacleInput(obstacles,{x:site.x-start[0],y:site.y-start[1],z:top});
  return {surface,nearby,top};
}

function terrainInputs({surface,nearby,top},{rig,probes,wheelProbe},modelCapsules){
  const pads=new Float64Array((probes.length+(wheelProbe?.length??0))/3);
  for(let j=0;j<probes.length;j+=3)pads[j/3]=surface(probes[j],probes[j+1],probes[j+2]).height;
  if(wheelProbe)for(let j=0;j<wheelProbe.length;j+=3)
    pads[(probes.length+j)/3]=surface(wheelProbe[j],wheelProbe[j+1],wheelProbe[j+2]).height;
  const {x,y}=surface(rig[0],rig[1],rig[2]);
  return {pads,nearby:nearby({x,y,z:top+rig[2]+.05},modelCapsules)};
}

function publish(frame){
  if(terrain)contactPose={time:frame.time,rig:frame.rig.slice(0,12),probes:frame.probes.slice(),wheelProbe:frame.wheelProbe?.slice()};
  frame.positionServo=positionServo;
  self.postMessage(frame,Object.values(frame).filter(ArrayBuffer.isView).map(values=>values.buffer));
}
function canContinueWalk({rig}){
  const [x,y,z]=rig;
  return terrain.top+z>0&&!microduckTipped(rig[11],z-terrain.surface(x,y,z).height,true);
}
async function handle(data){
  const nextRollers=data.rollers??rollers,nextServo=data.positionServo??positionServo;
  const switchPlant=nextRollers!==rollers||nextServo!==positionServo;
  try{
    if(!session||switchPlant){
      const next=await openMicroduck(true,nextRollers,nextServo);
      let registration;
      try{
        const nextFrame=next.frame();
        registration=contactPose&&terrain?microduckEquipmentFrame(contactPose,nextFrame,terrain.surface(...contactPose.rig.subarray(0,3)).height):undefined;
        if(obstacles)next.setObstacles(registration?registration.obstacles(obstacles):obstacles);
      }catch(error){next.close();throw error;}
      session?.close();
      equipment=registration;
      session=next;
      rollers=nextRollers;positionServo=nextServo;
    }
    if(data.twist){
      const steps=data.steps??1;
      if(!Number.isSafeInteger(steps)||steps<1||steps>microduckWalkingBatch||steps>1&&!terrain)throw Error('Invalid MicroDuck batch length');
      if(data.continueAt!==undefined&&(!terrain||!(Math.abs(contactPose.time-data.continueAt)<=1e-9)||!canContinueWalk(contactPose))){
        self.postMessage({skipped:true});
        return;
      }
      for(let i=0;i<steps;i++){
        const job=beginWorkerJob(data.motion??'walk',microduckDt*1000);
        try{
          const start=performance.now(),inputs=terrain?terrainInputs(terrain,contactPose,data.modelCapsules):null;
          const nearby=inputs?.nearby??data.obstacles;
          if(nearby){obstacles=nearby;session.setObstacles(equipment?equipment.obstacles(obstacles):obstacles);}
          job?.phase('Terrain and obstacle inputs', 'input');
          const pads=inputs?.pads??data.heights;
          if(pads&&equipment)for(let i=0;i<pads.length;i++)pads[i]-=equipment.groundHeight;
          const frame=await session.advance(data.twist,pads,data.motion,job);
          equipment?.place(frame);
          job?.phase('Pose readback', 'io');
          const more=i+1<steps&&canContinueWalk(frame);
          frame.serviceMs=performance.now()-start;frame.motion=data.motion;
          frame.batchMore=more;frame.batchIndex=i;
          publish(frame);
          if(!more)break;
        }finally{job?.finish();}
      }
    }else{
      if(data.obstacles){obstacles=data.obstacles;session.setObstacles(equipment?equipment.obstacles(obstacles):obstacles);}
      const frame=session.frame();
      equipment?.place(frame);
      if(data.terrain)terrain=terrainFor(data.terrain,frame);
      publish(frame);
    }
    if(data.warmAlternate){
      const alternate=!rollers;
      setTimeout(()=>preloadMicroduck(alternate,positionServo).catch(error=>console.warn('MicroDuck alternate runtime:',error)),750);
    }
  }catch(error){self.postMessage({error:error.message,recoverable:!!session&&switchPlant});}
}

let queue=Promise.resolve();
self.onmessage=({data})=>{queue=queue.then(()=>handle(data));};
