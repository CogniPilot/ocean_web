// The harbor's NPC patrol uses a bounded-acceleration flight trajectory. All
// coordinates are ENU metres; mission timers advance on the shared sea clock.
const norm=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const above=(point,height)=>[point[0],point[1],point[2]+height];
export const flightPhases=['Launch pad','Taking off','Observing','Offering rope','Taxi to committee boat','Lowering passenger','Returning to island','Landing','Parked'];
export function rdd2Patrol(home,initial,time,resume){
  const position=resume?[resume.east,resume.north,resume.height]:initial?.slice(0,3)??above(home,.12),velocity=resume?[resume.ve,resume.vn,resume.vu]:[0,0,0];
  let phase=resume?.phase??(initial?2:0),entered=resume?.entered??time,launched=resume?.launched??time,previous=time,heading=resume?.heading??initial?.[3]??0;
  let passenger=resume?.passenger??'',rope=resume?.rope??0,targetIndex=0,nextLook=time+12,retryAt=0;
  let roll=resume?.roll??0,pitch=resume?.pitch??0,yawRate=0;
  const declined=new Map();
  const go=(state,now)=>{phase=state;entered=now;};
  return function advance(time,{deck,actors,ducks}){
    let remaining=clamp(time-previous,0,.5);
    previous=time;
    while(remaining>1e-8){
      const dt=Math.min(.04,remaining),now=time-remaining+dt;
      remaining-=dt;
      const age=now-entered,cruise=Math.max(home[2]+4.5,6.5);
      let goal=position,requestedRope=0,speed=3.2,lookAt;
      const duck=ducks.find(d=>d.id===passenger);
      if(phase===0&&age>=1.5)go(1,now);
      if(phase===1){
        goal=[home[0],home[1],cruise];
        if(norm(position,goal)<.22)go(2,now);
      }else if(phase===2){
        if(now-launched>=180)go(6,now);
        else{
          if(now>=nextLook){targetIndex++;nextLook=now+15;}
          const target=actors.length?actors[targetIndex%actors.length]:home;
          const angle=(now-launched)*.23;lookAt=target;
          goal=[target[0]+3*Math.cos(angle),target[1]+3*Math.sin(angle),Math.max(cruise,target[2]+3.5)];
          if(age>=2&&now>=retryAt){
            // A downward looking camera. Reject candidates outside its usable
            // range and 82-degree field of view before approaching their beaks.
            const visible=ducks.filter(d=>{
              const height=position[2]-d.beak[2];
              return (declined.get(d.id)??0)<=now&&!d.unavailable&&height>.45&&height<12&&Math.hypot(position[0]-d.beak[0],position[1]-d.beak[1])<height*Math.tan(41*Math.PI/180);
            }).sort((a,b)=>norm(a.beak,position)-norm(b.beak,position))[0];
            if(visible){passenger=visible.id;go(3,now);}
          }
        }
      }else if(phase===3){
        if(!duck||duck.unavailable||age>18){
          declined.set(passenger,now+45);passenger='';retryAt=now+2;go(2,now);
        }else{
          goal=above(duck.beak,1.55);speed=1.6;
          if(Math.hypot(position[0]-goal[0],position[1]-goal[1])<.35)requestedRope=1.55;
          const tip=above(position,-rope);
          if(rope>1&&norm(duck.beak,tip)<.085&&duck.grab)go(4,now);
        }
      }else if(phase===4||phase===5){
        requestedRope=1.55;
        if(!duck){passenger='';go(6,now);}
        else if(phase===4){
          // Lift clear before transporting the rider horizontally.
          goal=age<2?[position[0],position[1],cruise]:[deck[0],deck[1],Math.max(cruise,deck[2]+3)];
          speed=2.4;
          if(age>=2&&norm(goal,position)<.28)go(5,now);
        }else{
          goal=above(deck,requestedRope+duck.beakHeight);
          speed=.65;
          if(norm(goal,position)<.06){passenger='';go(6,now);}
        }
      }else if(phase===6){
        goal=[home[0],home[1],cruise];
        if(norm(goal,position)<.28)go(7,now);
      }else if(phase===7){
        goal=above(home,.12);speed=.8;
        if(norm(goal,position)<.025){position.splice(0,3,...goal);velocity.fill(0);go(8,now);}
      }
      rope+=clamp(requestedRope-rope,-dt*1.2,dt*.85);
      const delta=goal.map((x,i)=>x-position[i]),length=Math.hypot(...delta);
      const scale=Math.min(1.5,speed/Math.max(.001,length));
      const dv=delta.map((x,i)=>x*scale-velocity[i]);
      const gain=Math.min(1,2.8*dt/Math.max(1e-8,Math.hypot(...dv)));
      for(let i=0;i<3;i++){velocity[i]+=gain*dv[i];position[i]+=dt*velocity[i];}
      yawRate=0;
      if(lookAt||Math.hypot(velocity[0],velocity[1])>.1){
        const yaw=(lookAt?Math.atan2(lookAt[1]-position[1],lookAt[0]-position[0]):Math.atan2(velocity[1],velocity[0]))-heading;
        yawRate=clamp(Math.atan2(Math.sin(yaw),Math.cos(yaw))/dt,-1.8,1.8);heading+=dt*yawRate;
      }
      // Align the thrust axis with the acceleration commanded in ENU.
      const ax=dv[0]*gain/dt,ay=dv[1]*gain/dt,c=Math.cos(heading),s=Math.sin(heading);
      const blend=-Math.expm1(-dt/.18);
      roll+=blend*(Math.atan2(s*ax-c*ay,9.81)-roll);pitch+=blend*(Math.atan2(c*ax+s*ay,9.81)-pitch);
    }
    return {east:position[0],north:position[1],height:position[2],heading,
      speed:Math.hypot(...velocity),ve:velocity[0],vn:velocity[1],vu:velocity[2],orbit:4,phase,rope,passenger,launched,entered,roll,pitch,yawRate};
  };
}
