import {clearWorkerSamples,watchWorkers,workerSnapshot} from './worker-profile.mjs';
const refreshMs=500;
const networkSampleMs=250;
const ms=value=>Number.isFinite(value)?value.toFixed(1)+' ms':'—';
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
  const status=panel.querySelector('output');
  const barWindow=panel.querySelector('[data-bar-window]');
  const peakWindow=panel.querySelector('[data-peak-window]');
  const peakControl=panel.querySelector('[data-peak-control]');
  const frameBar=panel.querySelector('.frame-segments');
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
  let frozen,nextPaint=0,nextNetworkSample=0,gpuSupported,queuedPaint;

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

  const workerPanel=panel.querySelector('[data-worker-rows]');
  let stopWatching=panel.hidden?undefined:watchWorkers();
  const phaseColors=['#88e0cc','#89baff','#f4bd75','#b8a8fe','#f394b6','#b9d779','#9bc6ce'];
  function drawPeak(bar,ratio){
    if(!(ratio>0)){
      if(bar.hasAttribute('data-peak')){
        bar.removeAttribute('data-peak');
        bar.removeAttribute('title');
        bar.setAttribute('aria-hidden','true');
        bar.removeAttribute('aria-label');
        bar.removeAttribute('role');
      }
      return;
    }
    bar.dataset.peak=ratio>=1?'over':'under';
    bar.style.setProperty('--peak',Math.min(100,ratio*100)+'%');
    const label='Peak over '+Number(peakWindow.value)/1000+' s · '+(ratio*100).toFixed(1)+'% of deadline';
    if(bar.title!==label){
      bar.title=label;
      bar.removeAttribute('aria-hidden');
      bar.setAttribute('role','img');
      bar.setAttribute('aria-label',label);
    }
  }

  const workerViews=new Map();
  function drawWorkers(rows){
    const windowSeconds=Number(barWindow.value)/1000;
    for(const [id,view] of workerViews){
      if(!rows.some(row=>row.id===id)){
        view.block.remove();
        workerViews.delete(id);
      }
    }
    for(const {id,name,job,running,at,late,measured,peakRatio} of rows){
      let view=workerViews.get(id);
      if(!view){
        const block=document.createElement('section');
        block.className='frame-budget';
        block.innerHTML='<header><strong></strong><span></span></header><small></small>'+
          '<div class="frame-segments" aria-hidden="true"></div><div class="phase-legend"></div>';
        const [header,status,bar,legend]=block.children;
        header.firstChild.textContent=name;
        view={block,total:header.lastChild,status,bar,legend,slots:[]};
        workerViews.set(id,view);
        workerPanel.append(block);
      }
      const {block,total,status,bar,legend,slots}=view;
      const elapsed=job?(running?at:job.end)-job.start:0;
      const budget=job?.budgetMs;
      const atDeadline=budget>0 && elapsed>=budget;
      const timing=job?ms(elapsed)+(budget?' / '+ms(budget):' · on demand')+
        (atDeadline?(elapsed>budget?' · '+ms(elapsed-budget)+' over':' · at deadline'):''):'—';
      if(total.textContent!==timing)total.textContent=timing;
      block.classList.toggle('at-deadline',atDeadline);
      bar.style.visibility=budget?'visible':'hidden';
      drawPeak(bar,budget && peakRatio);
      const state=windowSeconds?'Worst in '+windowSeconds+' s':running?'Running':'Last task';
      const description=job?state+' · '+job.operation+(measured?' · '+late+'/'+measured+' over budget in '+(windowSeconds||2)+' s':''):
        windowSeconds?'No completed task in window':'Waiting for work';
      if(status.textContent!==description)status.textContent=status.title=description;

      const phases=job?.phases.slice()??[];
      const remaining=elapsed-phases.reduce((sum,[,value])=>sum+value,0);
      if(remaining>0)phases.push([running?'In progress':phases.length?'Other work':job.operation,remaining]);
      // Retain slots when a shorter task arrives so subsequent workers stay put.
      while(slots.length<phases.length){
        const segment=document.createElement('span'),cell=document.createElement('div');
        const color=phaseColors[slots.length%phaseColors.length];
        cell.innerHTML='<span></span><b></b>';
        segment.style.setProperty('--segment',color);
        cell.style.setProperty('--segment',color);
        legend.append(cell);
        bar.append(segment);
        slots.push({segment,cell,label:cell.firstChild,value:cell.lastChild});
      }
      slots.forEach(({segment,cell,label,value},index)=>{
        const phase=phases[index];
        cell.style.visibility=phase?'visible':'hidden';
        segment.style.width=phase && budget?(100*phase[1]/Math.max(elapsed,budget))+'%':'0%';
        if(!phase)return;
        if(label.textContent!==phase[0])label.textContent=label.title=phase[0];
        const duration=ms(phase[1]);
        if(value.textContent!==duration)value.textContent=duration;
      });
    }
  }

  function drawFrameShares(draw,frame){
    const breakdown=draw?frameShares(draw,frame?.gapMs):undefined;
    const work=draw?.durationMs;
    const label=breakdown?ms(work)+' / '+ms(targetMs)+(work>targetMs?' · '+ms(work-targetMs)+' over':'')+
      (frame?' · '+ms(frame.gapMs)+' interval':''):'Waiting for a completed draw';
    frameTotal.closest('.frame-budget').classList.toggle('at-deadline',work>=targetMs);
    const stage=work>targetMs && draw.stages.reduce((worst,s)=>!worst||s.wallMs>worst.wallMs?s:worst,undefined);
    const detail=stage?'Longest draw stage · '+stage.name+' '+ms(stage.wallMs):'';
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

  function barSnapshots(time){
    const at=performance.timeOrigin+time;
    const snapshots={};
    for(const {value} of barWindow.options){
      if(Number(value))snapshots[value]=workerSnapshot(at,Number(value));
    }
    for(const {value} of peakWindow.options)snapshots['live-'+value]=workerSnapshot(at,0,Number(value));
    return snapshots;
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
    drawFrameShares(draw,frame);
    peakControl.hidden=window!==0;
    const hold=window?0:Number(peakWindow.value);
    let peakWork=0;
    if(hold){
      // GPU query replies can arrive out of order in the graphics history.
      for(const sample of samples.graphics){
        if(sample.type==='render-work' && sample.endMs>=now-hold && sample.endMs<=now)
          peakWork=Math.max(peakWork,sample.durationMs);
      }
    }
    drawPeak(frameBar,peakWork/targetMs);
    const snapshotKey=window?barWindow.value:'live-'+hold;
    drawWorkers(frozen?.workers[snapshotKey]??workerSnapshot(performance.timeOrigin+now,window,hold));
  }
  for(const control of [barWindow,peakWindow]){
    control.addEventListener('change',()=>drawBars(frozen?.time??performance.now()),{signal});
  }
  function freezeAt(time){
    frozen={time,workers:barSnapshots(time),details:{cadence:history.cadence.slice(),graphics:history.graphics.slice()},
      state:state(),expired:totalExpiredSteps()};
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
    const cadence=frozen?.details.cadence??history.cadence;
    const steady=cadence.filter(sample=>sample.endMs>=now-2000 && sample.endMs<=now);
    const total=steady.reduce((sum,sample)=>sum+sample.gapMs,0);
    const {pending,running,online,reflections}=frozen?.state??state();
    const first=steady[0],last=steady.at(-1);
    const rate=last?.endMs>first?.endMs&&last.time>=first.time?
      (last.time-first.time)*1000/(last.endMs-first.endMs):undefined;
    const displayedRate=online&&Number.isFinite(rate)?Math.min(1,rate):rate;
    const fps=total?(1000*steady.length/total).toFixed(1)+' fps':'— fps';
    const expired=frozen?.expired??totalExpiredSteps();
    const summary=fps+' / '+Math.round(1000/targetMs)+' target · '+mode+' · '+
      (running?Number.isFinite(displayedRate)?displayedRate.toFixed(2)+'× real time':'measuring':'paused')+
      (reflections?' · water '+reflections.toLowerCase():'')+
      (online&&expired?' · '+expired+' expired solver steps':'')+
      (!frozen&&pending!==undefined?' · batch pending '+ms(performance.now()-pending):'');
    if(status.value!==summary)status.value=summary;
    if(frozen||Number(barWindow.value))drawBars(now);
    recordPaint(started,'summary');
  }

  const schedulePaint=(callback,timeout=500)=>typeof requestIdleCallback==='function'?
    requestIdleCallback(callback,{timeout}):setTimeout(callback,0);
  function recordPaint(start,kind){
    const endMs=performance.now();
    panelPaint.push({kind,endMs,durationMs:endMs-start});
    if(panelPaint.length>256)panelPaint.shift();
  }
  function queueUpdate(){
    if(queuedPaint!==undefined||panel.hidden||document.hidden)return;
    const paint=()=>{queuedPaint=undefined;update();};
    queuedPaint=schedulePaint(paint);
  }

  function cancelUpdate(){
    if(queuedPaint===undefined)return;
    if(typeof cancelIdleCallback==='function')cancelIdleCallback(queuedPaint);
    else clearTimeout(queuedPaint);
    queuedPaint=undefined;
  }

  function setOpen(open,trigger){
    panel.hidden=!open;
    stopWatching?.();stopWatching=open?watchWorkers():undefined;
    for(const button of buttons)button.setAttribute('aria-expanded',String(open));
    if(open){
      frozen=undefined;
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
    stopWatching?.();cancelUpdate();
    panel.hidden=true;
    for(const button of buttons)button.setAttribute('aria-expanded','false');
  },{once:true});
  panel.querySelector('[data-close]').addEventListener('click',()=>setOpen(false,
    opener?.getClientRects().length?opener:document.querySelector(opener===buttons[0]?'#settings':'#hudInstruments')),{signal});
  freeze.addEventListener('click',()=>{
    if(frozen){
      frozen=undefined;
      freeze.textContent='Freeze';
    }else freezeAt(performance.now());
    update();
  },{signal});
  panel.querySelector('[data-clear]').addEventListener('click',reset,{signal});

  function reset(){
    clearWorkerSamples();
    for(const samples of Object.values(history))samples.length=0;
    panelPaint.length=0;
    expiredSteps.clear();
    for(const key of Object.keys(peaks))delete peaks[key];
    frozen=undefined;
    freeze.textContent='Freeze';
    update();
  }

  return {
    get active(){return !panel.hidden;},
    setGpuSupported(supported){
      gpuSupported=supported;
    },
    frame(sample){
      if(sample.gapMs>0){
        sample.afterDrawMs=Math.max(0,sample.gapMs-(sample.previousDrawMs??0));
        remember('cadence',sample,'gapMs');
      }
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
