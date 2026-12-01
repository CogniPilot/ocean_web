// Adapt the diver's full skeletal frames to the common model training view.
import {trainingReplay} from './training-replay.mjs';

export const diverTask={id:'diver',label:'Scuba diver',plant:'ScubaDiverOpenWater',policyShape:[8,15],
  async pretrained(){
    const response=await fetch(new URL('./assets/diver-policy/swim-pretrained.json',import.meta.url));
    if(!response.ok)throw Error('Cannot load the initial diver policy.');
    return (await response.json()).weights;
  },
  async createRollout(options){
    const {createDiverRollout}=await import('./diver-training-rollout.mjs');
    return createDiverRollout(options);
  },
  summary:'Train the swimmer to follow translation and attitude commands while maintaining trim.'};

export async function diverTrainingView(canvas,signal,onStatus){
  const {trainingView,diverOverviewLanes}=await import('./diver-training-view.mjs');
  if(signal.aborted)return;
  const view=await trainingView(globalThis.THREE,canvas,signal,onStatus);
  if(!view||signal.aborted)return;
  const playback=document.getElementById('trainingPlayback');
  const recorded=playback.querySelector('[value=replay]'),replay=trainingReplay(diverOverviewLanes);
  let raf,latest,selected=-1;
  function play(now){
    const rows=replay.sample(now,selected);if(rows)view.frames(rows);
    raf=requestAnimationFrame(play);
  }
  function syncPlayback(){
    recorded.disabled=!replay.available(selected);
    if(recorded.disabled&&playback.value==='replay'){
      playback.value='live';cancelAnimationFrame(raf);replay.stop();
    }
    if(playback.value==='live'&&latest)view.frames(latest);
  }
  playback.value='live';recorded.disabled=true;
  playback.addEventListener('change',()=>{
    cancelAnimationFrame(raf);replay.stop();
    if(playback.value==='replay')raf=requestAnimationFrame(play);
    else if(latest)view.frames(latest);
  },{signal});
  signal.addEventListener('abort',()=>{cancelAnimationFrame(raf);replay.clear();},{once:true});
  return {frames(data){
    latest=data.frames;
    if(data.phase!=='sizing')replay.record(latest,data.batchSeconds,selected);
    syncPlayback();
  },focus(i){
    if(i===selected)return;
    selected=i;replay.stop();view.focus(i);syncPlayback();
    if(playback.value==='replay'){
      const rows=replay.sample(performance.now(),selected);if(rows)view.frames(rows);
    }
  },magnify:view.magnify,overlay:view.overlay};
}
