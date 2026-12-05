// Pollen's beacons share a performance and beat without synchronized clocks.
// Fleet packets carry elapsed score seconds, so a late packet also identifies
// the correct beat across pieces with different tempos.
const parts=['soprano','bass','alto','tenor'];
export const duckSlots=['microduck','microduck-patrol','microduck-patrol-2','microduck-patrol-3'];
const singerId=(peer,slot)=>peer+'/'+slot;
const hearingRange=9;
const resources=new URL('./microduck/Resources/chorale/',import.meta.url);
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

function validPacket(p){
  return p&&Number.isSafeInteger(p.token)&&p.token>=0&&Number.isFinite(p.elapsed)&&Math.abs(p.elapsed)<1e7&&
    Number.isInteger(p.lead)&&p.lead>=-1&&p.lead<4&&Array.isArray(p.ducks)&&p.ducks.length<=4&&
    p.ducks.every(row=>Array.isArray(row)&&row.length===4&&Number.isInteger(row[0])&&row[0]>=0&&row[0]<4&&
      row.slice(1).every(v=>Number.isFinite(v)&&Math.abs(v)<1e6))&&
    Array.isArray(p.seats)&&p.seats.length<=40&&p.seats.every(row=>Array.isArray(row)&&row.length===2&&
      typeof row[0]==='string'&&row[0].length<=150&&parts.includes(row[1]));
}

export function duckChoirRadio(){
  const peers=new Map();
  let channel,self='local',lastSent=-Infinity,wasSending=false;
  return {peers,get self(){return self;},bind(next,id='local',ping=()=>0,member=()=>true){
    channel=next;self=id;peers.clear();lastSent=-Infinity;wasSending=false;
    if(!channel)return;
    channel.onMessage=(p,{peerId})=>{
      if(channel!==next||!member(peerId)||!validPacket(p))return;
      const now=performance.now()/1000,prior=peers.get(peerId);
      if(!p.ducks.length){peers.delete(peerId);return;}
      if(prior?.token===p.token&&p.elapsed<prior.elapsed)return;
      const phases=prior?.token===p.token?prior.phases:[];
      // Fixed score tempo. Smooth only phase, as on the robot, after
      // compensating for estimated one-way WebRTC travel time.
      phases.push(now-p.elapsed-Math.min(.5,(ping(peerId)??0)/2000));
      if(phases.length>25)phases.shift();
      peers.set(peerId,{...p,at:now,phases,origin:phases.reduce((a,b)=>a+b,0)/phases.length});
    };
  },forget(id){peers.delete(id);},publish(packet,now,connected,changed){
    if(!channel||!connected||(!packet.ducks.length&&!wasSending))return;
    if(!changed&&now-lastSent<.35)return;
    lastSent=now;wasSending=!!packet.ducks.length;
    void channel.send(packet).catch(()=>{});
  }};
}

export function performanceAt(scores,elapsed){
  const span=score=>score.duration+4*score.beat;
  const length=scores.reduce((sum,score)=>sum+span(score),0);
  let at=((elapsed%length)+length)%length;
  for(const score of scores){
    if(at<span(score))return {score,offset:at-3*score.beat};
    at-=span(score);
  }
}

export function singingMouth(notes,offset){
  for(const [start,duration,open] of notes){
    if(offset<start)break;
    if(offset<start+duration)return offset<start+.92*duration?open:.2*open;
  }
  return 0;
}

export function microduckChorale(radio,output,signal){
  const voices=new Map(),buffers=new Map(),roster=new Map();
  let token=0,started=0,lastLead=-1,session,scores,loading,lastRoster,retry=0,localDucks;
  async function load(url){
    const response=await fetch(new URL(url,resources),{signal});
    if(!response.ok)throw Error('MicroDuck chorale '+response.status+' '+url);
    return response;
  }
  function stop(id){
    const voice=voices.get(id);
    if(!voice)return;
    voice.source.stop();voices.delete(id);
  }
  signal.addEventListener('abort',()=>{
    for(const id of voices.keys())stop(id);
    for(const duck of localDucks?.values()??[]){duck.setChoraleTarget(undefined);duck.setSingingMouth(0);}
    radio.publish({lead:-1,token,ducks:[],seats:[],elapsed:0},performance.now()/1000,true,true);
  },{once:true});
  function sound(id,part,performance,position,camera,now){
    const bus=output();
    const {score,offset}=performance;
    const d=distance(position,camera.position);
    if(!bus||d>hearingRange||offset>=score.duration+.3){stop(id);return;}
    const ctx=bus.context,key=score.name+'-'+part;
    if(!buffers.has(key)&&now>=retry){
      buffers.set(key,null);
      load(key+'.ogg').then(r=>r.arrayBuffer()).then(bytes=>ctx.decodeAudioData(bytes))
        .then(buffer=>buffers.set(key,buffer)).catch(error=>{
          buffers.delete(key);retry=now+5;if(!signal.aborted)console.warn(error);
        });
    }
    const buffer=buffers.get(key);
    if(!buffer){stop(id);return;}
    let voice=voices.get(id);
    const origin=ctx.currentTime-offset;
    if(!voice||voice.key!==key||Math.abs(voice.origin-origin)>.12){
      stop(id);
      const source=ctx.createBufferSource(),gain=ctx.createGain(),pan=ctx.createStereoPanner();
      source.buffer=buffer;source.connect(gain).connect(pan).connect(bus);
      voice={source,gain,pan,key,origin};voices.set(id,voice);
      source.onended=()=>{source.disconnect();gain.disconnect();pan.disconnect();};
      source.start(Math.max(ctx.currentTime,origin),Math.max(0,offset));
    }
    const right=camera.matrixWorld.elements,eye=camera.position;
    const balance=((position.x-eye.x)*right[0]+(position.y-eye.y)*right[1]+(position.z-eye.z)*right[2])/Math.max(.01,d);
    voice.pan.pan.setTargetAtTime(Math.max(-1,Math.min(1,balance)),ctx.currentTime,.05);
    voice.gain.gain.setTargetAtTime(.46/(1+(d/3)**2),ctx.currentTime,.05);
  }
  return {update(nowMs,ducks,leader,camera,connected,playing){
    const now=nowMs/1000,lead=playing?duckSlots.indexOf(leader):-1;
    for(const [id,peer] of radio.peers)if(now-peer.at>3)radio.forget(id);
    if(lead<0&&!radio.peers.size&&!session&&lastLead<0)return;
    localDucks=ducks;
    if(lead!==lastLead&&lead>=0){token=Math.floor(nowMs);started=now;}
    const peers=new Map(radio.peers),local={lead,token,origin:started,ducks:[],seats:[]};
    peers.set(radio.self,local);
    const callers=[];
    for(const [owner,peer] of peers){
      if(peer.lead<0)continue;
      const row=peer.ducks.find(row=>row[0]===peer.lead);
      const position=owner===radio.self?ducks.get(leader)?.subject.position:row&&{x:row[1],y:row[2],z:row[3]};
      if(position)callers.push({owner,peer,position});
    }
    callers.sort((a,b)=>a.owner<b.owner?-1:a.owner>b.owner?1:0);
    const conductor=callers[0],key=conductor&&conductor.owner+'/'+conductor.peer.token;
    const changed=key!==session||lead!==lastLead;
    if(key!==session){session=key;roster.clear();}
    for(const [name,duck] of ducks){
      const slot=duckSlots.indexOf(name),position=duck.subject.position;
      const near=playing&&callers.filter(c=>distance(c.position,position)<=hearingRange)
        .sort((a,b)=>distance(a.position,position)-distance(b.position,position))[0];
      duck.setChoraleTarget(near?.position,slot);
      if(slot===lead||near&&duck.seatedForChorale)local.ducks.push([slot,position.x,position.y,position.z]);
      duck.setSingingMouth(0);
    }
    const singers=new Map();
    if(conductor)for(const [owner,peer] of peers){
      for(const [slot,x,y,z] of peer.ducks)singers.set(singerId(owner,slot),{x,y,z});
    }
    let seats;
    if(conductor?.owner===radio.self){
      const leadId=singerId(radio.self,lead);
      if(!roster.has(leadId))roster.set(leadId,'soprano');
      for(const id of [...singers.keys()].sort())if(!roster.has(id)){
        // Reclaim departed seats only when they are needed. Existing singers keep their parts.
        const counts=parts.map(part=>[...roster].filter(([s,role])=>singers.has(s)&&role===part).length);
        roster.set(id,parts[counts.indexOf(Math.min(...counts))]);
      }
      for(const id of roster.keys())if(!singers.has(id))roster.delete(id);
      local.seats=[...roster];seats=roster;
    }else seats=new Map(conductor?.peer.seats);
    const signature=local.ducks.map(row=>row[0]).join(',')+'|'+local.seats.map(row=>row.join(':')).join(',');
    radio.publish({lead,token,ducks:local.ducks,seats:local.seats,elapsed:now-started},now,connected,changed||signature!==lastRoster);
    lastRoster=signature;lastLead=lead;
    if(conductor&&!scores&&!loading&&now>=retry){
      loading=load('scores.json').then(r=>r.json()).then(data=>{scores=data;}).catch(error=>{
        retry=now+5;if(!signal.aborted)console.warn(error);
      }).finally(()=>{loading=undefined;});
    }
    for(const id of voices.keys())if(!playing||!singers.has(id)||!seats.has(id))stop(id);
    if(!playing||!conductor||!scores)return;
    const perf=performanceAt(scores,Math.max(0,now-conductor.peer.origin));
    for(const [id,position] of singers){
      const part=seats.get(id);
      if(!part)continue;
      const localDuck=id.startsWith(radio.self+'/')&&ducks.get(duckSlots[Number(id.slice(id.lastIndexOf('/')+1))]);
      if(localDuck)localDuck.setSingingMouth(singingMouth(perf.score.parts[part],perf.offset),part);
      sound(id,part,perf,position,camera,now);
    }
  }};
}
