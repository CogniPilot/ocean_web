const windowMs=12000;
const chartHeight=44;
const tracks=[
  {id:'physics',title:'Physics batches',series:[['wallMs','Round trip','#f4bd75'],['serviceMs','Physics pipeline','#88e0cc']]},
  {id:'graphics',title:'Graphics work',series:[['durationMs','Draw callback','#88e0cc'],['gpuMs','GPU samples','#b8a8fe']]},
  {id:'cadence',title:'Rendered updates',series:[['gapMs','Between draw callbacks','#88e0cc']]},
];
const ms=value=>Number.isFinite(value)?value.toFixed(1)+' ms':'—';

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

export function performanceHud(panel,{signal,buttons,targetMs,mode,state,onToggle}){
  const charts=new Map(tracks.map(track=>[track.id,panel.querySelector('[data-track="'+track.id+'"]')]));
  const detail=panel.querySelector('pre');
  const status=panel.querySelector('output');
  const select=panel.querySelector('select');
  const freeze=panel.querySelector('[data-freeze]');
  const history={physics:[],graphics:[],cadence:[],browser:[]};
  const peaks={};
  const expiredSteps=new Map();
  let frozen,selected,lastUpdated,nextPaint=0,gpuSupported;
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
    return frozen?.series[track]??history[track].filter(s=>s.endMs>=now-windowMs&&s.endMs<=now);
  }

  function plot(track,samples,now,chosen){
    const canvas=charts.get(track.id),rect=canvas.getBoundingClientRect();
    const scale=Math.min(devicePixelRatio,2);
    const width=Math.round(rect.width),height=chartHeight;
    if(!width)return;
    if(canvas.width!==Math.round(width*scale))canvas.width=Math.round(width*scale);
    if(canvas.height!==Math.round(height*scale))canvas.height=Math.round(height*scale);
    const ctx=context[track.id];
    ctx.setTransform(scale,0,0,scale,0,0);
    ctx.clearRect(0,0,width,height);
    const x=time=>(time-now+windowMs)/windowMs*(width-36);
    const ceiling=Math.max(targetMs*1.5,...samples.map(sample=>
      Math.max(...track.series.map(([key])=>sample[key]??0))));
    const y=value=>height-4-value/ceiling*(height-10);
    ctx.font='10px ui-monospace, monospace';
    ctx.fillStyle='#a4c9ca';
    ctx.fillText(Math.round(ceiling)+' ms',width-34,10);
    ctx.fillText('0',width-34,height-2);
    ctx.strokeStyle='#44636c';
    ctx.beginPath();
    ctx.moveTo(0,y(0));ctx.lineTo(width-36,y(0));
    ctx.stroke();
    if(track.id==='cadence'){
      ctx.setLineDash([3,3]);
      ctx.beginPath();ctx.moveTo(0,y(targetMs));ctx.lineTo(width-36,y(targetMs));ctx.stroke();
      ctx.setLineDash([]);
    }
    // Stems preserve peaks when several timestamps land in the same pixel.
    for(const [key,,color] of track.series){
      ctx.strokeStyle=color;
      ctx.beginPath();
      for(const sample of samples){
        if(!Number.isFinite(sample[key]))continue;
        const position=x(sample.endMs);
        ctx.moveTo(position,y(0));
        ctx.lineTo(position,y(sample[key]));
      }
      ctx.stroke();
    }
    if(chosen&&chosen.endMs>=now-windowMs&&chosen.endMs<=now){
      ctx.strokeStyle='#fff';
      ctx.beginPath();ctx.moveTo(x(chosen.endMs),0);ctx.lineTo(x(chosen.endMs),height);ctx.stroke();
    }
  }

  function nearest(samples,time){
    return samples.reduce((best,sample)=>!best||Math.abs(sample.endMs-time)<Math.abs(best.endMs-time)?sample:best,undefined);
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
    const expired=frozen?.expired??totalExpiredSteps();
    const summary=fps+' / '+Math.round(1000/targetMs)+' target · '+mode+' · '+
      (running?Number.isFinite(displayedRate)?displayedRate.toFixed(2)+'× real time':'measuring':'paused')+
      (reflections?' · water '+reflections.toLowerCase():'')+
      ' · last 2 s '+timing.render.missedSlots+' missed frames · '+timing.physicsRoundTrip.late+' late physics replies'+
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
    const position=Math.max(0,Math.min(1,(event.clientX-rect.left)/(rect.width-36)));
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
      if(sample.gapMs>0)remember('cadence',sample,'gapMs');
      lastUpdated=sample;
    },
    render(sample){
      remember('graphics',sample,'durationMs');
    },
    physics(sample){
      remember('physics',sample,'serviceMs');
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
      if(panel.hidden||frozen||now<nextPaint)return false;
      nextPaint=now+250;
      update();
      return true;
    },
    snapshot(){return {series:history,peaks,gpuSupported,targetMs,mode,expiredSteps:Object.fromEntries(expiredSteps),
      deadlines:deadlines(history.cadence,history.physics,targetMs)};},
  };
}
