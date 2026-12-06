import {rdd2Patrol} from './rdd2-patrol.mjs';
import {loadInstance} from './fmi3/instance.mjs';
let mission;
import {beginWorkerJob} from './worker-profile.mjs';
const routes={
  sloop:{center:[-3,-28],radius:[22,10],speed:2.1,orbit:10},
  motorboat:{center:[25,-30],radius:[29,14],speed:4.4,orbit:13},
  sub:{center:[17,-25],radius:[20,7],speed:1.1,height:-5.5,orbit:5}
};

// The rider transfers its live FMI instance at latch and gets the evolved instance back on release.
function takePassenger(port){
  let plant,queue=Promise.resolve();
  port.onmessage=({data})=>{queue=queue.then(async()=>{
    if(data.saved){
      if(plant)throw Error('Taxi already owns a MicroDuck physics instance');
      const {openMicroduck}=await import('./microduck-physics.mjs');
      const next=await openMicroduck(true,data.rollers,data.positionServo,{spawn:data.spawn,boardwalk:data.boardwalk});
      try{next.restore(data.saved);}catch(error){next.close();throw error;}
      plant=next;
      port.postMessage({ready:true});return;
    }
    if(!plant)throw Error('Taxi is waiting for the MicroDuck physics state');
    if(data.detach){
      const saved=plant.checkpoint();port.postMessage({saved},[saved.plant.bytes.buffer]);return;
    }
    if(data.release){
      plant.close();plant=undefined;port.postMessage({released:true});port.close();
      self.postMessage({passengerDetached:true});return;
    }
    const job=beginWorkerJob('Advance attached MicroDuck',20);
    try{
      if(data.environment)plant.setEnvironment(data.environment);
      if(data.obstacles)plant.setObstacles(data.obstacles);
      if(data.tof)plant.setTof(data.tof);
      const frame=await plant.advance(data.twist,data.pads,data.motion,job);
      port.postMessage({frame},Object.values(frame).filter(ArrayBuffer.isView).map(values=>values.buffer));
      job?.phase('Pose readback', 'io');
    }finally{job?.finish();}
  }).catch(e=>port.postMessage({error:e.message}));};
}
self.onmessage=async ({data})=>{
  if(data.passengerPort){takePassenger(data.passengerPort);return;}
  const {row,index:i,time,budgetMs,flight}=data;
  const job=beginWorkerJob('Advance patrol',budgetMs);
  try{
    if(row.kind==='drone'){
      mission??=rdd2Patrol(flight.home,row.patrolPose,time,flight.resume,await loadInstance('Rdd2TaxiRope',{}));
      const state=mission(time,flight);job?.phase('Flight guidance','control');
      self.postMessage(state);job?.phase('Publish pose','io');return;
    }
    const {center,radius:[a,b],speed,orbit,height:cruiseHeight}=routes[row.kind];
    const rate=speed/(.5*(a+b)),clock=Math.max(0,time-row.started);
    let angle=(row.patrolSlot??i)*2.399963+(row.phase??0)+clock*rate;
    const cx=row.patrol===undefined?center[0]:105+68*row.patrol;
    const cy=row.patrol===undefined?center[1]:45;
    let east=cx+a*Math.cos(angle),north=cy+b*Math.sin(angle),height=cruiseHeight;
    if(row.patrolPose){
      const [launchEast,launchNorth,launchUp,launchYaw]=row.patrolPose;
      const phase=Math.atan2(-Math.cos(launchYaw)/a,Math.sin(launchYaw)/b);
      angle=phase+clock*rate;
      east=launchEast+a*(Math.cos(angle)-Math.cos(phase));
      north=launchNorth+b*(Math.sin(angle)-Math.sin(phase));
      if(cruiseHeight!==undefined)height=launchUp;
    }
    const heading=Math.atan2(b*Math.cos(angle),-a*Math.sin(angle));
    job?.phase('Patrol guidance','control');
    self.postMessage({angle,east,north,height,heading,speed,orbit,a,b,rate});
    job?.phase('Publish pose','io');
  }finally{job?.finish();}
};
