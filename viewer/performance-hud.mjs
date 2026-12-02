const windowMs=12000;
const axisWidth=42;
const tracks=[
  {id:'cadence',series:[['gapMs','#88e0cc'],['deadlineLateMs','#f4bd75'],['callbackDelayMs','#b8a8fe'],['afterDrawMs','#89baff']]},
  {id:'physics',series:[['wallMs','#f4bd75'],['serviceMs','#88e0cc'],['simulatedMs','#8aadb4']]},
  {id:'graphics',series:[['durationMs','#88e0cc'],['gpuMs','#b8a8fe'],['waterCaptureMs','#89baff']]},
  {id:'network',series:[['pingMs','#f4bd75'],['poseAgeMs','#88e0cc']]},
];
const ms=value=>Number.isFinite(value)?value.toFixed(1)+' ms':'—';
const interpolationGapMs=1500;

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

export function performanceHud(panel,{signal,buttons,targetMs,mode,state,network,onToggle}){
  const charts=new Map(tracks.map(track=>[track.id,panel.querySelector('[data-track="'+track.id+'"]')]));
  const legends=new Map(Array.from(panel.querySelectorAll('[data-metric]'),label=>[label.dataset.metric,label]));
  const detail=panel.querySelector('pre');
  const status=panel.querySelector('output');
  const select=panel.querySelector('select');
  const freeze=panel.querySelector('[data-freeze]');
  const history={physics:[],graphics:[],cadence:[],network:[],browser:[]};
  const peaks={};
  const expiredSteps=new Map();
  let frozen,selected,lastUpdated,nextPaint=0,nextNetworkSample=0,gpuSupported;
  const context=Object.fromEntries(tracks.map(({id})=>[id,charts.get(id).getContext('2d')]));
  const anchor=()=>frozen?.time??performance.now();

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
    return frozen?.series[track]??history[track].filter(s=>s.endMs>=now-windowMs&&s.endMs<=now)
      .sort((a,b)=>a.endMs-b.endMs);
  }

  function plot(track,samples,now,chosen){
    const canvas=charts.get(track.id),rect=canvas.getBoundingClientRect();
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
    const maxima=samples.map(sample=>Math.max(...track.series.map(([key])=>sample[key]??0))).sort((a,b)=>a-b);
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
    if(track.id==='cadence'){
      ctx.setLineDash([3,3]);
      ctx.beginPath();ctx.moveTo(0,y(targetMs));ctx.lineTo(plotWidth,y(targetMs));ctx.stroke();
      ctx.setLineDash([]);
    }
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
      const label=legends.get(key),valueText=ms(value);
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
    if(chosen&&chosen.endMs>=now-windowMs&&chosen.endMs<=now){
      ctx.strokeStyle='#fff';
      ctx.beginPath();ctx.moveTo(x(chosen.endMs),0);ctx.lineTo(x(chosen.endMs),height);ctx.stroke();
    }
  }

  function nearest(samples,time,key){
    return samples.reduce((best,sample)=>(!key||Number.isFinite(sample[key]))&&
      (!best||Math.abs(sample.endMs-time)<Math.abs(best.endMs-time))?sample:best,undefined);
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
    }
    const gpu=nearest(samples.graphics.filter(s=>s.type==='gpu-draw'),chosen.endMs);
    if(gpu&&Math.abs(gpu.endMs-chosen.endMs)<150)lines.push('Nearby GPU sample '+ms(gpu.gpuMs));

    const physics=chosen.type==='physics-batch'?chosen:nearest(samples.physics,chosen.endMs);
    if(physics&&Math.abs(physics.endMs-chosen.endMs)<500){
      const {profile,time,steps,kind,contacts}=physics;
      lines.push(kind+' '+ms(physics.serviceMs)+' · '+steps*10+' ms simulated · t='+time.toFixed(3)+' s');
      if(physics.wallMs!==physics.serviceMs)lines.push('  Round trip  '+ms(physics.wallMs));
      if(profile){
        if(Number.isFinite(profile.requestMs)){
          lines.push('  Request / worker queue  '+ms(profile.requestMs),
            '  Reply delivery  '+ms(profile.responseMs),'  Main-thread unpack  '+ms(profile.unpackMs));
        }
        for(const [name,value] of profile.phases)lines.push('  '+name+'  '+ms(value));
      const stepLabel=profile.maxStepModel?'Slowest '+profile.maxStepModel+' FMI call':'Slowest FMI call';
      if(Number.isFinite(profile.maxStepTime))lines.push('  '+stepLabel+'  '+ms(profile.maxStepMs)
          +' for '+profile.maxStepSimMs+' ms at t='+profile.maxStepTime.toFixed(3)+' s');
      }
      if(contacts?.length)lines.push(...contacts.filter(([,value])=>Number.isFinite(value))
        .map(([name,value,unit='N'])=>'  '+name+'  '+value.toFixed(1)+' '+unit));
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
    return lines.join('\n');
  }

  function freezeAt(time){
    frozen={time,series:Object.fromEntries(tracks.map(({id})=>[id,visibleSamples(id,time)])),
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
    const now=anchor();
    const recent=Object.fromEntries(tracks.map(({id})=>[id,visibleSamples(id,now)]));
    const chosen=selected??(frozen?.peaks??peaks)[select.value]??recent.cadence.at(-1)??lastUpdated;
    for(const track of tracks)plot(track,recent[track.id],now,chosen);
    const steady=recent.cadence.filter(sample=>sample.endMs>=now-2000);
    const total=steady.reduce((sum,sample)=>sum+sample.gapMs,0);
    const {pending,running,online,reflections}=frozen?.state??state();
    const first=steady[0],last=steady.at(-1);
    const rate=last?.endMs>first?.endMs&&last.time>=first.time?
      (last.time-first.time)*1000/(last.endMs-first.endMs):undefined;
    const displayedRate=online&&Number.isFinite(rate)?Math.min(1,rate):rate;
    const fps=total?(1000*steady.length/total).toFixed(1)+' fps':'— fps';
    const timing=deadlines(steady,recent.physics.filter(sample=>sample.endMs>=now-2000),targetMs);
    const networkLatest=recent.network.at(-1);
    const graphicsPeak=recent.graphics.reduce((worst,sample)=>sample.durationMs>(worst?.durationMs??0)?sample:worst,undefined);
    const slowestStage=graphicsPeak?.stages?.reduce((worst,stage)=>stage.wallMs>(worst?.wallMs??0)?stage:worst,undefined);
    const facts={
      cadence:timing.render.missedSlots+' skipped slots in 2 s',
      physics:timing.physicsRoundTrip.late+' late replies · '+timing.physicsService.late+' late solves in 2 s',
      graphics:slowestStage?'Slowest draw '+ms(graphicsPeak.durationMs)+' · '+slowestStage.name+' '+ms(slowestStage.wallMs):'Waiting for draw timing',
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
    const description=describe(chosen);
    if(detail.textContent!==description)detail.textContent=description;
  }

  function setOpen(open,trigger){
    panel.hidden=!open;
    for(const button of buttons)button.setAttribute('aria-expanded',String(open));
    if(open){
      frozen=selected=undefined;
      freeze.textContent='Freeze';
      update();
      panel.querySelector('[data-close]').focus({preventScroll:true});
    }else trigger?.focus({preventScroll:true});
    onToggle(open);
  }
  let opener;
  for(const button of buttons)button.addEventListener('click',()=>{
    opener=button;setOpen(panel.hidden,button);
  },{signal});
  signal.addEventListener('abort',()=>{
    panel.hidden=true;
    for(const button of buttons)button.setAttribute('aria-expanded','false');
  },{once:true});
  panel.querySelector('[data-close]').addEventListener('click',()=>setOpen(false,
    opener?.getClientRects().length?opener:document.querySelector(opener===buttons[0]?'#settings':'#hudInstruments')),{signal});
  select.addEventListener('change',()=>{selected=undefined;update();},{signal});
  freeze.addEventListener('click',()=>{
    if(frozen){
      frozen=selected=undefined;
      freeze.textContent='Freeze';
    }else freezeAt(performance.now());
    update();
  },{signal});
  for(const [id,canvas] of charts)canvas.addEventListener('click',event=>{
    const rect=canvas.getBoundingClientRect(),now=anchor();
    const position=Math.max(0,Math.min(1,(event.clientX-rect.left)/(rect.width-axisWidth)));
    selected=nearest(visibleSamples(id,now),now-(1-position)*windowMs);
    if(selected&&!frozen)freezeAt(now);
    update();
  },{signal});
  panel.querySelector('[data-clear]').addEventListener('click',reset,{signal});

  function reset(){
    for(const samples of Object.values(history))samples.length=0;
    expiredSteps.clear();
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
    },
    render(sample){
      sample.waterCaptureMs=sample.stages?.find(stage=>stage.name==='water captures')?.wallMs;
      remember('graphics',sample,'durationMs');
    },
    physics(sample){
      remember('physics',{...sample,simulatedMs:sample.steps*10},'serviceMs');
      rememberPeak('round-trip',sample,'wallMs');
      rememberPeak('solve',sample,'slowestCallMs');
    },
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
    paint(now){
      if(!panel.hidden&&!document.hidden&&now>=nextNetworkSample){
        const sample={type:'network-sample',endMs:now,...network(now)};
        remember('network',sample,'poseAgeMs');
        nextNetworkSample=now+250;
      }
      if(panel.hidden||frozen||now<nextPaint)return false;
      nextPaint=now+250;
      update();
      return true;
    },
    snapshot(){return {series:history,peaks,gpuSupported,targetMs,mode,expiredSteps:Object.fromEntries(expiredSteps),
      deadlines:deadlines(history.cadence,history.physics,targetMs)};},
  };
}
