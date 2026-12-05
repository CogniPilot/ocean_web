import {clearWorkerSamples,watchWorkers,workerSnapshot} from './worker-profile.mjs';
const windowMs=12000;
const axisWidth=42;
const refreshMs=500;
const networkSampleMs=250;
const tracks=[
  {id:'cadence',series:[['gapMs','#88e0cc'],['deadlineLateMs','#f4bd75'],['callbackDelayMs','#b8a8fe'],['afterDrawMs','#89baff']]},
  {id:'physics',series:[['roundTripFrameMs','#f4bd75'],['workerFrameMs','#88e0cc'],['replyFrameMs','#b8a8fe'],['solveFrameMs','#89baff'],
    ['duckWorkerFrameMs','#f394b6'],['duckRoundTripFrameMs','#b9d779']]},
  {id:'npc',series:[['workerFrameMs','#88e0cc'],['vesselRoundTripFrameMs','#f4bd75'],['sceneMs','#89baff'],
    ['wildlifeWorkerFrameMs','#b8a8fe'],['wildlifeDrawMs','#8aadb4']]},
  {id:'graphics',series:[['durationMs','#88e0cc'],['gpuMs','#b8a8fe'],['audioMs','#f4bd75']]},
  {id:'waves',series:[['fieldMs','#88e0cc'],['foamMs','#8aadb4'],['workerFrameMs','#b8a8fe'],['captureMs','#89baff']]},
  {id:'network',series:[['pingMs','#f4bd75'],['poseAgeMs','#88e0cc']]},
];
const ms=value=>Number.isFinite(value)?value.toFixed(1)+' ms':'—';
const interpolationGapMs=1500;
const frameCategories={
  'simulation and inputs':'physics','audio updates':'audio','foam and caustics':'waves','water captures':'waves','HUD':'hud',
};

function perFrame(duration,span,target){
  if(Number.isFinite(duration)&&Number.isFinite(span)&&span>0)return duration/span*target;
}

function frameShares(draw,interval){
  const shares={physics:0,npc:0,graphics:0,audio:0,waves:0,network:0,hud:0,between:0};
  let measured=0;
  for(const {name,wallMs} of draw.stages){
    shares[frameCategories[name]??'graphics']+=wallMs;
    measured+=wallMs;
  }
  // These finer measurements already belong to a draw stage. Move their time
  // to the appropriate category so the breakdown remains exclusive.
  function move(from,to,elapsed){
    const amount=Math.min(shares[from],Math.max(0,elapsed??0));
    shares[from]-=amount;shares[to]+=amount;
  }
  move('physics','waves',draw.waveFieldMs);
  move('graphics','npc',(draw.npcDrawMs??0)+(draw.wildlifeDrawMs??0));
  move('graphics','network',draw.networkFrameMs);
  shares.hud+=Math.max(0,draw.durationMs-measured);
  const total=Math.max(draw.durationMs,interval??0);
  shares.between=total-draw.durationMs;
  return {shares,total};
}

function deadlineStats(samples,measure,budget){
  let measured=0,late=0,worstMsOver=0;
  for(const sample of samples){
    const elapsed=measure(sample),allowance=budget(sample);
    if(!Number.isFinite(elapsed)||!Number.isFinite(allowance)||allowance<=0)continue;
    measured++;
    const over=elapsed-allowance;
    if(over>0){late++;worstMsOver=Math.max(worstMsOver,over);}
  }
  return {samples:measured,late,worstMsOver};
}

function deadlines(cadence,physics,targetMs){
  const batchBudget=sample=>sample.steps*10;
  // Leave 4 ms for refresh phase and timer jitter in the late-callback count.
  // Full missed render slots are counted separately by the scheduler.
  const render=deadlineStats(cadence,sample=>sample.deadlineLateMs,()=>4);
  render.targetMs=targetMs;
  render.graceMs=4;
  render.missedSlots=cadence.reduce((sum,sample)=>sum+(sample.missedSlots??0),0);
  return {render,physicsService:deadlineStats(physics,sample=>sample.serviceMs,batchBudget),
    physicsRoundTrip:deadlineStats(physics,sample=>sample.wallMs,batchBudget)};
}

export function performanceHud(panel,{signal,buttons,targetMs,mode,primaryFmu,state,network,onToggle}){
  const charts=new Map(tracks.map(track=>[track.id,panel.querySelector('[data-track="'+track.id+'"]')]));
  const legends=new Map(tracks.map(({id})=>[id,new Map(Array.from(
    charts.get(id).parentElement.querySelectorAll('[data-metric]'),label=>[label.dataset.metric,label]))]));
  const detail=panel.querySelector('pre');
  const details=detail.closest('details');
  const detailsHome=details.previousElementSibling;
  const physicsFigure=charts.get('physics').parentElement;
  const inspectPhysics=physicsFigure.querySelector('[data-inspect-physics]');
  panel.querySelector('[data-frame-budget]').textContent=ms(targetMs);
  panel.querySelector('[data-primary-fmu]').textContent=primaryFmu?primaryFmu+' FMI':'FMI solve';
  panel.querySelector('[data-physics-source]').textContent=mode==='World worker'?'World worker':'Physics service';
  panel.querySelector('[data-physics-trip]').textContent=mode==='World worker'?'World round trip':'Physics elapsed';
  const waveFmuLabel=panel.querySelector('[data-wave-fmu]');
  const status=panel.querySelector('output');
  const select=panel.querySelector('.performance-actions select');
  const barWindow=panel.querySelector('[data-bar-window]');
  const freeze=panel.querySelector('[data-freeze]');
  const move=panel.querySelector('[data-move]');
  const frameTotal=panel.querySelector('[data-frame-total]');
  const slowStage=panel.querySelector('[data-slowest-stage]');
  const shares=Array.from(panel.querySelectorAll('[data-frame-share]'),element=>({
    key:element.dataset.frameShare,segment:panel.querySelector('[data-frame-segment="'+element.dataset.frameShare+'"]'),element,
  }));
  const history={physics:[],npc:[],graphics:[],waves:[],cadence:[],network:[],browser:[],maneuvers:[]};
  const panelPaint=[];
  const peaks={};
  const expiredSteps=new Map();
  let frozen,selected,lastUpdated,nextPaint=0,nextNetworkSample=0,gpuSupported,queuedPaint,queuedCharts,chartBatch,pendingCharts;
  const context=Object.fromEntries(tracks.map(({id})=>[id,charts.get(id).getContext('2d')]));
  const chartSize=new Map();
  const displayedCharts=new Map();
  const resizeObserver=new ResizeObserver(entries=>{
    for(const {target,contentRect:{width,height}} of entries)chartSize.set(target.dataset.track,{width,height});
    queueUpdate();
  });
  for(const canvas of charts.values())resizeObserver.observe(canvas);

  function positionPanel(x,y,width,height){
    panel.style.left=Math.max(0,Math.min(x,innerWidth-width))+'px';
    panel.style.top=Math.max(0,Math.min(y,innerHeight-height))+'px';
    panel.style.right='auto';
    panel.style.bottom='auto';
  }
  let drag;
  move.addEventListener('pointerdown',event=>{
    if(event.button!==0||drag)return;
    const box=panel.getBoundingClientRect();
    drag={id:event.pointerId,x:event.clientX-box.left,y:event.clientY-box.top,width:box.width,height:box.height};
    move.setPointerCapture(event.pointerId);
  },{signal});
  move.addEventListener('pointermove',event=>{
    if(drag?.id===event.pointerId)positionPanel(event.clientX-drag.x,event.clientY-drag.y,drag.width,drag.height);
  },{signal});
  move.addEventListener('lostpointercapture',()=>{drag=undefined;},{signal});
  move.addEventListener('keydown',event=>{
    if(event.key==='Home'){
      event.preventDefault();
      for(const side of ['left','top','right','bottom'])panel.style.removeProperty(side);
      return;
    }
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(!delta)return;
    event.preventDefault();event.stopPropagation();
    const {left,top,width,height}=panel.getBoundingClientRect();
    positionPanel(left+16*delta[0],top+16*delta[1],width,height);
  },{signal});
  window.addEventListener('resize',()=>{
    if(panel.hidden||!panel.style.left)return;
    const {left,top,width,height}=panel.getBoundingClientRect();
    positionPanel(left,top,width,height);
  },{signal});

  function remember(track,sample,metric){
    const samples=history[track];
    samples.push(sample);
    if(samples.length>2048)samples.shift();
    if(metric)rememberPeak(track,sample,metric);
  }

  function rememberPeak(key,sample,metric){
    if(Number.isFinite(sample[metric])&&
      (!peaks[key]||sample[metric]>peaks[key][metric]))peaks[key]=sample;
  }

  function visibleSamples(track,now){
    if(frozen?.series[track])return frozen.series[track];
    const start=now-windowMs,samples=history[track];
    // GPU query results may arrive after newer draw callbacks.
    if(track==='graphics')return samples.filter(s=>s.endMs>=start&&s.endMs<=now).sort((a,b)=>a.endMs-b.endMs);
    let end=samples.length;
    while(end>0&&samples[end-1].endMs>now)end--;
    let first=end;
    while(first>0&&samples[first-1].endMs>=start)first--;
    return samples.slice(first,end);
  }

  function plot(track,samples,now,chosen){
    const canvas=charts.get(track.id),rect=chartSize.get(track.id);
    if(!rect)return;
    const scale=Math.min(devicePixelRatio,2);
    const width=Math.round(rect.width),height=Math.round(rect.height),plotWidth=width-axisWidth;
    if(plotWidth<=0||!height)return;
    if(canvas.width!==Math.round(width*scale))canvas.width=Math.round(width*scale);
    if(canvas.height!==Math.round(height*scale))canvas.height=Math.round(height*scale);
    const ctx=context[track.id];
    ctx.setTransform(scale,0,0,scale,0,0);
    ctx.clearRect(0,0,width,height);
    const x=time=>(time-now+windowMs)/windowMs*plotWidth;
    // A single stall must stay visible without flattening the rest of the trace.
    const maxima=samples.map(sample=>{
      let maximum=0;
      for(const [key] of track.series){
        if(Number.isFinite(sample[key]))maximum=Math.max(maximum,sample[key]);
      }
      return maximum;
    }).sort((a,b)=>a-b);
    const typicalMax=maxima[Math.ceil(maxima.length*.95)-1]??0;
    const ceiling=10*Math.ceil(Math.max(targetMs*1.5,typicalMax)/10);
    const y=value=>height-4-Math.min(value,ceiling)/ceiling*(height-10);
    ctx.font='10px ui-monospace, monospace';
    ctx.fillStyle='#a4c9ca';
    ctx.fillText(Math.round(ceiling)+' ms',plotWidth+3,10);
    ctx.fillText('0',plotWidth+3,height-2);
    ctx.strokeStyle='#44636c';
    ctx.beginPath();
    ctx.moveTo(0,y(0));ctx.lineTo(plotWidth,y(0));
    for(let offset=0;offset<=4;offset++){
      const at=plotWidth*offset/4;
      ctx.moveTo(at,5);ctx.lineTo(at,y(0));
    }
    ctx.stroke();
    const referenceColor=track.id==='network'?'#819ea6':'#ff8e82';
    ctx.strokeStyle=referenceColor;ctx.fillStyle=referenceColor;
    ctx.setLineDash([4,3]);
    ctx.beginPath();ctx.moveTo(0,y(targetMs));ctx.lineTo(plotWidth,y(targetMs));ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillText(ms(targetMs),plotWidth+3,y(targetMs)+3);
    for(const [key,color] of track.series){
      ctx.strokeStyle=color;ctx.fillStyle=color;
      ctx.beginPath();
      let previous;
      const spikes=[];
      for(const sample of samples){
        if(!Number.isFinite(sample[key])){
          if(track.id==='network')previous=undefined;
          continue;
        }
        const position=x(sample.endMs);
        const sampleY=y(sample[key]);
        if(previous&&sample.endMs-previous.endMs<=interpolationGapMs)ctx.lineTo(position,sampleY);
        else {ctx.moveTo(position,sampleY);ctx.fillRect(position-1,sampleY-1,2,2);}
        if(sample[key]>ceiling)spikes.push(position);
        previous=sample;
      }
      ctx.stroke();
      if(spikes.length){
        ctx.beginPath();
        for(const position of spikes){
          ctx.moveTo(position,4);ctx.lineTo(position+3,9);ctx.lineTo(position-3,9);ctx.closePath();
        }
        ctx.fill();
      }
      const at=chosen?.endMs??now;
      const sample=nearest(samples,at,key);
      const value=sample&&Math.abs(at-sample.endMs)<=interpolationGapMs?sample[key]:undefined;
      const label=legends.get(track.id).get(key),valueText=ms(value);
      if(key==='duckWorkerFrameMs'||key==='duckRoundTripFrameMs')label.parentElement.hidden=!sample;
      if(label.textContent!==valueText)label.textContent=valueText;
      if(Number.isFinite(value))ctx.fillRect(x(sample.endMs)-1.5,y(value)-1.5,3,3);
    }
    if(track.id==='cadence'||track.id==='physics'||track.id==='network'){
      ctx.fillStyle='#f58f82';
      for(const sample of samples){
        const late=track.id==='cadence'?sample.missedSlots:
          track.id==='physics'?sample.wallMs>sample.simulatedMs:sample.overdueSlots;
        if(late)ctx.fillRect(x(sample.endMs),0,2,3);
      }
    }
    if(track.id==='physics'){
      ctx.fillStyle='#b8a8fe';
      for(const event of visibleSamples('maneuvers',now))ctx.fillRect(x(event.endMs)-1,0,3,6);
    }
    if(chosen&&chosen.endMs>=now-windowMs&&chosen.endMs<=now){
      ctx.strokeStyle='#fff';
      ctx.beginPath();ctx.moveTo(x(chosen.endMs),0);ctx.lineTo(x(chosen.endMs),height);ctx.stroke();
    }
    displayedCharts.set(track.id,{samples,now});
    if(track.id==='physics')inspectPhysics.disabled=!samples.length;
  }

  function nearest(samples,time,key){
    return samples.reduce((best,sample)=>(!key||Number.isFinite(sample[key]))&&
      (!best||Math.abs(sample.endMs-time)<Math.abs(best.endMs-time))?sample:best,undefined);
  }

  const workerPanel=panel.querySelector('[data-worker-rows]');
  let stopWatching=panel.hidden?undefined:watchWorkers();
  const phaseColors=['#88e0cc','#89baff','#f4bd75','#b8a8fe','#f394b6','#b9d779','#9bc6ce'];
  function drawWorkers(rows){
    const fragment=document.createDocumentFragment();
    const add=(parent,tag,text)=>{
      const el=document.createElement(tag);
      if(text!==undefined)el.textContent=text;
      parent.append(el);return el;
    };
    for(const {name,job,running,at,late,measured} of rows){
      const block=add(fragment,'section');block.className='frame-budget';
      const header=add(block,'header');
      add(header,'strong',name);
      if(!job){add(header,'span',Number(barWindow.value)?'No completed task in window':'Waiting for work');continue;}
      const elapsed=(running?at:job.end)-job.start;
      add(header,'span',ms(elapsed)+(job.budgetMs?' / '+ms(job.budgetMs):' · on demand'));
      if(job.budgetMs && elapsed>=job.budgetMs) {
        block.classList.add('at-deadline');
        header.lastChild.append(elapsed>job.budgetMs?' · '+ms(elapsed-job.budgetMs)+' over':' · at deadline');
      }
      const state=Number(barWindow.value)?'Worst in '+Number(barWindow.value)/1000+' s':running?'Running':'Last task';
      add(block,'small',state+' · '+job.operation+(measured?' · '+late+'/'+measured+' over budget in '+(Number(barWindow.value)/1000||2)+' s':''));
      const phases=job.phases.slice(),total=elapsed;
      const remaining=total-phases.reduce((sum,[,value])=>sum+value,0);
      if(remaining>0)phases.push([running?'In progress':phases.length?'Other work':job.operation,remaining]);
      const bar=job.budgetMs?add(block,'div'):null;
      if(bar){bar.className='frame-segments';bar.setAttribute('aria-hidden','true');}
      const legend=add(block,'div');legend.className='frame-legend';
      for(const [index,[phase,value]] of phases.entries()){
        const color=phaseColors[index%phaseColors.length];
        if(bar){
          const segment=add(bar,'span');
          segment.style.setProperty('--share',(100*value/Math.max(total,job.budgetMs))+'%');
          segment.style.setProperty('--segment',color);
        }
        add(legend,'span',phase+' '+ms(value)).style.setProperty('--segment',color);
      }
    }
    workerPanel.replaceChildren(fragment);
  }

  function drawFrameShares(chosen,cadence,graphics){
    let draw;
    if(chosen?.type==='render-work')draw=chosen;
    else if(chosen?.type==='render-gap')draw=graphics.findLast(sample=>sample.type==='render-work'&&sample.startMs===chosen.startMs);
    if(!draw&&chosen)draw=nearest(graphics,chosen.endMs,'durationMs');
    const complete=draw&&cadence.findLast(sample=>sample.startMs===draw.startMs);
    const breakdown=draw?frameShares(draw,complete?.gapMs):undefined;
    const work=draw?.durationMs;
    const label=breakdown?ms(work)+' / '+ms(targetMs)+(work>targetMs?' · '+ms(work-targetMs)+' over':'')+
      (complete?' · '+ms(complete.gapMs)+' interval':''):'Waiting for a completed draw';
    frameTotal.closest('.frame-budget').classList.toggle('at-deadline',work>=targetMs);
    const stage=work>targetMs && draw.stages.reduce((worst,s)=>!worst||s.wallMs>worst.wallMs?s:worst,undefined);
    const detail=stage?'Longest draw stage · '+stage.name+' '+ms(stage.wallMs):'';
    slowStage.hidden=!stage;
    if(slowStage.textContent!==detail)slowStage.textContent=detail;
    if(frameTotal.textContent!==label)frameTotal.textContent=label;
    for(const {key,segment,element} of shares){
      const value=breakdown?.shares[key];
      const percentage=breakdown && key!=='between'?100*value/Math.max(work,targetMs):0;
      const percent=percentage.toFixed(1)+'%';
      if(segment.style.getPropertyValue('--share')!==percent)segment.style.setProperty('--share',percent);
      const text=ms(value);
      if(element.textContent!==text)element.textContent=text;
      const elapsed=ms(value);
      if(element.title!==elapsed)element.title=elapsed;
    }
  }

  function describe(chosen){
    if(!chosen)return 'Waiting for samples.';
    const lines=['Sample at +'+(chosen.endMs/1000).toFixed(3)+' s since page load'];
    const samples=frozen?.details??history;
    const frame=nearest(samples.cadence,chosen.endMs);
    if(frame&&Math.abs(frame.endMs-chosen.endMs)<250){
      lines.push('Frame interval '+ms(frame.gapMs)+' · target '+ms(targetMs),
        'Render deadline '+ms(frame.deadlineLateMs)+' late · '+frame.missedSlots+' skipped slots',
        'Previous draw '+ms(frame.previousDrawMs)+' · after draw '+ms(Math.max(0,frame.gapMs-frame.previousDrawMs)),
        'rAF timestamp to callback '+ms(frame.callbackDelayMs));
    }
    const draw=chosen.type==='render-work'?chosen:
      nearest(samples.graphics.filter(s=>s.type==='render-work'),chosen.endMs);
    if(draw&&Math.abs(draw.endMs-chosen.endMs)<200){
      lines.push('Draw callback '+ms(draw.durationMs));
      if(Number.isFinite(draw.inlinePhysicsMs))lines.push('  Inline physics '+ms(draw.inlinePhysicsMs));
      for(const {name,wallMs} of draw.stages)lines.push('  '+name+'  '+ms(wallMs));
      const scene=draw.renderContext;
      if(scene){
        lines.push('Camera '+scene.camera+' · '+scene.hullDistance.toFixed(1)+' m from hull · eye '+scene.eyeHeight.toFixed(2)+' m above water',
          '  Last scene pass '+scene.calls+' draw calls · '+scene.triangles+' triangles · water '+scene.reflection,
          '  Change during scene pass '+scene.newPrograms+' programs · '+scene.newTextures+' textures');
        if(scene.sailing){
          const {heading,rudder,mainsheet,boomAngle,windVane}=scene.sailing;
          const degrees=angle=>Math.round(angle*180/Math.PI)+'°';
          lines.push('  Boat heading '+degrees(heading)+' · rudder '+degrees(rudder)+' · boom '+degrees(boomAngle)+
            ' · vane '+degrees(windVane)+' · sheet '+mainsheet.toFixed(2));
        }
      }
      if(draw.audio)for(const [name,timing] of Object.entries(draw.audio))lines.push(
        'Audio '+name+' · '+timing.state+(timing.audible?' · audible':'')+
        ' · processing estimate '+ms(timing.baseMs)+' · output estimate '+ms(timing.outputMs));
    }
    const gpu=nearest(samples.graphics.filter(s=>s.type==='gpu-draw'),chosen.endMs);
    if(gpu&&Math.abs(gpu.endMs-chosen.endMs)<150)lines.push('Nearby GPU sample '+ms(gpu.gpuMs));

    const physics=chosen.type==='physics-batch'?chosen:nearest(samples.physics,chosen.endMs);
    if(physics&&Math.abs(physics.endMs-chosen.endMs)<500){
      const {profile,time,simulatedMs,kind,contacts}=physics;
      const physicsLines=[kind+' '+ms(physics.serviceMs)+' · '+simulatedMs+' ms simulated · t='+time.toFixed(3)+' s',
        '  Round trip '+ms(physics.wallMs)+' · realtime budget '+ms(simulatedMs),
        '  Per '+ms(targetMs)+' simulated · worker '+ms(physics.workerFrameMs??physics.duckWorkerFrameMs)+
          ' · round trip '+ms(physics.roundTripFrameMs??physics.duckRoundTripFrameMs)];
      if(profile){
        if(Number.isFinite(profile.requestMs)){
          physicsLines.push('  Request / worker queue  '+ms(profile.requestMs),
            '  Reply delivery  '+ms(profile.responseMs),'  Main-thread unpack  '+ms(profile.unpackMs));
        }
        for(const [name,value] of profile.phases)physicsLines.push('  '+name+'  '+ms(value));
        if(profile.fmiCalls?.length){
          for(const [i,call] of profile.fmiCalls.entries())physicsLines.push('  FMI call '+(i+1)+' · '+ms(call.wallMs)+
            ' for '+call.simulatedMs+' ms at t='+call.time.toFixed(3)+' s'+(call.sailingClockBoundary?' · 100 ms sailing clock boundary':''));
          if(primaryFmu)physicsLines.push('  '+primaryFmu+' runs its coupled model equations in each call.');
        }else if(Number.isFinite(profile.maxStepTime))physicsLines.push('  Slowest '+(profile.maxStepModel?profile.maxStepModel+' ':'')+
          'FMI call '+ms(profile.maxStepMs)+' for '+profile.maxStepSimMs+' ms at t='+profile.maxStepTime.toFixed(3)+' s');
      }else if(kind!=='MicroDuck physics batch')physicsLines.push('  Individual FMI call timings are collected while the timeline is open.');
      if(contacts?.length)physicsLines.push(...contacts.filter(([,value])=>Number.isFinite(value))
        .map(([name,value,unit='N'])=>'  '+name+'  '+value.toFixed(1)+' '+unit));
      if(chosen.type==='physics-batch')lines.splice(1,0,...physicsLines);
      else lines.push(...physicsLines);
    }
    const browser=samples.browser.findLast(s=>
      s.startMs<=chosen.endMs+25&&s.endMs>=chosen.endMs-150);
    if(browser){
      lines.push('Browser '+browser.type+'  '+ms(browser.durationMs));
      for(const script of browser.scripts??[]){
        lines.push('  '+(script.function||script.entry||'Script')+'  '+ms(script.durationMs)
          +(script.source?' · '+script.source.split('/').at(-1):''));
      }
    }
    const net=nearest(samples.network,chosen.endMs);
    if(net&&net.peerCount&&Math.abs(net.endMs-chosen.endMs)<500)lines.push(
      'Network · '+net.peerCount+' connected · '+net.nearbyPeers+' nearby with poses',
      '  Highest peer ping '+ms(net.pingMs)+' · oldest nearby pose arrival '+ms(net.poseAgeMs),
      '  Nearby pose deadlines missed in the last 2 s · '+net.missedSlots);
    const npc=/^(npc|wildlife)-/.test(chosen.type)?chosen:nearest(samples.npc,chosen.endMs);
    if(npc&&Math.abs(npc.endMs-chosen.endMs)<500){
      if(npc.type==='npc-batch'){
        lines.push('NPC worker '+ms(npc.workerMs)+' · '+npc.racers+' racers in batch · '+npc.workers+' active workers',
          '  '+ms(npc.simulatedMs)+' simulated · '+ms(npc.wallMs)+' round trip · '+ms(npc.startupMs)+' startup',
          '  Worker request '+ms(npc.requestMs)+' · reply '+ms(npc.replyMs)+' · apply and publish '+ms(npc.publishMs));
        if(npc.slowest)lines.push('  Slowest racer '+npc.slowest.controller+' · '+ms(npc.slowest.computeMs)+' · '+npc.slowest.id);
        if(npc.slowest?.timing){
          const {inputsMs,controllerMs,solveMs,readbackMs}=npc.slowest.timing;
          lines.push('  Inputs '+ms(inputsMs)+' · controller '+ms(controllerMs)+' · FMI '+ms(solveMs)+' · readback '+ms(readbackMs));
        }
      }else if(npc.type==='wildlife-batch')lines.push('Shared wildlife worker '+ms(npc.wildlifeWorkerMs)+' · '+npc.models+' models',
        '  '+ms(npc.simulatedMs)+' simulated · '+ms(npc.wallMs)+' round trip · request '+ms(npc.requestMs)+' · reply '+ms(npc.replyMs));
      else if(npc.type==='wildlife-draw')lines.push('Wildlife scene update '+ms(npc.wildlifeDrawMs));
      else if(npc.type==='npc-model-build')lines.push('NPC '+npc.kind+' visual construction '+ms(npc.buildMs));
      else lines.push('NPC vessel scene update '+ms(npc.sceneMs)+' · '+npc.vessels+' vessels');
    }
    const maneuver=nearest(samples.maneuvers,chosen.endMs);
    if(maneuver&&Math.abs(maneuver.endMs-chosen.endMs)<1000)lines.push('Mainsail crossed center at '+maneuver.time.toFixed(2)+' s simulated');
    const waves=chosen.type?.startsWith('waves-')?chosen:nearest(samples.waves,chosen.endMs);
    if(waves&&Math.abs(waves.endMs-chosen.endMs)<250){
      if(waves.type==='waves-worker')lines.push(waves.modelName+' FMI '+ms(waves.wallMs)+
        ' over '+ms(waves.simulatedMs)+' simulated · '+ms(waves.workerFrameMs)+' per frame');
      else lines.push('Water · field updates '+ms(waves.fieldMs)+' · foam and caustics '+ms(waves.foamMs)+' · captures '+ms(waves.captureMs));
    }
    return lines.join('\n');
  }

  function barSnapshots(time){
    return Object.fromEntries([...barWindow.options].map(({value})=>
      [value,workerSnapshot(performance.timeOrigin+time,Number(value))]));
  }
  function drawBars(now){
    const window=Number(barWindow.value);
    const samples=frozen?.details??history, cutoff=now-window;
    const cadence=samples.cadence;
    let frame;
    for(let i=cadence.length-1;i>=0;i--){
      const c=cadence[i];
      if(c.endMs>now)continue;
      if(window && c.endMs<cutoff)break;
      if(!frame || c.gapMs>frame.gapMs)frame=c;
      if(!window)break;
    }
    const draw=frame && samples.graphics.findLast(s=>s.type==='render-work' && s.startMs===frame.startMs);
    drawFrameShares(draw,frame?[frame]:[],draw?[draw]:[]);
    drawWorkers(frozen?.workers[barWindow.value]??workerSnapshot(performance.timeOrigin+now,window));
  }
  barWindow.addEventListener('change',()=>drawBars(selected?.endMs??frozen?.time??performance.now()),{signal});
  function freezeAt(time){
    frozen={time,workers:barSnapshots(time),series:Object.fromEntries([...charts.keys(),'maneuvers'].map(id=>[id,visibleSamples(id,time)])),
      details:Object.fromEntries(Object.entries(history).map(([id,samples])=>[id,samples.slice()])),
      peaks:{...peaks},state:state(),expired:totalExpiredSteps()};
    freeze.textContent='Resume';
  }

  function totalExpiredSteps(){
    let total=0;
    for(const row of expiredSteps.values())total+=row.steps;
    return total;
  }

  function update(){
    if(panel.hidden||document.hidden)return;
    const started=performance.now(),now=frozen?.time??started;
    const recent=Object.fromEntries(tracks.map(({id})=>[id,visibleSamples(id,now)]));
    const chosen=selected??(frozen?.peaks??peaks)[select.value]??recent.cadence.at(-1)??lastUpdated;
    const batch={index:0,recent,now,chosen};
    if(chartBatch)pendingCharts=batch;
    else chartBatch=batch;
    queueCharts();
    const steady=recent.cadence.filter(sample=>sample.endMs>=now-2000);
    const total=steady.reduce((sum,sample)=>sum+sample.gapMs,0);
    const {pending,running,online,reflections,npcCount,vesselCount}=frozen?.state??state();
    const first=steady[0],last=steady.at(-1);
    const rate=last?.endMs>first?.endMs&&last.time>=first.time?
      (last.time-first.time)*1000/(last.endMs-first.endMs):undefined;
    const displayedRate=online&&Number.isFinite(rate)?Math.min(1,rate):rate;
    const fps=total?(1000*steady.length/total).toFixed(1)+' fps':'— fps';
    const timing=deadlines(steady,recent.physics.filter(sample=>sample.endMs>=now-2000),targetMs);
    const networkLatest=recent.network.at(-1);
    const npcBatch=recent.npc.findLast(sample=>sample.type==='npc-batch');
    const wildlifeBatch=recent.npc.findLast(sample=>sample.type==='wildlife-batch');
    const npcStartup=recent.npc.reduce((longest,sample)=>Math.max(longest,sample.startupMs??0,sample.buildMs??0),0);
    const graphicsPeak=recent.graphics.reduce((worst,sample)=>sample.durationMs>(worst?.durationMs??0)?sample:worst,undefined);
    const slowestStage=graphicsPeak?.stages?.reduce((worst,stage)=>stage.wallMs>(worst?.wallMs??0)?stage:worst,undefined);
    const facts={
      cadence:timing.render.missedSlots+' skipped slots in 2 s',
      physics:timing.physicsRoundTrip.late+' round trips over budget · '+timing.physicsService.late+' worker batches over budget in 2 s',
      npc:npcCount?npcCount+' NPCs · '+vesselCount+' vessels'+(npcBatch?' · '+npcBatch.workers+' Hobie workers':'')+
        (wildlifeBatch?' · shared wildlife worker':'')+(npcStartup>0?' · startup peak '+ms(npcStartup):''):'Waiting for NPCs',
      graphics:slowestStage?'Slowest draw '+ms(graphicsPeak.durationMs)+' · '+slowestStage.name+' '+ms(slowestStage.wallMs):'Waiting for draw timing',
      waves:mode==='World worker'&&primaryFmu?'Coupled sea physics is timed inside '+primaryFmu:
        'The wave FMU line measures the standalone wave model',
      network:!networkLatest?.peerCount?'Waiting for multiplayer peers':networkLatest.peerCount+(networkLatest.peerCount===1?' peer':' peers')+
        ' · '+networkLatest.missedSlots+' nearby pose deadlines missed in 2 s',
    };
    for(const [track,value] of Object.entries(facts)){
      const label=panel.querySelector('[data-facts="'+track+'"]');
      if(label.textContent!==value)label.textContent=value;
    }
    const expired=frozen?.expired??totalExpiredSteps();
    const summary=fps+' / '+Math.round(1000/targetMs)+' target · '+mode+' · '+
      (running?Number.isFinite(displayedRate)?displayedRate.toFixed(2)+'× real time':'measuring':'paused')+
      (reflections?' · water '+reflections.toLowerCase():'')+
      (online&&expired?' · '+expired+' expired solver steps':'')+
      (!frozen&&pending!==undefined?' · batch pending '+ms(performance.now()-pending):'');
    if(status.value!==summary)status.value=summary;
    if(frozen||Number(barWindow.value))drawBars(selected?.endMs??now);
    if(details.open){
      const description=describe(chosen);
      if(detail.textContent!==description)detail.textContent=description;
    }
    recordPaint(started,'summary');
  }

  const schedulePaint=(callback,timeout=500)=>typeof requestIdleCallback==='function'?
    requestIdleCallback(callback,{timeout}):setTimeout(callback,0);
  function recordPaint(start,kind){
    const endMs=performance.now();
    panelPaint.push({kind,endMs,durationMs:endMs-start});
    if(panelPaint.length>256)panelPaint.shift();
  }
  function queueCharts(){
    if(queuedCharts!==undefined||!chartBatch||panel.hidden||document.hidden)return;
    queuedCharts=schedulePaint(deadline=>{
      queuedCharts=undefined;
      if(!chartBatch||panel.hidden||document.hidden)return;
      const started=performance.now(),{recent,now,chosen}=chartBatch;
      do{
        const track=tracks[chartBatch.index++];
        plot(track,recent[track.id],now,chosen);
      }while(chartBatch.index<tracks.length&&(deadline?.timeRemaining()??0)>2&&performance.now()-started<4);
      recordPaint(started,'charts');
      if(chartBatch.index===tracks.length){chartBatch=pendingCharts;pendingCharts=undefined;}
      queueCharts();
    },100);
  }

  function queueUpdate(){
    if(queuedPaint!==undefined||panel.hidden||document.hidden)return;
    const paint=()=>{queuedPaint=undefined;update();};
    queuedPaint=schedulePaint(paint);
  }

  function cancelUpdate(){
    for(const handle of [queuedPaint,queuedCharts])if(handle!==undefined){
      if(typeof cancelIdleCallback==='function')cancelIdleCallback(handle);
      else clearTimeout(handle);
    }
    queuedPaint=queuedCharts=chartBatch=pendingCharts=undefined;
  }

  function setOpen(open,trigger){
    panel.hidden=!open;
    stopWatching?.();stopWatching=open?watchWorkers():undefined;
    for(const button of buttons)button.setAttribute('aria-expanded',String(open));
    if(open){
      frozen=selected=undefined;
      restoreDetailsHome();
      displayedCharts.clear();
      inspectPhysics.disabled=true;
      freeze.textContent='Freeze';
      queueUpdate();
      panel.querySelector('[data-close]').focus({preventScroll:true});
    }else{
      cancelUpdate();
      trigger?.focus({preventScroll:true});
    }
    onToggle(open);
  }
  let opener;
  for(const button of buttons)button.addEventListener('click',()=>{
    opener=button;setOpen(panel.hidden,button);
  },{signal});
  signal.addEventListener('abort',()=>{
    stopWatching?.();cancelUpdate();resizeObserver.disconnect();
    panel.hidden=true;
    for(const button of buttons)button.setAttribute('aria-expanded','false');
  },{once:true});
  panel.querySelector('[data-close]').addEventListener('click',()=>setOpen(false,
    opener?.getClientRects().length?opener:document.querySelector(opener===buttons[0]?'#settings':'#hudInstruments')),{signal});
  select.addEventListener('change',()=>{
    const wasOpen=details.open;
    selected=undefined;
    restoreDetailsHome();
    details.open=wasOpen;
    update();
  },{signal});
  details.addEventListener('toggle',queueUpdate,{signal});
  freeze.addEventListener('click',()=>{
    if(frozen){
      frozen=selected=undefined;
      restoreDetailsHome();
      freeze.textContent='Freeze';
    }else freezeAt(performance.now());
    update();
  },{signal});
  function restoreDetailsHome(){
    if(details.parentElement===panel)return;
    details.open=false;
    detailsHome.after(details);
  }
  function inspectSample(id,position){
    const displayed=displayedCharts.get(id);
    if(!displayed?.samples.length)return;
    const {samples,now}=displayed;
    selected=nearest(samples,now-(1-position)*windowMs);
    if(!frozen){
      freezeAt(now);
      frozen.workers=barSnapshots(selected.endMs);
      frozen.series[id]=samples;
    }
    const inline=id==='physics'||id==='waves';
    if(inline){
      charts.get(id).parentElement.append(details);
      details.open=true;
    }else restoreDetailsHome();
    cancelUpdate();
    update();
    if(inline){
      detail.scrollTop=0;
      detail.scrollIntoView({block:'nearest'});
    }
  }
  inspectPhysics.addEventListener('click',()=>inspectSample('physics',1),{signal});
  for(const [id,canvas] of charts)canvas.addEventListener('click',event=>{
    const rect=canvas.getBoundingClientRect();
    const position=Math.max(0,Math.min(1,(event.clientX-rect.left)/(rect.width-axisWidth)));
    inspectSample(id,position);
  },{signal});
  panel.querySelector('[data-clear]').addEventListener('click',reset,{signal});

  function reset(){
    clearWorkerSamples();
    for(const samples of Object.values(history))samples.length=0;
    panelPaint.length=0;
    expiredSteps.clear();
    displayedCharts.clear();
    inspectPhysics.disabled=true;
    restoreDetailsHome();
    for(const key of Object.keys(peaks))delete peaks[key];
    selected=frozen=lastUpdated=undefined;
    freeze.textContent='Freeze';
    update();
  }

  return {
    get active(){return !panel.hidden;},
    setGpuSupported(supported){
      gpuSupported=supported;
      panel.querySelector('[data-gpu]').textContent=gpuSupported?'GPU samples':'GPU timer unavailable';
    },
    frame(sample){
      if(sample.gapMs>0){
        sample.afterDrawMs=Math.max(0,sample.gapMs-(sample.previousDrawMs??0));
        remember('cadence',sample,'gapMs');
      }
      lastUpdated=sample;
      if(!panel.hidden&&!document.hidden&&!frozen&&!Number(barWindow.value))drawBars(sample.endMs);
    },
    render(sample){
      sample.waterCaptureMs=sample.stages?.find(stage=>stage.name==='water captures')?.wallMs;
      sample.audioMs=sample.stages?.find(stage=>stage.name==='audio updates')?.wallMs;
      remember('graphics',sample,'durationMs');
      if(sample.type==='render-work')remember('waves',{type:'waves-draw',endMs:sample.endMs,
        fieldMs:sample.waveFieldMs,foamMs:sample.stages.find(stage=>stage.name==='foam and caustics')?.wallMs,
        captureMs:sample.waterCaptureMs});
    },
    physics(sample){
      const simulatedMs=sample.steps*10;
      const duck=sample.kind==='MicroDuck physics batch';
      const waveFmu=sample.profile?.waveFmu;
      if(waveFmu){
        const span=waveFmu.simulatedMs??simulatedMs;
        if(waveFmuLabel.textContent!==waveFmu.modelName+' FMI')waveFmuLabel.textContent=waveFmu.modelName+' FMI';
        remember('waves',{...waveFmu,simulatedMs:span,type:'waves-worker',endMs:sample.endMs,
          workerFrameMs:perFrame(waveFmu.wallMs,span,targetMs)});
      }
      if(sample.kind==='Wave worker batch'){
        return;
      }
      const batch={...sample,simulatedMs,
        [duck?'duckRoundTripFrameMs':'roundTripFrameMs']:perFrame(sample.wallMs,simulatedMs,targetMs),
        [duck?'duckWorkerFrameMs':'workerFrameMs']:perFrame(sample.serviceMs,simulatedMs,targetMs),
        replyFrameMs:perFrame(sample.profile?.responseMs,simulatedMs,targetMs),
        solveFrameMs:perFrame(sample.profile?.solveMs,simulatedMs,targetMs)};
      remember('physics',batch,'serviceMs');
      rememberPeak('round-trip',batch,'wallMs');
      rememberPeak('solve',batch,'slowestCallMs');
    },
    npc(sample){
      if(sample.type==='npc-batch'){
        remember('npc',{...sample,workerFrameMs:perFrame(sample.workerMs,sample.simulatedMs,targetMs),
          vesselRoundTripFrameMs:perFrame(sample.wallMs,sample.simulatedMs,targetMs)});
      }else if(sample.type==='wildlife-batch'){
        remember('npc',{...sample,wildlifeWorkerFrameMs:perFrame(sample.wildlifeWorkerMs,sample.simulatedMs,targetMs)});
      }else remember('npc',sample);
      const costMs=Math.max(sample.wallMs??0,sample.buildMs??0,sample.sceneMs??0,sample.wildlifeDrawMs??0);
      rememberPeak('npc',{...sample,costMs},'costMs');
    },
    maneuver(sample){remember('maneuvers',sample);},
    expireSteps(clock,durationMs,steps){
      let row=expiredSteps.get(clock);
      if(!row){row={steps:0,durationMs:0,recent:[]};expiredSteps.set(clock,row);}
      row.steps+=steps;row.durationMs+=durationMs;
      row.recent.push({atMs:performance.now(),durationMs,steps});
      if(row.recent.length>32)row.recent.shift();
    },
    browser(event){
      remember('browser',{...event,endMs:event.startMs+event.durationMs});
    },
    tick(now){
      if(!panel.hidden&&!document.hidden&&now>=nextNetworkSample){
        const sample={type:'network-sample',endMs:now,...network(now)};
        remember('network',sample,'poseAgeMs');
        nextNetworkSample=now+networkSampleMs;
      }
      if(panel.hidden||frozen||now<nextPaint)return;
      nextPaint=now+refreshMs;
      queueUpdate();
    },
    snapshot(){return {series:history,peaks,panelPaint,gpuSupported,targetMs,mode,primaryFmu,expiredSteps:Object.fromEntries(expiredSteps),
      deadlines:deadlines(history.cadence,history.physics,targetMs)};},
  };
}
