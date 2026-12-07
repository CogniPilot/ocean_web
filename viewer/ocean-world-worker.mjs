import {beginWorkerJob,createProfiledWorker} from '../worker-profile.mjs';
// Each worker owns one world and its FMI clock. Controls and observations use
// modelDescription variable names (including one-based Modelica array indices).
import {openFmuSession} from './fmu-session.js';

import {scalarNames} from './fmu-page-contract.js';
import {requireComponentCoSimulation} from '../fmi3/co-simulation.mjs';

let updateMappedCurrent;
let session,observations,inputs,surveyMap,updateScanContact,transferPose,hoistOffset,hoistQOffset,pendingContactPose;
let bowField,bowFields,breakingBows=false,singleBow=false,bowLength=8;
let sampledGroups=[],stepCount=0,stepTicks=1,twoTickSailing=false;
let flightStart;
let droneProfileBinding,droneProfileFields;
// These discrete outputs share sample events in OceanWorld. The initial
// right limit can differ from the initialization snapshot on the first step.
function sampleEpoch(step,interval){
  return step===0 ? -1 : Math.floor(step/interval);
}
function expand(names,variables){
  const layout=[],elements=[];
  for(const name of names){
    const shape=variables.get(name)?.dimensions??[];
    const scalars=scalarNames(name,shape);
    layout.push({name,shape,offset:elements.length,count:scalars.length});
    elements.push(...scalars);
  }
  return {layout,elements};
}
async function handle(request,job){
  const started=performance.now();
  const profile=request.type==='advance'&&request.profile?{
    startedAt:performance.timeOrigin+started,calls:0,maxStepMs:0,fmiCalls:[],
  }:null;
  let layout;
  if(request.type==='open'){
    if(session)throw Error('World already initialized');
    stepTicks=request.stepTicks??1;
    if(stepTicks!==1&&stepTicks!==2)throw Error('Expected a 10 or 20 ms communication step');
    const base=new URL('./',import.meta.url);
    const {index:file}=await (await fetch(new URL('manifest.json',base),{cache:'no-cache'})).json();
    const index=await (await fetch(new URL(file,base))).json();
    requireComponentCoSimulation(index);
    twoTickSailing=stepTicks===2&&index.modelName==='OceanSailing';
    const parameters={...request.parameters};
    if(request.surveyView && index.variables.some(v=>v.name==='surveyAtStartup'))parameters.surveyAtStartup=0;
    const onProgress=request.reportProgress?progress=>self.postMessage({progress}):undefined;
    session=await openFmuSession({index,base,parameters,instanceName:'ocean_web',onProgress});
    const variables=new Map(index.variables.map(v=>[v.name,v]));
    droneProfileFields=expand(['immersed','waterLoad','droneContactWrench','landingWrench','terrainWrench','islandPadWrench']
      .map(name=>'drone.'+name).filter(name=>variables.has(name)),variables);
    singleBow=Boolean(request.singleBow&&variables.has('bowSources'));
    bowLength=request.bowLength??8;
    breakingBows=Boolean(request.breakingBows&&(!request.singleBow||singleBow));
    const initial={};
    if(variables.has('sailingManual'))initial.sailingManual=1;
    if(variables.has('subManual'))initial.subManual=1;
    if(variables.has('flightManual'))initial.flightManual=1;
    if(variables.has('sternLiftGoal'))initial.sternLiftGoal=1;
    if(variables.has('omitWake')&&request.omitWake!==undefined)initial.omitWake=request.omitWake;
    const initialInputs=Object.entries({...initial,...request.initial}).flatMap(([name,value])=>
      Array.isArray(value)?scalarNames(name,variables.get(name).dimensions).map((key,i)=>[key,value[i]]):[[name,value]]);
    for(const [name,shapes] of Object.entries(request.islandSolids??{})){
      const variable=variables.get(name);
      if(variable?.causality!=='input')continue;
      const [capacity,width]=variable.dimensions;
      if(shapes.length>capacity||shapes.some(shape=>shape.length!==width))
        throw Error('Island collision geometry exceeds the capacity of '+name);
      const keys=scalarNames(name,[capacity,width]);
      shapes.flat().forEach((value,i)=>initialInputs.push([keys[i],value]));
    }
    const startupInputs=JSON.stringify(initialInputs);
    session.set_inputs(startupInputs);
    if(request.warmSolver){
      // Exercise the solver before publishing a world. Reset before issuing
      // bindings so the first snapshot still comes from FMI initialization.
      onProgress?.({phase:'warmup'});
      const deadline=performance.now()+1200;
      for(let ticks=0;ticks<50&&performance.now()<deadline;ticks+=stepTicks)
        session.step(.01*stepTicks);
      session.reset();
      session.set_inputs(startupInputs);
    }
    if(variables.has('mappedCurrent')){
      const module=new URL('../harbor-current.mjs',import.meta.url);
      module.search=new URL(import.meta.url).search;
      try{
        const {loadVehicleCurrent,stationSampler}=await import(module.href);
        const stations=variables.has('stationCurrent')&&variables.has('sub.stationPosition');
        const sampler=stationSampler(await loadVehicleCurrent(),stations?7:1);
        const outputs=stations?['sub.position','sub.stationPosition']:['sub.position'];
        const inputs=stations?['mappedCurrent','stationCurrent']:['mappedCurrent'];
        const pos=session.bind_outputs(JSON.stringify(expand(outputs,variables).elements));
        const input=session.bind_inputs(JSON.stringify(expand(inputs,variables).elements));
        updateMappedCurrent=()=>session.write_bound(input,sampler.sample(session.read_bound(pos)));
      }catch(error){console.warn('Using background water current',error);}
    }
    if(variables.has('scanConstraints')){
      const contactModule=new URL('../wreck-contact.mjs',import.meta.url);
      contactModule.search=new URL(import.meta.url).search;
      const {loadWreckContacts,contactStepper,hoistTransferPose}=await import(contactModule.href);
      const select=await loadWreckContacts();
      transferPose=hoistTransferPose?.();
      const pose=session.bind_outputs(JSON.stringify(expand(['sub.position','sub.orientation'],variables).elements));
      const constraintInput=session.bind_inputs(JSON.stringify(expand(['scanConstraints'],variables).elements));
      updateScanContact=contactStepper(select,()=>{
        const values=session.read_bound(pose);
        return [values.subarray(0,3),values.subarray(3,7)];
      },rows=>session.write_bound(constraintInput,rows));
    }
    let names=[...request.outputs,...(request.optionalOutputs??[]).filter(name=>variables.has(name))];
    if(request.sampledFields){
      const [waveDt,windDt]=session.read_values(JSON.stringify(['waves.dt','wind.dt']));
      const battenFields=[1,2].flatMap(sail=>
        ['battenCount','battenLuff','battenLeech','mesh'].map(name=>`boat.cloth[${sail}].${name}`));
      // Fixed geometry and constants are valid after FMI initialization. Keep
      // their first snapshot on the client for the lifetime of this session.
      const fixed=names.filter(name=>['fixed','constant'].includes(variables.get(name)?.variability));
      const schedules=[
        [Infinity,fixed],
        [Number.MAX_SAFE_INTEGER,['race.committeeContactVertices','race.committeeContactFaces','race.committeeFittingVertices',
          'race.fittingContactFaces','driveGeometry','drone.droneContactParts','drone.droneContactFaces']],
        [waveDt*100,['waves.height','waves.driftE','waves.driftN','bowSources','bowSpeed','bowFrame','sternFoamTrail'],'wakeSurface'],
        [waveDt*100,['waves.sourceStrips'],'wakeSource'],
        [waveDt*100,['boat.stationGeometry','boat.beamFraction','boat.halfSpacing','boat.sectionVolume','boat.sectionWater','boat.stationX','boat.beamHalf',
          'boat.hydroStationGeometry','boat.hydroSectionVolume','hydroSurfaceProbes','sectionStamp',
          'stripEast','stripNorth','stripZ','stripForce','stripVolume','panelSea',...battenFields],'physics'],
        [5,['boat.rigCollision','boat.rigContactCapsules','boat.rigContactVertices','boat.rigContactRates'],'rigContacts'],
        [1,['boat.rigForce','boat.rigMoment','boat.origin','boat.foilLoad','boat.foilArm'],'loads'],
        [5,['sub.contactMoment','sub.wetTorque','propulsion.propellerCenter','propulsion.rudderCenter','propulsion.propellerForce','propulsion.rudderForce','propulsion.shaftReaction','propulsorLoads','buoyancyLoads'],'loads'],
        [20,['boatWater.tile']],[20,['sensor'],'dvl'],[20,['ping'],'camera'],[windDt*100,['wind.field']]
      ];
      for(const [interval,candidates,subscription] of schedules){
        if(interval!==Infinity&&(!Number.isSafeInteger(interval)||interval<1))continue;
        const selected=names.filter(name=>candidates.includes(name));
        if(!selected.length)continue;
        const cruiserStrips=selected.includes('stripEast')&&variables.has('boatPose');
        const fields=expand(cruiserStrips?[...selected,'boatPose']:selected,variables);
        if(cruiserStrips)fields.layout.at(-1).name='cruiserStripPose';
        const elements=JSON.stringify(fields.elements);
        sampledGroups.push({interval,subscription,layout:fields.layout,elements,binding:session.bind_outputs(elements)});
        if(selected.includes('bowSources')){
          const sources=fields.layout.find(entry=>entry.name==='bowSources');
          const speed=fields.layout.find(entry=>entry.name==='bowSpeed');
          bowFields={index:sampledGroups.length-1,sources,speed};
        }
        names=names.filter(name=>!selected.includes(name));
      }
    }
    const reads=expand(names,variables),writes=expand([...request.inputs,...(request.optionalInputs??[]).filter(name=>variables.has(name))],variables);
    observations=session.bind_outputs(JSON.stringify(reads.elements));
    if(request.surveyMap){
      const estimate=reads.layout.find(v=>v.name==='estimate');
      if(!estimate)throw Error('Survey map snapshots require the estimate output');
      const keys=expand(['keyframes'],variables);
      surveyMap={estimateOffset:estimate.offset, stride:keys.layout[0].shape[1],
        binding:session.bind_outputs(JSON.stringify(keys.elements)), count:-1, closures:-1};
    }
    inputs=session.bind_inputs(JSON.stringify(writes.elements));
    if(index.modelName==='OceanFlight')flightStart={
      parameters,initial:new Map(initialInputs),reads:JSON.stringify(reads.elements),writes:JSON.stringify(writes.elements)
    };
    hoistOffset=writes.layout.find(field=>field.name==='subHoist')?.offset;
    hoistQOffset=writes.layout.find(field=>field.name==='subHoistQuaternion')?.offset;
    layout={modelName:index.modelName,outputs:reads.layout,inputs:writes.layout,sampled:sampledGroups.map(group=>group.layout)};
  }else if(request.type==='seedFlight'){
    if(!flightStart||stepCount!==0)throw Error('Flight can only be seeded before it starts');
    Object.assign(flightStart.parameters,request.parameters);
    for(const [name,value] of request.initial)flightStart.initial.set(name,value);
    session.reset();
    session.set_inputs(JSON.stringify([...flightStart.initial]));
    observations=session.bind_outputs(flightStart.reads);
    inputs=session.bind_inputs(flightStart.writes);
    for(const group of sampledGroups){
      group.epoch=undefined;
      group.binding=session.bind_outputs(group.elements);
    }
  }else if(request.type==='advance'){
    if(!Number.isSafeInteger(request.steps)||request.steps<0||request.steps%stepTicks!==0)throw Error('Expected whole communication steps');
    if(request.values){
      session.write_bound(inputs,request.values);
      if(transferPose&&hoistOffset!==undefined&&hoistQOffset!==undefined){
        const pose=transferPose(request.values.subarray(hoistOffset,hoistOffset+8),
          request.values.subarray(hoistQOffset,hoistQOffset+4));
        if(pose)pendingContactPose=pose;
      }
    }
    let currentMs=0,contactMs=0,stepMs=0;
    const stepsStarted=profile?performance.now():0;
    job?.phase('Control inputs', 'input');
    for(let i=0;i<request.steps;){
      if(updateMappedCurrent){
        const start=profile?performance.now():0;
        updateMappedCurrent();
        if(profile)currentMs+=performance.now()-start;
        job?.phase('Mapped water current', 'waves');
      }
      if(updateScanContact){
        const start=profile?performance.now():0;
        updateScanContact(pendingContactPose);
        if(profile)contactMs+=performance.now()-start;
        job?.phase('Wreck mesh contacts', 'solve');
      }
      pendingContactPose=undefined;
      // With the wake display off, amortize the
      // FMI call while still landing on each 100 ms water update boundary.
      const coalesce=twoTickSailing && request.surveyView?.wakeSurface===false &&
        request.steps-i>=4 && (stepCount+i)%10<=6;
      const ticks=updateScanContact?1:coalesce?4:stepTicks;
      job?.phase('Control inputs', 'input');
      const start=profile?performance.now():0;
      session.step(.01*ticks);
      job?.phase('FMI solve', 'solve');
      if(profile){
        const elapsed=performance.now()-start;
        profile.calls++;
        profile.fmiCalls.push({time:(stepCount+i)*.01,simulatedMs:ticks*10,wallMs:elapsed,
          sailingClockBoundary:twoTickSailing&&(stepCount+i+ticks)%10===0});
        stepMs+=elapsed;
        if(elapsed>profile.maxStepMs){
          profile.maxStepMs=elapsed;
          profile.maxStepTime=(stepCount+i)*.01;
          profile.maxStepSimMs=ticks*10;
        }
      }
      i+=ticks;
    }
    if(profile){
      profile.solveMs=stepMs;
      profile.phases=[
        ['Control input',stepsStarted-started],
        ['Modelica FMI solve¹',stepMs],
        ...(updateScanContact?[['Wreck mesh contacts',contactMs]]:[]),
        ...(updateMappedCurrent?[['Mapped water current',currentMs]]:[]),
      ];
    }
    stepCount+=request.steps;
  }else if(request.type==='close'){
    session?.free();self.close();return;
  }else throw Error('Unknown world request');
  const outputsStarted=profile?performance.now():0;
  const values=session.read_bound(observations);
  const transfer=[values.buffer];
  const sampled=sampledGroups.map(group=>{
    if(group.subscription && request.surveyView?.[group.subscription]===false){
      group.epoch=undefined;
      return null;
    }
    const epoch=group.interval===Infinity?0:sampleEpoch(stepCount,group.interval);
    if(epoch===group.epoch)return null;
    group.epoch=epoch;
    const data=session.read_bound(group.binding);
    transfer.push(data.buffer);
    return data;
  });
  if(request.type==='advance')job?.phase('Pose and field readback', 'io');
  const bowStarted=profile?performance.now():0;
  let bowHeight,bowFoam,bowSpray;
  const bowSnapshot=bowFields&&sampled[bowFields.index];
  if(bowSnapshot){
    const {sources,speed}=bowFields;
    const values=bowSnapshot.subarray(sources.offset,sources.offset+sources.count);
    const velocity=bowSnapshot.subarray(speed.offset,speed.offset+speed.count);
    if(bowField||values.some(v=>v!==0)){
      const parameters=breakingBows?{breakingBows:1,length:bowLength,...(singleBow?{singleBow:1}:{})}:{};
      const budgetMs=sampledGroups[bowFields.index].interval*10;
      bowField??=createProfiledWorker(new URL('../bow-wave-worker.mjs',import.meta.url),'BowWavePatch','Bow wave patch');
      const result=await new Promise((resolve,reject)=>{
        bowField.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
        bowField.onerror=event=>reject(Error(event.message));
        bowField.postMessage({parameters,sources:values,speed:velocity,budgetMs});
      });
      ({bowHeight,bowFoam,bowSpray}=result);
      job?.phase('Wait for bow wave patch', 'waves');
      if(profile)profile.waveFmu={modelName:'BowWavePatch',wallMs:result.wallMs,simulatedMs:budgetMs};
      transfer.push(bowHeight.buffer);
      if(bowFoam)transfer.push(bowFoam.buffer,bowSpray.buffer);
    }
  }
  const mapStarted=profile?performance.now():0;
  let mapRows;
  if(surveyMap && request.surveyView?.map!==false){
    // The estimator appends a keyframe or optimizes on loop closure. Send the
    // entire occupied prefix on either event so earlier optimized poses refresh.
    const count=values[surveyMap.estimateOffset+12],closures=values[surveyMap.estimateOffset+13];
    if(count!==surveyMap.count || closures!==surveyMap.closures){
      mapRows=count ? session.read_bound(surveyMap.binding).slice(0,count*surveyMap.stride) : new Float64Array();
      transfer.push(mapRows.buffer);
      surveyMap.count=count;
      surveyMap.closures=closures;
      job?.phase('Survey map readback', 'io');
    }
  }
  job?.phase(request.type==='open'?'Initialize model':'Pose and field readback', request.type==='open'?'input':'io');
  const time=session.time();
  let finished=performance.now();
  if(profile){
    profile.phases.push(['FMI output readback',bowStarted-outputsStarted]);
    if(bowSnapshot)profile.phases.push(['Bow wave patch',mapStarted-bowStarted]);
    if(surveyMap)profile.phases.push(['Survey map readback',finished-mapStarted]);
    if(droneProfileFields.elements.length){
      droneProfileBinding??=session.bind_outputs(JSON.stringify(droneProfileFields.elements));
      const readback=session.read_bound(droneProfileBinding);
      profile.droneContacts=Object.fromEntries(droneProfileFields.layout.map(({name,offset,count})=>
        [name.slice(6),count===1?readback[offset]:Array.from(readback.subarray(offset,offset+count))]));
      const contactEnd=performance.now();
      profile.phases.push(['Contact telemetry readback',contactEnd-finished]);
      finished=contactEnd;
    }
    profile.finishedAt=performance.timeOrigin+finished;
  }
  self.postMessage({id:request.id,time,values,layout,mapRows,sampled,bowHeight,bowFoam,bowSpray,
    serviceMs:finished-started,profile},transfer);
  job?.phase(request.type==='open'?'Initialize model':'Publish outputs', request.type==='open'?'input':'io');
}
// Opening the guest is asynchronous. Process later control packets in order.
let queue=Promise.resolve();
self.onmessage=({data})=>{
  queue=queue.then(async()=>{
    const job=beginWorkerJob(data.type,data.steps*10);
    try{await handle(data,job);}finally{job?.finish();}
  }).catch(error=>{
    self.postMessage({id:data.id,error:error.message});
    session?.free();self.close();
  });
};
