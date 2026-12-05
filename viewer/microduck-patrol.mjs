import {playMicroduck} from './microduck-play.mjs';

const angleError=(target,heading)=>Math.atan2(Math.sin(target-heading),Math.cos(target-heading));
const steering=(error,limit)=>Math.abs(error)<.045?0:Math.max(-limit,Math.min(limit,3*error));
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

function skateCommand(){
  let last,forward=0,yawRate=0;
  return (x,y,heading,time,speed,error)=>{
    const dt=time-(last?.time??time);
    if(dt>0){
      const alpha=-Math.expm1(-dt/.14);
      const measured=((x-last.x)*Math.cos(heading)+(y-last.y)*Math.sin(heading))/dt;
      forward+=(measured-forward)*alpha;
      yawRate+=(angleError(heading,last.heading)/dt-yawRate)*alpha;
    }else{forward=0;yawRate=0;}
    last={x,y,heading,time};
    // The passive wheels coast through a zero velocity request. Brake using
    // measured speed so the patrol can take turns and look out over the sea.
    return [clamp(3.2*(speed-forward),-.5,.6),0,clamp(.82*error-.22*yawRate,-.3,.3)];
  };
}

function patrolRoute(centerline){
  let length=0,centerX=0,centerY=0;
  const segments=centerline.map(([x,y],index)=>{
    const [nextX,nextY]=centerline[(index+1)%centerline.length],dx=nextX-x,dy=nextY-y;
    const size=Math.hypot(dx,dy),offset=length;
    length+=size;
    centerX+=x/centerline.length;
    centerY+=y/centerline.length;
    return {x,y,dx,dy,size,offset};
  });
  function pointAt(offset){
    const distance=((offset%length)+length)%length;
    const segment=segments.find(part=>distance<part.offset+part.size);
    const u=(distance-segment.offset)/segment.size;
    return [segment.x+u*segment.dx,segment.y+u*segment.dy];
  }
  function nearest(x,y){
    let bestDistance=Infinity,progress=0;
    for(const segment of segments){
      const {x:sx,y:sy,dx,dy,size,offset}=segment,rx=x-sx,ry=y-sy;
      const u=Math.max(0,Math.min(1,(rx*dx+ry*dy)/(size*size)));
      const distance=Math.hypot(rx-u*dx,ry-u*dy);
      if(distance<bestDistance){bestDistance=distance;progress=offset+u*size;}
    }
    return {progress,distance:bestDistance};
  }
  return {pointAt,nearest,length,centerX,centerY};
}

export function boardwalkPatrol(centerline,random=Math.random,rollers=false,slot=1){
  const route=patrolRoute(centerline);
  // Start a few paces ahead of the player's entrance, on the same stretch of deck.
  const [x,y]=route.pointAt(1.4+.72*(slot-1));
  const skate=rollers?skateCommand():null;
  let nextLook=7+5*random(),glance;
  return {site:{x,y},command({position,heading,time,choraleTarget,choraleSlot,sitNearby}){
    // A new simulation can reset its physical clock to zero.
    if(time===0){glance=undefined;nextLook=7+5*random();}
    const {x,y}=position;
    const drive=(speed,error)=>skate?skate(x,y,heading,time,speed,error):[speed,0,steering(error,1.4)];
    const nearest=route.nearest(x,y);
    if(choraleTarget){
      const singer=route.nearest(choraleTarget.x,choraleTarget.y);
      if(singer.distance<1.3&&Math.abs(choraleTarget.z-position.z)<.8){
        // Stay on the planks around bends. Give each arriving singer a
        // different place on the two sides of the caller.
        const seat=singer.progress+[.78,.46,-.5,-.9][choraleSlot??slot];
        const remaining=((seat-nearest.progress+1.5*route.length)%route.length)-.5*route.length;
        const [gx,gy]=route.pointAt(nearest.progress+clamp(remaining,-.40,.40));
        const error=angleError(Math.atan2(gy-y,gx-x),heading);
        if(Math.abs(remaining)<.19&&nearest.distance<.32){
          const face=angleError(Math.atan2(choraleTarget.y-y,choraleTarget.x-x),heading);
          if(Math.abs(face)<.3)sitNearby();
          return drive(0,face);
        }
        glance=undefined;
        return drive(Math.abs(error)<.62?(rollers?.16:.24):0,error);
      }
    }
    if(!glance&&time>=nextLook&&nearest.distance<.20){
      glance={heading:Math.atan2(y-route.centerY,x-route.centerX),expires:time+10};
    }
    if(glance){
      const error=angleError(glance.heading,heading);
      if(Math.abs(error)<.20)glance.until??=time+2.5+2.5*random();
      if(nearest.distance<.43&&time<Math.min(glance.expires,glance.until??Infinity)){
        return drive(0,error);
      }
      glance=undefined;
      nextLook=time+12+12*random();
    }
    const [gx,gy]=route.pointAt(nearest.progress+.48);
    const error=angleError(Math.atan2(gy-y,gx-x),heading);
    const speed=rollers?(nearest.distance<.32?.21:.12):.30;
    return drive(Math.abs(error)<.58?speed:0,error);
  }};
}

export function spawnBoardwalkPatrol(T,scene,walk,ground,footstep,canAdvance,signal,rollers=false,slot=1){
  const patrol=boardwalkPatrol(walk.centerline,Math.random,rollers,slot);
  return playMicroduck(T,scene,patrol.site,walk,ground,footstep,canAdvance,signal,patrol.command,rollers);
}
