import {openMicroduck,preloadMicroduck} from './microduck-physics.mjs';

let session,obstacles,rollers=false;
self.onmessage=async({data})=>{
  try{
    if(!session||data.rollers!==undefined&&data.rollers!==rollers){
      const next=await openMicroduck(true,!!data.rollers);
      session?.close();
      session=next;
      rollers=!!data.rollers;
      if(obstacles)session.setObstacles(obstacles);
    }
    if(data.obstacles){obstacles=data.obstacles;session.setObstacles(obstacles);}
    const start=performance.now();
    const frame=data.reset?session.reset():data.twist?await session.advance(data.twist,data.heights,data.motion):session.frame();
    if(data.twist){frame.serviceMs=performance.now()-start;frame.motion=data.motion;}
    self.postMessage(frame,Object.values(frame).filter(ArrayBuffer.isView).map(values=>values.buffer));
    if(data.warmAlternate){
      const alternate=!rollers;
      setTimeout(()=>preloadMicroduck(alternate).catch(error=>console.warn('MicroDuck alternate runtime:',error)),750);
    }
  }catch(error){self.postMessage({error:error.message,recoverable:!!session&&data.rollers!==undefined&&data.rollers!==rollers});}
};
