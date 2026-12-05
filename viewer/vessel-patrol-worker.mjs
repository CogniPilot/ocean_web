import {rdd2Patrol} from './rdd2-patrol.mjs';
let mission;
import {beginWorkerJob} from './worker-profile.mjs';
const routes={
  sloop:{center:[-3,-28],radius:[22,10],speed:2.1,orbit:10},
  motorboat:{center:[25,-30],radius:[29,14],speed:4.4,orbit:13},
  sub:{center:[17,-25],radius:[20,7],speed:1.1,height:-5.5,orbit:5}
};

self.onmessage=({data:{row,index:i,time,budgetMs,flight}})=>{
  const job=beginWorkerJob('Advance patrol',budgetMs);
  try{
    if(row.kind==='drone'){
      mission??=rdd2Patrol(flight.home,row.patrolPose,time,flight.resume);
      const state=mission(time,flight);job?.phase('Flight guidance','control');
      self.postMessage(state);return;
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
  }finally{job?.finish();}
};
